//! UniFFI record and error definitions shared across iOS and Android bindings.

use thiserror::Error;

#[derive(Debug, Clone, PartialEq, Eq, Error, uniffi::Error)]
pub enum GildClientError {
    #[error("invalid URL: {detail}")]
    InvalidUrl { detail: String },
    #[error("invalid input: {detail}")]
    InvalidInput { detail: String },
    #[error("transport error: {detail}")]
    Transport { detail: String },
    #[error("HTTP {status}: {detail}")]
    HttpStatus { status: u16, detail: String },
    #[error("decode error: {detail}")]
    Decode { detail: String },
    #[error("crypto error: {detail}")]
    Crypto { detail: String },
    #[error("E2EE v2 required: {detail}")]
    E2eeRequired { detail: String },
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct GildHealth {
    pub ok: bool,
    pub version: String,
    pub core_id: String,
    pub e2ee_supported: bool,
    pub e2ee_version: String,
    pub e2ee_safety_code: String,
    pub e2ee_pub_key: String,
    pub hc_connected: bool,
    pub host_connected: bool,
    pub direct_bot_detected: bool,
    pub require_e2ee: bool,
    pub capabilities: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct GildSession {
    pub address: String,
    pub machine: Option<String>,
    pub name: String,
    pub workspace: String,
    pub tab_label: String,
    pub display_name: String,
    pub session_title: String,
    pub title: String,
    pub cwd: String,
    pub provider: String,
    pub status: String,
    pub parent: Option<String>,
    pub is_agent: bool,
    pub is_sub_agent: bool,
    pub is_direct_bot: bool,
    pub is_pinned: bool,
    pub fg_pid: u64,
    pub created_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct GildSpaceGroup {
    pub space: String,
    pub monogram: String,
    pub total_count: u32,
    pub working_count: u32,
    pub blocked_count: u32,
    pub sessions: Vec<GildSession>,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct GildChatTurn {
    pub role: String,
    pub text: String,
    pub at: String,
    pub model: String,
    pub work_summary: String,
    pub source: String,
    pub sender: String,
    pub external: bool,
    pub provisional: bool,
}

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct GildDagNode {
    pub id: String,
    pub label: String,
    pub status: String,
    pub wave: u32,
    pub route: String,
    pub model: String,
    pub mode: String,
    pub deps: Vec<String>,
    pub elapsed_sec: Option<f64>,
    pub error: String,
    pub preview: String,
}

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct GildDagRun {
    pub key: String,
    pub name: String,
    pub kind: String,
    pub phase: String,
    pub status: String,
    pub total: u32,
    pub running_count: u32,
    pub completed_count: u32,
    pub failed_count: u32,
    pub pending_count: u32,
    pub updated_at: String,
    pub nodes: Vec<GildDagNode>,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct GildStateSnapshot {
    pub version: String,
    pub core_id: String,
    pub e2ee_version: String,
    pub hc_connected: bool,
    pub host_connected: bool,
    pub ts: u64,
    pub sessions: Vec<GildSession>,
    pub root_agents: Vec<GildSession>,
    pub blocked: Vec<GildSession>,
    pub spaces: Vec<GildSpaceGroup>,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct GildKeypair {
    pub suite: String,
    pub public_key_b64url: String,
    pub secret_key_b64url: String,
    pub safety_code: String,
}
