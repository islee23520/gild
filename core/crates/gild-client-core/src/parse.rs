//! Tolerant JSON deserializers matching `gildd` and relay HTTP response payloads.

use serde_json::Value;

use crate::grouping::group_sessions_by_space;
use crate::types::{
    GildChatTurn, GildClientError, GildDagNode, GildDagRun, GildHealth, GildSession,
    GildStateSnapshot,
};

pub(crate) fn parse_health(v: &Value) -> Result<GildHealth, GildClientError> {
    if !v.is_object() {
        return Err(GildClientError::Decode {
            detail: "health payload must be a JSON object".to_owned(),
        });
    }
    Ok(GildHealth {
        ok: bool_or(v, "ok", false),
        version: str_or(v, "version", ""),
        core_id: str_or(v, "coreId", ""),
        e2ee_supported: bool_or(v, "e2eeSupported", false),
        e2ee_version: str_or(v, "e2eeVersion", ""),
        e2ee_safety_code: str_or(v, "e2eeSafetyCode", ""),
        e2ee_pub_key: str_or(v, "e2eePubKey", ""),
        hc_connected: bool_or(v, "hcConnected", false),
        host_connected: bool_or(v, "hostConnected", false),
        direct_bot_detected: v
            .get("directBotDetected")
            .or_else(|| v.get("doriDetected"))
            .and_then(Value::as_bool)
            .unwrap_or(false),
        require_e2ee: bool_or(v, "requireE2ee", false),
        capabilities: str_vec(v.get("capabilities")),
    })
}

pub(crate) fn parse_state_snapshot(v: &Value) -> Result<GildStateSnapshot, GildClientError> {
    if !v.is_object() {
        return Err(GildClientError::Decode {
            detail: "state payload must be a JSON object".to_owned(),
        });
    }
    let mut sessions = parse_session_list(v.get("terminals"));
    if sessions.is_empty() {
        sessions = parse_session_list(v.get("agents"));
    }
    let mut root_agents = parse_session_list(v.get("rootAgents"));
    if root_agents.is_empty() {
        root_agents = sessions
            .iter()
            .filter(|s| s.is_agent && !s.is_sub_agent)
            .cloned()
            .collect();
    }
    let mut blocked = parse_session_list(v.get("blocked"));
    if blocked.is_empty() {
        blocked = sessions
            .iter()
            .filter(|s| s.status.eq_ignore_ascii_case("blocked"))
            .cloned()
            .collect();
    }
    let spaces = group_sessions_by_space(&sessions);
    Ok(GildStateSnapshot {
        version: str_or(v, "version", ""),
        core_id: str_or(v, "coreId", ""),
        e2ee_version: str_or(v, "e2eeVersion", ""),
        hc_connected: bool_or(v, "hcConnected", false),
        host_connected: bool_or(v, "hostConnected", false),
        ts: u64_or(v, "ts", 0),
        sessions,
        root_agents,
        blocked,
        spaces,
    })
}

pub(crate) fn parse_chat_turns(v: &Value) -> Vec<GildChatTurn> {
    let arr = v.as_array().or_else(|| v.get("turns").and_then(Value::as_array));
    let Some(items) = arr else {
        return Vec::new();
    };
    items
        .iter()
        .filter(|item| item.is_object())
        .map(|item| GildChatTurn {
            role: str_or(item, "role", "agent"),
            text: str_or(item, "text", ""),
            at: str_or(item, "at", ""),
            model: str_or(item, "model", ""),
            work_summary: str_or(item, "workSummary", ""),
            source: str_or(item, "source", "direct"),
            sender: str_or(item, "sender", ""),
            external: bool_or(item, "external", false),
            provisional: bool_or(item, "provisional", false),
        })
        .collect()
}

pub(crate) fn parse_dags(v: &Value) -> Vec<GildDagRun> {
    let arr = v
        .as_array()
        .or_else(|| v.get("runs").and_then(Value::as_array).filter(|a| !a.is_empty()))
        .or_else(|| v.get("dags").and_then(Value::as_array));
    let Some(items) = arr else {
        return Vec::new();
    };
    items.iter().filter(|item| item.is_object()).map(parse_dag_run).collect()
}

fn parse_dag_run(v: &Value) -> GildDagRun {
    let nodes: Vec<GildDagNode> = v
        .get("nodes")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().filter(|n| n.is_object()).map(parse_dag_node).collect())
        .unwrap_or_default();
    let counts = v.get("counts");
    let running = count_field(counts, "running", &nodes, "running");
    let completed = count_field(counts, "completed", &nodes, "completed");
    let failed = count_field(counts, "failed", &nodes, "failed");
    let pending = count_field(counts, "pending", &nodes, "pending");
    let total = u32_or(v, "total", u32::try_from(nodes.len()).unwrap_or(u32::MAX));
    GildDagRun {
        key: str_or(v, "key", ""),
        name: str_or(v, "name", ""),
        kind: str_or(v, "kind", "dag"),
        phase: str_or(v, "phase", ""),
        status: str_or(v, "status", "pending"),
        total,
        running_count: running,
        completed_count: completed,
        failed_count: failed,
        pending_count: pending,
        updated_at: str_or(v, "updatedAt", ""),
        nodes,
    }
}

fn parse_dag_node(v: &Value) -> GildDagNode {
    GildDagNode {
        id: str_or(v, "id", ""),
        label: str_or(v, "label", ""),
        status: str_or(v, "status", "pending"),
        wave: u32_or(v, "wave", 1),
        route: str_or(v, "route", ""),
        model: str_or(v, "model", ""),
        mode: str_or(v, "mode", "agent"),
        deps: str_vec(v.get("deps")),
        elapsed_sec: v.get("elapsedSec").and_then(Value::as_f64),
        error: str_or(v, "error", ""),
        preview: str_or(v, "preview", ""),
    }
}

fn parse_session_list(raw: Option<&Value>) -> Vec<GildSession> {
    let Some(arr) = raw.and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter().filter(|item| item.is_object()).map(parse_session).collect()
}

fn parse_session(v: &Value) -> GildSession {
    let address = str_or(v, "address", "");
    let is_direct_bot = v
        .get("isDirectBot")
        .or_else(|| v.get("isDori"))
        .and_then(Value::as_bool)
        .unwrap_or(false)
        || address.to_ascii_lowercase().starts_with("dori://");
    let workspace = non_empty_str(v, &["workspace", "space", "name"]);
    GildSession {
        address,
        machine: opt_str(v, "machine"),
        name: str_or(v, "name", ""),
        workspace,
        tab_label: str_or(v, "tabLabel", ""),
        display_name: str_or(v, "displayName", ""),
        session_title: str_or(v, "sessionTitle", ""),
        title: str_or(v, "title", ""),
        cwd: str_or(v, "cwd", ""),
        provider: str_or(v, "provider", "generic"),
        status: str_or(v, "status", "idle"),
        parent: opt_str(v, "parent"),
        is_agent: bool_or(v, "isAgent", false),
        is_sub_agent: bool_or(v, "isSubAgent", false),
        is_direct_bot,
        is_pinned: bool_or(v, "isPinned", false),
        fg_pid: u64_or(v, "fgPid", 0),
        created_ms: u64_or(v, "createdMs", 0),
    }
}

fn str_or(v: &Value, key: &str, fallback: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or(fallback).to_owned()
}

fn non_empty_str(v: &Value, keys: &[&str]) -> String {
    for key in keys {
        if let Some(s) = v.get(*key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
            return s.to_owned();
        }
    }
    String::new()
}

fn opt_str(v: &Value, key: &str) -> Option<String> {
    v.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

fn bool_or(v: &Value, key: &str, fallback: bool) -> bool {
    v.get(key).and_then(Value::as_bool).unwrap_or(fallback)
}

fn u64_or(v: &Value, key: &str, fallback: u64) -> u64 {
    v.get(key)
        .and_then(Value::as_u64)
        .or_else(|| v.get(key).and_then(Value::as_str).and_then(|s| s.parse().ok()))
        .unwrap_or(fallback)
}

fn u32_or(v: &Value, key: &str, fallback: u32) -> u32 {
    u32::try_from(u64_or(v, key, u64::from(fallback))).unwrap_or(u32::MAX)
}

fn str_vec(raw: Option<&Value>) -> Vec<String> {
    raw.and_then(Value::as_array)
        .map(|arr| arr.iter().filter_map(Value::as_str).map(str::to_owned).collect())
        .unwrap_or_default()
}

fn count_field(counts: Option<&Value>, key: &str, nodes: &[GildDagNode], status: &str) -> u32 {
    if let Some(n) = counts.and_then(|c| c.get(key)).and_then(Value::as_u64) {
        return u32::try_from(n).unwrap_or(u32::MAX);
    }
    u32::try_from(nodes.iter().filter(|n| n.status.eq_ignore_ascii_case(status)).count())
        .unwrap_or(u32::MAX)
}
