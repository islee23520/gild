use std::fs;
use std::path::Path;

use gonow_dori::{
    default_legacy_app_dir_for_platform, detect_avatar_format, migrate_legacy_desktop_sync,
    DoriDirectModule, EnvOverride, MigrationOutcome, DEFAULT_DIRECT_BOT_LABEL,
    LEGACY_DESKTOP_SYNC_FILES, MAX_CUSTOM_AVATAR_BYTES,
};
use tempfile::tempdir;

fn seed_dori_state(home: &Path, with_state_inbound: bool) -> std::path::PathBuf {
    let dori = home.join(".dori");
    let state = dori.join("state");
    fs::create_dir_all(&state).expect("mkdir state");
    if with_state_inbound {
        fs::write(state.join("gemini-mcp-inbound.jsonl"), "").expect("seed inbound");
    }
    dori
}

#[test]
fn detect_requires_inbound_file_or_bin_script_and_resolves_inbox_from_script() {
    let home = tempdir().expect("temp home");
    let dori = seed_dori_state(home.path(), false);
    let module = DoriDirectModule::new(home.path(), EnvOverride::default());

    assert!(module.detect().expect("detect without inbound").is_none());

    let bin = dori.join("bin");
    fs::create_dir_all(&bin).expect("mkdir bin");
    fs::write(
        bin.join("bridge-mcp-inbound.sh"),
        "#!/bin/sh\necho ~/.dori/inbox/gemini-mcp-inbound.jsonl\n",
    )
    .expect("write bin script");

    let info = module
        .detect()
        .expect("detect via bin script")
        .expect("detected");
    assert!(info.detected);
    assert_eq!(info.label, DEFAULT_DIRECT_BOT_LABEL);
    assert_eq!(info.inbox, dori.join("inbox/gemini-mcp-inbound.jsonl"));
    assert_eq!(info.outbox, dori.join("state/gemini-mcp-outbox.jsonl"));

    fs::write(
        bin.join("00-state-mcp-inbound.sh"),
        "#!/bin/sh\necho ~/.dori/state/gemini-mcp-inbound.jsonl\n",
    )
    .expect("write sorted earlier script");
    let state_info = module
        .detect()
        .expect("detect via sorted state script")
        .expect("detected");
    assert_eq!(state_info.inbox, dori.join("state/gemini-mcp-inbound.jsonl"));
}

#[test]
fn label_priority_covers_env_file_export_quotes_config_keys_and_manifests() {
    let home = tempdir().expect("temp home");
    let dori = seed_dori_state(home.path(), true);

    fs::write(
        dori.join("01-bad-manifest.json"),
        "{corrupt manifest",
    )
    .expect("write corrupt manifest");
    fs::write(
        dori.join("02-app-manifest.json"),
        r#"{"display_information":{"name":"DisplayInfoBot"}}"#,
    )
    .expect("write display_information manifest");
    let mod_default = DoriDirectModule::new(home.path(), EnvOverride::default());
    assert_eq!(
        mod_default.detect().expect("detect").expect("some").label,
        "DisplayInfoBot"
    );

    fs::write(
        dori.join("config.json"),
        r#"{"label":"LabelKeyBot"}"#,
    )
    .expect("write config label");
    assert_eq!(
        mod_default.detect().expect("detect").expect("some").label,
        "LabelKeyBot"
    );

    fs::write(
        dori.join("config.json"),
        r#"{"displayName":"DisplayKeyBot","label":"LabelKeyBot"}"#,
    )
    .expect("write config displayName");
    assert_eq!(
        mod_default.detect().expect("detect").expect("some").label,
        "DisplayKeyBot"
    );

    fs::write(
        dori.join("env"),
        "# comment\nBOT_NAME='FallbackEnvBot'\nexport DORI_BOT_NAME=\"FileEnvBot\"\n",
    )
    .expect("write env file");
    assert_eq!(
        mod_default.detect().expect("detect").expect("some").label,
        "FileEnvBot"
    );

    let mod_bot_env = DoriDirectModule::new(
        home.path(),
        EnvOverride {
            dori_bot_name: Some("   ".to_owned()),
            bot_name: Some("ProcessBotName".to_owned()),
        },
    );
    assert_eq!(
        mod_bot_env.detect().expect("detect").expect("some").label,
        "ProcessBotName"
    );

    let mod_dori_env = DoriDirectModule::new(
        home.path(),
        EnvOverride {
            dori_bot_name: Some("ProcessDoriBot".to_owned()),
            bot_name: Some("ProcessBotName".to_owned()),
        },
    );
    assert_eq!(
        mod_dori_env.detect().expect("detect").expect("some").label,
        "ProcessDoriBot"
    );
}

#[test]
fn roles_lanes_hc_state_and_agent_room_parity() {
    let home = tempdir().expect("temp home");
    let dori = seed_dori_state(home.path(), true);
    let module = DoriDirectModule::new(home.path(), EnvOverride::default());

    fs::write(
        dori.join("roles.json"),
        r#"{"lead":"hc:t10","duty":{"ref":"hc:t11","createdMs":1234}}"#,
    )
    .expect("write roles");

    let lanes = dori.join("state/lanes");
    fs::create_dir_all(lanes.join("lane-alpha")).expect("mkdir lane-alpha");
    fs::write(
        lanes.join("lane-alpha.json"),
        r#"{"key":"lane-alpha","title":"Alpha Task","status":"open","sessionRef":{"runtime":"hc","id":"hc:t42"}}"#,
    )
    .expect("write open lane");
    fs::write(
        lanes.join("lane-closed.json"),
        r#"{"key":"lane-closed","title":"Done Task","status":"done","sessionRef":{"runtime":"hc","id":"hc:t99"}}"#,
    )
    .expect("write closed lane");
    fs::write(lanes.join("lane-corrupt.json"), "{broken").expect("write corrupt lane");
    fs::write(
        lanes.join("lane-alpha/checkpoints.jsonl"),
        "not-json\n{\"at\":\"2026-01-01T00:00:00Z\",\"step\":\"build\",\"result\":\"passed\",\"evidence\":[\"ok\"]}\n",
    )
    .expect("write checkpoints");
    fs::write(
        lanes.join("lane-alpha/reports.jsonl"),
        "{\"at\":\"2026-01-01T00:01:00Z\",\"kind\":\"status\",\"state\":\"ready\",\"text\":\"All green\"}\n",
    )
    .expect("write reports");

    fs::write(
        dori.join("agent-webhooks.json"),
        r#"{"coder":{"url":"https://example.invalid/hook"}}"#,
    )
    .expect("write webhooks");
    fs::write(
        dori.join("agents.json"),
        r#"{"maxHops":3,"cooldownSec":10,"agents":[{"id":"coder","name":"Coder","transport":"mcp"}],"rooms":[{"id":"ops","name":"Ops Room","transport":"bus"}]}"#,
    )
    .expect("write agents");
    fs::write(
        dori.join("state/agent-room-state.json"),
        r#"{"paused":true}"#,
    )
    .expect("write room state");
    fs::write(
        dori.join("state/agent-bus.jsonl"),
        "corrupt-line\n{\"id\":\"b1\",\"roomId\":\"ops\",\"fromAgent\":\"coder\",\"text\":\"Room ready\"}\n",
    )
    .expect("write bus");

    let info = module.detect().expect("detect").expect("detected");
    assert_eq!(info.roles.get("lead").map(String::as_str), Some("t10"));
    assert_eq!(info.roles.get("duty").map(String::as_str), Some("t11"));
    assert!(info.roles_mtime_ms > 0);
    assert_eq!(info.lane_keys, vec!["lane-alpha".to_owned()]);
    assert_eq!(info.lane_ids, vec!["t42".to_owned()]);

    let hc = module.load_hc_state();
    assert_eq!(hc.counts.open_lanes, 1);
    assert_eq!(hc.counts.closed_lanes, 1);
    assert_eq!(hc.counts.total_lanes, 2);
    assert_eq!(hc.lanes[0].key, "lane-alpha");
    assert_eq!(hc.lanes[0].raw_id, "t42");
    assert_eq!(hc.lanes[0].checkpoint_count, 1);
    assert_eq!(
        hc.lanes[0].last_report.as_ref().map(|r| r.text.as_str()),
        Some("All green")
    );

    let room = module.load_agent_room_state();
    assert!(room.has_config);
    assert!(room.paused);
    assert_eq!(room.max_hops, 3);
    assert_eq!(room.cooldown_sec, 10);
    assert_eq!(room.agents.len(), 1);
    assert!(room.agents[0].webhook_ready);
    assert!(room.agents[0].ready);
    assert_eq!(room.rooms[0].id, "ops");
    assert_eq!(room.messages.len(), 1);
    assert_eq!(room.messages[0].text, "Room ready");
}

#[test]
fn custom_avatar_supports_manifest_and_corrupt_manifest_fallback_and_rejects_oversized() {
    let home = tempdir().expect("temp home");
    let dori = seed_dori_state(home.path(), true);
    let module = DoriDirectModule::new(home.path(), EnvOverride::default());

    let empty_meta = module.read_custom_avatar_meta().expect("empty meta");
    assert!(!empty_meta.has_custom);
    assert!(module.read_custom_avatar().expect("empty avatar").is_none());

    let assets = dori.join("assets");
    fs::create_dir_all(&assets).expect("mkdir assets");
    let png_bytes = b"\x89PNG\r\n\x1a\n0123456789abcdef";
    assert_eq!(detect_avatar_format(png_bytes), Some((".png", "image/png")));

    fs::write(assets.join("custom-avatar.png"), png_bytes).expect("write png");
    fs::write(
        assets.join("custom-avatar.json"),
        r#"{"version":42,"ext":".png","mime":"image/png","sha256":"deadbeef"}"#,
    )
    .expect("write avatar json");

    let meta = module.read_custom_avatar_meta().expect("meta");
    assert!(meta.has_custom);
    assert_eq!(meta.version, 42);
    assert_eq!(meta.mime.as_deref(), Some("image/png"));
    assert_eq!(meta.sha256.as_deref(), Some("deadbeef"));

    let avatar = module
        .read_custom_avatar()
        .expect("read avatar")
        .expect("present");
    assert_eq!(avatar.version, 42);
    assert_eq!(avatar.mime, "image/png");
    assert_eq!(avatar.bytes, png_bytes);

    fs::remove_file(assets.join("custom-avatar.png")).expect("rm png");
    fs::write(assets.join("custom-avatar.json"), "{corrupt").expect("corrupt avatar json");
    let webp_bytes = b"RIFF\x10\x00\x00\x00WEBPVP8 ";
    fs::write(assets.join("custom-avatar.webp"), webp_bytes).expect("write webp");

    let fallback = module
        .read_custom_avatar()
        .expect("read fallback avatar")
        .expect("webp fallback");
    assert_eq!(fallback.ext, ".webp");
    assert_eq!(fallback.mime, "image/webp");
    assert_eq!(fallback.bytes, webp_bytes);

    let oversized = vec![0x89u8; MAX_CUSTOM_AVATAR_BYTES + 1];
    fs::write(assets.join("custom-avatar.webp"), oversized).expect("write oversized");
    assert!(module
        .read_custom_avatar()
        .expect("oversized skipped")
        .is_none());
}

#[test]
fn desktop_sync_migration_handles_all_five_files_preserves_corrupt_backup_and_resolves_windows_path() {
    let root = tempdir().expect("temp root");
    let legacy = root.path().join("herdr-app");
    let data = legacy.join("data/chat-layout");
    let target = root.path().join("gonowd-state");
    fs::create_dir_all(&data).expect("mkdir legacy");

    fs::write(data.join("prefs.json"), r#"{"verbose":true,"viewMode":"chat"}"#).expect("prefs");
    fs::write(data.join("pinned.json"), r#"[{"kind":"item","id":"t1"}]"#).expect("pinned");
    fs::write(data.join("personas.json"), "{broken-personas").expect("corrupt personas");
    fs::write(data.join("sidebar-state.json"), r#"{"collapsed":false}"#).expect("sidebar");
    fs::write(data.join("default-agent.json"), r#"{"provider":"agy"}"#).expect("default-agent");

    let first = migrate_legacy_desktop_sync(&legacy, &target).expect("first migrate");
    let backup = match first {
        MigrationOutcome::Migrated {
            backup_dir,
            marker_path,
            migrated_files,
            skipped_corrupt,
        } => {
            assert_eq!(LEGACY_DESKTOP_SYNC_FILES.len(), 5);
            assert!(backup_dir.is_dir());
            assert!(marker_path.is_file());
            assert_eq!(
                migrated_files,
                vec![
                    "prefs.json",
                    "pinned.json",
                    "sidebar-state.json",
                    "default-agent.json",
                ]
            );
            assert_eq!(skipped_corrupt, vec!["personas.json"]);
            assert_eq!(
                fs::read_to_string(backup_dir.join("personas.json")).expect("backup personas"),
                "{broken-personas"
            );
            assert!(target.join("prefs.json").is_file());
            assert!(target.join("pinned.json").is_file());
            assert!(target.join("sidebar-state.json").is_file());
            assert!(target.join("default-agent.json").is_file());
            assert!(!target.join("personas.json").exists());
            backup_dir
        }
        other => panic!("expected Migrated, got {other:?}"),
    };

    let second = migrate_legacy_desktop_sync(&legacy, &target).expect("second migrate");
    assert!(matches!(second, MigrationOutcome::AlreadyMigrated { .. }));

    let backup_entries = fs::read_dir(&target)
        .expect("read target")
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().starts_with("legacy-backup-"))
        .count();
    assert_eq!(backup_entries, 1);
    assert!(backup.is_dir());

    let empty_legacy = root.path().join("empty-herdr-app");
    fs::create_dir_all(empty_legacy.join("data/chat-layout")).expect("mkdir empty legacy");
    let empty_target = root.path().join("empty-target");
    assert_eq!(
        migrate_legacy_desktop_sync(&empty_legacy, &empty_target).expect("empty noop"),
        MigrationOutcome::NoLegacyData
    );
    assert!(!empty_target.exists());

    let win_dir = default_legacy_app_dir_for_platform(
        true,
        Path::new("/home/sample"),
        Some(Path::new("/appdata/roaming")),
    );
    assert_eq!(win_dir, Path::new("/appdata/roaming/herdr-app"));

    let unix_dir = default_legacy_app_dir_for_platform(
        false,
        Path::new("/home/sample"),
        Some(Path::new("/appdata/roaming")),
    );
    assert_eq!(unix_dir, Path::new("/home/sample/.config/herdr-app"));
}
