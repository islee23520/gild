use std::fs;
use std::path::Path;

use gonow_dori::{
    detect_dori, migrate_legacy_desktop_sync, EnvOverride, MigrationOutcome,
    DEFAULT_DIRECT_BOT_LABEL,
};
use tempfile::tempdir;

fn seed_minimal_dori_state(home: &Path) {
    let state = home.join(".dori/state");
    fs::create_dir_all(&state).expect("mkdir .dori/state");
    fs::write(state.join("gemini-mcp-inbound.jsonl"), "").expect("seed inbound");
}

#[test]
fn detect_dori_returns_none_when_dori_dir_is_absent() {
    let home = tempdir().expect("temp home");
    let res = detect_dori(home.path(), &EnvOverride::default()).expect("detect_dori");
    assert!(res.is_none());
}

#[test]
fn detect_dori_enforces_exact_priority_corrupt_json_skip_and_neutral_fallback() {
    let home = tempdir().expect("temp home");
    seed_minimal_dori_state(home.path());
    let dori = home.path().join(".dori");

    let neutral = detect_dori(home.path(), &EnvOverride::default())
        .expect("detect neutral")
        .expect("detected");
    assert_eq!(neutral.label, DEFAULT_DIRECT_BOT_LABEL);

    fs::write(dori.join("00-corrupt-manifest.json"), "{broken json").expect("corrupt manifest");
    fs::write(
        dori.join("01-app-manifest.json"),
        r#"{"features":{"bot_user":{"display_name":"ManifestBot"}}}"#,
    )
    .expect("valid manifest");
    let from_manifest = detect_dori(home.path(), &EnvOverride::default())
        .expect("detect manifest")
        .expect("detected");
    assert_eq!(from_manifest.label, "ManifestBot");

    fs::write(dori.join("config.json"), "{not-valid-json").expect("corrupt config");
    let skip_corrupt_cfg = detect_dori(home.path(), &EnvOverride::default())
        .expect("skip corrupt config")
        .expect("detected");
    assert_eq!(skip_corrupt_cfg.label, "ManifestBot");

    fs::write(dori.join("config.json"), r#"{"botName":"ConfigBot"}"#).expect("valid config");
    let from_config = detect_dori(home.path(), &EnvOverride::default())
        .expect("detect config")
        .expect("detected");
    assert_eq!(from_config.label, "ConfigBot");

    let from_env = detect_dori(
        home.path(),
        &EnvOverride {
            dori_bot_name: Some("EnvOverrideBot".to_owned()),
            bot_name: Some("SecondaryEnvBot".to_owned()),
        },
    )
    .expect("detect env")
    .expect("detected");
    assert_eq!(from_env.label, "EnvOverrideBot");
}

#[test]
fn desktop_sync_migration_is_idempotent_creates_backup_and_marker_and_skips_corrupt() {
    let root = tempdir().expect("temp root");
    let legacy = root.path().join("herdr-app");
    let data = legacy.join("data/chat-layout");
    let target = root.path().join("gonowd-state");
    fs::create_dir_all(&data).expect("mkdir legacy data");

    fs::write(data.join("prefs.json"), r#"{"verbose":true,"viewMode":"chat"}"#).expect("prefs");
    fs::write(data.join("pinned.json"), "{corrupt-json").expect("corrupt pinned");

    let first = migrate_legacy_desktop_sync(&legacy, &target).expect("first migration");
    match first {
        MigrationOutcome::Migrated {
            backup_dir,
            marker_path,
            migrated_files,
            skipped_corrupt,
        } => {
            assert!(backup_dir.is_dir());
            assert!(marker_path.is_file());
            assert!(marker_path.ends_with(".migrated-v1"));
            assert!(migrated_files.iter().any(|f| f == "prefs.json"));
            assert!(skipped_corrupt.iter().any(|f| f == "pinned.json"));
        }
        other => panic!("expected Migrated, got {other:?}"),
    }

    let second = migrate_legacy_desktop_sync(&legacy, &target).expect("second migration");
    assert!(matches!(second, MigrationOutcome::AlreadyMigrated { .. }));
}

#[test]
fn desktop_sync_migration_is_noop_when_legacy_dir_is_absent() {
    let root = tempdir().expect("temp root");
    let outcome =
        migrate_legacy_desktop_sync(&root.path().join("missing-herdr-app"), &root.path().join("state"))
            .expect("noop migration");
    assert_eq!(outcome, MigrationOutcome::NoLegacyData);
}
