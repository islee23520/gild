use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use base64::engine::general_purpose::STANDARD as BASE64_STD;
use base64::Engine as _;
use gonow_crypto::{Envelope, FrameKind, SessionCipher};
use gonow_hc::{AttachFrame, AttachOptions, DEFAULT_ATTACH_CREDIT_BYTES};
use serde_json::{json, Value};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message as WsMessage;

use crate::relay_rpc::send_relay_json;
use crate::relay_streams::{resolve_e2ee_session, TunnelStreams};
use crate::runtime::DaemonState;

pub(crate) enum InboundPtyFrame {
    Json(Value),
    Binary(Vec<u8>),
}

pub(crate) struct ActivePty {
    pub(crate) device_id: String,
    pub(crate) e2ee_sid: String,
    pub(crate) tx: mpsc::Sender<InboundPtyFrame>,
}

pub(crate) fn handle_pty_open(
    state: &DaemonState,
    out_tx: &mpsc::Sender<WsMessage>,
    streams: &mut TunnelStreams,
    msg: &Value,
) {
    let Some(relay_sid) = msg.get("sid").and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_owned) else { return; };
    let Some(address) = msg.get("address").and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_owned) else { return; };
    let Some((e2ee_sid, device_id)) = resolve_e2ee_session(state, msg) else { return; };
    let cols = msg.get("cols").and_then(Value::as_u64).and_then(|v| u16::try_from(v).ok()).unwrap_or(100);
    let rows = msg.get("rows").and_then(Value::as_u64).and_then(|v| u16::try_from(v).ok()).unwrap_or(32);
    let observe = msg.get("observe").and_then(Value::as_bool).unwrap_or(true);
    let prefer_binary = Arc::new(AtomicBool::new(msg.get("format").and_then(Value::as_str) == Some("binary")));
    let mut bound_stream_id = msg.get("streamId").and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_owned);
    let claimed = streams.claimed_handle();
    let (in_tx, mut in_rx) = mpsc::channel::<InboundPtyFrame>(64);
    streams.ptys.insert(relay_sid.clone(), ActivePty { device_id, e2ee_sid: e2ee_sid.clone(), tx: in_tx });

    let st = state.clone();
    let tx = out_tx.clone();
    tokio::spawn(async move {
        let Some(hc) = st.hc() else {
            let raw = serde_json::to_vec(&DaemonState::hc_required_payload()).unwrap_or_default();
            send_encrypted_pty(&st, &tx, &relay_sid, &e2ee_sid, &prefer_binary, FrameKind::PtyCtrl, &raw).await;
            release_claimed_stream(&claimed, &relay_sid);
            return;
        };
        let mut opts = AttachOptions::observe_default(&address, cols, rows);
        opts.observe = observe;
        opts.initial_credit = DEFAULT_ATTACH_CREDIT_BYTES;
        let Ok(mut attach) = hc.terminal_attach(opts).await else {
            release_claimed_stream(&claimed, &relay_sid);
            return;
        };
        loop {
            tokio::select! {
                frame = attach.next_frame() => match frame {
                    Ok(Some(AttachFrame::Data(bytes))) => {
                        send_encrypted_pty(&st, &tx, &relay_sid, &e2ee_sid, &prefer_binary, FrameKind::PtyData, &bytes).await;
                    }
                    Ok(Some(AttachFrame::Resize { cols, rows })) => {
                        let raw = serde_json::to_vec(&json!({ "type": "resize", "cols": cols, "rows": rows })).unwrap_or_default();
                        send_encrypted_pty(&st, &tx, &relay_sid, &e2ee_sid, &prefer_binary, FrameKind::PtyCtrl, &raw).await;
                    }
                    Ok(Some(AttachFrame::Close)) | Ok(None) | Err(_) => break,
                    Ok(Some(AttachFrame::Focus(_) | AttachFrame::Credit(_))) => {}
                },
                maybe_env = in_rx.recv() => match maybe_env {
                    Some(frame) => {
                        if !dispatch_pty_frame(&st, &mut attach, &relay_sid, &e2ee_sid, &mut bound_stream_id, &claimed, &prefer_binary, frame).await {
                            break;
                        }
                    }
                    None => break,
                }
            }
        }
        release_claimed_stream(&claimed, &relay_sid);
        if let Err(err) = attach.close().await {
            tracing::debug!(%err, "relay terminal.attach close ignored");
        }
    });
}

pub(crate) fn forward_pty_text_frame(streams: &TunnelStreams, msg: &Value) {
    let Some(stream_id) = msg.get("sid").and_then(Value::as_str) else { return; };
    let Some(active) = streams.ptys.get(stream_id) else { return; };
    let frame = if let Some(env) = msg.get("e2ee") {
        InboundPtyFrame::Json(env.clone())
    } else if let Some(b64) = msg.get("binB64").and_then(Value::as_str) {
        let Ok(bytes) = BASE64_STD.decode(b64.trim()) else { return; };
        InboundPtyFrame::Binary(bytes)
    } else {
        return;
    };
    if let Err(err) = active.tx.try_send(frame) {
        tracing::debug!(%err, "dropped inbound relay pty frame");
    }
}

pub(crate) fn handle_relay_binary(state: &DaemonState, streams: &TunnelStreams, bin: &[u8]) {
    let Ok(env) = SessionCipher::decode_compact_pty_frame(bin) else { return; };
    if !matches!(env.kind, FrameKind::PtyData | FrameKind::PtyCtrl) { return; }
    if let Some(active) = streams.ptys.get(&env.stream_id) {
        if active.e2ee_sid == env.sid && state.e2ee.has_active_session(&env.sid).is_some() {
            if let Err(err) = active.tx.try_send(InboundPtyFrame::Binary(bin.to_vec())) {
                tracing::debug!(%err, "dropped inbound binary relay pty frame");
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn dispatch_pty_frame(
    st: &DaemonState,
    attach: &mut gonow_hc::AttachSession,
    relay_sid: &str,
    e2ee_sid: &str,
    bound_stream_id: &mut Option<String>,
    claimed: &Arc<Mutex<HashMap<(String, String), String>>>,
    prefer_binary: &Arc<AtomicBool>,
    frame: InboundPtyFrame,
) -> bool {
    let (is_binary, env) = match frame {
        InboundPtyFrame::Json(val) => match serde_json::from_value::<Envelope>(val) {
            Ok(env) => (false, env),
            Err(_) => return false,
        },
        InboundPtyFrame::Binary(bin) => match SessionCipher::decode_compact_pty_frame(&bin) {
            Ok(env) => (true, env),
            Err(_) => return false,
        },
    };
    if env.sid != e2ee_sid || env.stream_id.is_empty() || !matches!(env.kind, FrameKind::PtyData | FrameKind::PtyCtrl) {
        return false;
    }
    let Ok((_, _, pt)) = st.e2ee.open_c2h(&env) else { return false; };
    match bound_stream_id {
        Some(exp) if exp != &env.stream_id => return false,
        Some(_) => {}
        None => {
            if !claim_stream(claimed, e2ee_sid, &env.stream_id, relay_sid) {
                return false;
            }
            *bound_stream_id = Some(env.stream_id.clone());
        }
    }
    prefer_binary.store(is_binary, Ordering::Release);
    if env.kind == FrameKind::PtyData {
        return attach.send_data(&pt).await.is_ok();
    }
    let Ok(ctrl) = serde_json::from_slice::<Value>(&pt) else { return false; };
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
        Some("focus") => attach.send_focus(ctrl.get("focused").and_then(Value::as_bool).unwrap_or(true)).await.is_ok(),
        Some("close") => false,
        _ => true,
    }
}

fn claim_stream(claimed: &Arc<Mutex<HashMap<(String, String), String>>>, e2ee_sid: &str, env_stream_id: &str, relay_sid: &str) -> bool {
    let Ok(mut guard) = claimed.lock() else { return false; };
    let key = (e2ee_sid.to_owned(), env_stream_id.to_owned());
    match guard.get(&key) {
        Some(owner) if owner != relay_sid => false,
        Some(_) => true,
        None => {
            guard.insert(key, relay_sid.to_owned());
            true
        }
    }
}

pub(crate) fn release_claimed_stream(claimed: &Arc<Mutex<HashMap<(String, String), String>>>, relay_sid: &str) {
    if let Ok(mut guard) = claimed.lock() {
        guard.retain(|_, owner| owner != relay_sid);
    }
}

async fn send_encrypted_pty(
    st: &DaemonState,
    tx: &mpsc::Sender<WsMessage>,
    stream_id: &str,
    e2ee_sid: &str,
    prefer_binary: &Arc<AtomicBool>,
    kind: FrameKind,
    payload: &[u8],
) {
    let Ok(env) = st.e2ee.seal_h2c(e2ee_sid, kind, stream_id, payload) else { return; };
    if prefer_binary.load(Ordering::Acquire) {
        if let Ok(bin) = SessionCipher::encode_compact_pty_frame(&env) {
            send_relay_json(tx, &json!({ "type": "pty_e2ee_frame", "sid": stream_id, "binB64": BASE64_STD.encode(bin) })).await;
            return;
        }
    }
    send_relay_json(tx, &json!({ "type": "pty_e2ee_frame", "sid": stream_id, "e2ee": env })).await;
}
