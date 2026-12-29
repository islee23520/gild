//! E2EE-compatible `/api/remote-view/*` RPC handlers with fail-closed per-machine consent gating.

use std::path::PathBuf;
use std::process::Command;

use serde_json::{json, Value};

use crate::events::now_epoch_ms;
use crate::remote_view_consent::{
    build_remote_view_status, load_consent, maybe_notify_viewer, platform_setup_hint,
    save_consent, REMOTE_TRANSPORT_V1,
};
use crate::rpc_data::RpcResponse;
use crate::rpc_terminal::{parse_json_body, query_param};
use crate::runtime::DaemonState;

pub(crate) fn handle_remote_view_info(state: &DaemonState) -> RpcResponse {
    let mut status = build_remote_view_status(&state.config.home_dir);
    if let Some(probe) = run_local_probe(&state.config.home_dir, &["info"]) {
        if let (Some(dst), Some(src)) = (status.as_object_mut(), probe.as_object()) {
            for k in ["displays", "captureBackend", "inputAvailable", "inputBackend"] {
                if let Some(v) = src.get(k) {
                    dst.insert(k.to_owned(), v.clone());
                }
            }
        }
    }
    RpcResponse::json(200, &status)
}

pub(crate) fn handle_remote_view_frame(state: &DaemonState, query: &str) -> RpcResponse {
    let consent = load_consent(&state.config.home_dir);
    if !consent.screen_share_enabled {
        return RpcResponse::json(
            403,
            &json!({
                "ok": false,
                "code": "consent_required",
                "state": "consent_required",
                "error": "호스트 머신에서 화면 공유가 허용되지 않았습니다.",
                "consent": consent,
                "transport": REMOTE_TRANSPORT_V1,
                "supportedTransports": [REMOTE_TRANSPORT_V1],
                "setupHint": platform_setup_hint(),
                "setupCmd": "gildd remote-view enable",
            }),
        );
    }
    maybe_notify_viewer(&state.config.home_dir, &consent, "authenticated-device");
    let display_id = query_param(query, "displayId").unwrap_or_default();
    let max_width = query_param(query, "maxWidth").unwrap_or_else(|| "1280".to_owned());
    let quality = query_param(query, "quality").unwrap_or_else(|| "70".to_owned());
    let since_hash = query_param(query, "sinceHash").unwrap_or_default();
    match run_local_probe(
        &state.config.home_dir,
        &["frame", &display_id, &max_width, &quality, &since_hash],
    ) {
        Some(mut res) => {
            if let Some(obj) = res.as_object_mut() {
                obj.insert("transport".to_owned(), json!(REMOTE_TRANSPORT_V1));
                obj.insert("supportedTransports".to_owned(), json!([REMOTE_TRANSPORT_V1]));
                obj.insert("consent".to_owned(), json!(consent));
            }
            let ok = res.get("ok").and_then(Value::as_bool).unwrap_or(false);
            RpcResponse::json(if ok { 200 } else { 502 }, &res)
        }
        None => RpcResponse::json(
            502,
            &json!({
                "ok": false,
                "code": "capture_unavailable",
                "error": "호스트 화면 캡처 프로브를 실행하지 못했습니다.",
                "consent": consent,
            }),
        ),
    }
}

pub(crate) fn handle_remote_view_input(state: &DaemonState, body: Option<&str>) -> RpcResponse {
    let consent = load_consent(&state.config.home_dir);
    if !consent.screen_share_enabled {
        return RpcResponse::json(
            403,
            &json!({
                "ok": false,
                "code": "consent_required",
                "state": "consent_required",
                "error": "호스트 머신에서 화면 공유가 비활성화되어 있습니다.",
                "consent": consent,
            }),
        );
    }
    if !consent.remote_control_enabled {
        return RpcResponse::json(
            403,
            &json!({
                "ok": false,
                "code": "control_disabled",
                "state": "control_disabled",
                "error": "호스트 머신에서 원격 제어가 비활성화되어 있습니다 (보기 전용).",
                "consent": consent,
                "controlCmd": "gildd remote-view control on",
            }),
        );
    }
    let now = now_epoch_ms();
    if consent.is_takeover_paused(now) {
        return RpcResponse::json(
            423,
            &json!({
                "ok": false,
                "code": "user_intervened",
                "state": "user_intervened",
                "error": "호스트 사용자가 직접 조작 중이어서 원격 제어가 일시중단되었습니다.",
                "pausedUntilMs": consent.paused_until_ms,
                "pauseReason": consent.pause_reason,
                "consent": consent,
            }),
        );
    }
    let payload = parse_json_body(body);
    let kind = payload
        .get("kind")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_ascii_lowercase();
    if !matches!(kind.as_str(), "click" | "move" | "scroll" | "text" | "key") {
        return RpcResponse::json(400, &json!({ "ok": false, "error": "unsupported input kind" }));
    }
    let serialized = serde_json::to_string(&payload).unwrap_or_else(|_| "{}".to_owned());
    match run_local_probe(&state.config.home_dir, &["input", &serialized]) {
        Some(res) => {
            let ok = res.get("ok").and_then(Value::as_bool).unwrap_or(false);
            RpcResponse::json(if ok { 200 } else { 502 }, &res)
        }
        None => RpcResponse::json(502, &json!({ "ok": false, "error": "원격 입력 실행 실패" })),
    }
}

pub(crate) fn handle_remote_view_signal(state: &DaemonState, _body: Option<&str>) -> RpcResponse {
    let consent = load_consent(&state.config.home_dir);
    if !consent.screen_share_enabled {
        return RpcResponse::json(
            403,
            &json!({ "ok": false, "code": "consent_required", "error": "화면 공유가 비활성화되어 있습니다." }),
        );
    }
    RpcResponse::json(
        501,
        &json!({
            "ok": false,
            "code": "webrtc_not_enabled",
            "transport": REMOTE_TRANSPORT_V1,
            "supportedTransports": [REMOTE_TRANSPORT_V1],
            "error": "Phase 2 WebRTC signaling is not enabled yet; use e2ee-frame-v1.",
        }),
    )
}

pub(crate) fn handle_remote_view_pause(state: &DaemonState, body: Option<&str>) -> RpcResponse {
    let b = parse_json_body(body);
    let secs = b.get("seconds").and_then(Value::as_u64).unwrap_or(30).min(3600);
    let resume = b.get("resume").and_then(Value::as_bool).unwrap_or(false);
    let mut consent = load_consent(&state.config.home_dir);
    if resume || secs == 0 {
        consent.paused_until_ms = 0;
        consent.pause_reason.clear();
    } else {
        consent.paused_until_ms = now_epoch_ms().saturating_add(secs.saturating_mul(1000));
        consent.pause_reason = b
            .get("reason")
            .and_then(Value::as_str)
            .unwrap_or("human_takeover")
            .chars()
            .take(64)
            .collect();
    }
    match save_consent(&state.config.home_dir, &consent) {
        Ok(saved) => RpcResponse::json(200, &json!({ "ok": true, "consent": saved })),
        Err(err) => RpcResponse::json(500, &json!({ "ok": false, "error": err.to_string() })),
    }
}

fn find_probe_script(home_dir: &std::path::Path) -> Option<PathBuf> {
    if let Some(custom) = std::env::var_os("GILD_REMOTE_PROBE_PATH").filter(|v| !v.is_empty()) {
        let p = PathBuf::from(custom);
        if p.is_file() {
            return Some(p);
        }
    }
    let candidates = [
        home_dir
            .join(".local")
            .join("share")
            .join("gild-remote")
            .join("remote_view_probe.py"),
        PathBuf::from("services/relay/probes/remote_view_probe.py"),
    ];
    candidates.into_iter().find(|p| p.is_file())
}

fn run_local_probe(home_dir: &std::path::Path, args: &[&str]) -> Option<Value> {
    let script = find_probe_script(home_dir)?;
    let bins: &[&str] = if cfg!(target_os = "windows") {
        &["python", "python3"]
    } else {
        &["python3", "python"]
    };
    for py in bins {
        let Ok(out) = Command::new(py)
            .args(["-B", "-X", "utf8"])
            .arg(&script)
            .args(args)
            .output()
        else {
            continue;
        };
        if out.status.success() {
            if let Ok(val) = serde_json::from_slice::<Value>(&out.stdout) {
                return Some(val);
            }
        }
    }
    None
}
