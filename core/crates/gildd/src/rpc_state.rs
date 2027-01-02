//! Projects raw `hc` `terminal.list` payloads into Gild Cockpit `terminals`, `agents`,
//! `rootAgents`, and `blocked` arrays matching the Flutter Universal & Relay schema.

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

fn str_field<'a>(obj: &'a Value, keys: &[&str]) -> &'a str {
    for k in keys {
        if let Some(s) = obj.get(*k).and_then(Value::as_str) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return trimmed;
            }
        }
    }
    ""
}

fn detect_provider(raw: &Value, name: &str, title: &str) -> (&'static str, bool) {
    let explicit = str_field(raw, &["provider", "program", "command", "argv0"]).to_ascii_lowercase();
    let hay = format!("{explicit} {} {}", name.to_ascii_lowercase(), title.to_ascii_lowercase());
    if hay.contains("antigravity") || hay.contains("agy") {
        return ("agy", true);
    }
    if hay.contains("codex") {
        return ("codex", true);
    }
    if hay.contains("claude") {
        return ("claude", true);
    }
    if hay.contains("opencode") || hay.contains("omo") {
        return ("omo", true);
    }
    let is_agent = raw.get("isAgent").and_then(Value::as_bool).unwrap_or(false)
        || raw.get("agent").and_then(Value::as_bool).unwrap_or(false);
    ("generic", is_agent)
}

fn normalize_status(raw: &Value) -> &'static str {
    let st = str_field(raw, &["status", "phase"]).to_ascii_lowercase();
    match st.as_str() {
        "working" | "running" | "busy" | "active" => "working",
        "blocked" | "waiting" | "paused" | "needs_input" => "blocked",
        "done" | "completed" => "done",
        _ => {
            if raw.get("waiting").and_then(Value::as_bool).unwrap_or(false) {
                "blocked"
            } else {
                "idle"
            }
        }
    }
}

fn workspace_from_cwd(cwd: &str, fallback: &str) -> String {
    let cleaned = cwd.trim().trim_end_matches(['/', '\\']);
    if !cleaned.is_empty() {
        if let Some(last) = cleaned.rsplit(['/', '\\']).next() {
            if !last.is_empty() {
                return last.to_owned();
            }
        }
    }
    fallback.to_owned()
}

/// Normalizes live `hc` terminals into Cockpit sessions (`terminals`, `agents`, `rootAgents`, `blocked`).
#[must_use]
pub fn project_state_sessions(raw_items: &[Value]) -> ProjectedSessions {
    let mut out = ProjectedSessions::default();

    for raw in raw_items {
        let state = str_field(raw, &["state"]);
        if state.eq_ignore_ascii_case("exited") || state.eq_ignore_ascii_case("dead") {
            continue;
        }
        let address = str_field(raw, &["address", "id", "terminal"]);
        if address.is_empty() {
            continue;
        }
        let machine = raw
            .get("machine")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| address.split_once('/').map(|(m, _)| m));
        let fg = raw.get("foreground");
        let cwd = {
            let direct = str_field(raw, &["cwd", "dir", "folder"]);
            if !direct.is_empty() {
                direct
            } else if let Some(fg_obj) = fg {
                str_field(fg_obj, &["cwd", "dir"])
            } else {
                ""
            }
        };
        let title = str_field(raw, &["title", "sessionTitle"]);
        let name = {
            let n = str_field(raw, &["name", "label", "program"]);
            if !n.is_empty() {
                n
            } else if !title.is_empty() {
                title
            } else {
                address
            }
        };
        let workspace = {
            let ws = str_field(raw, &["workspace", "space"]);
            if !ws.is_empty() {
                ws.to_owned()
            } else {
                workspace_from_cwd(cwd, name)
            }
        };
        let (provider, is_agent) = detect_provider(raw, name, title);
        let status = normalize_status(raw);
        let parent = raw
            .get("parent")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let is_sub = raw.get("isSubAgent").and_then(Value::as_bool).unwrap_or(false) || parent.is_some();
        let fg_pid = raw
            .get("fgPid")
            .and_then(Value::as_u64)
            .or_else(|| fg.and_then(|f| f.get("pid")).and_then(Value::as_u64))
            .or_else(|| raw.get("pid").and_then(Value::as_u64))
            .unwrap_or(0);
        let created_ms = raw.get("createdMs").and_then(Value::as_u64).unwrap_or(0);

        let entry = json!({
            "address": address,
            "machine": machine,
            "name": name,
            "workspace": workspace,
            "title": title,
            "cwd": cwd,
            "provider": provider,
            "status": status,
            "parent": parent,
            "isAgent": is_agent,
            "isSubAgent": is_sub,
            "isDori": false,
            "isDoriInternal": false,
            "isPinned": false,
            "fgPid": fg_pid,
            "createdMs": created_ms,
            "children": [],
        });

        out.terminals.push(entry.clone());
        if is_agent {
            out.agents.push(entry.clone());
            if !is_sub {
                out.root_agents.push(entry.clone());
            }
        }
        if status == "blocked" {
            out.blocked.push(entry);
        }
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_wrapped_terminals_and_projects_agents_roots_and_blocked() {
        let payload = json!({
            "terminals": [
                {
                    "address": "t1yg",
                    "state": "live",
                    "name": "agy",
                    "title": "Antigravity CLI · UI Polish",
                    "cwd": "/workspace/gild",
                    "status": "working",
                    "pid": 1234
                },
                {
                    "address": "node-b/t22h",
                    "state": "live",
                    "program": "codex",
                    "cwd": "/workspace/gild",
                    "status": "blocked",
                    "parent": "t1yg"
                },
                {
                    "address": "t99z",
                    "state": "exited",
                    "name": "claude"
                }
            ]
        });

        let items = extract_terminal_items(&payload);
        assert_eq!(items.len(), 3);
        let projected = project_state_sessions(&items);
        assert_eq!(projected.terminals.len(), 2);
        assert_eq!(projected.agents.len(), 2);
        assert_eq!(projected.root_agents.len(), 1);
        assert_eq!(projected.blocked.len(), 1);
        assert_eq!(projected.root_agents[0]["workspace"], "gild");
        assert_eq!(projected.root_agents[0]["provider"], "agy");
        assert_eq!(projected.blocked[0]["machine"], "node-b");
        assert_eq!(projected.blocked[0]["isSubAgent"], true);
    }
}
