//! Event-driven OS filesystem and Hyprland watcher subscription (`LiveThemeWatcher`).

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc, Mutex, Weak};
use std::time::{SystemTime, UNIX_EPOCH};

use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};

use crate::hyprland::{HyprlandListenerGuard, ReconnectBackoff};
use crate::watcher::OmarchyThemeWatcher;
use crate::{OmarchyError, OmarchyPaths, ThemeChangedEvent};

#[cfg(unix)]
type DirIdentity = (u64, u64);
#[cfg(not(unix))]
type DirIdentity = ();

/// Active event-driven theme subscription backed by OS filesystem notifications and Hyprland socket2.
pub struct LiveThemeWatcher {
    _fs_watcher: Arc<Mutex<RecommendedWatcher>>,
    _hyprland_guard: Option<HyprlandListenerGuard>,
    events: mpsc::Receiver<ThemeChangedEvent>,
}

impl LiveThemeWatcher {
    pub(crate) fn start(
        watcher: OmarchyThemeWatcher,
        host_core_id: &str,
        backoff: ReconnectBackoff,
    ) -> Result<Self, OmarchyError> {
        let paths = watcher.paths().clone();
        let state = Arc::new(Mutex::new(watcher));
        let (tx, rx) = mpsc::channel();
        let watched_dirs = Arc::new(Mutex::new(BTreeMap::<PathBuf, DirIdentity>::new()));

        let fs_state = Arc::clone(&state);
        let fs_tx = tx.clone();
        let fs_host_id = host_core_id.to_owned();
        let fs_paths = paths.clone();
        let tracked_dirs = Arc::clone(&watched_dirs);
        // Weak reference prevents an Arc cycle so Dropping LiveThemeWatcher always tears down notify.
        let watcher_slot: Arc<Mutex<Weak<Mutex<RecommendedWatcher>>>> =
            Arc::new(Mutex::new(Weak::new()));
        let fs_slot = Arc::clone(&watcher_slot);

        let raw_watcher = notify::recommended_watcher(move |res: notify::Result<Event>| {
            if let Err(err) = res {
                tracing::debug!(%err, "omarchy notify event error");
                return;
            }
            if let Ok(slot) = fs_slot.lock() {
                if let Some(w_arc) = slot.upgrade() {
                    arm_watch_targets(&w_arc, &fs_paths, &tracked_dirs);
                }
            }
            if let Ok(mut guard) = fs_state.lock() {
                match guard.load_event_inner(&fs_host_id, now_epoch_ms(), true) {
                    Ok(Some(ev)) => {
                        if fs_tx.send(ev).is_err() {
                            tracing::debug!("theme event receiver closed");
                        }
                    }
                    Ok(None) => {}
                    Err(err) => tracing::debug!(%err, "skipping transient theme reload error"),
                }
            }
        })
        .map_err(|e| OmarchyError::Watch(e.to_string()))?;

        let fs_watcher = Arc::new(Mutex::new(raw_watcher));
        if let Ok(mut slot) = watcher_slot.lock() {
            *slot = Arc::downgrade(&fs_watcher);
        }
        arm_watch_targets(&fs_watcher, &paths, &watched_dirs);

        if let Ok(mut guard) = state.lock() {
            if let Ok(Some(initial)) = guard.load_event_inner(host_core_id, now_epoch_ms(), false) {
                if tx.send(initial).is_err() {
                    tracing::debug!("theme event receiver dropped before initial emit");
                }
            }
        }

        let hyprland_guard = paths.xdg_runtime_dir.clone().map(|rt_dir| {
            let h_state = Arc::clone(&state);
            let h_tx = tx.clone();
            let h_host_id = host_core_id.to_owned();
            HyprlandListenerGuard::spawn(
                rt_dir,
                paths.hyprland_instance_signature.clone(),
                backoff,
                move |radius| {
                    if let Ok(mut guard) = h_state.lock() {
                        guard.set_radius(radius);
                        match guard.load_event_inner(&h_host_id, now_epoch_ms(), true) {
                            Ok(Some(ev)) => {
                                if h_tx.send(ev).is_err() {
                                    tracing::debug!("theme event receiver closed");
                                }
                            }
                            Ok(None) => {}
                            Err(err) => tracing::debug!(%err, "failed to emit rounding update"),
                        }
                    }
                },
            )
        });

        Ok(Self {
            _fs_watcher: fs_watcher,
            _hyprland_guard: hyprland_guard,
            events: rx,
        })
    }

    #[must_use]
    pub fn receiver(&self) -> &mpsc::Receiver<ThemeChangedEvent> {
        &self.events
    }
}

fn arm_watch_targets(
    watcher: &Arc<Mutex<RecommendedWatcher>>,
    paths: &OmarchyPaths,
    watched_dirs: &Arc<Mutex<BTreeMap<PathBuf, DirIdentity>>>,
) {
    let mut candidates = Vec::with_capacity(4);
    if let Some(parent) = paths.state_current_dir.parent() {
        if let Some(anc) = nearest_existing_dir(parent) {
            candidates.push(anc);
        }
    }
    if paths.state_current_dir.is_dir() {
        candidates.push(paths.state_current_dir.clone());
    }
    let theme_dir = paths.state_current_dir.join("theme");
    if theme_dir.is_dir() {
        candidates.push(theme_dir);
    }
    if let Some(anc) = nearest_existing_dir(&paths.config_dir) {
        candidates.push(anc);
    }

    let (Ok(mut w), Ok(mut tracked)) = (watcher.lock(), watched_dirs.lock()) else {
        return;
    };
    tracked.retain(|p, _| p.is_dir());

    for dir in candidates {
        let Some(identity) = dir_identity(&dir) else {
            continue;
        };
        if tracked.get(&dir) == Some(&identity) {
            continue;
        }
        if tracked.contains_key(&dir) {
            if let Err(err) = w.unwatch(&dir) {
                tracing::debug!(path = %dir.display(), %err, "unwatch before re-arm ignored");
            }
        }
        match w.watch(&dir, RecursiveMode::NonRecursive) {
            Ok(()) => {
                tracked.insert(dir, identity);
            }
            Err(err) => {
                tracing::debug!(path = %dir.display(), %err, "failed to watch omarchy directory");
            }
        }
    }
}

fn dir_identity(path: &Path) -> Option<DirIdentity> {
    let meta = fs::metadata(path).ok()?;
    if !meta.is_dir() {
        return None;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Some((meta.dev(), meta.ino()))
    }
    #[cfg(not(unix))]
    {
        Some(())
    }
}

fn nearest_existing_dir(path: &Path) -> Option<PathBuf> {
    let mut cur = Some(path);
    while let Some(candidate) = cur {
        if candidate.is_dir() {
            return Some(candidate.to_path_buf());
        }
        cur = candidate.parent();
    }
    None
}

fn now_epoch_ms() -> u64 {
    let dur = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    u64::try_from(dur.as_millis()).unwrap_or(u64::MAX)
}
