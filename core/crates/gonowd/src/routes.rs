//! Local `axum` router exposing drop-in `routes.mjs` HTTP/SSE/WS endpoints and E2EE gate.

use axum::body::{to_bytes, Body};
use axum::extract::{Request, State};
use axum::http::{header, HeaderValue, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use gonow_crypto::{Envelope, FrameKind, SUITE_V2};
use serde_json::{json, Value};

use crate::e2ee_sessions::E2eeHello;
use crate::events::now_epoch_ms;
use crate::policy::{evaluate_e2ee_gate, is_api_path, is_control_plane_path, E2eePolicyDecision};
use crate::rpc_data::{dispatch_inner_rpc, RpcResponse};
use crate::runtime::{DaemonState, APP_VERSION};
use crate::streams::{events_ws, pty_ws, sse_events};

const MAX_RPC_BODY_BYTES: usize = 16 * 1024 * 1024;

pub fn build_router(state: DaemonState) -> Router {
    Router::new()
        .route("/api/health", get(health))
        .route("/api/hosts", get(hosts))
        .route("/api/hosts/trusted", get(hosts_trusted))
        .route("/api/hosts/pairing-code", post(hosts_pairing_code))
        .route("/api/hosts/approve", post(hosts_approve))
        .route("/api/auth/info", get(auth_info))
        .route("/api/auth/devices/revoke", post(auth_revoke_device))
        .route("/api/access/request", post(access_request))
        .route("/api/admin/audit", get(admin_audit))
        .route("/api/e2ee/handshake", post(e2ee_handshake))
        .route("/api/e2ee/rpc", post(e2ee_rpc))
        .route("/api/e2ee/media", post(e2ee_media))
        .route("/api/e2ee/events", get(sse_events))
        .route("/api/events", get(sse_events))
        .route("/api/events/ws", get(events_ws))
        .route("/api/pty/ws", get(pty_ws))
        .fallback(fallback_data_route)
        .layer(middleware::from_fn_with_state(state.clone(), require_e2ee_middleware))
        .with_state(state)
}

async fn require_e2ee_middleware(
    State(state): State<DaemonState>,
    req: Request,
    next: Next,
) -> Response {
    let path = req.uri().path().to_owned();
    if !state.config.require_e2ee || !is_api_path(&path) || is_control_plane_path(&path) {
        return next.run(req).await;
    }
    if matches!(path.as_str(), "/api/events" | "/api/events/ws" | "/api/pty/ws") {
        return next.run(req).await;
    }
    let header_ver = req
        .headers()
        .get("x-gonow-e2ee")
        .and_then(|v| v.to_str().ok());
    let gate_ver = match header_ver.map(str::trim) {
        Some("v1" | "gonow-e2ee-v1") => Some("gonow-e2ee-v1"),
        _ => None,
    };
    match evaluate_e2ee_gate(true, &path, gate_ver) {
        E2eePolicyDecision::Allow => next.run(req).await,
        E2eePolicyDecision::RejectE2eeRequired { status, code } => (
            StatusCode::from_u16(status).unwrap_or(StatusCode::FORBIDDEN),
            Json(json!({ "ok": false, "code": code, "error": "E2EE v2 envelope required" })),
        )
            .into_response(),
        E2eePolicyDecision::RejectUpgradeRequired { status, code } => (
            StatusCode::from_u16(status).unwrap_or(StatusCode::UPGRADE_REQUIRED),
            Json(json!({ "ok": false, "code": code, "error": "gonow-e2ee-v2 required" })),
        )
            .into_response(),
    }
}

async fn health(State(state): State<DaemonState>) -> Json<Value> {
    let dori_detected = state.dori.detect().ok().flatten().is_some();
    Json(json!({
        "ok": true,
        "version": APP_VERSION,
        "coreId": state.core_id,
        "e2eeSupported": true,
        "e2eeVersion": SUITE_V2,
        "e2eeSafetyCode": state.e2ee.safety_code(),
        "e2eePubKey": state.e2ee.public_b64url(),
        "capabilities": ["rpc_v2", "sse_v2", "events_ws_loopback", "pty_credit_v2", "media_chunk_v2"],
        "dorifaceStatus": state.doriface_status().as_str(),
        "doriDetected": dori_detected,
        "hcConnected": state.is_hc_connected(),
        "requireE2ee": state.config.require_e2ee,
    }))
}

async fn hosts(State(state): State<DaemonState>) -> Json<Value> {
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

async fn hosts_trusted(State(state): State<DaemonState>) -> Json<Value> {
    Json(json!({
        "ok": true,
        "hosts": [{ "hostCoreId": state.core_id, "hostLabel": state.config.host_label }],
        "requireHcHost": true,
        "requireDoriHost": true,
    }))
}

async fn hosts_pairing_code() -> Json<Value> {
    Json(json!({ "ok": true, "code": "", "expiresInSec": 0 }))
}

async fn hosts_approve() -> Json<Value> {
    Json(json!({ "ok": true }))
}

async fn auth_info(State(state): State<DaemonState>) -> Json<Value> {
    Json(json!({
        "ok": true,
        "e2eeVersion": SUITE_V2,
        "requireE2ee": state.config.require_e2ee,
    }))
}

async fn auth_revoke_device(
    State(state): State<DaemonState>,
    Json(body): Json<Value>,
) -> Response {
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

async fn access_request() -> Json<Value> {
    Json(json!({ "ok": true, "status": "local_mode" }))
}

async fn admin_audit() -> Json<Value> {
    Json(json!({ "ok": true, "entries": [] }))
}

async fn e2ee_handshake(
    State(state): State<DaemonState>,
    Json(hello): Json<E2eeHello>,
) -> Response {
    match state.e2ee.handle_hello(&hello) {
        Ok(ack) => Json(ack).into_response(),
        Err(err) => (
            StatusCode::FORBIDDEN,
            Json(json!({ "ok": false, "code": err.code(), "error": err.to_string() })),
        )
            .into_response(),
    }
}

async fn e2ee_rpc(
    State(state): State<DaemonState>,
    Json(body): Json<Value>,
) -> Response {
    let Some(env_val) = body.get("e2ee") else {
        return (StatusCode::FORBIDDEN, Json(json!({ "ok": false, "code": "e2ee_required", "error": "E2EE v2 envelope required" }))).into_response();
    };
    if env_val.get("e2ee").and_then(Value::as_str) == Some("v1") {
        return (StatusCode::UPGRADE_REQUIRED, Json(json!({ "ok": false, "code": "upgrade_required", "error": "gonow-e2ee-v2 required" }))).into_response();
    }
    let Ok(envelope) = serde_json::from_value::<Envelope>(env_val.clone()) else {
        return (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "code": "invalid_frame", "error": "malformed e2ee envelope" }))).into_response();
    };
    let (sid, _device_id, plaintext) = match state.e2ee.open_c2h(&envelope) {
        Ok(res) => res,
        Err(err) => {
            return (StatusCode::FORBIDDEN, Json(json!({ "ok": false, "code": err.code(), "error": err.to_string() }))).into_response();
        }
    };
    let Ok(inner) = serde_json::from_slice::<Value>(&plaintext) else {
        return (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "code": "invalid_frame", "error": "inner RPC payload must be JSON" }))).into_response();
    };
    let method = inner.get("method").and_then(Value::as_str).unwrap_or("GET");
    let path = inner.get("path").and_then(Value::as_str).unwrap_or("/api/state");
    let inner_body = inner.get("body").and_then(Value::as_str);
    let rpc_res = dispatch_inner_rpc(&state, method, path, inner_body).await;
    let payload = serde_json::to_vec(&rpc_res.to_e2ee_payload()).unwrap_or_else(|_| b"{}".to_vec());
    match state.e2ee.seal_h2c(&sid, FrameKind::RpcRes, &envelope.stream_id, &payload) {
        Ok(res_env) => Json(json!({ "ok": true, "e2ee": res_env })).into_response(),
        Err(err) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "ok": false, "code": err.code(), "error": err.to_string() }))).into_response(),
    }
}

async fn e2ee_media(
    State(state): State<DaemonState>,
    Json(body): Json<Value>,
) -> Response {
    let Some(env_val) = body.get("e2ee") else {
        return (StatusCode::FORBIDDEN, Json(json!({ "ok": false, "code": "e2ee_required" }))).into_response();
    };
    let Ok(envelope) = serde_json::from_value::<Envelope>(env_val.clone()) else {
        return (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "code": "invalid_frame" }))).into_response();
    };
    match state.e2ee.push_media_chunk_c2h(&envelope) {
        Ok(Some((_dev, full))) => {
            let reply = json!({ "ok": true, "complete": true, "bytes": full.len() });
            let bytes = serde_json::to_vec(&reply).unwrap_or_else(|_| b"{}".to_vec());
            match state.e2ee.seal_h2c(&envelope.sid, FrameKind::RpcRes, &envelope.stream_id, &bytes) {
                Ok(res_env) => Json(json!({ "ok": true, "e2ee": res_env })).into_response(),
                Err(err) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "ok": false, "code": err.code() }))).into_response(),
            }
        }
        Ok(None) => Json(json!({ "ok": true, "complete": false })).into_response(),
        Err(err) => (StatusCode::FORBIDDEN, Json(json!({ "ok": false, "code": err.code(), "error": err.to_string() }))).into_response(),
    }
}

async fn fallback_data_route(State(state): State<DaemonState>, req: Request) -> Response {
    let method = req.method().as_str().to_owned();
    let path_and_query = req
        .uri()
        .path_and_query()
        .map(|pq| pq.as_str().to_owned())
        .unwrap_or_else(|| req.uri().path().to_owned());
    let body_bytes = to_bytes(req.into_body(), MAX_RPC_BODY_BYTES).await.unwrap_or_default();
    let body_str = (!body_bytes.is_empty()).then(|| String::from_utf8_lossy(&body_bytes).into_owned());
    let rpc = dispatch_inner_rpc(&state, &method, &path_and_query, body_str.as_deref()).await;
    into_axum_response(rpc)
}

fn into_axum_response(rpc: RpcResponse) -> Response {
    let status = StatusCode::from_u16(rpc.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    let mut resp = Response::new(Body::from(rpc.body));
    *resp.status_mut() = status;
    if let Ok(val) = HeaderValue::from_str(&rpc.content_type) {
        resp.headers_mut().insert(header::CONTENT_TYPE, val);
    }
    resp
}
