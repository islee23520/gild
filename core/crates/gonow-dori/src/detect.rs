use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::avatar::{read_custom_avatar, read_custom_avatar_meta, CustomAvatar, CustomAvatarMeta};
use crate::state::{load_agent_room_state, load_dori_hc_state, AgentRoomState, DoriHcState};
use crate::{DoriError, DEFAULT_DIRECT_BOT_LABEL};

/// Process environment overrides checked before `~/.dori/env`, `config.json`, and `*manifest*.json`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct EnvOverride {
    pub dori_bot_name: Option<String>,
    pub bot_name: Option<String>,
}

impl EnvOverride {
    /// Reads `DORI_BOT_NAME` and `BOT_NAME` from the current process environment.
    #[must_use]
    pub fn from_process_env() -> Self {
        Self {
            dori_bot_name: std::env::var("DORI_BOT_NAME").ok(),
            bot_name: std::env::var("BOT_NAME").ok(),
        }
    }

    fn resolve(&self) -> Option<String> {
        non_empty_trimmed(self.dori_bot_name.as_deref())
            .or_else(|| non_empty_trimmed(self.bot_name.as_deref()))
    }
}

/// Detected Direct Bot metadata matching `dori-bridge.mjs` and `dori-client.js`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DoriInfo {
    pub detected: bool,
    pub label: String,
    pub inbox: PathBuf,
    pub outbox: PathBuf,
    pub roles: BTreeMap<String, String>,
    pub roles_mtime_ms: u64,
    pub lane_ids: Vec<String>,
    pub lane_keys: Vec<String>,
}

/// Unified Direct Bot module operating strictly on local filesystem state with zero outbound HTTP calls.
#[derive(Debug, Clone)]
pub struct DoriDirectModule {
    home_dir: PathBuf,
    env_override: EnvOverride,
}

impl DoriDirectModule {
    /// Creates a Direct Bot module rooted at `home_dir` with explicit environment overrides.
    #[must_use]
    pub fn new(home_dir: impl Into<PathBuf>, env_override: EnvOverride) -> Self {
        Self {
            home_dir: home_dir.into(),
            env_override,
        }
    }

    /// Creates a Direct Bot module rooted at `home_dir` using the current process environment.
    #[must_use]
    pub fn from_process_env(home_dir: impl Into<PathBuf>) -> Self {
        Self::new(home_dir, EnvOverride::from_process_env())
    }

    /// Returns the configured home directory.
    #[must_use]
    pub fn home_dir(&self) -> &Path {
        &self.home_dir
    }

    /// Returns the `.dori` root directory under `home_dir`.
    #[must_use]
    pub fn dori_dir(&self) -> PathBuf {
        self.home_dir.join(".dori")
    }

    /// Detects Direct Bot installation with zero outbound HTTP calls.
    /// Returns `Ok(None)` cleanly when `.dori` or required state/inbound files are absent.
    pub fn detect(&self) -> Result<Option<DoriInfo>, DoriError> {
        detect_dori(&self.home_dir, &self.env_override)
    }

    /// Reads custom avatar metadata from `~/.dori/assets/custom-avatar.*`.
    pub fn read_custom_avatar_meta(&self) -> Result<CustomAvatarMeta, DoriError> {
        read_custom_avatar_meta(&self.home_dir)
    }

    /// Reads custom avatar image bytes and metadata from `~/.dori/assets/custom-avatar.*`.
    pub fn read_custom_avatar(&self) -> Result<Option<CustomAvatar>, DoriError> {
        read_custom_avatar(&self.home_dir)
    }

    /// Loads live `roles.json` and `state/lanes/*.json` HC session state.
    #[must_use]
    pub fn load_hc_state(&self) -> DoriHcState {
        load_dori_hc_state(&self.home_dir)
    }

    /// Loads shared Agent Room config, state, and bus message tail.
    #[must_use]
    pub fn load_agent_room_state(&self) -> AgentRoomState {
        load_agent_room_state(&self.home_dir)
    }
}

/// Detects Direct Bot installation under `home_dir/.dori` with zero outbound HTTP calls.
/// Returns `Ok(None)` cleanly when `.dori` or required state/inbound files are absent.
pub fn detect_dori(
    home_dir: &Path,
    env_override: &EnvOverride,
) -> Result<Option<DoriInfo>, DoriError> {
    let dori_dir = home_dir.join(".dori");
    let state_dir = dori_dir.join("state");
    if !state_dir.is_dir() {
        return Ok(None);
    }

    let inbox_dir = dori_dir.join("inbox");
    let state_inbound = state_dir.join("gemini-mcp-inbound.jsonl");
    let inbox_inbound = inbox_dir.join("gemini-mcp-inbound.jsonl");
    let bin_scripts = find_bin_inbound_scripts(&dori_dir);

    let has_inbound = !bin_scripts.is_empty() || state_inbound.is_file() || inbox_inbound.is_file();
    if !has_inbound {
        return Ok(None);
    }

    let inbox = resolve_inbox_path(&bin_scripts, &state_inbound, &inbox_inbound);
    let outbox = state_dir.join("gemini-mcp-outbox.jsonl");
    let label = resolve_bot_label(&dori_dir, env_override);
    let (roles, roles_mtime_ms) = load_roles_map(&dori_dir);
    let (lane_ids, lane_keys) = load_open_lanes(&state_dir);

    Ok(Some(DoriInfo {
        detected: true,
        label,
        inbox,
        outbox,
        roles,
        roles_mtime_ms,
        lane_ids,
        lane_keys,
    }))
}

pub(crate) fn file_mtime_ms(path: &Path) -> u64 {
    fs::metadata(path)
        .ok()
        .and_then(|meta| meta.modified().ok())
        .and_then(|modified| modified.duration_since(UNIX_EPOCH).ok())
        .and_then(|dur| u64::try_from(dur.as_millis()).ok())
        .unwrap_or(0)
}

pub(crate) fn read_lossy_string(path: &Path) -> Option<String> {
    fs::read(path)
        .ok()
        .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
}

fn non_empty_trimmed(raw: Option<&str>) -> Option<String> {
    raw.map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

fn find_bin_inbound_scripts(dori_dir: &Path) -> Vec<PathBuf> {
    let bin_dir = dori_dir.join("bin");
    let Ok(entries) = fs::read_dir(&bin_dir) else {
        return Vec::new();
    };
    let mut matched: Vec<(String, PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        if name.contains("-mcp-inbound.") {
            matched.push((name, entry.path()));
        }
    }
    matched.sort_by(|a, b| a.0.cmp(&b.0));
    matched.into_iter().map(|(_, path)| path).collect()
}

fn resolve_inbox_path(
    bin_scripts: &[PathBuf],
    state_inbound: &Path,
    inbox_inbound: &Path,
) -> PathBuf {
    for script in bin_scripts {
        if let Some(content) = read_lossy_string(script) {
            if content.contains("state") && content.contains("gemini-mcp-inbound.jsonl") {
                return state_inbound.to_path_buf();
            }
            if content.contains("inbox") && content.contains("gemini-mcp-inbound.jsonl") {
                return inbox_inbound.to_path_buf();
            }
        }
    }
    if state_inbound.is_file() || !inbox_inbound.is_file() {
        state_inbound.to_path_buf()
    } else {
        inbox_inbound.to_path_buf()
    }
}

fn resolve_bot_label(dori_dir: &Path, env_override: &EnvOverride) -> String {
    if let Some(label) = env_override.resolve() {
        return label;
    }
    if let Some(label) = resolve_label_from_env_file(&dori_dir.join("env")) {
        return label;
    }
    if let Some(label) = resolve_label_from_config(&dori_dir.join("config.json")) {
        return label;
    }
    if let Some(label) = resolve_label_from_manifests(dori_dir) {
        return label;
    }
    DEFAULT_DIRECT_BOT_LABEL.to_owned()
}

fn resolve_label_from_env_file(env_path: &Path) -> Option<String> {
    if !env_path.is_file() {
        return None;
    }
    let content = read_lossy_string(env_path)?;
    let mut dori_bot_name: Option<String> = None;
    let mut bot_name: Option<String> = None;

    for raw_line in content.lines() {
        let mut line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some(rest) = line.strip_prefix("export") {
            if rest.chars().next().is_some_and(char::is_whitespace) {
                line = rest.trim_start();
            }
        }
        let Some((raw_key, raw_val)) = line.split_once('=') else {
            continue;
        };
        let key = raw_key.trim();
        if key != "DORI_BOT_NAME" && key != "BOT_NAME" {
            continue;
        }
        let mut val = raw_val.trim();
        if val.len() >= 2 {
            let bytes = val.as_bytes();
            let first = bytes[0];
            let last = bytes[bytes.len() - 1];
            if first == last && (first == b'\'' || first == b'"') {
                val = val[1..val.len() - 1].trim();
            }
        }
        if val.is_empty() {
            continue;
        }
        if key == "DORI_BOT_NAME" {
            dori_bot_name = Some(val.to_owned());
        } else {
            bot_name = Some(val.to_owned());
        }
    }

    dori_bot_name.or(bot_name)
}

fn resolve_label_from_config(config_path: &Path) -> Option<String> {
    if !config_path.is_file() {
        return None;
    }
    let raw = read_lossy_string(config_path)?;
    let parsed: Value = match serde_json::from_str(&raw) {
        Ok(val) => val,
        Err(err) => {
            tracing::warn!(
                path = %config_path.display(),
                error = %err,
                "skipping corrupt Direct Bot config.json"
            );
            return None;
        }
    };
    let obj = parsed.as_object()?;
    for key in ["botName", "displayName", "name", "label"] {
        if let Some(label) = obj
            .get(key)
            .and_then(Value::as_str)
            .and_then(|s| non_empty_trimmed(Some(s)))
        {
            return Some(label);
        }
    }
    None
}

fn resolve_label_from_manifests(dori_dir: &Path) -> Option<String> {
    let entries = fs::read_dir(dori_dir).ok()?;
    let mut manifests: Vec<(String, PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        if name.contains("manifest") && name.ends_with(".json") && entry.path().is_file() {
            manifests.push((name, entry.path()));
        }
    }
    manifests.sort_by(|a, b| a.0.cmp(&b.0));

    for (_, path) in manifests {
        let Some(raw) = read_lossy_string(&path) else {
            continue;
        };
        let parsed: Value = match serde_json::from_str(&raw) {
            Ok(val) => val,
            Err(err) => {
                tracing::warn!(
                    path = %path.display(),
                    error = %err,
                    "skipping corrupt Direct Bot manifest"
                );
                continue;
            }
        };
        let Some(obj) = parsed.as_object() else {
            continue;
        };
        let bot_user_name = obj
            .get("features")
            .and_then(Value::as_object)
            .and_then(|ft| ft.get("bot_user"))
            .and_then(Value::as_object)
            .and_then(|bu| bu.get("display_name"))
            .and_then(json_scalar_non_empty);
        if let Some(label) = bot_user_name {
            return Some(label);
        }
        let display_name = obj
            .get("display_information")
            .and_then(Value::as_object)
            .and_then(|di| di.get("name"))
            .and_then(json_scalar_non_empty);
        if let Some(label) = display_name {
            return Some(label);
        }
    }
    None
}

fn json_scalar_non_empty(val: &Value) -> Option<String> {
    match val {
        Value::String(s) => non_empty_trimmed(Some(s)),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        Value::Null | Value::Array(_) | Value::Object(_) => None,
    }
}

fn load_roles_map(dori_dir: &Path) -> (BTreeMap<String, String>, u64) {
    let roles_path = dori_dir.join("roles.json");
    if !roles_path.is_file() {
        return (BTreeMap::new(), 0);
    }
    let mtime_ms = file_mtime_ms(&roles_path);
    let Some(raw) = read_lossy_string(&roles_path) else {
        return (BTreeMap::new(), mtime_ms);
    };
    let parsed: Value = match serde_json::from_str(&raw) {
        Ok(val) => val,
        Err(err) => {
            tracing::warn!(
                path = %roles_path.display(),
                error = %err,
                "skipping corrupt Direct Bot roles.json"
            );
            return (BTreeMap::new(), mtime_ms);
        }
    };
    let Some(obj) = parsed.as_object() else {
        return (BTreeMap::new(), mtime_ms);
    };

    let mut roles = BTreeMap::new();
    for (rk, rv) in obj {
        let raw_ref = if let Some(ro) = rv.as_object() {
            ro.get("ref")
                .and_then(json_scalar_non_empty)
                .or_else(|| ro.get("id").and_then(json_scalar_non_empty))
                .or_else(|| ro.get("address").and_then(json_scalar_non_empty))
                .unwrap_or_default()
        } else {
            json_scalar_non_empty(rv).unwrap_or_default()
        };
        let stripped = raw_ref
            .split_once(':')
            .map_or(raw_ref.as_str(), |(_, tail)| tail)
            .trim()
            .to_owned();
        roles.insert(rk.trim().to_owned(), stripped);
    }
    (roles, mtime_ms)
}

fn load_open_lanes(state_dir: &Path) -> (Vec<String>, Vec<String>) {
    let lanes_dir = state_dir.join("lanes");
    let Ok(entries) = fs::read_dir(&lanes_dir) else {
        return (Vec::new(), Vec::new());
    };
    let mut files: Vec<(String, PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') || !name.ends_with(".json") || !entry.path().is_file() {
            continue;
        }
        files.push((name, entry.path()));
    }
    files.sort_by(|a, b| a.0.cmp(&b.0));

    let mut lane_ids = Vec::new();
    let mut lane_keys = Vec::new();

    for (name, path) in files {
        let Some(raw) = read_lossy_string(&path) else {
            continue;
        };
        let Ok(parsed) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        let Some(obj) = parsed.as_object() else {
            continue;
        };
        let status = obj
            .get("status")
            .and_then(json_scalar_non_empty)
            .unwrap_or_default()
            .to_ascii_lowercase();
        if status == "closed" || status == "done" {
            continue;
        }
        let stem = name.strip_suffix(".json").unwrap_or(&name);
        let key = obj
            .get("key")
            .and_then(json_scalar_non_empty)
            .unwrap_or_else(|| stem.trim().to_owned());
        if !key.is_empty() {
            lane_keys.push(key);
        }
        let raw_id = obj
            .get("sessionRef")
            .and_then(Value::as_object)
            .and_then(|sr| sr.get("id"))
            .and_then(json_scalar_non_empty)
            .or_else(|| obj.get("pane").and_then(json_scalar_non_empty))
            .or_else(|| obj.get("paneId").and_then(json_scalar_non_empty))
            .unwrap_or_default();
        let rid = raw_id
            .split_once(':')
            .map_or(raw_id.as_str(), |(_, tail)| tail)
            .trim()
            .to_owned();
        if !rid.is_empty() {
            lane_ids.push(rid);
        }
    }

    (lane_ids, lane_keys)
}
