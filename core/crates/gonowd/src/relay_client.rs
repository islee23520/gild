//! Outbound WSS relay tunnel client (`/api/host/ws`) using `tokio-tungstenite` and `rustls`.

use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use gonow_crypto::{SessionCipher, SUITE_V2};
use serde_json::{json, Value};
use tokio::sync::{mpsc, watch};
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::Message as WsMessage;

use crate::doctor::probe_hc_version;
use crate::e2ee_sessions::E2eeHello;
use crate::events::now_epoch_ms;
use crate::relay_streams::{
    handle_pty_open, handle_relay_rpc, handle_sse_subscribe, send_relay_json, TunnelStreams,
};
use crate::runtime::DaemonState;
use crate::DaemonError;

const MAX_RECONNECT_MS: u64 = 5_000;
const INITIAL_RECONNECT_MS: u64 = 100;

pub fn build_host_ws_url(
    relay_url: &str,
    host_id: &str,
    host_core_id: &str,
    host_label: &str,
) -> Result<String, DaemonError> {
    let trimmed = relay_url.trim().trim_end_matches('/');
    let ws_base = if let Some(rest) = trimmed.strip_prefix("https://") {
        format!("wss://{rest}")
    } else if let Some(rest) = trimmed.strip_prefix("http://") {
        format!("ws://{rest}")
    } else if trimmed.starts_with("wss://") || trimmed.starts_with("ws://") {
        trimmed.to_owned()
    } else {
        return Err(DaemonError::Transport(format!("unsupported relay scheme: {trimmed}")));
    };
    let platform = std::env::consts::OS;
    Ok(format!(
        "{ws_base}/api/host/ws?hostId={}&hostCoreId={}&label={}&platform={}",
        encode_query(host_id),
        encode_query(host_core_id),
        encode_query(host_label),
        encode_query(platform),
    ))
}

pub async fn run_relay_tunnel(
    state: DaemonState,
    relay_url: String,
    token: Option<String>,
    mut shutdown_rx: watch::Receiver<bool>,
) {
    let mut backoff_ms = INITIAL_RECONNECT_MS;
    loop {
        if *shutdown_rx.borrow() {
            state.set_relay_healthy(false);
            break;
        }
        match connect_and_serve(&state, &relay_url, token.as_deref(), &mut shutdown_rx).await {
            Ok(()) => {
                state.set_relay_healthy(false);
                if *shutdown_rx.borrow() {
                    break;
                }
                backoff_ms = INITIAL_RECONNECT_MS;
            }
            Err(err) => {
                state.set_relay_healthy(false);
                tracing::debug!(%err, backoff_ms, "relay tunnel disconnected; backing off");
            }
        }
        tokio::select! {
            _ = shutdown_rx.changed() => {
                if *shutdown_rx.borrow() {
                    break;
                }
            }
            () = tokio::time::sleep(Duration::from_millis(backoff_ms)) => {}
        }
        backoff_ms = backoff_ms.saturating_mul(2).min(MAX_RECONNECT_MS);
    }
}

async fn connect_and_serve(
    state: &DaemonState,
    relay_url: &str,
    token: Option<&str>,
    shutdown_rx: &mut watch::Receiver<bool>,
) -> Result<(), DaemonError> {
    let ws_url = build_host_ws_url(
        relay_url,
        &state.config.host_id,
        &state.core_id,
        &state.config.host_label,
    )?;
    let mut request = ws_url
        .into_client_request()
        .map_err(|err| DaemonError::Transport(err.to_string()))?;
    if let Some(tok) = token.map(str::trim).filter(|t| !t.is_empty()) {
        let header_val = HeaderValue::from_str(&format!("Bearer {tok}"))
            .map_err(|err| DaemonError::Transport(err.to_string()))?;
        request.headers_mut().insert("authorization", header_val);
    }

    let (ws_stream, _) = connect_async(request)
        .await
        .map_err(|err| DaemonError::Transport(err.to_string()))?;
    state.set_relay_healthy(true);

    let (mut sink, mut stream) = ws_stream.split();
    let (out_tx, mut out_rx) = mpsc::channel::<WsMessage>(256);
    let mut streams = TunnelStreams::default();

    loop {
        tokio::select! {
            _ = shutdown_rx.changed() => {
                if *shutdown_rx.borrow() { break; }
            }
            Some(outbound) = out_rx.recv() => {
                if sink.send(outbound).await.is_err() { break; }
            }
            incoming = stream.next() => match incoming {
                Some(Ok(WsMessage::Text(txt))) => {
                    handle_relay_text(state, &out_tx, &mut streams, txt.as_str()).await;
                }
                Some(Ok(WsMessage::Binary(bin))) => {
                    handle_relay_binary(state, &streams, &bin).await;
                }
                Some(Ok(WsMessage::Ping(data))) => {
                    if let Err(err) = out_tx.try_send(WsMessage::Pong(data)) {
                        tracing::trace!(%err, "dropped relay pong on full queue");
                    }
                }
                Some(Ok(WsMessage::Pong(_) | WsMessage::Frame(_))) => {}
                Some(Ok(WsMessage::Close(_))) | Some(Err(_)) | None => break,
            }
        }
    }
    streams.clear();
    if let Err(err) = sink.close().await {
        tracing::debug!(%err, "relay tunnel close handshake ignored");
    }
    Ok(())
}

async fn handle_relay_text(
    state: &DaemonState,
    out_tx: &mpsc::Sender<WsMessage>,
    streams: &mut TunnelStreams,
    raw: &str,
) {
    let Ok(msg) = serde_json::from_str::<Value>(raw) else { return; };
    match msg.get("type").and_then(Value::as_str) {
        Some("welcome") => {
            let hc_version = state.config.hc_bin.as_deref().and_then(probe_hc_version).unwrap_or_default();
            let hello = json!({
                "type": "hello",
                "hostId": state.config.host_id,
                "hostCoreId": state.core_id,
                "hostLabel": state.config.host_label,
                "platform": std::env::consts::OS,
                "hcVerified": state.is_hc_connected(),
                "hcVersion": hc_version,
                "e2eeVersion": SUITE_V2,
                "e2eePubKey": state.e2ee.public_b64url(),
                "e2eeSafetyCode": state.e2ee.safety_code(),
            });
            send_relay_json(out_tx, &hello).await;
        }
        Some("e2ee_hello") => {
            if let Ok(hello) = serde_json::from_value::<E2eeHello>(msg) {
                match state.e2ee.handle_hello(&hello) {
                    Ok(ack) => send_relay_json(out_tx, &serde_json::to_value(ack).unwrap_or(json!({}))).await,
                    Err(err) => {
                        send_relay_json(out_tx, &json!({ "type": "e2ee_error", "code": err.code(), "error": err.to_string() })).await;
                    }
                }
            }
        }
        Some("rpc_req") => handle_relay_rpc(state, out_tx, &msg).await,
        Some("sse_subscribe") => handle_sse_subscribe(state, out_tx, streams, &msg),
        Some("sse_unsubscribe") => {
            if let Some(sub_id) = msg.get("subId").and_then(Value::as_str) {
                if let Some(sse) = streams.sses.remove(sub_id) {
                    if sse.stop_tx.send(true).is_err() {
                        tracing::trace!(sub_id, "sse already stopped");
                    }
                }
            }
        }
        Some("pty_open") => handle_pty_open(state, out_tx, streams, &msg),
        Some("pty_frame") => {
            if let (Some(stream_id), Some(env)) = (msg.get("sid").and_then(Value::as_str), msg.get("e2ee")) {
                if let Some(active) = streams.ptys.get(stream_id) {
                    if let Err(err) = active.tx.try_send(env.clone()) {
                        tracing::debug!(%err, "dropped inbound relay pty frame");
                    }
                }
            }
        }
        Some("pty_close") => {
            if let Some(stream_id) = msg.get("sid").and_then(Value::as_str) {
                streams.ptys.remove(stream_id);
            }
        }
        Some("device_revoked" | "revoked") => {
            if let Some(dev_id) = msg.get("deviceId").and_then(Value::as_str) {
                state.e2ee.revoke_device(dev_id);
                streams.revoke_device(dev_id);
                state.events.publish_json("revoked", &json!({ "type": "revoked", "deviceId": dev_id, "ts": now_epoch_ms() }));
            }
        }
        _ => {}
    }
}

async fn handle_relay_binary(state: &DaemonState, streams: &TunnelStreams, bin: &[u8]) {
    let Ok(env) = SessionCipher::decode_compact_pty_frame(bin) else { return; };
    if let Some(active) = streams.ptys.get(&env.stream_id) {
        if active.e2ee_sid == env.sid && state.e2ee.has_active_session(&env.sid).is_some() {
            if let Ok(val) = serde_json::to_value(env) {
                if let Err(err) = active.tx.try_send(val) {
                    tracing::debug!(%err, "dropped inbound binary relay pty frame");
                }
            }
        }
    }
}

fn encode_query(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for byte in raw.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(char::from(byte));
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}
