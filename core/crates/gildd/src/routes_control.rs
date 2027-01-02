use std::net::{IpAddr, SocketAddr};

use axum::body::to_bytes;
use axum::extract::{ConnectInfo, Request, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use gild_crypto::SUITE_V2;
use serde_json::{json, Value};

use crate::events::now_epoch_ms;
use crate::runtime::{DaemonState, APP_VERSION};

const MAX_REVOKE_BODY_BYTES: usize = 16 * 1024;
const MAX_SCHEDULER_BODY_BYTES: usize = 4 * 1024;

pub(crate) fn build_health_json(state: &DaemonState) -> Value {
    let dori_detected = state.dori.detect().ok().flatten().is_some();
    json!({
        "ok": true,
        "version": APP_VERSION,
        "coreId": state.core_id,
        "e2eeSupported": true,
        "e2eeVersion": SUITE_V2,
        "e2eeSafetyCode": state.e2ee.safety_code(),
        "e2eePubKey": state.e2ee.public_b64url(),
        "capabilities": ["rpc_v2", "sse_v2", "events_ws_loopback", "pty_credit_v2", "media_chunk_v2", "render_offload_v1"],
        "dorifaceStatus": state.doriface_status().as_str(),
        "doriDetected": dori_detected,
        "hcConnected": state.is_hc_connected(),
        "hostConnected": true,
        "authRequired": false,
        "authorized": true,
        "githubAuthEnabled": false,
        "requireE2ee": state.config.require_e2ee,
    })
}

pub(crate) async fn health(State(state): State<DaemonState>) -> Json<Value> {
    Json(build_health_json(&state))
}

pub(crate) async fn hosts(State(state): State<DaemonState>) -> Json<Value> {
    let list: Vec<Value> = state
        .transport_router()
        .deduplicated_machines()
        .into_iter()
        .map(|m| {
            json!({
                "hostId": state.config.host_id,
                "hostCoreId": m.host_core_id,
                "hostLabel": m.label,
                "transport": m.transport,
                "healthy": m.healthy,
                "latencyMs": m.latency_ms,
                "e2eePubKey": state.e2ee.public_b64url(),
                "e2eeSafetyCode": state.e2ee.safety_code(),
            })
        })
        .collect();
    Json(json!({ "ok": true, "hosts": list }))
}

pub(crate) async fn hosts_trusted(State(state): State<DaemonState>) -> Json<Value> {
    Json(json!({
        "ok": true,
        "hosts": [{ "hostCoreId": state.core_id, "hostLabel": state.config.host_label }],
        "requireHcHost": true,
        "requireDoriHost": true,
    }))
}

pub(crate) async fn hosts_pairing_code() -> Json<Value> {
    Json(json!({ "ok": true, "code": "", "expiresInSec": 0 }))
}

pub(crate) async fn hosts_approve() -> Json<Value> {
    Json(json!({ "ok": true }))
}

pub(crate) async fn auth_info(State(state): State<DaemonState>) -> Json<Value> {
    Json(json!({
        "ok": true,
        "e2eeVersion": SUITE_V2,
        "requireE2ee": state.config.require_e2ee,
    }))
}

pub(crate) async fn auth_revoke_device(State(state): State<DaemonState>, req: Request) -> Response {
    let peer_loopback = req
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .is_some_and(|ci| is_loopback_ip(ci.0.ip()));
    let bearer_ok = has_valid_host_bearer(req.headers(), state.config.relay_token.as_deref());
    if !peer_loopback && !bearer_ok {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "ok": false, "code": "forbidden", "error": "loopback or valid bearer token required" })),
        )
            .into_response();
    }
    let body_bytes = match to_bytes(req.into_body(), MAX_REVOKE_BODY_BYTES).await {
        Ok(b) => b,
        Err(_) => {
            return (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "error": "invalid body" }))).into_response();
        }
    };
    let Ok(body) = serde_json::from_slice::<Value>(&body_bytes) else {
        return (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "error": "invalid json" }))).into_response();
    };
    let dev_id = body.get("deviceId").and_then(Value::as_str).unwrap_or("").trim();
    if dev_id.is_empty() {
        return (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "error": "deviceId required" }))).into_response();
    }
    state.e2ee.revoke_device(dev_id);
    state.events.publish_json(
        "revoked",
        &json!({ "type": "revoked", "deviceId": dev_id, "ts": now_epoch_ms() }),
    );
    Json(json!({ "ok": true, "deviceId": dev_id, "revoked": true })).into_response()
}

pub(crate) async fn access_request() -> Json<Value> {
    Json(json!({ "ok": true, "status": "local_mode" }))
}

pub(crate) async fn admin_audit() -> Json<Value> {
    Json(json!({ "ok": true, "entries": [] }))
}

pub(crate) async fn scheduler_status(State(state): State<DaemonState>, req: Request) -> Response {
    if !is_loopback_or_bearer(&req, state.config.relay_token.as_deref()) {
        return forbidden_control_response();
    }
    Json(state.scheduler.status()).into_response()
}

pub(crate) async fn scheduler_tick(State(state): State<DaemonState>, req: Request) -> Response {
    if !is_loopback_or_bearer(&req, state.config.relay_token.as_deref()) {
        return forbidden_control_response();
    }
    let body_bytes = match to_bytes(req.into_body(), MAX_SCHEDULER_BODY_BYTES).await {
        Ok(b) => b,
        Err(_) => {
            return (
                StatusCode::PAYLOAD_TOO_LARGE,
                Json(json!({ "ok": false, "code": "body_too_large", "error": "request body exceeds 4 KB limit" })),
            )
                .into_response();
        }
    };
    let force = if body_bytes.trim_ascii().is_empty() {
        true
    } else {
        let Ok(body) = serde_json::from_slice::<Value>(&body_bytes) else {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({ "ok": false, "error": "invalid json" })),
            )
                .into_response();
        };
        body.get("force").and_then(Value::as_bool).unwrap_or(true)
    };
    Json(state.scheduler.tick(&state.events, force).await).into_response()
}

fn is_loopback_or_bearer(req: &Request, expected_bearer: Option<&str>) -> bool {
    let peer_loopback = req
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .is_some_and(|ci| is_loopback_ip(ci.0.ip()));
    peer_loopback || has_valid_host_bearer(req.headers(), expected_bearer)
}

fn forbidden_control_response() -> Response {
    (
        StatusCode::FORBIDDEN,
        Json(json!({ "ok": false, "code": "forbidden", "error": "loopback or valid bearer token required" })),
    )
        .into_response()
}

fn is_loopback_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_loopback(),
        IpAddr::V6(v6) => {
            v6.is_loopback()
                || matches!(v6.octets(), [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, 127, _, _, _])
        }
    }
}

fn has_valid_host_bearer(headers: &HeaderMap, expected: Option<&str>) -> bool {
    let Some(exp) = expected.map(str::trim).filter(|s| !s.is_empty()) else {
        return false;
    };
    let Some(raw) = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()) else {
        return false;
    };
    let Some(tok) = raw.strip_prefix("Bearer ").or_else(|| raw.strip_prefix("bearer ")) else {
        return false;
    };
    let got = tok.trim().as_bytes();
    let exp_bytes = exp.as_bytes();
    got.len() == exp_bytes.len()
        && got.iter().zip(exp_bytes.iter()).fold(0u8, |acc, (&a, &b)| acc | (a ^ b)) == 0
}
