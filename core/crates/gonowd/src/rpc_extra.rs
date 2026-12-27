//! Extended drop-in `routes.mjs` handlers for git, files, prefs, sessions, avatar, and images.

use std::fs;
use std::path::{Path, PathBuf};

use gonow_crypto::MAX_MEDIA_TOTAL_BYTES;
use gonow_probes::{git_diff, git_short_log, git_status};
use serde_json::{json, Value};

use crate::events::now_epoch_ms;
use crate::rpc_data::RpcResponse;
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
        ("GET", "/api/dags") => Some(RpcResponse::json(200, &json!({ "ok": true, "dags": [] }))),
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
        ("GET", "/api/artifact") => Some(handle_artifact_read(query)),
        ("POST", "/api/artifact/review") => Some(RpcResponse::json(200, &json!({ "ok": true }))),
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
        ("GET", "/api/image") => Some(handle_image_get(query)),
        ("GET", "/api/prefs") => Some(RpcResponse::json(200, &state.load_prefs())),
        ("POST", "/api/prefs") => Some(handle_prefs_post(state, body)),
        ("POST", "/api/device/presence") => Some(handle_device_presence_post(state, body)),
        ("GET", "/api/device/presence") => Some(handle_device_presence_get(state)),
        ("POST", "/api/device/control") => Some(handle_device_control(state, body)),
        ("POST", "/api/device/control/ack") => Some(handle_device_control_ack(state, body)),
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

fn handle_artifact_read(query: &str) -> RpcResponse {
    let Some(raw) = query_param(query, "path").filter(|s| !s.is_empty()) else {
        return RpcResponse::json(400, &json!({ "ok": false, "error": "path required" }));
    };
    match fs::read_to_string(Path::new(&raw)) {
        Ok(content) => RpcResponse::json(200, &json!({ "ok": true, "path": raw, "content": content })),
        Err(err) => RpcResponse::json(404, &json!({ "ok": false, "error": err.to_string() })),
    }
}

fn handle_image_get(query: &str) -> RpcResponse {
    let Some(raw) = query_param(query, "path").filter(|s| !s.is_empty()) else {
        return RpcResponse::json(400, &json!({ "ok": false, "error": "path required" }));
    };
    let path = Path::new(&raw);
    let Ok(meta) = fs::metadata(path) else {
        return RpcResponse::json(404, &json!({ "ok": false, "error": "image not found" }));
    };
    if meta.len() > u64::try_from(MAX_MEDIA_TOTAL_BYTES).unwrap_or(u64::MAX) {
        return RpcResponse::json(413, &json!({ "ok": false, "code": "media_limit_exceeded" }));
    }
    match fs::read(path) {
        Ok(bytes) => RpcResponse::bytes(200, detect_image_mime(path), bytes),
        Err(err) => RpcResponse::json(404, &json!({ "ok": false, "error": err.to_string() })),
    }
}

fn detect_image_mime(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        _ => "application/octet-stream",
    }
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
