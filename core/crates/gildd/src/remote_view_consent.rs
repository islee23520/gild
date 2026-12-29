//! Per-machine Remote View opt-in consent store, OS permission probe, and viewer alert helper.

use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::events::now_epoch_ms;
use crate::DaemonError;

pub const REMOTE_TRANSPORT_V1: &str = "e2ee-frame-v1";
const NOTIFY_COOLDOWN_MS: u64 = 60_000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteViewConsent {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default)]
    pub screen_share_enabled: bool,
    #[serde(default)]
    pub remote_control_enabled: bool,
    #[serde(default = "default_true")]
    pub notify_on_connect: bool,
    #[serde(default)]
    pub host_app_installed: bool,
    #[serde(default)]
    pub host_app_kind: String,
    #[serde(default)]
    pub paused_until_ms: u64,
    #[serde(default)]
    pub pause_reason: String,
    #[serde(default)]
    pub updated_at: u64,
}

const fn default_version() -> u32 {
    1
}

const fn default_true() -> bool {
    true
}

impl Default for RemoteViewConsent {
    fn default() -> Self {
        Self {
            version: 1,
            screen_share_enabled: false,
            remote_control_enabled: false,
            notify_on_connect: true,
            host_app_installed: false,
            host_app_kind: default_host_app_kind().to_owned(),
            paused_until_ms: 0,
            pause_reason: String::new(),
            updated_at: 0,
        }
    }
}

impl RemoteViewConsent {
    #[must_use]
    pub fn is_takeover_paused(&self, now_ms: u64) -> bool {
        self.paused_until_ms > now_ms
    }
}

#[must_use]
pub fn current_platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "darwin"
    } else if cfg!(target_os = "windows") {
        "win32"
    } else {
        "linux"
    }
}

#[must_use]
pub fn default_host_app_kind() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos-app"
    } else if cfg!(target_os = "windows") {
        "windows-tray-session"
    } else {
        "omarchy-user-service"
    }
}

#[must_use]
pub fn consent_file_path(home_dir: &Path) -> PathBuf {
    if let Some(custom) = env::var_os("GILD_REMOTE_CONSENT_FILE").filter(|v| !v.is_empty()) {
        return PathBuf::from(custom);
    }
    home_dir
        .join(".config")
        .join("gild-remote")
        .join("consent.json")
}

#[must_use]
pub fn load_consent(home_dir: &Path) -> RemoteViewConsent {
    let path = consent_file_path(home_dir);
    let Ok(raw) = fs::read_to_string(&path) else {
        return RemoteViewConsent::default();
    };
    serde_json::from_str::<RemoteViewConsent>(&raw).unwrap_or_default()
}

pub fn save_consent(
    home_dir: &Path,
    consent: &RemoteViewConsent,
) -> Result<RemoteViewConsent, DaemonError> {
    let path = consent_file_path(home_dir);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut next = consent.clone();
    next.version = 1;
    if next.host_app_kind.trim().is_empty() {
        next.host_app_kind = default_host_app_kind().to_owned();
    }
    next.updated_at = now_epoch_ms();
    let tmp = path.with_extension("json.tmp");
    let bytes = serde_json::to_vec_pretty(&next)
        .map_err(|err| DaemonError::Transport(err.to_string()))?;
    fs::write(&tmp, bytes)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Err(err) = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600)) {
            tracing::debug!(%err, "failed to chmod consent.json");
        }
    }
    fs::rename(&tmp, &path)?;
    Ok(next)
}

#[must_use]
pub fn detect_host_app_installed(home_dir: &Path) -> bool {
    if cfg!(target_os = "macos") {
        home_dir.join("Applications").join("GildHost.app").is_dir()
            || Path::new("/Applications/GildHost.app").is_dir()
    } else if cfg!(target_os = "windows") {
        home_dir
            .join(".local")
            .join("share")
            .join("gild-remote")
            .join("gild-remote-tray.ps1")
            .is_file()
    } else {
        home_dir
            .join(".config")
            .join("systemd")
            .join("user")
            .join("gild-remote-host.service")
            .is_file()
    }
}

#[must_use]
pub fn platform_setup_hint() -> &'static str {
    if cfg!(target_os = "macos") {
        "GildHost.app 메뉴바에서 '이 Mac 화면 공유 허용' 및 화면 기록/손쉬운 사용 권한을 켜거나 `gildd remote-view enable`을 실행하세요."
    } else if cfg!(target_os = "windows") {
        "로그인 세션 트레이(install-remote-host.ps1)에서 '이 PC 화면 공유 허용'을 켜거나 `gildd remote-view enable`을 실행하세요."
    } else {
        "Omarchy 사용자 서비스(install-remote-host.sh) 또는 `gildd remote-view enable`으로 화면 공유를 허용하세요."
    }
}

#[must_use]
pub fn build_remote_view_status(home_dir: &Path) -> Value {
    let mut consent = load_consent(home_dir);
    let installed = consent.host_app_installed || detect_host_app_installed(home_dir);
    consent.host_app_installed = installed;
    let now = now_epoch_ms();
    let paused = consent.is_takeover_paused(now);
    let (state, code) = if !consent.screen_share_enabled {
        ("consent_required", "consent_required")
    } else if paused {
        ("user_intervened", "user_intervened")
    } else {
        ("ready", "ready")
    };
    json!({
        "ok": consent.screen_share_enabled && !paused,
        "state": state,
        "code": code,
        "platform": current_platform(),
        "transport": REMOTE_TRANSPORT_V1,
        "supportedTransports": [REMOTE_TRANSPORT_V1],
        "signalingReady": false,
        "consent": consent,
        "takeoverPaused": paused,
        "hostAppInstalled": installed,
        "hostAppKind": default_host_app_kind(),
        "setupHint": platform_setup_hint(),
        "setupCmd": "gildd remote-view enable",
        "controlCmd": "gildd remote-view enable --control",
    })
}

pub fn maybe_notify_viewer(home_dir: &Path, consent: &RemoteViewConsent, viewer: &str) {
    if !consent.notify_on_connect {
        return;
    }
    let stamp = home_dir
        .join(".config")
        .join("gild-remote")
        .join(".last-notify");
    let now = now_epoch_ms();
    if let Ok(prev) = fs::read_to_string(&stamp) {
        if let Ok(ts) = prev.trim().parse::<u64>() {
            if now.saturating_sub(ts) < NOTIFY_COOLDOWN_MS {
                return;
            }
        }
    }
    if let Some(parent) = stamp.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let _ = fs::write(&stamp, now.to_string());
    let msg = format!("원격 기기({viewer})가 이 머신의 화면을 보고 있습니다.");
    if cfg!(target_os = "macos") {
        let script = format!("display notification \"{msg}\" with title \"Gild Remote View\"");
        let _ = Command::new("osascript").args(["-e", &script]).spawn();
    } else if cfg!(target_os = "linux") {
        let _ = Command::new("notify-send")
            .args(["Gild Remote View", &msg])
            .spawn();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn consent_defaults_fail_closed_and_roundtrips() {
        let td = tempfile::tempdir().ok();
        assert!(td.is_some());
        if let Some(dir) = td {
            let initial = load_consent(dir.path());
            assert!(!initial.screen_share_enabled);
            assert!(!initial.remote_control_enabled);
            let mut updated = initial;
            updated.screen_share_enabled = true;
            updated.remote_control_enabled = true;
            let saved = save_consent(dir.path(), &updated);
            assert!(saved.is_ok());
            let loaded = load_consent(dir.path());
            assert!(loaded.screen_share_enabled);
            assert!(loaded.remote_control_enabled);
            assert!(loaded.updated_at > 0);
            assert!(!loaded.is_takeover_paused(now_epoch_ms()));
            let mut paused = loaded;
            paused.paused_until_ms = now_epoch_ms() + 15_000;
            paused.pause_reason = "human_takeover".to_owned();
            assert!(save_consent(dir.path(), &paused).is_ok());
            let st = build_remote_view_status(dir.path());
            assert_eq!(st.get("code").and_then(Value::as_str), Some("user_intervened"));
            assert_eq!(st.get("takeoverPaused").and_then(Value::as_bool), Some(true));
        }
    }
}
