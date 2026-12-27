//! Terminal control RPC handlers, device presence/control stubs, and query/JSON helpers.

use std::collections::BTreeMap;

use gonow_hc::TerminalRunRequest;
use serde_json::{json, Value};

use crate::events::now_epoch_ms;
use crate::rpc_data::RpcResponse;
use crate::runtime::DaemonState;

pub(crate) async fn handle_send(state: &DaemonState, body: Option<&str>) -> RpcResponse {
    let b = parse_json_body(body);
    let addr = b.get("address").and_then(Value::as_str).unwrap_or("").trim();
    let Some(text) = b.get("text").and_then(Value::as_str) else {
        return RpcResponse::json(400, &json!({ "error": "address and text required" }));
    };
    if addr.is_empty() {
        return RpcResponse::json(400, &json!({ "error": "address and text required" }));
    }
    let Some(hc) = state.hc() else {
        return RpcResponse::json(503, &DaemonState::hc_required_payload());
    };
    match hc.terminal_send(addr, text).await {
        Ok(out) => RpcResponse::json(200, &json!({ "ok": true, "result": out })),
        Err(err) => RpcResponse::json(502, &json!({ "ok": false, "error": err.to_string() })),
    }
}

pub(crate) async fn handle_keys(state: &DaemonState, body: Option<&str>) -> RpcResponse {
    let b = parse_json_body(body);
    let addr = b.get("address").and_then(Value::as_str).unwrap_or("").trim();
    let keys: Vec<&str> = b
        .get("keys")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    if addr.is_empty() || keys.is_empty() {
        return RpcResponse::json(400, &json!({ "error": "address and keys required" }));
    }
    let Some(hc) = state.hc() else {
        return RpcResponse::json(503, &DaemonState::hc_required_payload());
    };
    match hc.terminal_keys(addr, &keys).await {
        Ok(out) => RpcResponse::json(200, &json!({ "ok": true, "result": out })),
        Err(err) => RpcResponse::json(502, &json!({ "ok": false, "error": err.to_string() })),
    }
}

pub(crate) async fn handle_launch(state: &DaemonState, body: Option<&str>) -> RpcResponse {
    let b = parse_json_body(body);
    let Some(hc) = state.hc() else {
        return RpcResponse::json(503, &DaemonState::hc_required_payload());
    };
    let argv: Vec<String> = b
        .get("argv")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect())
        .unwrap_or_default();
    let req = TerminalRunRequest {
        argv,
        cwd: b.get("cwd").and_then(Value::as_str).map(str::to_owned),
        on: b.get("machine").and_then(Value::as_str).map(str::to_owned),
        name: b.get("name").and_then(Value::as_str).map(str::to_owned),
        die_with_parent: None,
        wait: None,
    };
    match hc.terminal_run(req).await {
        Ok(out) => RpcResponse::json(200, &json!({ "ok": true, "result": out })),
        Err(err) => RpcResponse::json(502, &json!({ "ok": false, "error": err.to_string() })),
    }
}

pub(crate) fn handle_device_presence_post(state: &DaemonState, body: Option<&str>) -> RpcResponse {
    let b = parse_json_body(body);
    let dev_id = b.get("deviceId").and_then(Value::as_str).unwrap_or("").trim();
    if dev_id.is_empty() {
        return RpcResponse::json(400, &json!({ "error": "deviceId required" }));
    }
    let mut rec = b.clone();
    if let Some(obj) = rec.as_object_mut() {
        obj.insert("updatedAt".to_owned(), json!(now_epoch_ms()));
    }
    if let Ok(mut guard) = state.device_presence.lock() {
        guard.insert(dev_id.to_owned(), rec.clone());
    }
    RpcResponse::json(200, &json!({ "ok": true, "presence": rec, "commands": [] }))
}

pub(crate) fn handle_device_presence_get(state: &DaemonState) -> RpcResponse {
    let devices: Vec<Value> = state
        .device_presence
        .lock()
        .map(|g: std::sync::MutexGuard<'_, BTreeMap<String, Value>>| g.values().cloned().collect())
        .unwrap_or_default();
    RpcResponse::json(200, &json!({ "ok": true, "devices": devices, "commands": [] }))
}

pub(crate) fn handle_device_control(state: &DaemonState, body: Option<&str>) -> RpcResponse {
    let mut cmd = parse_json_body(body);
    let cmd_id = format!("cmd_{}", now_epoch_ms());
    if let Some(obj) = cmd.as_object_mut() {
        obj.insert("cmdId".to_owned(), json!(cmd_id));
    }
    if let Ok(mut guard) = state.device_commands.lock() {
        guard.push(cmd.clone());
    }
    RpcResponse::json(200, &json!({ "ok": true, "command": cmd, "ack": Value::Null }))
}

pub(crate) fn handle_device_control_ack(state: &DaemonState, body: Option<&str>) -> RpcResponse {
    let b = parse_json_body(body);
    let cmd_id = b.get("cmdId").and_then(Value::as_str).unwrap_or("").trim();
    if cmd_id.is_empty() {
        return RpcResponse::json(400, &json!({ "error": "cmdId required" }));
    }
    if let Ok(mut guard) = state.device_acks.lock() {
        guard.insert(cmd_id.to_owned(), b.clone());
    }
    RpcResponse::json(200, &json!({ "ok": true, "ack": b }))
}

pub(crate) fn split_path_query(raw: &str) -> (&str, &str) {
    match raw.split_once('?') {
        Some((p, q)) => (p, q),
        None => (raw, ""),
    }
}

pub(crate) fn query_param(query: &str, key: &str) -> Option<String> {
    for pair in query.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        if k == key {
            return Some(percent_decode(v));
        }
    }
    None
}

pub(crate) fn parse_json_body(body: Option<&str>) -> Value {
    body.and_then(|s| serde_json::from_str::<Value>(s).ok())
        .unwrap_or_else(|| json!({}))
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((h << 4) | l);
                i += 3;
                continue;
            }
        }
        out.push(if bytes[i] == b'+' { b' ' } else { bytes[i] });
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}
