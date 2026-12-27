use std::fs;
use std::path::PathBuf;

#[cfg(unix)]
use std::os::unix::net::UnixListener;

use gonow_omarchy::{
    discover_live_hyprland_socket, parse_and_normalize_colors_toml, wcag_contrast_ratio,
    OmarchyPaths, OmarchyThemeWatcher, ThemeMode, ThemeSource, WCAG_AA_TEXT_RATIO,
};
use serde_json::Value;
use tempfile::tempdir;

#[cfg(unix)]
#[test]
fn hyprland_socket_discovery_selects_live_socket_among_six_stale_without_deleting() {
    let runtime_dir = tempdir().expect("runtime dir");
    let hypr_dir = runtime_dir.path().join("hypr");
    fs::create_dir_all(&hypr_dir).expect("mkdir hypr");

    let mut stale_paths = Vec::new();
    for idx in 0..6 {
        let inst = hypr_dir.join(format!("stale_instance_{idx}"));
        fs::create_dir_all(&inst).expect("mkdir stale");
        let sock = inst.join(".socket2.sock");
        let listener = UnixListener::bind(&sock).expect("bind stale");
        drop(listener);
        assert!(sock.exists(), "stale socket file remains on disk");
        stale_paths.push(sock);
    }

    let live_dir = hypr_dir.join("live_instance_active");
    fs::create_dir_all(&live_dir).expect("mkdir live");
    let live_sock = live_dir.join(".socket2.sock");
    let _live_listener = UnixListener::bind(&live_sock).expect("bind live");

    let discovered = discover_live_hyprland_socket(runtime_dir.path(), None);
    assert_eq!(discovered.as_deref(), Some(live_sock.as_path()));

    for stale in &stale_paths {
        assert!(stale.exists(), "discovery must never delete stale sockets");
    }
}

#[test]
fn watcher_handles_atomic_directory_rename_and_generation_dedup() {
    let root = tempdir().expect("tempdir");
    let state_parent = root.path().join("state");
    let current = state_parent.join("current");
    let config_dir = root.path().join("config");
    fs::create_dir_all(current.join("theme")).expect("mkdir theme");
    fs::create_dir_all(&config_dir).expect("mkdir config");

    fs::write(current.join("theme.generation"), "1\n").expect("write gen 1");
    fs::write(
        current.join("theme/colors.toml"),
        "mode = \"dark\"\nbackground = \"#1a1b26\"\nforeground = \"#c0caf5\"\naccent = \"#7aa2f7\"\n",
    )
    .expect("write colors 1");

    let mut watcher = OmarchyThemeWatcher::new(OmarchyPaths {
        state_current_dir: current.clone(),
        config_dir: config_dir.clone(),
        xdg_runtime_dir: None,
        hyprland_instance_signature: None,
    })
    .expect("create watcher");

    let first = watcher
        .load_current()
        .expect("load gen 1")
        .expect("initial tokens emitted");
    assert_eq!(first.generation, 1);
    assert_eq!(watcher.current_generation(), Some(1));

    let dedup = watcher.load_current().expect("dedup poll");
    assert!(dedup.is_none(), "same generation must not emit duplicate change");

    fs::write(config_dir.join("shell.toml"), "[font]\nbase-size = 14\n").expect("shell override");

    let staged = state_parent.join("next_staging");
    fs::create_dir_all(staged.join("theme")).expect("mkdir staged");
    fs::write(staged.join("theme.generation"), "2\n").expect("write gen 2");
    fs::write(
        staged.join("theme/colors.toml"),
        "mode = \"light\"\nbackground = \"#f4f6fa\"\nforeground = \"#1e293b\"\naccent = \"#2563eb\"\n",
    )
    .expect("write colors 2");

    let old_backup = state_parent.join("prev_replaced");
    fs::rename(&current, &old_backup).expect("move old current");
    fs::rename(&staged, &current).expect("atomic swap current");

    let second = watcher
        .load_current()
        .expect("load gen 2")
        .expect("new generation emitted");
    assert_eq!(second.generation, 2);
    assert_eq!(second.mode, ThemeMode::Light);
    assert!((second.font_base_size - 14.0).abs() < 0.01);
}

#[test]
fn low_contrast_dark_and_light_palettes_clamp_to_wcag_aa_and_match_schema() {
    let schema_path =
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../spec/theme-tokens-v1.schema.json");
    let schema: Value =
        serde_json::from_str(&fs::read_to_string(schema_path).expect("read schema"))
            .expect("parse schema");
    let required_keys: Vec<&str> = schema["$defs"]["themeTokens"]["required"]
        .as_array()
        .expect("required array")
        .iter()
        .map(|v| v.as_str().expect("key str"))
        .collect();

    let dark_low_contrast = "\
mode = \"dark\"
background = \"#05182e\"
foreground = \"#2a6b78\"
muted = \"#1a3b48\"
dim = \"#122a36\"
accent = \"#1b4965\"
secondary = \"#264653\"
error = \"#7f1d1d\"
green = \"#14532d\"
yellow = \"#713f12\"
";
    let light_low_contrast = "\
mode = \"light\"
background = \"#f8fafc\"
foreground = \"#cbd5e1\"
muted = \"#e2e8f0\"
dim = \"#e5e7eb\"
accent = \"#93c5fd\"
secondary = \"#d8b4fe\"
error = \"#fca5a5\"
green = \"#86efac\"
yellow = \"#fde047\"
";

    for (name, toml_src, expected_mode) in [
        ("low-contrast-dark", dark_low_contrast, ThemeMode::Dark),
        ("low-contrast-light", light_low_contrast, ThemeMode::Light),
    ] {
        let tokens = parse_and_normalize_colors_toml(name, 3, toml_src, None)
            .expect("normalize low-contrast palette");
        assert_eq!(tokens.schema_version, 1);
        assert_eq!(tokens.mode, expected_mode);
        assert_eq!(tokens.ansi.len(), 16);

        let serialized = serde_json::to_value(&tokens).expect("serialize tokens");
        for key in &required_keys {
            assert!(
                serialized.get(*key).is_some(),
                "missing required ThemeTokens v1 key: {key}"
            );
        }

        let pairs = [
            (&tokens.fg, &tokens.bg),
            (&tokens.fg, &tokens.chrome),
            (&tokens.fg, &tokens.raised),
            (&tokens.muted, &tokens.bg),
            (&tokens.muted, &tokens.chrome),
            (&tokens.muted, &tokens.raised),
            (&tokens.dim, &tokens.bg),
            (&tokens.dim, &tokens.chrome),
            (&tokens.dim, &tokens.raised),
            (&tokens.accent_fg, &tokens.accent),
            (&tokens.secondary_fg, &tokens.secondary),
            (&tokens.error_fg, &tokens.error),
            (&tokens.green, &tokens.bg),
            (&tokens.yellow, &tokens.bg),
        ];
        for (fg, bg) in pairs {
            let ratio = wcag_contrast_ratio(fg, bg).expect("contrast ratio");
            assert!(
                ratio >= WCAG_AA_TEXT_RATIO,
                "palette {name}: pair ({fg}, {bg}) contrast {ratio:.2} < 4.5"
            );
        }
    }
}

#[test]
fn non_omarchy_environment_returns_static_fallback_without_errors() {
    let empty = tempdir().expect("empty dir");
    let mut watcher = OmarchyThemeWatcher::new(OmarchyPaths {
        state_current_dir: empty.path().join("missing-state"),
        config_dir: empty.path().join("missing-config"),
        xdg_runtime_dir: None,
        hyprland_instance_signature: None,
    })
    .expect("watcher init without omarchy");

    let tokens = watcher
        .load_current()
        .expect("static fallback load")
        .expect("static fallback tokens");
    assert_eq!(tokens.schema_version, 1);
    assert_eq!(tokens.source, Some(ThemeSource::Static));
}
