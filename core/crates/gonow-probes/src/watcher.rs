use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver};
use std::time::{Duration, Instant};

use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};

use crate::ProbeError;

/// Default periodic reconciliation interval when OS file events are dropped or unavailable.
pub const DEFAULT_RECONCILE_INTERVAL: Duration = Duration::from_secs(5);

/// Returns `true` when periodic reconciliation is due for an injected clock timestamp.
#[must_use]
pub fn should_reconcile(last_reconcile: Instant, now: Instant, interval: Duration) -> bool {
    now.saturating_duration_since(last_reconcile) >= interval
}

/// Directory-level transcript watcher resilient to atomic `rename()` inode swaps.
pub struct TranscriptWatcher {
    watcher: RecommendedWatcher,
    rx: Receiver<notify::Result<Event>>,
    watched_files: HashSet<PathBuf>,
    dir_refcounts: HashMap<PathBuf, usize>,
    reconcile_only_dirs: HashSet<PathBuf>,
    reconcile_interval: Duration,
    last_reconcile: Instant,
}

impl std::fmt::Debug for TranscriptWatcher {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TranscriptWatcher")
            .field("watched_files", &self.watched_files)
            .field("dir_refcounts", &self.dir_refcounts)
            .field("reconcile_only_dirs", &self.reconcile_only_dirs)
            .field("reconcile_interval", &self.reconcile_interval)
            .finish_non_exhaustive()
    }
}

impl TranscriptWatcher {
    /// Creates a new watcher with the specified periodic reconciliation interval.
    ///
    /// # Errors
    /// Returns [`ProbeError::Io`] if the platform watcher backend fails to initialize.
    pub fn new(reconcile_interval: Duration) -> Result<Self, ProbeError> {
        let (tx, rx) = mpsc::channel();
        let watcher = notify::recommended_watcher(move |res| {
            if let Err(err) = tx.send(res) {
                tracing::debug!(%err, "transcript watcher receiver dropped");
            }
        })
        .map_err(map_notify_error)?;

        Ok(Self {
            watcher,
            rx,
            watched_files: HashSet::new(),
            dir_refcounts: HashMap::new(),
            reconcile_only_dirs: HashSet::new(),
            reconcile_interval,
            last_reconcile: Instant::now(),
        })
    }

    /// Registers a transcript file by watching its parent directory (non-recursively)
    /// so atomic `rename()` replacements continue to emit events.
    ///
    /// # Errors
    /// Returns [`ProbeError::Io`] if the parent directory cannot be watched (except watch-limit
    /// exhaustion, which degrades cleanly to periodic reconciliation).
    pub fn watch(&mut self, path: impl AsRef<Path>) -> Result<(), ProbeError> {
        let normalized = normalize_path(path.as_ref());
        if self.watched_files.contains(&normalized) {
            return Ok(());
        }
        let parent = normalized
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .map(Path::to_path_buf)
            .unwrap_or_else(|| PathBuf::from("."));

        let entry = self.dir_refcounts.entry(parent.clone()).or_insert(0);
        if *entry == 0 {
            if let Err(err) = self.watcher.watch(&parent, RecursiveMode::NonRecursive) {
                if matches!(err.kind, notify::ErrorKind::MaxFilesWatch) {
                    tracing::warn!(
                        dir = %parent.display(),
                        "inotify watch limit reached; falling back to periodic reconciliation"
                    );
                    self.reconcile_only_dirs.insert(parent);
                } else {
                    self.dir_refcounts.remove(&parent);
                    return Err(map_notify_error(err));
                }
            }
        }
        *entry = entry.saturating_add(1);
        self.watched_files.insert(normalized);
        Ok(())
    }

    /// Stops watching a transcript file and unwatches its parent directory when unused.
    pub fn unwatch(&mut self, path: &Path) {
        let normalized = normalize_path(path);
        if !self.watched_files.remove(&normalized) {
            return;
        }
        let parent = normalized
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .map(Path::to_path_buf)
            .unwrap_or_else(|| PathBuf::from("."));

        let remove_dir = match self.dir_refcounts.get_mut(&parent) {
            Some(count) => {
                *count = count.saturating_sub(1);
                *count == 0
            }
            None => false,
        };
        if remove_dir {
            self.dir_refcounts.remove(&parent);
            if !self.reconcile_only_dirs.remove(&parent) {
                if let Err(err) = self.watcher.unwatch(&parent) {
                    tracing::debug!(dir = %parent.display(), %err, "failed to unwatch directory");
                }
            }
        }
    }

    /// Returns the number of registered transcript paths.
    #[must_use]
    pub fn watched_count(&self) -> usize {
        self.watched_files.len()
    }

    /// Sets the last reconciliation timestamp (useful with deterministic clocks).
    pub fn set_last_reconcile(&mut self, instant: Instant) {
        self.last_reconcile = instant;
    }

    /// Drains queued filesystem events and returns deduplicated paths to re-poll.
    ///
    /// When `notify` reports a rescan, a watcher error occurs, or `reconcile_interval`
    /// has elapsed since the previous reconciliation, all watched files are returned.
    pub fn drain_changes(&mut self, now: Instant) -> Vec<PathBuf> {
        let mut changed = HashSet::new();
        let mut force_reconcile = should_reconcile(self.last_reconcile, now, self.reconcile_interval);

        while let Ok(res) = self.rx.try_recv() {
            match res {
                Ok(event) => {
                    if event.need_rescan() {
                        force_reconcile = true;
                        continue;
                    }
                    if !matches!(
                        event.kind,
                        EventKind::Create(_) | EventKind::Modify(_) | EventKind::Remove(_) | EventKind::Any
                    ) {
                        continue;
                    }
                    for raw_path in event.paths {
                        let norm = normalize_path(&raw_path);
                        if self.watched_files.contains(&norm) {
                            changed.insert(norm);
                        }
                    }
                }
                Err(err) => {
                    tracing::warn!(%err, "transcript watcher error; triggering reconciliation");
                    force_reconcile = true;
                }
            }
        }

        if force_reconcile {
            self.last_reconcile = now;
            let mut all: Vec<PathBuf> = self.watched_files.iter().cloned().collect();
            all.sort();
            return all;
        }

        let mut list: Vec<PathBuf> = changed.into_iter().collect();
        list.sort();
        list
    }
}

fn normalize_path(path: &Path) -> PathBuf {
    if let Ok(canon) = std::fs::canonicalize(path) {
        return canon;
    }
    if let (Some(parent), Some(name)) = (path.parent(), path.file_name()) {
        let parent_dir = if parent.as_os_str().is_empty() {
            Path::new(".")
        } else {
            parent
        };
        if let Ok(canon_parent) = std::fs::canonicalize(parent_dir) {
            return canon_parent.join(name);
        }
    }
    path.to_path_buf()
}

fn map_notify_error(err: notify::Error) -> ProbeError {
    match err.kind {
        notify::ErrorKind::Io(io_err) => ProbeError::Io(io_err),
        notify::ErrorKind::Generic(msg) => ProbeError::Io(std::io::Error::other(msg)),
        notify::ErrorKind::PathNotFound => {
            ProbeError::Io(std::io::Error::new(std::io::ErrorKind::NotFound, err.to_string()))
        }
        notify::ErrorKind::WatchNotFound
        | notify::ErrorKind::InvalidConfig(_)
        | notify::ErrorKind::MaxFilesWatch => ProbeError::Io(std::io::Error::other(err.to_string())),
    }
}
