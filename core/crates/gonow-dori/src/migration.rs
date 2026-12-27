use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::Value;

use crate::DoriError;

/// Legacy `herdr-app/data/chat-layout/*.json` files migrated once by `migrate_legacy_desktop_sync`.
pub const LEGACY_DESKTOP_SYNC_FILES: &[&str] = &[
    "prefs.json",
    "pinned.json",
    "personas.json",
    "sidebar-state.json",
    "default-agent.json",
];

/// Marker filename written into `target_state_dir` after a completed v1 migration.
pub const MIGRATION_MARKER_NAME: &str = ".migrated-v1";

/// Result of one-time idempotent migration from legacy `herdr-app/data/chat-layout/*.json`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MigrationOutcome {
    Migrated {
        backup_dir: PathBuf,
        marker_path: PathBuf,
        migrated_files: Vec<String>,
        skipped_corrupt: Vec<String>,
    },
    AlreadyMigrated {
        marker_path: PathBuf,
    },
    NoLegacyData,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct MigrationMarkerReceipt<'a> {
    version: u32,
    migrated_at_ms: u64,
    source_dir: String,
    backup_dir: String,
    migrated_files: &'a [String],
    skipped_corrupt: &'a [String],
}

/// Resolves the default legacy `herdr-app` directory for the current OS:
/// - Windows: `%APPDATA%\herdr-app` (fallback: `<home_dir>\herdr-app`)
/// - Unix/macOS: `<home_dir>/.config/herdr-app`
#[must_use]
pub fn default_legacy_app_dir(home_dir: &Path, appdata_env: Option<&Path>) -> PathBuf {
    default_legacy_app_dir_for_platform(cfg!(windows), home_dir, appdata_env)
}

/// Platform-parameterized resolver for cross-OS unit testing.
#[must_use]
pub fn default_legacy_app_dir_for_platform(
    is_windows: bool,
    home_dir: &Path,
    appdata_env: Option<&Path>,
) -> PathBuf {
    if is_windows {
        let base = appdata_env
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(home_dir);
        base.join("herdr-app")
    } else {
        home_dir.join(".config").join("herdr-app")
    }
}

/// Performs one-time idempotent migration with timestamped backup snapshot and `.migrated-v1` marker.
///
/// Accepts either the `herdr-app` root directory (containing `data/chat-layout/*.json`) or the
/// `data/chat-layout` directory directly. Succeeds as a clean `NoLegacyData` no-op when no legacy
/// directory or known state files exist (Zero-Doriterm hosts).
pub fn migrate_legacy_desktop_sync(
    legacy_app_dir: &Path,
    target_state_dir: &Path,
) -> Result<MigrationOutcome, DoriError> {
    let marker_path = target_state_dir.join(MIGRATION_MARKER_NAME);
    if marker_path.is_file() {
        return Ok(MigrationOutcome::AlreadyMigrated { marker_path });
    }

    let Some(data_dir) = resolve_legacy_data_dir(legacy_app_dir) else {
        return Ok(MigrationOutcome::NoLegacyData);
    };

    let present_files: Vec<&str> = LEGACY_DESKTOP_SYNC_FILES
        .iter()
        .copied()
        .filter(|name| data_dir.join(name).is_file())
        .collect();

    if present_files.is_empty() {
        return Ok(MigrationOutcome::NoLegacyData);
    }

    fs::create_dir_all(target_state_dir)?;
    let now_ms = now_unix_ms();
    let backup_dir = allocate_backup_dir(target_state_dir, now_ms)?;

    let mut migrated_files = Vec::new();
    let mut skipped_corrupt = Vec::new();

    for filename in present_files {
        let src_path = data_dir.join(filename);
        let raw_bytes = fs::read(&src_path)?;
        fs::write(backup_dir.join(filename), &raw_bytes)?;

        match parse_legacy_json(&raw_bytes) {
            Ok(parsed) => {
                let mut formatted = serde_json::to_string_pretty(&parsed)?;
                formatted.push('\n');
                fs::write(target_state_dir.join(filename), formatted)?;
                migrated_files.push(filename.to_owned());
            }
            Err(reason) => {
                tracing::warn!(
                    file = filename,
                    backup = %backup_dir.display(),
                    reason = %reason,
                    "skipping corrupt legacy desktop-sync JSON; original preserved in backup"
                );
                skipped_corrupt.push(filename.to_owned());
            }
        }
    }

    let receipt = MigrationMarkerReceipt {
        version: 1,
        migrated_at_ms: now_ms,
        source_dir: data_dir.display().to_string(),
        backup_dir: backup_dir.display().to_string(),
        migrated_files: &migrated_files,
        skipped_corrupt: &skipped_corrupt,
    };
    let mut marker_json = serde_json::to_string_pretty(&receipt)?;
    marker_json.push('\n');
    let tmp_marker = target_state_dir.join(".migrated-v1.tmp");
    fs::write(&tmp_marker, marker_json)?;
    fs::rename(&tmp_marker, &marker_path)?;

    Ok(MigrationOutcome::Migrated {
        backup_dir,
        marker_path,
        migrated_files,
        skipped_corrupt,
    })
}

fn resolve_legacy_data_dir(legacy_app_dir: &Path) -> Option<PathBuf> {
    let nested = legacy_app_dir.join("data").join("chat-layout");
    if nested.is_dir() {
        return Some(nested);
    }
    if legacy_app_dir.is_dir()
        && LEGACY_DESKTOP_SYNC_FILES
            .iter()
            .any(|name| legacy_app_dir.join(name).is_file())
    {
        return Some(legacy_app_dir.to_path_buf());
    }
    None
}

fn parse_legacy_json(raw_bytes: &[u8]) -> Result<Value, String> {
    let text = std::str::from_utf8(raw_bytes).map_err(|e| format!("invalid utf-8: {e}"))?;
    serde_json::from_str::<Value>(text).map_err(|e| format!("invalid json: {e}"))
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|d| u64::try_from(d.as_millis()).ok())
        .unwrap_or(0)
}

fn allocate_backup_dir(target_state_dir: &Path, now_ms: u64) -> Result<PathBuf, DoriError> {
    let base_name = format!("legacy-backup-{now_ms}");
    let candidate = target_state_dir.join(&base_name);
    if !candidate.exists() {
        fs::create_dir_all(&candidate)?;
        return Ok(candidate);
    }
    for suffix in 1u32..=1000 {
        let next = target_state_dir.join(format!("{base_name}-{suffix}"));
        if !next.exists() {
            fs::create_dir_all(&next)?;
            return Ok(next);
        }
    }
    Err(DoriError::Io(std::io::Error::new(
        std::io::ErrorKind::AlreadyExists,
        "unable to allocate unique legacy backup directory",
    )))
}
