//! Daemon configuration, fallback `core.id` persistence, initial theme, and prefs helpers.

use std::fs;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};

use gild_omarchy::{static_fallback_tokens, OmarchyPaths, OmarchyThemeWatcher, ThemeTokens};
use rand_core::{OsRng, RngCore};
use serde_json::{json, Value};

use crate::events::now_epoch_ms;
use crate::DaemonError;

pub const APP_VERSION: &str = env!("CARGO_PKG_VERSION");
pub const LEGACY_STATE_VERSION: &str = "0.2.6";

#[derive(Debug, Clone)]
pub struct DaemonConfig {
    pub home_dir: PathBuf,
    pub config_dir: PathBuf,
    pub data_dir: PathBuf,
    pub bind_addr: SocketAddr,
    pub require_e2ee: bool,
    pub hc_bin: Option<PathBuf>,
    pub gild_bin: Option<PathBuf>,
    pub scheduler_enabled: bool,
    pub scheduler_interval_sec: u64,
    pub scheduler_workspaces: Vec<PathBuf>,
    pub relay_url: Option<String>,
    pub relay_token: Option<String>,
    pub host_id: String,
    pub host_label: String,
    pub auto_approve_pairing: bool,
}

impl DaemonConfig {
    #[must_use]
    pub fn with_defaults(home_dir: PathBuf, config_dir: PathBuf, bind_addr: SocketAddr) -> Self {
        let data_dir = config_dir.join("data");
        let require_e2ee = std::env::var("HERDR_REQUIRE_E2EE").ok().as_deref() == Some("1");
        let hc_bin = std::env::var_os("HERDR_HC_BIN")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from);
        let gild_bin = std::env::var_os("HERDR_GILD_BIN")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from);
        let scheduler_enabled = std::env::var("GILD_SCHEDULER_ENABLED").ok().as_deref() == Some("1");
        let scheduler_interval_sec = std::env::var("GILD_SCHEDULER_INTERVAL_SEC")
            .ok()
            .and_then(|v| v.trim().parse::<u64>().ok())
            .unwrap_or(crate::scheduler::DEFAULT_SCHEDULER_INTERVAL_SEC)
            .max(crate::scheduler::MIN_SCHEDULER_INTERVAL_SEC);
        let mut scheduler_workspaces = Vec::new();
        if let Some(raw) = std::env::var_os("GILD_SCHEDULER_WORKSPACES") {
            for ws in std::env::split_paths(&raw) {
                if !ws.as_os_str().is_empty() && !scheduler_workspaces.contains(&ws) {
                    scheduler_workspaces.push(ws);
                }
            }
        }
        Self {
            home_dir,
            config_dir,
            data_dir,
            bind_addr,
            require_e2ee,
            hc_bin,
            gild_bin,
            scheduler_enabled,
            scheduler_interval_sec,
            scheduler_workspaces,
            relay_url: None,
            relay_token: None,
            host_id: "local-host".to_owned(),
            host_label: "gild-host".to_owned(),
            auto_approve_pairing: false,
        }
    }
}

pub(crate) fn load_or_create_fallback_core_id(config_dir: &Path) -> Result<String, DaemonError> {
    let path = config_dir.join("fallback-core-id");
    if let Ok(existing) = fs::read_to_string(&path) {
        let trimmed = existing.trim();
        if trimmed.len() == 32 && trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
            return Ok(trimmed.to_ascii_lowercase());
        }
    }
    let mut raw = [0u8; 16];
    OsRng.fill_bytes(&mut raw);
    let id = hex::encode(raw);
    fs::write(&path, format!("{id}\n"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Err(err) = fs::set_permissions(&path, fs::Permissions::from_mode(0o600)) {
            tracing::debug!(%err, "failed to chmod fallback-core-id");
        }
    }
    Ok(id)
}

pub(crate) fn load_initial_theme(home_dir: &Path) -> ThemeTokens {
    let paths = OmarchyPaths {
        state_current_dir: home_dir
            .join(".local")
            .join("state")
            .join("omarchy")
            .join("current"),
        config_dir: home_dir.join(".config").join("omarchy"),
        xdg_runtime_dir: None,
        hyprland_instance_signature: None,
    };
    OmarchyThemeWatcher::new(paths)
        .ok()
        .and_then(|mut w| w.load_current().ok().flatten())
        .unwrap_or_else(static_fallback_tokens)
}

pub(crate) fn load_prefs_file(data_dir: &Path) -> Value {
    let defaults = json!({
        "theme": "system",
        "defaultAgent": Value::Null,
        "verbose": true,
        "mainAgentIcon": "default",
        "syncHostTheme": false
    });
    let Ok(raw) = fs::read_to_string(data_dir.join("prefs.json")) else {
        return defaults;
    };
    serde_json::from_str::<Value>(&raw).unwrap_or(defaults)
}

pub(crate) fn save_prefs_file(data_dir: &Path, patch: &Value) -> Result<Value, DaemonError> {
    let mut current = load_prefs_file(data_dir);
    if let (Some(dst), Some(src)) = (current.as_object_mut(), patch.as_object()) {
        for (k, v) in src {
            dst.insert(k.clone(), v.clone());
        }
        dst.insert("updatedAt".to_owned(), json!(now_epoch_ms()));
    }
    let path = data_dir.join("prefs.json");
    let tmp = data_dir.join("prefs.json.tmp");
    let bytes = serde_json::to_vec_pretty(&current)
        .map_err(|err| DaemonError::Transport(err.to_string()))?;
    fs::write(&tmp, bytes)?;
    fs::rename(&tmp, &path)?;
    Ok(current)
}
