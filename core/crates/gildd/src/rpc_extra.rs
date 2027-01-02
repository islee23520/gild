//! Extended drop-in `routes.mjs` handlers for git, files, prefs, sessions, avatar, and images.

use std::fs;
use std::path::PathBuf;

use gild_probes::{git_diff, git_short_log, git_status};
use serde_json::{json, Value};

use crate::artifact_review::handle_artifact_review;
use crate::events::now_epoch_ms;
use crate::file_guard::{read_guarded_artifact, read_guarded_image};
use crate::remote_view_rpc::{
    handle_remote_view_frame, handle_remote_view_info, handle_remote_view_input,
    handle_remote_view_pause, handle_remote_view_signal,
};
use crate::rpc_data::RpcResponse;
use crate::rpc_probes::probe_local_dags;
use crate::rpc_render::{handle_render_markdown, handle_render_prompt};
use crate::rpc_terminal::{
    handle_device_control, handle_device_control_ack, handle_device_presence_get,
    handle_device_presence_post, parse_json_body, query_param,
};
use crate::runtime::DaemonState;

pub(crate) async fn handle_extra_rpc(
    state: &DaemonState,
    method: &str,
    path: &str,
    query: &str,
    body: Option<&str>,
) -> Option<RpcResponse> {
    match (method, path) {
        ("GET", "/api/git") => Some(handle_git_status(query)),
        ("GET", "/api/git/commit") => Some(handle_git_log(query)),
        ("GET", "/api/diff") => Some(handle_git_diff(query)),
        ("GET", "/api/dags") => Some(handle_dags(query).await),
        ("POST", "/api/dags/invalidate") => {
            let b = parse_json_body(body);
            if b.get("key").and_then(Value::as_str).unwrap_or("").is_empty() {
                Some(RpcResponse::json(400, &json!({ "error": "key required" })))
            } else {
                Some(RpcResponse::json(200, &json!({ "ok": true })))
            }
        }
        ("GET", "/api/files") => Some(handle_files(query)),
        ("GET", "/api/slash") => Some(RpcResponse::json(200, &json!({ "commands": [] }))),
        ("GET", "/api/config") => Some(RpcResponse::json(200, &json!({ "ok": true, "config": {} }))),
        ("POST", "/api/config") => Some(RpcResponse::json(200, &json!({ "ok": true }))),
        ("GET", "/api/artifact") => Some(handle_artifact_read(state, query)),
        ("POST", "/api/artifact/review") => Some(handle_artifact_review(state, body).await),
        ("POST", "/api/sidebar/archive") => Some(handle_prefs_toggle(state, body, "archived")),
        ("POST", "/api/session/pin") => Some(handle_prefs_toggle(state, body, "pins")),
        ("POST", "/api/session/title") => Some(handle_session_title(state, body)),
        ("POST", "/api/session/close") => Some(handle_session_close(state, body).await),
        ("GET", "/api/sessions/history") => Some(RpcResponse::json(200, &json!({ "ok": true, "items": [] }))),
        ("POST", "/api/sessions/resume") => Some(RpcResponse::json(501, &json!({ "ok": false, "error": "resume not supported" }))),
        ("POST", "/api/dori/summon") => Some(handle_dori_summon(state)),
        ("GET", "/api/dori-avatar/meta") => Some(handle_dori_avatar_meta(state)),
        ("GET", "/api/dori-avatar") => Some(handle_dori_avatar_get(state)),
        ("POST", "/api/dori-avatar") | ("DELETE", "/api/dori-avatar") => {
            Some(RpcResponse::json(501, &json!({ "ok": false, "error": "avatar mutation not enabled" })))
        }
        ("GET", "/api/image") => Some(handle_image_get(state, query)),
        ("GET", "/api/prefs") => Some(RpcResponse::json(200, &state.load_prefs())),
        ("POST", "/api/prefs") => Some(handle_prefs_post(state, body)),
        ("POST", "/api/device/presence") => Some(handle_device_presence_post(state, body)),
        ("GET", "/api/device/presence") => Some(handle_device_presence_get(state)),
        ("POST", "/api/device/control") => Some(handle_device_control(state, body)),
        ("POST", "/api/device/control/ack") => Some(handle_device_control_ack(state, body)),
        ("GET", "/api/remote-view/info") => Some(handle_remote_view_info(state)),
        ("GET", "/api/remote-view/frame") => Some(handle_remote_view_frame(state, query)),
        ("POST", "/api/remote-view/input") => Some(handle_remote_view_input(state, body)),
        ("POST", "/api/remote-view/signal") => Some(handle_remote_view_signal(state, body)),
        ("POST", "/api/remote-view/pause") => Some(handle_remote_view_pause(state, body)),
        ("POST", "/api/render/markdown") => Some(handle_render_markdown(body)),
        ("POST", "/api/render/prompt") => Some(handle_render_prompt(body)),
        _ => None,
    }
}

fn handle_git_status(query: &str) -> RpcResponse {
    match git_status(&resolve_repo_dir(query)) {
        Ok(status) => RpcResponse::json(200, &json!({ "ok": true, "status": status })),
        Err(err) => RpcResponse::json(400, &json!({ "ok": false, "error": err.to_string() })),
    }
}

fn handle_git_log(query: &str) -> RpcResponse {
    match git_short_log(&resolve_repo_dir(query), 20) {
        Ok(commits) => RpcResponse::json(200, &json!({ "ok": true, "commits": commits })),
        Err(err) => RpcResponse::json(400, &json!({ "ok": false, "error": err.to_string() })),
    }
}

fn handle_git_diff(query: &str) -> RpcResponse {
    match git_diff(&resolve_repo_dir(query)) {
        Ok(diff) => RpcResponse::json(200, &json!({ "ok": true, "diff": diff })),
        Err(err) => RpcResponse::json(400, &json!({ "ok": false, "error": err.to_string() })),
    }
}

fn resolve_repo_dir(query: &str) -> PathBuf {
    query_param(query, "cwd")
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
}

async fn handle_dags(query: &str) -> RpcResponse {
    let cwd = query_param(query, "cwd").unwrap_or_default();
    let conv_id = query_param(query, "convId").unwrap_or_default();
    if let Some(val) = probe_local_dags(&cwd, &conv_id).await {
        let runs = val.get("runs").cloned().unwrap_or_else(|| json!([]));
        return RpcResponse::json(
            200,
            &json!({
                "ok": true,
                "root": val.get("root").cloned().unwrap_or_else(|| json!(cwd)),
                "runs": runs,
                "dags": runs,
                "library": val.get("library").cloned().unwrap_or_else(|| json!([])),
                "activeCount": val.get("activeCount").cloned().unwrap_or_else(|| json!(0)),
                "maxSeq": val.get("maxSeq").cloned().unwrap_or_else(|| json!(0)),
            }),
        );
    }
    RpcResponse::json(200, &json!({ "ok": true, "runs": [], "dags": [], "library": [], "activeCount": 0, "maxSeq": 0 }))
}

fn handle_files(query: &str) -> RpcResponse {
    let dir = resolve_repo_dir(query);
    let q = query_param(query, "q").unwrap_or_default().to_ascii_lowercase();
    let mut files = Vec::new();
    if let Ok(entries) = fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') {
                continue;
            }
            if q.is_empty() || name.to_ascii_lowercase().contains(&q) {
                files.push(name);
            }
            if files.len() >= 60 {
                break;
            }
        }
    }
    files.sort();
    RpcResponse::json(200, &json!({ "files": files }))
}

fn handle_artifact_read(state: &DaemonState, query: &str) -> RpcResponse {
    let Some(raw) = query_param(query, "path").filter(|s| !s.is_empty()) else {
        return RpcResponse::json(400, &json!({ "ok": false, "error": "path required" }));
    };
    read_guarded_artifact(state, &raw)
}

fn handle_image_get(state: &DaemonState, query: &str) -> RpcResponse {
    let Some(raw) = query_param(query, "path").filter(|s| !s.is_empty()) else {
        return RpcResponse::json(400, &json!({ "ok": false, "error": "path required" }));
    };
    read_guarded_image(state, &raw)
}

fn handle_dori_summon(state: &DaemonState) -> RpcResponse {
    match state.dori.detect() {
        Ok(Some(info)) => RpcResponse::json(200, &json!({ "ok": true, "dori": info })),
        Ok(None) => RpcResponse::json(404, &json!({ "ok": false, "dori": Value::Null })),
        Err(err) => RpcResponse::json(500, &json!({ "ok": false, "error": err.to_string() })),
    }
}

fn handle_dori_avatar_meta(state: &DaemonState) -> RpcResponse {
    match state.dori.read_custom_avatar_meta() {
        Ok(meta) => RpcResponse::json(200, &serde_json::to_value(meta).unwrap_or(json!({ "ok": true, "hasCustom": false }))),
        Err(err) => RpcResponse::json(500, &json!({ "ok": false, "error": err.to_string() })),
    }
}

fn handle_dori_avatar_get(state: &DaemonState) -> RpcResponse {
    match state.dori.read_custom_avatar() {
        Ok(Some(avatar)) => RpcResponse::bytes(200, &avatar.mime, avatar.bytes),
        Ok(None) => RpcResponse::json(404, &json!({ "ok": false, "error": "avatar not found" })),
        Err(err) => RpcResponse::json(500, &json!({ "ok": false, "error": err.to_string() })),
    }
}

fn handle_prefs_post(state: &DaemonState, body: Option<&str>) -> RpcResponse {
    match state.save_prefs(&parse_json_body(body)) {
        Ok(saved) => RpcResponse::json(200, &saved),
        Err(err) => RpcResponse::json(500, &json!({ "ok": false, "error": err.to_string() })),
    }
}

fn handle_prefs_toggle(state: &DaemonState, body: Option<&str>, key: &str) -> RpcResponse {
    let patch = json!({ key: parse_json_body(body).get(key).cloned().unwrap_or(json!([])) });
    match state.save_prefs(&patch) {
        Ok(saved) => RpcResponse::json(200, &json!({ "ok": true, "prefs": saved })),
        Err(err) => RpcResponse::json(500, &json!({ "ok": false, "error": err.to_string() })),
    }
}

fn handle_session_title(state: &DaemonState, body: Option<&str>) -> RpcResponse {
    let b = parse_json_body(body);
    let addr = b.get("address").and_then(Value::as_str).unwrap_or("").trim();
    if addr.is_empty() {
        return RpcResponse::json(400, &json!({ "error": "address required" }));
    }
    let title: String = b.get("title").and_then(Value::as_str).unwrap_or("").trim().chars().take(84).collect();
    let mut personas = state.load_prefs().get("personas").cloned().unwrap_or_else(|| json!({}));
    if let Some(map) = personas.as_object_mut() {
        map.insert(addr.to_owned(), json!({ "sessionTitle": title, "bio": title, "updatedAt": now_epoch_ms() }));
    }
    match state.save_prefs(&json!({ "personas": personas })) {
        Ok(_) => RpcResponse::json(200, &json!({ "ok": true, "address": addr, "sessionTitle": title, "isCustomTitle": !title.is_empty() })),
        Err(err) => RpcResponse::json(500, &json!({ "ok": false, "error": err.to_string() })),
    }
}

async fn handle_session_close(state: &DaemonState, body: Option<&str>) -> RpcResponse {
    let b = parse_json_body(body);
    let addr = b.get("address").and_then(Value::as_str).unwrap_or("").trim();
    if addr.is_empty() {
        return RpcResponse::json(400, &json!({ "error": "address required" }));
    }
    let Some(hc) = state.hc() else {
        return RpcResponse::json(503, &DaemonState::hc_required_payload());
    };
    match hc.terminal_kill(addr).await {
        Ok(_) => RpcResponse::json(200, &json!({ "ok": true, "address": addr })),
        Err(err) => RpcResponse::json(502, &json!({ "ok": false, "error": err.to_string() })),
    }
}
