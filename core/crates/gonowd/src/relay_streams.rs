//! Relay tunnel SSE and PTY sub-stream handlers carrying opaque `gonow-e2ee-v2` envelopes.

use std::collections::HashMap;

use gonow_crypto::{Envelope, FrameKind};
use gonow_hc::{AttachFrame, AttachOptions, DEFAULT_ATTACH_CREDIT_BYTES};
use serde_json::{json, Value};
use tokio::sync::{broadcast::error::RecvError, mpsc, watch};
use tokio_tungstenite::tungstenite::Message as WsMessage;

use crate::events::{EventHub, ResumeBatch};
use crate::rpc_data::dispatch_inner_rpc;
use crate::runtime::DaemonState;

pub(crate) struct ActivePty {
    pub(crate) device_id: String,
    pub(crate) e2ee_sid: String,
    pub(crate) tx: mpsc::Sender<Value>,
}

pub(crate) struct ActiveSse {
    pub(crate) device_id: String,
    pub(crate) stop_tx: watch::Sender<bool>,
}

#[derive(Default)]
pub(crate) struct TunnelStreams {
    pub(crate) ptys: HashMap<String, ActivePty>,
    pub(crate) sses: HashMap<String, ActiveSse>,
}

impl TunnelStreams {
    pub(crate) fn revoke_device(&mut self, device_id: &str) {
        self.ptys.retain(|_, p| p.device_id != device_id);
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
        for (_, sse) in self.sses.drain() {
            if sse.stop_tx.send(true).is_err() {
                tracing::trace!("sse stop receiver already closed on tunnel reset");
            }
        }
    }
}

pub(crate) fn handle_sse_subscribe(
    state: &DaemonState,
    out_tx: &mpsc::Sender<WsMessage>,
    streams: &mut TunnelStreams,
    msg: &Value,
) {
    let sub_id = msg.get("subId").and_then(Value::as_str).unwrap_or("events").to_owned();
    let Some(e2ee_sid) = msg.get("e2eeSid").and_then(Value::as_str).map(str::to_owned) else { return; };
    let Some(device_id) = state.e2ee.has_active_session(&e2ee_sid) else { return; };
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
                    send_encrypted_sse(&st, &tx, &sub_id, &e2ee_sid, ev.seq, &ev.payload).await;
                }
            }
            ResumeBatch::Resync { reason, latest_seq } => {
                last_seq = latest_seq;
                let payload = serde_json::to_vec(&EventHub::resync_payload(&reason, latest_seq)).unwrap_or_default();
                send_encrypted_sse(&st, &tx, &sub_id, &e2ee_sid, latest_seq, &payload).await;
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
                        send_encrypted_sse(&st, &tx, &sub_id, &e2ee_sid, ev.seq, &ev.payload).await;
                    }
                    Err(RecvError::Lagged(_)) => {
                        let latest = st.events.latest_seq();
                        last_seq = latest;
                        let payload = serde_json::to_vec(&EventHub::resync_payload("buffer_overflow", latest)).unwrap_or_default();
                        send_encrypted_sse(&st, &tx, &sub_id, &e2ee_sid, latest, &payload).await;
                    }
                    Err(RecvError::Closed) => break,
                }
            }
        }
    });
}

pub(crate) fn handle_pty_open(
    state: &DaemonState,
    out_tx: &mpsc::Sender<WsMessage>,
    streams: &mut TunnelStreams,
    msg: &Value,
) {
    let Some(stream_id) = msg.get("sid").and_then(Value::as_str).map(str::to_owned) else { return; };
    let Some(e2ee_sid) = msg.get("e2eeSid").and_then(Value::as_str).map(str::to_owned) else { return; };
    let Some(address) = msg.get("address").and_then(Value::as_str).map(str::to_owned) else { return; };
    let Some(device_id) = state.e2ee.has_active_session(&e2ee_sid) else { return; };
    let cols = msg.get("cols").and_then(Value::as_u64).and_then(|v| u16::try_from(v).ok()).unwrap_or(100);
    let rows = msg.get("rows").and_then(Value::as_u64).and_then(|v| u16::try_from(v).ok()).unwrap_or(32);
    let observe = msg.get("observe").and_then(Value::as_bool).unwrap_or(true);
    let (in_tx, mut in_rx) = mpsc::channel::<Value>(64);
    streams.ptys.insert(stream_id.clone(), ActivePty { device_id, e2ee_sid: e2ee_sid.clone(), tx: in_tx });

    let st = state.clone();
    let tx = out_tx.clone();
    tokio::spawn(async move {
        let Some(hc) = st.hc() else {
            let raw = serde_json::to_vec(&DaemonState::hc_required_payload()).unwrap_or_default();
            send_encrypted_pty(&st, &tx, &stream_id, &e2ee_sid, FrameKind::PtyCtrl, &raw).await;
            return;
        };
        let mut opts = AttachOptions::observe_default(&address, cols, rows);
        opts.observe = observe;
        opts.initial_credit = DEFAULT_ATTACH_CREDIT_BYTES;
        let Ok(mut attach) = hc.terminal_attach(opts).await else { return; };
        loop {
            tokio::select! {
                frame = attach.next_frame() => match frame {
                    Ok(Some(AttachFrame::Data(bytes))) => {
                        send_encrypted_pty(&st, &tx, &stream_id, &e2ee_sid, FrameKind::PtyData, &bytes).await;
                    }
                    Ok(Some(AttachFrame::Resize { cols, rows })) => {
                        let raw = serde_json::to_vec(&json!({ "type": "resize", "cols": cols, "rows": rows })).unwrap_or_default();
                        send_encrypted_pty(&st, &tx, &stream_id, &e2ee_sid, FrameKind::PtyCtrl, &raw).await;
                    }
                    Ok(Some(AttachFrame::Close)) | Ok(None) | Err(_) => break,
                    Ok(Some(AttachFrame::Focus(_) | AttachFrame::Credit(_))) => {}
                },
                maybe_env = in_rx.recv() => match maybe_env {
                    Some(val) => {
                        if !dispatch_pty_ctrl(&st, &mut attach, &e2ee_sid, val).await {
                            break;
                        }
                    }
                    None => break,
                }
            }
        }
        if let Err(err) = attach.close().await {
            tracing::debug!(%err, "relay terminal.attach close ignored");
        }
    });
}

async fn dispatch_pty_ctrl(
    st: &DaemonState,
    attach: &mut gonow_hc::AttachSession,
    e2ee_sid: &str,
    val: Value,
) -> bool {
    let Ok(env) = serde_json::from_value::<Envelope>(val) else { return false; };
    if env.sid != e2ee_sid {
        return false;
    }
    let Ok((_, _, pt)) = st.e2ee.open_c2h(&env) else { return false; };
    let Ok(ctrl) = serde_json::from_slice::<Value>(&pt) else { return true; };
    match ctrl.get("type").and_then(Value::as_str) {
        Some("input") => attach.send_data(ctrl.get("data").and_then(Value::as_str).unwrap_or("").as_bytes()).await.is_ok(),
        Some("resize") => {
            let c = ctrl.get("cols").and_then(Value::as_u64).and_then(|v| u16::try_from(v).ok()).unwrap_or(100);
            let r = ctrl.get("rows").and_then(Value::as_u64).and_then(|v| u16::try_from(v).ok()).unwrap_or(32);
            attach.request_resize(c, r).await.is_ok()
        }
        Some("credit") => {
            let b = ctrl.get("bytes").and_then(Value::as_u64).and_then(|v| u32::try_from(v).ok()).unwrap_or(0);
            attach.send_credit(b).await.is_ok()
        }
        Some("close") => false,
        _ => true,
    }
}

async fn send_encrypted_sse(st: &DaemonState, tx: &mpsc::Sender<WsMessage>, sub_id: &str, e2ee_sid: &str, seq: u64, payload: &[u8]) {
    if let Ok(env) = st.e2ee.seal_h2c(e2ee_sid, FrameKind::SseEvent, sub_id, payload) {
        send_relay_json(tx, &json!({ "type": "sse_event", "subId": sub_id, "id": st.events.format_event_id(seq), "e2ee": env })).await;
    }
}

async fn send_encrypted_pty(st: &DaemonState, tx: &mpsc::Sender<WsMessage>, stream_id: &str, e2ee_sid: &str, kind: FrameKind, payload: &[u8]) {
    if let Ok(env) = st.e2ee.seal_h2c(e2ee_sid, kind, stream_id, payload) {
        send_relay_json(tx, &json!({ "type": "pty_frame", "sid": stream_id, "e2ee": env })).await;
    }
}

pub(crate) async fn handle_relay_rpc(
    state: &DaemonState,
    out_tx: &mpsc::Sender<WsMessage>,
    msg: &Value,
) {
    let id = msg.get("id").and_then(Value::as_str).unwrap_or("");
    let Some(env_val) = msg.get("e2ee") else {
        let body = json!({ "ok": false, "code": "e2ee_required", "error": "E2EE v2 envelope required" }).to_string();
        send_relay_json(out_tx, &json!({ "type": "rpc_res", "id": id, "status": 403, "body": body })).await;
        return;
    };
    let Ok(env) = serde_json::from_value::<Envelope>(env_val.clone()) else {
        send_relay_json(out_tx, &json!({ "type": "rpc_res", "id": id, "status": 400, "code": "invalid_frame" })).await;
        return;
    };
    let (sid, _dev, pt) = match state.e2ee.open_c2h(&env) {
        Ok(res) => res,
        Err(err) => {
            send_relay_json(out_tx, &json!({ "type": "rpc_res", "id": id, "status": 403, "code": err.code() })).await;
            return;
        }
    };
    let Ok(inner) = serde_json::from_slice::<Value>(&pt) else {
        send_relay_json(out_tx, &json!({ "type": "rpc_res", "id": id, "status": 400, "code": "invalid_frame" })).await;
        return;
    };
    let method = inner.get("method").and_then(Value::as_str).unwrap_or("GET");
    let path = inner.get("path").and_then(Value::as_str).unwrap_or("/api/state");
    let body = inner.get("body").and_then(Value::as_str);
    let rpc = dispatch_inner_rpc(state, method, path, body).await;
    if rpc.content_type.starts_with("image/") && rpc.status == 200 {
        if let Ok(chunks) = state.e2ee.seal_media_h2c(&sid, &env.stream_id, &rpc.body) {
            for chunk in chunks {
                send_relay_json(out_tx, &json!({ "type": "media_chunk", "id": id, "e2ee": chunk })).await;
            }
            return;
        }
    }
    let payload = serde_json::to_vec(&rpc.to_e2ee_payload()).unwrap_or_else(|_| b"{}".to_vec());
    if let Ok(res_env) = state.e2ee.seal_h2c(&sid, FrameKind::RpcRes, &env.stream_id, &payload) {
        send_relay_json(out_tx, &json!({ "type": "rpc_res", "id": id, "status": 200, "e2ee": res_env })).await;
    }
}

pub(crate) async fn send_relay_json(tx: &mpsc::Sender<WsMessage>, value: &Value) {
    if let Ok(txt) = serde_json::to_string(value) {
        if let Err(err) = tx.send(WsMessage::Text(txt.into())).await {
            tracing::debug!(%err, "relay outbound channel closed");
        }
    }
}
