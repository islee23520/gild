use gonow_crypto::{Envelope, FrameKind};
use serde_json::{json, Value};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message as WsMessage;

use crate::e2ee_media::seal_rpc_or_media;
use crate::e2ee_sessions::E2eeHello;
use crate::rpc_data::dispatch_inner_rpc;
use crate::runtime::DaemonState;

pub(crate) async fn handle_relay_handshake(state: &DaemonState, out_tx: &mpsc::Sender<WsMessage>, msg: &Value) {
    let id = msg.get("id").and_then(Value::as_str).unwrap_or("");
    let hello_val = msg.get("message").cloned().unwrap_or_else(|| json!({}));
    let Ok(hello) = serde_json::from_value::<E2eeHello>(hello_val) else {
        send_relay_json(out_tx, &json!({
            "type": "e2ee_handshake_res", "id": id, "status": 400, "ok": false,
            "code": "invalid_frame", "error": "invalid e2ee_hello payload",
        })).await;
        return;
    };
    let reply = match state.e2ee.handle_hello(&hello) {
        Ok(ack) => json!({ "type": "e2ee_handshake_res", "id": id, "status": 200, "ok": true, "message": ack }),
        Err(err) => json!({
            "type": "e2ee_handshake_res", "id": id, "status": 403, "ok": false,
            "code": err.code(), "error": err.to_string(),
        }),
    };
    send_relay_json(out_tx, &reply).await;
}

pub(crate) async fn handle_relay_rpc(state: &DaemonState, out_tx: &mpsc::Sender<WsMessage>, msg: &Value) {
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
    if env.kind != FrameKind::RpcReq {
        send_relay_json(out_tx, &json!({ "type": "rpc_res", "id": id, "status": 403, "code": "invalid_kind" })).await;
        return;
    }
    let Ok(inner) = serde_json::from_slice::<Value>(&pt) else {
        send_relay_json(out_tx, &json!({ "type": "rpc_res", "id": id, "status": 400, "code": "invalid_frame" })).await;
        return;
    };
    let method = inner.get("method").and_then(Value::as_str).unwrap_or("GET");
    let path = inner.get("path").and_then(Value::as_str).unwrap_or("/api/state");
    let body = inner.get("body").and_then(Value::as_str);
    let rpc = dispatch_inner_rpc(state, method, path, body).await;
    match seal_rpc_or_media(state, &sid, &env.stream_id, path, &rpc) {
        Ok(res_env) => send_relay_json(out_tx, &json!({ "type": "rpc_res", "id": id, "status": 200, "e2ee": res_env })).await,
        Err(err) => send_relay_json(out_tx, &json!({ "type": "rpc_res", "id": id, "status": 500, "code": err.code() })).await,
    }
}

pub(crate) async fn send_relay_json(tx: &mpsc::Sender<WsMessage>, value: &Value) {
    if let Ok(txt) = serde_json::to_string(value) {
        if let Err(err) = tx.send(WsMessage::Text(txt.into())).await {
            tracing::debug!(%err, "relay outbound channel closed");
        }
    }
}
