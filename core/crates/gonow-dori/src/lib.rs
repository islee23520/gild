//! Unified Direct Bot discovery and idempotent legacy `desktop-sync` migration.

mod avatar;
mod detect;
mod migration;
mod state;

use thiserror::Error;

pub use avatar::{
    detect_avatar_format, read_custom_avatar, read_custom_avatar_meta, CustomAvatar,
    CustomAvatarMeta, MAX_CUSTOM_AVATAR_BYTES, MIN_CUSTOM_AVATAR_BYTES,
};
pub use detect::{detect_dori, DoriDirectModule, DoriInfo, EnvOverride};
pub use migration::{
    default_legacy_app_dir, default_legacy_app_dir_for_platform, migrate_legacy_desktop_sync,
    MigrationOutcome, LEGACY_DESKTOP_SYNC_FILES, MIGRATION_MARKER_NAME,
};
pub use state::{
    load_agent_room_state, load_dori_hc_state, AgentBusMessage, AgentRoom, AgentRoomState,
    DoriHcState, DoriLaneCounts, DoriLaneEntry, DoriRoleEntry, LaneCheckpoint, LaneReport,
    RoomAgent,
};

/// Neutral fallback label when no runtime env, config, or manifest specifies a bot name.
pub const DEFAULT_DIRECT_BOT_LABEL: &str = "Direct Bot";

/// Typed errors emitted by Direct Bot discovery and migration.
#[derive(Debug, Error)]
pub enum DoriError {
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
}
