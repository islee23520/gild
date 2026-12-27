//! Public protocol types, error taxonomy, and pure parsers for `gonow-hc`.

use std::path::PathBuf;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use thiserror::Error;

/// Default initial byte credit window for `terminal.attach` (256 KiB).
pub const DEFAULT_ATTACH_CREDIT_BYTES: u32 = 262_144;

/// Default initial reconnect delay for broken-pipe recovery.
pub const DEFAULT_RECONNECT_INITIAL_MS: u64 = 100;

/// Default maximum reconnect backoff delay.
pub const DEFAULT_RECONNECT_MAX_MS: u64 = 5_000;

/// Default maximum reconnect attempts after stream disconnect.
pub const DEFAULT_RECONNECT_MAX_ATTEMPTS: u32 = 5;

/// Typed errors emitted by the `hc` transport and protocol layer.
#[derive(Debug, Error)]
pub enum HcError {
    #[error("hc binary not found: {bin}")]
    HcNotFound { bin: String },
    #[error("framed hello handshake is required before terminal.attach")]
    NeedsFramed,
    #[error("hc rpc error ({code}): {message}")]
    Rpc {
        code: i64,
        message: String,
        kind: Option<String>,
    },
    #[error("hc connect stream disconnected")]
    Disconnected,
    #[error("invalid hc protocol payload: {0}")]
    Protocol(String),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
}

impl HcError {
    /// Returns the wire-v2 error code (`hc_required` when `hc` is missing).
    #[must_use]
    pub fn wire_code(&self) -> &'static str {
        match self {
            Self::HcNotFound { .. } => "hc_required",
            Self::NeedsFramed => "needs_framed",
            Self::Rpc { .. } => "hc_rpc_error",
            Self::Disconnected => "hc_disconnected",
            Self::Protocol(_) => "hc_protocol_error",
            Self::Io(_) => "hc_io_error",
        }
    }

    /// Returns the temporary transition compatibility alias, if applicable.
    #[must_use]
    pub fn compat_code(&self) -> Option<&'static str> {
        match self {
            Self::HcNotFound { .. } => Some("dori_host_required"),
            Self::NeedsFramed
            | Self::Rpc { .. }
            | Self::Disconnected
            | Self::Protocol(_)
            | Self::Io(_) => None,
        }
    }

    /// Returns `true` when an error represents a broken transport worth reconnecting.
    #[must_use]
    pub fn is_disconnect(&self) -> bool {
        match self {
            Self::Disconnected => true,
            Self::Io(err) => matches!(
                err.kind(),
                std::io::ErrorKind::BrokenPipe
                    | std::io::ErrorKind::UnexpectedEof
                    | std::io::ErrorKind::ConnectionReset
                    | std::io::ErrorKind::ConnectionAborted
            ),
            Self::HcNotFound { .. } | Self::NeedsFramed | Self::Rpc { .. } | Self::Protocol(_) => {
                false
            }
        }
    }
}

/// Configuration for spawning `hc connect`.
#[derive(Debug, Clone, Default)]
pub struct HcClientConfig {
    /// Optional binary override (mirrors `HERDR_HC_BIN`).
    pub bin_override: Option<PathBuf>,
}

/// Bounded exponential backoff policy used when `hc connect` disconnects.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ReconnectPolicy {
    pub initial_delay: Duration,
    pub max_delay: Duration,
    pub max_attempts: u32,
}

impl Default for ReconnectPolicy {
    fn default() -> Self {
        Self {
            initial_delay: Duration::from_millis(DEFAULT_RECONNECT_INITIAL_MS),
            max_delay: Duration::from_millis(DEFAULT_RECONNECT_MAX_MS),
            max_attempts: DEFAULT_RECONNECT_MAX_ATTEMPTS,
        }
    }
}

impl ReconnectPolicy {
    /// Returns the backoff delay for a 0-based retry attempt, or `None` once exhausted.
    #[must_use]
    pub fn delay_for_attempt(&self, attempt: u32) -> Option<Duration> {
        if attempt >= self.max_attempts {
            return None;
        }
        let factor = 1u32.checked_shl(attempt).unwrap_or(u32::MAX);
        let scaled = self.initial_delay.saturating_mul(factor);
        Some(scaled.min(self.max_delay))
    }
}

/// Mandatory `hello` request sent immediately after spawning `hc connect`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HelloHandshake {
    pub framed: bool,
}

impl Default for HelloHandshake {
    fn default() -> Self {
        Self { framed: true }
    }
}

/// Stable `hc` core identity returned by `hello` and `server.status`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CoreInfo {
    pub id: String,
    pub name: String,
}

/// Result returned by `hello` handshake.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HelloResult {
    pub generation: u32,
    pub version: String,
    pub core: CoreInfo,
    pub framed: bool,
    pub methods: Vec<String>,
    pub features: Vec<String>,
}

/// Normalized snapshot of `hc server status --json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ServerStatus {
    pub core_id: String,
    pub core_name: String,
    pub version: String,
    pub pid: u32,
    pub uptime_ms: u64,
    pub live: u64,
    pub finished: u64,
}

#[derive(Debug, Deserialize)]
struct RawServerStatus {
    core: CoreInfo,
    version: String,
    pid: u32,
    uptime_ms: u64,
    live: u64,
    finished: u64,
}

/// Parses raw JSON output from `hc server status --json` or `server.status`.
pub fn parse_server_status_json(raw: &str) -> Result<ServerStatus, HcError> {
    let parsed: RawServerStatus = serde_json::from_str(raw)
        .map_err(|err| HcError::Protocol(format!("server.status: {err}")))?;
    server_status_from_raw(parsed)
}

pub(crate) fn parse_server_status_value(value: Value) -> Result<ServerStatus, HcError> {
    let parsed: RawServerStatus = serde_json::from_value(value)
        .map_err(|err| HcError::Protocol(format!("server.status: {err}")))?;
    server_status_from_raw(parsed)
}

fn server_status_from_raw(parsed: RawServerStatus) -> Result<ServerStatus, HcError> {
    if parsed.core.id.is_empty() {
        return Err(HcError::Protocol("server.status missing core.id".to_owned()));
    }
    Ok(ServerStatus {
        core_id: parsed.core.id,
        core_name: parsed.core.name,
        version: parsed.version,
        pid: parsed.pid,
        uptime_ms: parsed.uptime_ms,
        live: parsed.live,
        finished: parsed.finished,
    })
}

/// Options for `terminal.attach`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AttachOptions {
    pub address: String,
    pub cols: u16,
    pub rows: u16,
    pub observe: bool,
    pub initial_credit: u32,
}

impl AttachOptions {
    /// Builds `observe`-default attach options preserving desktop geometry.
    #[must_use]
    pub fn observe_default(address: impl Into<String>, cols: u16, rows: u16) -> Self {
        Self {
            address: address.into(),
            cols,
            rows,
            observe: true,
            initial_credit: DEFAULT_ATTACH_CREDIT_BYTES,
        }
    }
}

/// Framed channel packets exchanged over an active `terminal.attach` stream.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AttachFrame {
    Data(Vec<u8>),
    Resize { cols: u16, rows: u16 },
    Focus(bool),
    Credit(u32),
    Close,
}

/// Events yielded by `events.subscribe`.
#[derive(Debug, Clone, PartialEq)]
pub enum HcEvent {
    Snapshot { terminals: Vec<Value> },
    Event(Value),
    Heartbeat,
    Missed,
}
