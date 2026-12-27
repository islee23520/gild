use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use gonow_crypto::FrameKind;
use serde_json::{json, Value};
use tokio::sync::{broadcast::error::RecvError, mpsc, watch};
use tokio_tungstenite::tungstenite::Message as WsMessage;

use crate::events::{now_epoch_ms, ResumeBatch};
use crate::relay_pty::{release_claimed_stream, ActivePty};
use crate::relay_rpc::send_relay_json;
use crate::runtime::DaemonState;

pub(crate) struct ActiveSse {
    pub(crate) device_id: String,
    pub(crate) stop_tx: watch::Sender<bool>,
}

#[derive(Default)]
pub(crate) struct TunnelStreams {
    pub(crate) ptys: HashMap<String, ActivePty>,
    pub(crate) sses: HashMap<String, ActiveSse>,
    claimed_pty_streams: Arc<Mutex<HashMap<(String, String), String>>>,
}

impl TunnelStreams {
    pub(crate) fn claimed_handle(&self) -> Arc<Mutex<HashMap<(String, String), String>>> {
        Arc::clone(&self.claimed_pty_streams)
    }

    pub(crate) fn remove_pty(&mut self, relay_sid: &str) {
        self.ptys.remove(relay_sid);
        release_claimed_stream(&self.claimed_pty_streams, relay_sid);
    }

    pub(crate) fn revoke_device(&mut self, device_id: &str) {
        let removed_ptys: Vec<String> = self
            .ptys
            .iter()
            .filter(|(_, p)| p.device_id == device_id)
            .map(|(k, _)| k.clone())
            .collect();
        for key in removed_ptys {
            self.remove_pty(&key);
        }
        let revoked_keys: Vec<String> = self
            .sses
            .iter()
            .filter(|(_, s)| s.device_id == device_id)
            .map(|(k, _)| k.clone())
            .collect();
        for key in revoked_keys {
            if let Some(sse) = self.sses.remove(&key) {
                if sse.stop_tx.send(true).is_err() {
                    tracing::trace!(device_id, "sse stop receiver already closed");
                }
            }
        }
    }

    pub(crate) fn clear(&mut self) {
        self.ptys.clear();
        if let Ok(mut guard) = self.claimed_pty_streams.lock() {
            guard.clear();
        }
        for (_, sse) in self.sses.drain() {
            if sse.stop_tx.send(true).is_err() {
                tracing::trace!("sse stop receiver already closed on tunnel reset");
            }
        }
    }
}

pub(crate) fn resolve_e2ee_session(state: &DaemonState, msg: &Value) -> Option<(String, String)> {
    if let Some(sid) = msg.get("e2eeSid").and_then(Value::as_str).filter(|s| !s.is_empty()) {
        return state.e2ee.has_active_session(sid).map(|dev| (sid.to_owned(), dev));
    }
    let dev_id = msg.get("deviceId").and_then(Value::as_str).filter(|s| !s.is_empty())?;
    let sid = state.e2ee.latest_session_for_device(dev_id)?;
    Some((sid, dev_id.to_owned()))
}

pub(crate) fn handle_sse_subscribe(
    state: &DaemonState,
    out_tx: &mpsc::Sender<WsMessage>,
    streams: &mut TunnelStreams,
    msg: &Value,
) {
    let sub_id = msg
        .get("sid")
        .or_else(|| msg.get("subId"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or("events")
        .to_owned();
    let Some((e2ee_sid, device_id)) = resolve_e2ee_session(state, msg) else { return; };
    let last_event_id = msg.get("lastEventId").and_then(Value::as_str).map(str::to_owned);
    let (stop_tx, mut stop_rx) = watch::channel(false);
    streams.sses.insert(sub_id.clone(), ActiveSse { device_id, stop_tx });

    let st = state.clone();
    let tx = out_tx.clone();
    tokio::spawn(async move {
        let (batch, mut rx) = st.events.subscribe(last_event_id.as_deref());
        let mut last_seq = 0u64;
        match batch {
            ResumeBatch::Events(events) => {
                for ev in events {
                    last_seq = last_seq.max(ev.seq);
                    send_encrypted_sse(&st, &tx, &sub_id, &e2ee_sid, ev.seq, &ev.event_type, &ev.payload).await;
                }
            }
            ResumeBatch::Resync { reason, latest_seq } => {
                last_seq = latest_seq;
                send_sse_resync(&st, &tx, &sub_id, &reason, latest_seq).await;
            }
        }
        loop {
            tokio::select! {
                _ = stop_rx.changed() => if *stop_rx.borrow() { break; },
                ev = rx.recv() => match ev {
                    Ok(ev) => {
                        if ev.seq <= last_seq { continue; }
                        last_seq = ev.seq;
                        if st.e2ee.has_active_session(&e2ee_sid).is_none() { break; }
                        send_encrypted_sse(&st, &tx, &sub_id, &e2ee_sid, ev.seq, &ev.event_type, &ev.payload).await;
                    }
                    Err(RecvError::Lagged(_)) => {
                        let latest = st.events.latest_seq();
                        last_seq = latest;
                        send_sse_resync(&st, &tx, &sub_id, "buffer_overflow", latest).await;
                    }
                    Err(RecvError::Closed) => break,
                }
            }
        }
    });
}

async fn send_encrypted_sse(
    st: &DaemonState,
    tx: &mpsc::Sender<WsMessage>,
    sub_id: &str,
    e2ee_sid: &str,
    seq: u64,
    event_type: &str,
    payload: &[u8],
) {
    if let Ok(env) = st.e2ee.seal_h2c(e2ee_sid, FrameKind::SseEvent, sub_id, payload) {
        let safe_event = sanitize_event_name(event_type);
        send_relay_json(tx, &json!({
            "type": "sse_event",
            "sid": sub_id,
            "subId": sub_id,
            "id": st.events.format_event_id(seq),
            "event": safe_event,
            "e2ee": env,
        })).await;
    }
}

async fn send_sse_resync(
    st: &DaemonState,
    tx: &mpsc::Sender<WsMessage>,
    sub_id: &str,
    reason: &str,
    latest_seq: u64,
) {
    send_relay_json(tx, &json!({
        "type": "sse_resync",
        "sid": sub_id,
        "id": st.events.format_event_id(latest_seq),
        "reason": reason,
        "latestSeq": latest_seq,
        "ts": now_epoch_ms(),
    })).await;
}

fn sanitize_event_name(raw: &str) -> String {
    let trimmed = raw.trim();
    if !trimmed.is_empty()
        && trimmed.len() <= 64
        && trimmed.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b':' | b'-'))
    {
        trimmed.to_owned()
    } else {
        "message".to_owned()
    }
}
