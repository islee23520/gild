//! Projects raw `hc` `terminal.list` and `machine.list` payloads into Gild Cockpit
//! `machines`, `terminals`, `agents`, `rootAgents`, and `blocked` arrays.

use std::collections::HashSet;

use serde_json::{json, Value};

#[derive(Debug, Default)]
pub struct ProjectedSessions {
    pub terminals: Vec<Value>,
    pub agents: Vec<Value>,
    pub root_agents: Vec<Value>,
    pub blocked: Vec<Value>,
}

/// Extracts terminal entries from either a JSON array or `{ "terminals": [...] }` object.
#[must_use]
pub fn extract_terminal_items(val: &Value) -> Vec<Value> {
    if let Some(arr) = val.as_array() {
        return arr.clone();
    }
    for key in ["terminals", "items", "list"] {
        if let Some(arr) = val.get(key).and_then(Value::as_array) {
            return arr.clone();
        }
    }
    Vec::new()
}

/// Projects `hc` `machines` entries into the Flutter/Relay `MachineInfo` schema,
/// always prepending the local machine (`name: null`) first.
#[must_use]
pub fn project_hc_machines(raw_payload: &Value, local_label: &str) -> Vec<Value> {
    let label = if local_label.trim().is_empty() { "This machine" } else { local_label.trim() };
    let mut out = vec![json!({
        "name": Value::Null, "label": label, "hostName": label, "status": "ready", "healthy": true,
    })];
    let mut seen = HashSet::new();
    let arr = raw_payload.as_array().or_else(|| raw_payload.get("machines").and_then(Value::as_array));
    let Some(items) = arr else { return out };
    for item in items {
        let name = str_field(item, &["name", "machine", "id"]);
        if name.is_empty() || !seen.insert(name.to_ascii_lowercase()) { continue; }
        let host = non_empty(str_field(item, &["host", "hostName"]), name);
        let raw_state = str_field(item, &["state", "status"]).to_ascii_lowercase();
        let healthy = matches!(raw_state.as_str(), "" | "connected" | "ready" | "online");
        let status = if healthy { "ready" } else { raw_state.as_str() };
        out.push(json!({ "name": name, "label": name, "hostName": host, "status": status, "healthy": healthy }));
    }
    out
}

fn non_empty<'a>(primary: &'a str, fallback: &'a str) -> &'a str {
    if primary.is_empty() { fallback } else { primary }
}

fn str_field<'a>(obj: &'a Value, keys: &[&str]) -> &'a str {
    for k in keys {
        if let Some(s) = obj.get(*k).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
            return s;
        }
    }
    ""
}

fn detect_provider(raw: &Value, name: &str, title: &str) -> (&'static str, bool) {
    let explicit = str_field(raw, &["agent", "provider", "program", "command", "argv0"]).to_ascii_lowercase();
    let hay = format!("{explicit} {} {}", name.to_ascii_lowercase(), title.to_ascii_lowercase());
    if hay.contains("antigravity") || hay.contains("agy") { return ("agy", true); }
    if hay.contains("codex") { return ("codex", true); }
    if hay.contains("claude") { return ("claude", true); }
    if hay.contains("opencode") || hay.contains("omo") { return ("omo", true); }
    let has_agent_str = raw.get("agent").and_then(Value::as_str).is_some_and(|s| !s.trim().is_empty());
    let is_agent = has_agent_str
        || raw.get("isAgent").and_then(Value::as_bool).unwrap_or(false)
        || raw.get("agent").and_then(Value::as_bool).unwrap_or(false);
    ("generic", is_agent)
}

fn normalize_status(raw: &Value) -> &'static str {
    match str_field(raw, &["status", "phase"]).to_ascii_lowercase().as_str() {
        "working" | "running" | "busy" | "active" => "working",
        "blocked" | "waiting" | "paused" | "needs_input" => "blocked",
        "done" | "completed" => "done",
        _ => if raw.get("waiting").and_then(Value::as_bool).unwrap_or(false) { "blocked" } else { "idle" },
    }
}

fn workspace_from_cwd(cwd: &str, fallback: &str) -> String {
    let cleaned = cwd.trim().trim_end_matches(['/', '\\']);
    cleaned
        .rsplit(['/', '\\'])
        .next()
        .filter(|s| !s.is_empty())
        .unwrap_or(fallback)
        .to_owned()
}

fn split_where(raw: &Value) -> (&str, &str) {
    let w = str_field(raw, &["where"]);
    w.split_once(" / ").map(|(a, b)| (a.trim(), b.trim())).unwrap_or(("", w))
}

/// Normalizes live `hc` terminals into Cockpit sessions (`terminals`, `agents`, `rootAgents`, `blocked`).
#[must_use]
pub fn project_state_sessions(raw_items: &[Value]) -> ProjectedSessions {
    let mut out = ProjectedSessions::default();
    for raw in raw_items {
        let state = str_field(raw, &["state"]);
        if state.eq_ignore_ascii_case("exited") || state.eq_ignore_ascii_case("dead") { continue; }
        let address = str_field(raw, &["address", "id", "terminal"]);
        if address.is_empty() { continue; }
        let machine = raw.get("machine").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())
            .or_else(|| address.split_once('/').map(|(m, _)| m));
        let fg = raw.get("foreground");
        let cwd = non_empty(str_field(raw, &["cwd", "dir", "folder"]), fg.map(|f| str_field(f, &["cwd", "dir"])).unwrap_or(""));
        let (where_ws, where_tab) = split_where(raw);
        let tab_label = non_empty(str_field(raw, &["tabLabel"]), where_tab);
        let title = non_empty(str_field(raw, &["sessionTitle", "title"]), where_tab);
        let name = non_empty(str_field(raw, &["name", "label", "agent", "program"]), non_empty(where_tab, address));
        let ws_raw = non_empty(str_field(raw, &["workspace", "space"]), where_ws);
        let workspace = if ws_raw.is_empty() { workspace_from_cwd(cwd, name) } else { ws_raw.to_owned() };
        let (provider, is_agent) = detect_provider(raw, name, title);
        let status = normalize_status(raw);
        let parent = raw.get("parent").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty());
        let is_sub = raw.get("isSubAgent").and_then(Value::as_bool).unwrap_or(false) || parent.is_some();
        let fg_pid = raw.get("fgPid").and_then(Value::as_u64)
            .or_else(|| fg.and_then(|f| f.get("pid")).and_then(Value::as_u64))
            .or_else(|| raw.get("pid").and_then(Value::as_u64))
            .unwrap_or(0);
        let created_ms = raw.get("createdMs").and_then(Value::as_u64).unwrap_or(0);

        let entry = json!({
            "address": address, "machine": machine, "name": name, "workspace": workspace,
            "tabLabel": tab_label, "displayName": title, "sessionTitle": title, "title": title,
            "cwd": cwd, "provider": provider, "status": status, "parent": parent,
            "isAgent": is_agent, "isSubAgent": is_sub, "isDori": false, "isDoriInternal": false,
            "isPinned": false, "fgPid": fg_pid, "createdMs": created_ms, "children": [],
        });

        out.terminals.push(entry.clone());
        if is_agent {
            out.agents.push(entry.clone());
            if !is_sub { out.root_agents.push(entry.clone()); }
        }
        if status == "blocked" { out.blocked.push(entry); }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn projects_hc_ls_machines_and_where_titles() {
        let payload = json!({
            "machines": [
                { "name": "peer-a", "state": "connected" },
                { "name": "peer-b", "host": "host-b", "state": "disconnected" },
                { "name": "PEER-A", "state": "connected" }
            ],
            "terminals": [
                { "address": "t1yg", "agent": "antigravity", "state": "live", "cwd": "/workspace/gild", "status": "working", "where": "gild / UI Polish" },
                { "address": "peer-a/t2mw", "agent": "codex", "state": "live", "cwd": "/repo/app", "status": "blocked", "parent": "t1yg", "where": "app / Build Fix" },
                { "address": "t99z", "state": "exited", "agent": "claude" }
            ]
        });
        let machines = project_hc_machines(&payload, "local-host");
        assert_eq!(machines.len(), 3);
        assert!(machines[0]["name"].is_null());
        assert_eq!(machines[1]["status"], "ready");
        assert_eq!(machines[2]["status"], "disconnected");

        let projected = project_state_sessions(&extract_terminal_items(&payload));
        assert_eq!(projected.terminals.len(), 2);
        assert_eq!(projected.root_agents[0]["provider"], "agy");
        assert_eq!(projected.root_agents[0]["workspace"], "gild");
        assert_eq!(projected.root_agents[0]["tabLabel"], "UI Polish");
        assert_eq!(projected.blocked[0]["machine"], "peer-a");
    }
}
