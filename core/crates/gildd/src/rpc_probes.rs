//! Optional local Python probe bridge for rich native transcripts and Factory DAGs,
//! with graceful pure-Rust fallback when probes or `python3` are unavailable.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use gild_probes::ScreenFooter;
use serde_json::{json, Value};
use tokio::process::Command;
use tokio::time::timeout;

const PROBE_FRESH_TTL: Duration = Duration::from_millis(2500);
const PROBE_STALE_FALLBACK_TTL: Duration = Duration::from_secs(15);
const MAX_PROBE_CACHE_ENTRIES: usize = 64;

fn agy_probe_cache() -> &'static Mutex<HashMap<String, (Instant, Value)>> {
    static CACHE: OnceLock<Mutex<HashMap<String, (Instant, Value)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Resolves the directory containing `agy_probe.py` and `dag_probe.py`.
#[must_use]
pub fn resolve_probes_dir() -> Option<PathBuf> {
    if let Ok(env_dir) = std::env::var("GILD_PROBES_DIR") {
        let p = PathBuf::from(env_dir.trim());
        if p.join("agy_probe.py").is_file() {
            return Some(p);
        }
    }
    for start in [std::env::current_exe().ok().and_then(|p| p.parent().map(Path::to_path_buf)), std::env::current_dir().ok()] {
        let Some(mut cur) = start else { continue };
        for _ in 0..8 {
            let cand = cur.join("services").join("relay").join("probes");
            if cand.join("agy_probe.py").is_file() {
                return Some(cand);
            }
            let Some(parent) = cur.parent() else { break };
            cur = parent.to_path_buf();
        }
    }
    if let Ok(home) = std::env::var("HOME") {
        let xdg = PathBuf::from(home).join(".local").join("share").join("gild").join("probes");
        if xdg.join("agy_probe.py").is_file() {
            return Some(xdg);
        }
    }
    None
}

async fn run_probe_json(script: &Path, args: &[String], wait: Duration) -> Option<Value> {
    if !script.is_file() {
        return None;
    }
    let mut cmd = Command::new("python3");
    cmd.arg("-B")
        .arg(script)
        .args(args)
        .env("PYTHONDONTWRITEBYTECODE", "1")
        .kill_on_drop(true);
    let output = timeout(wait, cmd.output()).await.ok()?.ok()?;
    if !output.status.success() {
        return None;
    }
    let parsed: Value = serde_json::from_slice(&output.stdout).ok()?;
    parsed.is_object().then_some(parsed)
}

/// Runs `agy_probe.py` for a local Antigravity session to fetch full native turns & telemetry.
pub async fn probe_local_agy_chat(
    cwd: &str,
    address: &str,
    fg_pid: u64,
    created_ms: u64,
    workspace: &str,
    screen_text: &str,
    title_hint: &str,
    max_turns: &str,
) -> Option<Value> {
    if address.contains('/') {
        return None;
    }
    let turns_arg = if max_turns.trim().is_empty() { "32" } else { max_turns.trim() };
    let cache_key = format!("{address}|{turns_arg}");
    let stale_backup = if let Ok(guard) = agy_probe_cache().lock() {
        if let Some((at, cached)) = guard.get(&cache_key) {
            let age = at.elapsed();
            if age < PROBE_FRESH_TTL {
                return Some(cached.clone());
            }
            if age < PROBE_STALE_FALLBACK_TTL {
                Some(cached.clone())
            } else {
                None
            }
        } else {
            None
        }
    } else {
        None
    };
    let Some(probes_dir) = resolve_probes_dir() else {
        return stale_backup;
    };
    let script = probes_dir.join("agy_probe.py");
    let screen_hint: String = screen_text.chars().take(600).collect();
    let args = vec![
        cwd.to_owned(),
        address.to_owned(),
        fg_pid.to_string(),
        created_ms.to_string(),
        workspace.to_owned(),
        screen_hint,
        String::new(),
        title_hint.to_owned(),
        String::new(),
        turns_arg.to_owned(),
    ];
    let Some(obj) = run_probe_json(&script, &args, Duration::from_secs(4)).await else {
        return stale_backup;
    };
    if obj.get("provider").and_then(Value::as_str).is_some() {
        if let Ok(mut guard) = agy_probe_cache().lock() {
            if guard.len() >= MAX_PROBE_CACHE_ENTRIES && !guard.contains_key(&cache_key) {
                guard.retain(|_, (t, _)| t.elapsed() < PROBE_STALE_FALLBACK_TTL);
                if guard.len() >= MAX_PROBE_CACHE_ENTRIES {
                    guard.clear();
                }
            }
            guard.insert(cache_key, (Instant::now(), obj.clone()));
        }
        return Some(obj);
    }
    stale_backup
}

/// Runs `dag_probe.py` for a workspace to discover live DAG runs and library templates.
pub async fn probe_local_dags(cwd: &str, conv_id: &str) -> Option<Value> {
    let probes_dir = resolve_probes_dir()?;
    let script = probes_dir.join("dag_probe.py");
    let args = vec![cwd.to_owned(), "list".to_owned(), conv_id.to_owned()];
    run_probe_json(&script, &args, Duration::from_secs(3)).await
}

/// Merges native `agy_probe.py` output with `hc` terminal metadata and screen fallback.
#[must_use]
pub fn merge_native_chat_response(
    terminal: Value,
    native: Value,
    raw_screen: &str,
    footer: &ScreenFooter,
    fallback_prompt: Value,
    ts: u64,
) -> Value {
    let pending = native
        .get("pendingPrompt")
        .filter(|v| !v.is_null())
        .cloned()
        .unwrap_or(fallback_prompt);
    json!({
        "terminal": terminal,
        "turns": native.get("turns").cloned().unwrap_or_else(|| json!([])),
        "totalTurns": native.get("totalTurns").cloned().unwrap_or_else(|| json!(0)),
        "hasMoreOlder": native.get("hasMoreOlder").cloned().unwrap_or_else(|| json!(false)),
        "convId": native.get("convId").cloned().unwrap_or(Value::Null),
        "convTitle": native.get("convTitle").cloned().unwrap_or(Value::Null),
        "model": native.get("model").cloned().unwrap_or(Value::Null),
        "agentState": native.get("agentState").cloned().unwrap_or(Value::Null),
        "ctxPct": native.get("ctxPct").cloned().unwrap_or(Value::Null),
        "quotas": native.get("quotas").cloned().unwrap_or_else(|| json!([])),
        "todos": native.get("todos").cloned().unwrap_or_else(|| json!([])),
        "dags": native.get("dags").cloned().unwrap_or_else(|| json!([])),
        "dagReports": native.get("dagReports").cloned().unwrap_or_else(|| json!([])),
        "swarm": native.get("swarm").cloned().unwrap_or(Value::Null),
        "artifacts": native.get("artifacts").cloned().unwrap_or_else(|| json!([])),
        "hcLanes": native.get("hcLanes").cloned().unwrap_or_else(|| json!([])),
        "recentSubagents": native.get("recentSubagents").cloned().unwrap_or_else(|| json!([])),
        "footer": footer,
        "usingNative": true,
        "rawScreen": raw_screen,
        "pendingPrompt": pending,
        "ts": ts,
    })
}

/// Attempts local `agy_probe.py` enrichment for a local Antigravity terminal.
pub async fn try_local_agy_chat_body(
    address: &str,
    terminal_meta: &Value,
    raw_screen: &str,
    footer: &ScreenFooter,
    fallback_prompt: Value,
    max_turns: &str,
    ts: u64,
) -> Option<Value> {
    let provider = terminal_meta.get("provider").and_then(Value::as_str).unwrap_or("");
    if address.contains('/') || provider != "agy" {
        return None;
    }
    let cwd = terminal_meta.get("cwd").and_then(Value::as_str).unwrap_or("");
    let ws = terminal_meta.get("workspace").and_then(Value::as_str).unwrap_or("");
    let title = terminal_meta.get("title").and_then(Value::as_str).unwrap_or("");
    let fg_pid = terminal_meta.get("fgPid").and_then(Value::as_u64).unwrap_or(0);
    let created_ms = terminal_meta.get("createdMs").and_then(Value::as_u64).unwrap_or(0);
    let native = probe_local_agy_chat(
        cwd, address, fg_pid, created_ms, ws, raw_screen, title, max_turns,
    )
    .await?;
    Some(merge_native_chat_response(
        terminal_meta.clone(),
        native,
        raw_screen,
        footer,
        fallback_prompt,
        ts,
    ))
}
