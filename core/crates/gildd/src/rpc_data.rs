//! Shared tenant data-plane dispatcher used by local HTTP, `/api/e2ee/rpc`, and WSS relay.

use base64::engine::general_purpose::STANDARD as BASE64_STD;
use base64::Engine as _;
use gild_crypto::SUITE_V2;
use gild_probes::{extract_fallback_turns, parse_screen_footer};
use serde_json::{json, Value};

use crate::artifact_review::detect_agy_artifact_pending_prompt;
use crate::events::now_epoch_ms;
use crate::policy::is_control_plane_path;
use crate::routes::build_health_json;
use crate::rpc_extra::handle_extra_rpc;
use crate::rpc_probes::try_local_agy_chat_body;
use crate::rpc_state::{extract_terminal_items, project_hc_machines, project_state_sessions};
use crate::rpc_terminal::{handle_keys, handle_launch, handle_send, query_param, split_path_query};
use crate::runtime::{DaemonState, LEGACY_STATE_VERSION};

#[derive(Debug, Clone)]
pub struct RpcResponse {
    pub status: u16,
    pub content_type: String,
    pub body: Vec<u8>,
}

impl RpcResponse {
    #[must_use]
    pub fn json(status: u16, value: &Value) -> Self {
        let body = serde_json::to_vec(value).unwrap_or_else(|_| b"{}".to_vec());
        Self {
            status,
            content_type: "application/json; charset=utf-8".to_owned(),
            body,
        }
    }

    #[must_use]
    pub fn bytes(status: u16, content_type: &str, body: Vec<u8>) -> Self {
        Self {
            status,
            content_type: content_type.to_owned(),
            body,
        }
    }

    #[must_use]
    pub fn to_e2ee_payload(&self) -> Value {
        let is_binary = self.content_type.starts_with("image/")
            || self.content_type.contains("octet-stream");
        if is_binary {
            json!({
                "status": self.status,
                "contentType": self.content_type,
                "bodyBase64": BASE64_STD.encode(&self.body),
            })
        } else {
            json!({
                "status": self.status,
                "contentType": self.content_type,
                "body": String::from_utf8_lossy(&self.body),
            })
        }
    }
}

pub async fn dispatch_inner_rpc(
    state: &DaemonState,
    method: &str,
    path_and_query: &str,
    body: Option<&str>,
) -> RpcResponse {
    let (path, query) = split_path_query(path_and_query);
    let upper = method.to_ascii_uppercase();
    if upper == "GET" && path == "/api/health" {
        return RpcResponse::json(200, &build_health_json(state));
    }
    if is_control_plane_path(path) {
        return RpcResponse::json(
            403,
            &json!({ "ok": false, "code": "control_plane_disallowed", "error": "cannot recurse into control-plane route" }),
        );
    }

    match (upper.as_str(), path) {
        ("GET", "/api/state") => handle_state(state).await,
        ("GET", "/api/dori") => handle_dori(state),
        ("GET", "/api/theme") => {
            let tokens = state.current_theme();
            RpcResponse::json(200, &serde_json::to_value(tokens).unwrap_or_else(|_| json!({})))
        }
        ("GET", "/api/chat") => handle_chat(state, query).await,
        ("GET", "/api/machines/status") => handle_machines_status(state).await,
        ("GET", "/api/scheduler/status") => {
            let status = state.scheduler.status();
            RpcResponse::json(200, &serde_json::to_value(status).unwrap_or_else(|_| json!({ "ok": false })))
        }
        ("POST", "/api/send") => handle_send(state, body).await,
        ("POST", "/api/keys") => handle_keys(state, body).await,
        ("POST", "/api/launch") => handle_launch(state, body).await,
        ("POST", "/api/upload") => RpcResponse::json(
            501,
            &json!({ "ok": false, "code": "use_e2ee_media", "error": "use /api/e2ee/media for uploads" }),
        ),
        _ => match handle_extra_rpc(state, upper.as_str(), path, query, body).await {
            Some(resp) => resp,
            None => RpcResponse::json(404, &json!({ "error": "Not found" })),
        },
    }
}

async fn handle_state(state: &DaemonState) -> RpcResponse {
    let (raw_terminals, hc_machines_val) = match state.hc() {
        Some(hc) => {
            let list_val = hc.terminal_list(false).await.unwrap_or(Value::Null);
            let terms = extract_terminal_items(&list_val);
            let has_machines = list_val
                .get("machines")
                .and_then(Value::as_array)
                .is_some_and(|a| !a.is_empty());
            let machines_src = if has_machines {
                list_val
            } else {
                hc.machine_list().await.unwrap_or(Value::Null)
            };
            (terms, Some(machines_src))
        }
        None => (Vec::new(), None),
    };
    let machines: Value = match hc_machines_val {
        Some(src) => Value::Array(project_hc_machines(&src, &state.config.host_label)),
        None => serde_json::to_value(state.transport_router().deduplicated_machines())
            .unwrap_or_else(|_| json!([])),
    };
    let projected = project_state_sessions(&raw_terminals);
    let dori_info = state.dori.detect().ok().flatten();
    let dori_json = dori_info
        .as_ref()
        .map(|info| serde_json::to_value(info).unwrap_or(Value::Null))
        .unwrap_or(Value::Null);

    RpcResponse::json(
        200,
        &json!({
            "version": LEGACY_STATE_VERSION,
            "coreId": state.core_id,
            "e2eeVersion": SUITE_V2,
            "machines": machines,
            "terminals": projected.terminals,
            "agents": projected.agents,
            "rootAgents": projected.root_agents,
            "blocked": projected.blocked,
            "dori": dori_json,
            "doriHcSessions": [],
            "prefs": state.load_prefs(),
            "theme": state.current_theme(),
            "dorifaceStatus": state.doriface_status().as_str(),
            "hostConnected": true,
            "hcConnected": state.is_hc_connected(),
            "hosts": machines,
            "ts": now_epoch_ms(),
        }),
    )
}

fn handle_dori(state: &DaemonState) -> RpcResponse {
    let info = state.dori.detect().ok().flatten();
    let detected = info.is_some();
    let hc_state = if detected { serde_json::to_value(state.dori.load_hc_state()).unwrap_or(Value::Null) } else { Value::Null };
    let room = if detected { serde_json::to_value(state.dori.load_agent_room_state()).unwrap_or(Value::Null) } else { Value::Null };
    RpcResponse::json(200, &json!({ "ok": true, "detected": detected, "dori": info, "hcState": hc_state, "agentRoom": room }))
}

async fn handle_machines_status(state: &DaemonState) -> RpcResponse {
    let machines: Vec<Value> = match state.hc() {
        Some(hc) => project_hc_machines(&hc.machine_list().await.unwrap_or(Value::Null), &state.config.host_label),
        None => state.transport_router().deduplicated_machines().into_iter().filter_map(|m| serde_json::to_value(m).ok()).collect(),
    };
    let connected = machines.iter().filter(|m| m.get("healthy").and_then(Value::as_bool).unwrap_or(false)).count();
    let issues = machines.len().saturating_sub(connected);
    RpcResponse::json(200, &json!({
        "ok": true, "machines": machines, "devices": [], "revoked": [],
        "summary": { "total": machines.len(), "connected": connected, "issues": issues, "activeAgents": 0 }
    }))
}

async fn handle_chat(state: &DaemonState, query: &str) -> RpcResponse {
    let Some(address) = query_param(query, "address").filter(|s| !s.is_empty()) else {
        return RpcResponse::json(400, &json!({ "error": "address required" }));
    };
    if address.starts_with("dori://") {
        let dori = state.dori.detect().ok().flatten();
        let label = dori.as_ref().map(|d| d.label.as_str()).unwrap_or("Direct Bot");
        return RpcResponse::json(
            200,
            &json!({
                "terminal": { "address": address, "name": label, "isDori": true, "isAgent": true, "status": "idle" },
                "dori": dori,
                "turns": [],
                "threads": [],
                "waiting": false,
                "usingNative": true,
                "rawScreen": "",
                "pendingPrompt": Value::Null,
                "ts": now_epoch_ms(),
            }),
        );
    }
    let Some(hc) = state.hc() else {
        return RpcResponse::json(503, &DaemonState::hc_required_payload());
    };
    let terminal_meta = hc
        .terminal_get(&address)
        .await
        .ok()
        .and_then(|raw| project_state_sessions(&[raw]).terminals.into_iter().next())
        .unwrap_or_else(|| json!({ "address": address, "status": "idle" }));
    match hc.terminal_read_with_history(&address, 200).await {
        Ok(read) => {
            let footer = parse_screen_footer(&read.text);
            let fallback_prompt = detect_agy_artifact_pending_prompt(&read.text);
            let max_turns = query_param(query, "limit").unwrap_or_else(|| "32".to_owned());
            if let Some(body) = try_local_agy_chat_body(
                &address, &terminal_meta, &read.text, &footer, fallback_prompt.clone(), &max_turns, now_epoch_ms(),
            )
            .await
            {
                return RpcResponse::json(200, &body);
            }
            RpcResponse::json(
                200,
                &json!({
                    "terminal": terminal_meta,
                    "turns": extract_fallback_turns(&read.text),
                    "footer": footer,
                    "usingNative": false,
                    "rawScreen": read.text,
                    "pendingPrompt": fallback_prompt,
                    "ts": now_epoch_ms(),
                }),
            )
        }
        Err(err) => RpcResponse::json(502, &json!({ "ok": false, "error": err.to_string() })),
    }
}
