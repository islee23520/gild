//! Per-route `TransportAdapter`, `doriface-host` runtime readiness probe, and `core.id` dedup.

use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Transport classification exposed on `/api/hosts`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TransportKind {
    Local,
    Doriface,
    Relay,
}

/// Runtime readiness status of an optional local `doriface-host` backend.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DorifaceStatus {
    Connected,
    Stopped,
    Unpaired,
    Revoked,
    Absent,
}

impl DorifaceStatus {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Connected => "connected",
            Self::Stopped => "stopped",
            Self::Unpaired => "unpaired",
            Self::Revoked => "revoked",
            Self::Absent => "absent",
        }
    }

    #[must_use]
    pub const fn is_healthy(self) -> bool {
        matches!(self, Self::Connected)
    }
}

/// Machine descriptor deduplicated strictly by `host_core_id`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MachineEndpoint {
    pub host_core_id: String,
    pub label: String,
    pub transport: TransportKind,
    pub healthy: bool,
    pub latency_ms: u32,
}

/// Per-route classification used by `TransportRouter`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RouteKind {
    OwnerHcOnMachine,
    RemoteMobileClient,
    LocalLoopback,
}

/// Per-route transport adapter abstraction.
pub trait TransportAdapter: Send + Sync {
    fn kind(&self) -> TransportKind;
    fn is_healthy(&self) -> bool;
    fn list_machines(&self) -> Vec<MachineEndpoint>;
}

/// Adapter preserving live `doriface-host` backend for owner `hc --on` routes.
#[derive(Debug, Clone)]
pub struct DorifaceCompatTransport {
    healthy: bool,
    machines: Vec<MachineEndpoint>,
}

impl DorifaceCompatTransport {
    #[must_use]
    pub fn new(healthy: bool, machines: Vec<MachineEndpoint>) -> Self {
        Self { healthy, machines }
    }
}

impl TransportAdapter for DorifaceCompatTransport {
    fn kind(&self) -> TransportKind {
        TransportKind::Doriface
    }

    fn is_healthy(&self) -> bool {
        self.healthy
    }

    fn list_machines(&self) -> Vec<MachineEndpoint> {
        self.machines.clone()
    }
}

/// Adapter serving Zero-Doriterm external/mobile clients via outbound WSS relay tunnel.
#[derive(Debug, Clone)]
pub struct GonowRelayTransport {
    healthy: bool,
    machines: Vec<MachineEndpoint>,
}

impl GonowRelayTransport {
    #[must_use]
    pub fn new(healthy: bool, machines: Vec<MachineEndpoint>) -> Self {
        Self { healthy, machines }
    }
}

impl TransportAdapter for GonowRelayTransport {
    fn kind(&self) -> TransportKind {
        TransportKind::Relay
    }

    fn is_healthy(&self) -> bool {
        self.healthy
    }

    fn list_machines(&self) -> Vec<MachineEndpoint> {
        self.machines.clone()
    }
}

/// Per-route transport selector and `hc core.id` deduplicator.
#[derive(Debug, Clone)]
pub struct TransportRouter {
    doriface: Option<DorifaceCompatTransport>,
    relay: GonowRelayTransport,
}

impl TransportRouter {
    #[must_use]
    pub fn new(doriface: Option<DorifaceCompatTransport>, relay: GonowRelayTransport) -> Self {
        Self { doriface, relay }
    }

    #[must_use]
    pub fn select_route(&self, route: RouteKind) -> TransportKind {
        match route {
            RouteKind::OwnerHcOnMachine => match &self.doriface {
                Some(adapter) if adapter.is_healthy() => adapter.kind(),
                Some(_) | None => self.relay.kind(),
            },
            RouteKind::RemoteMobileClient => self.relay.kind(),
            RouteKind::LocalLoopback => TransportKind::Local,
        }
    }

    /// Merges machines from all adapters strictly by `host_core_id`, keeping the fastest healthy route.
    #[must_use]
    pub fn deduplicated_machines(&self) -> Vec<MachineEndpoint> {
        let mut by_core: BTreeMap<String, MachineEndpoint> = BTreeMap::new();
        let doriface_list = self
            .doriface
            .as_ref()
            .map(TransportAdapter::list_machines)
            .unwrap_or_default();
        for candidate in doriface_list
            .into_iter()
            .chain(self.relay.list_machines())
        {
            if candidate.host_core_id.is_empty() {
                continue;
            }
            match by_core.get(&candidate.host_core_id) {
                Some(existing) if !should_replace(existing, &candidate) => {}
                Some(_) | None => {
                    by_core.insert(candidate.host_core_id.clone(), candidate);
                }
            }
        }
        by_core.into_values().collect()
    }
}

fn should_replace(existing: &MachineEndpoint, candidate: &MachineEndpoint) -> bool {
    match (existing.healthy, candidate.healthy) {
        (false, true) => true,
        (true, false) => false,
        (true, true) | (false, false) => candidate.latency_ms < existing.latency_ms,
    }
}

/// Probes live `doriface-host` runtime readiness (not just binary presence on `PATH`).
#[must_use]
pub fn probe_doriface_status(home_dir: &Path, path_env: Option<&OsStr>) -> DorifaceStatus {
    let doriface_dir = home_dir.join(".doriface");
    let dori_dir = home_dir.join(".dori");

    for status_file in [
        doriface_dir.join("status.json"),
        dori_dir.join("doriface-status.json"),
    ] {
        if let Some(status) = read_status_json(&status_file) {
            return status;
        }
    }

    for sock in [
        doriface_dir.join("host.sock"),
        dori_dir.join("doriface.sock"),
    ] {
        if sock.exists() {
            return if is_socket_live(&sock) {
                DorifaceStatus::Connected
            } else {
                DorifaceStatus::Stopped
            };
        }
    }

    let has_config = doriface_dir.join("config.json").is_file()
        || doriface_dir.join("paired").exists()
        || doriface_dir.join("state.json").is_file();
    if has_config {
        return DorifaceStatus::Stopped;
    }

    if doriface_dir.is_dir() || has_binary_on_path("doriface-host", path_env) {
        return DorifaceStatus::Unpaired;
    }

    DorifaceStatus::Absent
}

fn read_status_json(path: &Path) -> Option<DorifaceStatus> {
    let raw = fs::read_to_string(path).ok()?;
    let val: Value = serde_json::from_str(&raw).ok()?;
    let obj = val.as_object()?;
    if obj.get("revoked").and_then(Value::as_bool) == Some(true) {
        return Some(DorifaceStatus::Revoked);
    }
    if let Some(s) = obj.get("status").and_then(Value::as_str) {
        return match s.trim().to_ascii_lowercase().as_str() {
            "connected" | "ready" | "online" => Some(DorifaceStatus::Connected),
            "stopped" | "offline" | "down" => Some(DorifaceStatus::Stopped),
            "unpaired" | "pending" => Some(DorifaceStatus::Unpaired),
            "revoked" => Some(DorifaceStatus::Revoked),
            "absent" => Some(DorifaceStatus::Absent),
            _ => None,
        };
    }
    if obj.get("paired").and_then(Value::as_bool) == Some(false) {
        return Some(DorifaceStatus::Unpaired);
    }
    match obj.get("connected").and_then(Value::as_bool) {
        Some(true) => Some(DorifaceStatus::Connected),
        Some(false) => Some(DorifaceStatus::Stopped),
        None => None,
    }
}

#[cfg(unix)]
fn is_socket_live(path: &Path) -> bool {
    std::os::unix::net::UnixStream::connect(path).is_ok()
}

#[cfg(not(unix))]
fn is_socket_live(_path: &Path) -> bool {
    false
}

fn has_binary_on_path(bin: &str, path_env: Option<&OsStr>) -> bool {
    let Some(raw) = path_env else {
        return false;
    };
    std::env::split_paths(raw).any(|dir| {
        if dir.as_os_str().is_empty() {
            return false;
        }
        let candidate = dir.join(bin);
        if candidate.is_file() {
            return true;
        }
        #[cfg(windows)]
        {
            return dir.join(format!("{bin}.exe")).is_file();
        }
        #[cfg(not(windows))]
        {
            false
        }
    })
}
