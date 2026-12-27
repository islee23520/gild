//! Event-driven Omarchy live theme watcher, Hyprland `.socket2.sock` discovery, and WCAG AA clamping.

mod color;
mod hyprland;
mod live;
mod palette;
mod snapshot;
mod toml_parse;
mod watcher;

use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use thiserror::Error;

pub use color::{wcag_contrast_ratio, WCAG_AA_UI_RATIO};
pub use hyprland::{
    discover_live_hyprland_socket, parse_hyprland_event_line, query_hyprland_rounding,
    HyprlandListenerGuard, ReconnectBackoff,
};
pub use live::LiveThemeWatcher;
pub use palette::{parse_and_normalize_colors_toml, static_fallback_tokens};
pub use watcher::OmarchyThemeWatcher;

/// Minimum WCAG 2.1 AA contrast ratio for normal foreground text.
pub const WCAG_AA_TEXT_RATIO: f64 = 4.5;

/// Typed errors emitted by Omarchy theme parsing and watcher discovery.
#[derive(Debug, Error)]
pub enum OmarchyError {
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("invalid color hex: {0}")]
    InvalidHexColor(String),
    #[error("failed to parse theme toml: {0}")]
    ParseToml(String),
    #[error("hyprland socket discovery error: {0}")]
    SocketDiscovery(String),
    #[error("filesystem watch error: {0}")]
    Watch(String),
}

/// Theme brightness mode matching `theme-tokens-v1.schema.json`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ThemeMode {
    Dark,
    Light,
}

/// Origin indicator matching `theme-tokens-v1.schema.json`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ThemeSource {
    Omarchy,
    Static,
    Custom,
}

/// Normalized WCAG AA 4.5:1 `ThemeTokens` v1 payload (`theme-tokens-v1.schema.json`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThemeTokens {
    pub schema_version: u32,
    pub name: String,
    pub generation: u64,
    pub mode: ThemeMode,
    pub bg: String,
    pub chrome: String,
    pub raised: String,
    pub fg: String,
    pub muted: String,
    pub dim: String,
    pub border: String,
    pub accent: String,
    pub accent_fg: String,
    pub secondary: String,
    pub secondary_fg: String,
    pub error: String,
    pub error_fg: String,
    pub green: String,
    pub yellow: String,
    pub ansi: [String; 16],
    pub font_base_size: f64,
    pub radius: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<ThemeSource>,
}

/// SSE envelope for `theme.changed` matching `theme-tokens-v1.schema.json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThemeChangedEvent {
    #[serde(rename = "type")]
    pub event_type: String,
    pub id: String,
    pub ts: u64,
    pub host_core_id: String,
    pub tokens: ThemeTokens,
}

/// Filesystem roots watched by `OmarchyThemeWatcher`.
#[derive(Debug, Clone)]
pub struct OmarchyPaths {
    pub state_current_dir: PathBuf,
    pub config_dir: PathBuf,
    pub xdg_runtime_dir: Option<PathBuf>,
    pub hyprland_instance_signature: Option<String>,
}
