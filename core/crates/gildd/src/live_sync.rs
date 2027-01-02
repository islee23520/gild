//! Background live event bridges for `hc events.subscribe` and `gild-omarchy` theme updates.

use std::sync::Arc;
use std::time::{Duration, Instant};

use gild_hc::{HcClient, HcEvent};
use gild_omarchy::{OmarchyPaths, OmarchyThemeWatcher};
use serde_json::{json, Value};
use tokio::sync::watch;

use crate::events::now_epoch_ms;
use crate::runtime::DaemonState;

pub fn spawn_live_sync_tasks(state: DaemonState, mut shutdown_rx: watch::Receiver<bool>) {
    let theme_state = state.clone();
    let theme_shutdown = shutdown_rx.clone();
    tokio::spawn(async move {
        run_theme_sync(theme_state, theme_shutdown).await;
    });

    tokio::spawn(async move {
        loop {
            if *shutdown_rx.borrow() {
                break;
            }
            if let Some(hc) = state.hc() {
                run_hc_event_loop(&state, hc, &mut shutdown_rx).await;
            }
            tokio::select! {
                _ = shutdown_rx.changed() => {
                    if *shutdown_rx.borrow() {
                        break;
                    }
                }
                () = tokio::time::sleep(Duration::from_millis(500)) => {}
            }
        }
    });
}

const STATE_EVENT_MIN_INTERVAL: Duration = Duration::from_millis(400);

/// Filters high-frequency internal CRDT `doc` events and animated `title`
/// spinner frames that do not change live terminal or session state.
#[must_use]
pub fn is_noisy_hc_event(ev: &Value) -> bool {
    matches!(ev.get("type").and_then(Value::as_str), Some("doc" | "title"))
}

async fn run_hc_event_loop(
    state: &DaemonState,
    hc: Arc<HcClient>,
    shutdown_rx: &mut watch::Receiver<bool>,
) {
    let mut sub = match hc.events_subscribe().await {
        Ok(s) => s,
        Err(err) => {
            tracing::debug!(%err, "events.subscribe unavailable");
            return;
        }
    };
    let mut last_state_emit: Option<Instant> = None;
    loop {
        tokio::select! {
            _ = shutdown_rx.changed() => {
                if *shutdown_rx.borrow() {
                    break;
                }
            }
            next = sub.next_event() => match next {
                Ok(Some(HcEvent::Snapshot { terminals })) => {
                    last_state_emit = Some(Instant::now());
                    state.events.publish_json(
                        "state",
                        &json!({ "type": "state", "count": terminals.len(), "ts": now_epoch_ms() }),
                    );
                }
                Ok(Some(HcEvent::Event(ev))) => {
                    if is_noisy_hc_event(&ev) {
                        continue;
                    }
                    let now = Instant::now();
                    if last_state_emit.is_some_and(|prev| now.duration_since(prev) < STATE_EVENT_MIN_INTERVAL) {
                        continue;
                    }
                    last_state_emit = Some(now);
                    state.events.publish_json(
                        "state",
                        &json!({ "type": "state", "event": ev, "ts": now_epoch_ms() }),
                    );
                }
                Ok(Some(HcEvent::Missed)) => {
                    let latest = state.events.latest_seq();
                    state.events.publish_json(
                        "resync",
                        &json!({ "type": "resync", "reason": "hc_missed", "latestSeq": latest, "ts": now_epoch_ms() }),
                    );
                }
                Ok(Some(HcEvent::Heartbeat)) => {}
                Ok(None) | Err(_) => break,
            }
        }
    }
}

async fn run_theme_sync(state: DaemonState, mut shutdown_rx: watch::Receiver<bool>) {
    let paths = OmarchyPaths {
        state_current_dir: state
            .config
            .home_dir
            .join(".local")
            .join("state")
            .join("omarchy")
            .join("current"),
        config_dir: state.config.home_dir.join(".config").join("omarchy"),
        xdg_runtime_dir: std::env::var_os("XDG_RUNTIME_DIR")
            .filter(|v| !v.is_empty())
            .map(std::path::PathBuf::from),
        hyprland_instance_signature: std::env::var("HYPRLAND_INSTANCE_SIGNATURE")
            .ok()
            .filter(|v| !v.trim().is_empty()),
    };
    let Ok(watcher) = OmarchyThemeWatcher::new(paths) else {
        return;
    };
    let core_id = state.core_id.clone();
    let Ok(live) = watcher.start_watching(core_id) else {
        return;
    };
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    std::thread::spawn(move || loop {
        if tx.is_closed() {
            break;
        }
        match live.receiver().recv_timeout(Duration::from_millis(250)) {
            Ok(ev) => {
                if tx.send(ev).is_err() {
                    break;
                }
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
        }
    });
    loop {
        tokio::select! {
            _ = shutdown_rx.changed() => {
                if *shutdown_rx.borrow() {
                    break;
                }
            }
            maybe_ev = rx.recv() => match maybe_ev {
                Some(ev) => {
                    state.set_theme(ev.tokens.clone());
                    if let Ok(val) = serde_json::to_value(&ev) {
                        state.events.publish_json("theme.changed", &val);
                    }
                }
                None => break,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filters_noisy_doc_events_and_keeps_terminal_events() {
        assert!(is_noisy_hc_event(&json!({
            "type": "doc",
            "data": { "name": "doriface-git", "version": 42 }
        })));
        assert!(is_noisy_hc_event(&json!({
            "type": "title",
            "terminal": "node-b/t2vw",
            "data": { "title": "⠇ Working..." }
        })));
        assert!(!is_noisy_hc_event(&json!({
            "type": "terminal",
            "address": "t1yg",
            "status": "working"
        })));
    }
}
