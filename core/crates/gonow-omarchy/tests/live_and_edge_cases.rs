use std::fs;
use std::path::PathBuf;
use std::time::Duration;

#[cfg(unix)]
use std::{
    io::{Read, Write},
    os::unix::net::UnixListener,
    sync::{atomic::{AtomicBool, AtomicU32, Ordering}, Arc},
    thread,
};

use gonow_omarchy::{
    discover_live_hyprland_socket, parse_and_normalize_colors_toml, parse_hyprland_event_line,
    static_fallback_tokens, wcag_contrast_ratio, OmarchyError, OmarchyPaths, OmarchyThemeWatcher,
    ReconnectBackoff, ThemeMode, WCAG_AA_TEXT_RATIO, WCAG_AA_UI_RATIO,
};
use serde_json::Value;
use tempfile::tempdir;

#[test]
fn parses_quoted_bare_and_trailing_comment_colors_and_enforces_border_and_static_wcag() {
    let mixed_toml = "\
# Omarchy mixed syntax fixture
mode = dark # bare mode with comment
background = #05182e # bare hex with comment
foreground = '#2a6b78' # single-quoted low-contrast fg
muted = #143040 # bare low-contrast muted
dim = \"#0c2030\" # double-quoted low-contrast dim
border = #081e36
accent = #1b4965
secondary = #264653 # trailing comment
error = #7f1d1d
green = #14532d
yellow = #713f12
";
    let tokens = parse_and_normalize_colors_toml(
        "afterglow-fixture", 7, mixed_toml, Some("[font]\nbase-size = 15\n"),
    )
    .expect("parse mixed colors.toml");

    assert_eq!(tokens.mode, ThemeMode::Dark);
    assert!((tokens.font_base_size - 15.0).abs() < 0.01);

    let text_pairs = [
        (&tokens.fg, &tokens.bg), (&tokens.fg, &tokens.chrome), (&tokens.fg, &tokens.raised),
        (&tokens.muted, &tokens.bg), (&tokens.dim, &tokens.bg),
        (&tokens.accent, &tokens.bg), (&tokens.accent_fg, &tokens.accent),
        (&tokens.secondary, &tokens.bg), (&tokens.secondary_fg, &tokens.secondary),
        (&tokens.error, &tokens.bg), (&tokens.error_fg, &tokens.error),
        (&tokens.green, &tokens.bg), (&tokens.yellow, &tokens.bg),
    ];
    for (fg, bg) in text_pairs {
        let ratio = wcag_contrast_ratio(fg, bg).expect("ratio");
        assert!(ratio >= WCAG_AA_TEXT_RATIO, "({fg}, {bg}) = {ratio:.2} < 4.5");
    }

    for bg in [&tokens.bg, &tokens.chrome, &tokens.raised] {
        let r = wcag_contrast_ratio(&tokens.border, bg).expect("border ratio");
        assert!(r >= WCAG_AA_UI_RATIO, "border ({}, {bg}) = {r:.2} < 3.0", tokens.border);
    }

    let fallback = static_fallback_tokens();
    assert!(wcag_contrast_ratio(&fallback.fg, &fallback.bg).expect("static fg") >= WCAG_AA_TEXT_RATIO);
    assert!(wcag_contrast_ratio(&fallback.border, &fallback.bg).expect("static border") >= WCAG_AA_UI_RATIO);
    assert!(wcag_contrast_ratio(&fallback.accent_fg, &fallback.accent).expect("static accent") >= WCAG_AA_TEXT_RATIO);

    let invalid = parse_and_normalize_colors_toml("bad", 1, "background = \"not-hex\"\n", None);
    assert!(matches!(invalid, Err(OmarchyError::InvalidHexColor(_))));
}

#[test]
fn theme_and_user_shell_toml_precedence_and_compound_generation_dedup() {
    let root = tempdir().expect("tempdir");
    let current = root.path().join("state/current");
    let config_dir = root.path().join("config");
    fs::create_dir_all(current.join("theme")).expect("mkdir theme");
    fs::create_dir_all(&config_dir).expect("mkdir config");

    fs::write(current.join("theme.name"), "nordic-test\n").expect("write name");
    fs::write(current.join("theme.generation"), "2025842-1798290662790088\n").expect("write gen");
    fs::write(
        current.join("theme/colors.toml"),
        "mode = \"dark\"\nbackground = \"#05182e\"\nforeground = \"#2a6b78\"\n",
    )
    .expect("write colors");
    fs::write(current.join("theme/shell.toml"), "[font]\nbase-size = 13\n").expect("theme shell");

    let mut watcher = OmarchyThemeWatcher::new(OmarchyPaths {
        state_current_dir: current.clone(),
        config_dir: config_dir.clone(),
        xdg_runtime_dir: None,
        hyprland_instance_signature: None,
    })
    .expect("init watcher");

    let first = watcher.load_event("host-core-01", 1_700_000_000_000).expect("load").expect("emit");
    assert_eq!(first.event_type, "theme.changed");
    assert_eq!(first.tokens.name, "nordic-test");
    assert_eq!(first.tokens.generation, 1_798_290_662_790_088);
    assert!((first.tokens.font_base_size - 13.0).abs() < 0.01);

    let schema_path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../spec/theme-tokens-v1.schema.json");
    let schema: Value = serde_json::from_str(&fs::read_to_string(schema_path).expect("schema")).expect("json");
    let serialized = serde_json::to_value(&first).expect("serialize event");
    for key in schema["$defs"]["themeChangedSseEnvelope"]["required"].as_array().expect("required") {
        let key_str = key.as_str().expect("key str");
        assert!(serialized.get(key_str).is_some(), "missing SSE key {key_str}");
    }

    assert!(watcher.load_current().expect("dedup").is_none());

    fs::write(config_dir.join("shell.toml"), "[font]\nbase-size = 16\n").expect("user shell");
    let second = watcher.load_current().expect("reload").expect("override must emit");
    assert!((second.font_base_size - 16.0).abs() < 0.01);
}

#[test]
fn torn_read_same_generation_still_emits_when_colors_or_name_change() {
    let root = tempdir().expect("tempdir");
    let current = root.path().join("state/current");
    let config_dir = root.path().join("config");
    fs::create_dir_all(current.join("theme")).expect("mkdir theme");
    fs::create_dir_all(&config_dir).expect("mkdir config");

    fs::write(current.join("theme.name"), "dark-theme\n").expect("write initial name");
    fs::write(current.join("theme.generation"), "10\n").expect("write gen 10");
    fs::write(
        current.join("theme/colors.toml"),
        "mode = \"dark\"\nbackground = \"#05182e\"\nforeground = \"#f6dcac\"\n",
    )
    .expect("write dark colors");

    let mut watcher = OmarchyThemeWatcher::new(OmarchyPaths {
        state_current_dir: current.clone(),
        config_dir,
        xdg_runtime_dir: None,
        hyprland_instance_signature: None,
    })
    .expect("init watcher");

    let initial = watcher.load_current().expect("load initial").expect("emit initial");
    assert_eq!(initial.generation, 10);
    assert_eq!(initial.mode, ThemeMode::Dark);
    assert_eq!(initial.name, "dark-theme");

    fs::write(current.join("theme.generation"), "11\n").expect("write gen 11 early");
    let torn = watcher.load_current().expect("load torn").expect("emit gen 11");
    assert_eq!(torn.generation, 11);
    assert_eq!(torn.mode, ThemeMode::Dark);

    fs::write(
        current.join("theme/colors.toml"),
        "mode = \"light\"\nbackground = \"#f8fafc\"\nforeground = \"#0f172a\"\n",
    )
    .expect("write light colors");
    let settled = watcher
        .load_current()
        .expect("load settled light")
        .expect("same generation with changed colors.toml must still emit Light tokens");
    assert_eq!(settled.generation, 11);
    assert_eq!(settled.mode, ThemeMode::Light);

    fs::write(current.join("theme.name"), "light-theme\n").expect("write light name");
    let renamed = watcher
        .load_current()
        .expect("load settled name")
        .expect("same generation with changed theme.name must still emit updated name");
    assert_eq!(renamed.generation, 11);
    assert_eq!(renamed.name, "light-theme");

    assert!(watcher.load_current().expect("dedup settled").is_none());
}

#[test]
fn reconnect_backoff_grows_bounded_and_resets_and_parses_hyprland_events() {
    let mut backoff = ReconnectBackoff::new(Duration::from_millis(25), Duration::from_millis(80));
    assert_eq!(backoff.next_delay(), Duration::from_millis(25));
    assert_eq!(backoff.next_delay(), Duration::from_millis(50));
    assert_eq!(backoff.next_delay(), Duration::from_millis(80));
    assert_eq!(backoff.next_delay(), Duration::from_millis(80));
    backoff.reset();
    assert_eq!(backoff.next_delay(), Duration::from_millis(25));

    assert_eq!(
        parse_hyprland_event_line("configreloaded>>\n"),
        Some(("configreloaded", ""))
    );
    assert_eq!(parse_hyprland_event_line("malformed-line"), None);
}

#[cfg(unix)]
#[test]
fn hyprland_instance_signature_preferred_and_falls_back_when_stale() {
    let rt = tempdir().expect("runtime dir");
    let hypr = rt.path().join("hypr");
    let sig_a = hypr.join("instance_a");
    let sig_b = hypr.join("instance_b");
    fs::create_dir_all(&sig_a).expect("mkdir a");
    fs::create_dir_all(&sig_b).expect("mkdir b");

    let sock_a = sig_a.join(".socket2.sock");
    let sock_b = sig_b.join(".socket2.sock");
    let listener_a = UnixListener::bind(&sock_a).expect("bind a");
    let _listener_b = UnixListener::bind(&sock_b).expect("bind b");

    assert_eq!(
        discover_live_hyprland_socket(rt.path(), Some("instance_a")).as_deref(),
        Some(sock_a.as_path())
    );

    drop(listener_a);
    assert!(sock_a.exists(), "stale socket_a remains on disk");
    assert_eq!(
        discover_live_hyprland_socket(rt.path(), Some("instance_a")).as_deref(),
        Some(sock_b.as_path())
    );
    assert!(sock_a.exists(), "fallback must never delete stale socket_a");
}

#[cfg(unix)]
#[test]
fn live_watcher_emits_events_on_atomic_swap_and_hyprland_configreloaded_reconnect() {
    let root = tempdir().expect("root");
    let state_parent = root.path().join("state");
    let current = state_parent.join("current");
    let config_dir = root.path().join("config");
    let rt_dir = root.path().join("runtime");
    let hypr_inst = rt_dir.join("hypr/test_inst");
    fs::create_dir_all(current.join("theme")).expect("mkdir theme");
    fs::create_dir_all(&config_dir).expect("mkdir config");
    fs::create_dir_all(&hypr_inst).expect("mkdir hypr");

    fs::write(current.join("theme.generation"), "10\n").expect("gen 10");
    fs::write(
        current.join("theme/colors.toml"),
        "mode = \"dark\"\nbackground = \"#05182e\"\nforeground = \"#f6dcac\"\n",
    )
    .expect("colors 10");

    let rounding_val = Arc::new(AtomicU32::new(4));
    let done = Arc::new(AtomicBool::new(false));
    let sock1_path = hypr_inst.join(".socket.sock");
    let sock1_listener = UnixListener::bind(&sock1_path).expect("bind sock1");
    let (rounding_srv, done_srv1) = (Arc::clone(&rounding_val), Arc::clone(&done));
    let sock1_handle = thread::spawn(move || {
        while !done_srv1.load(Ordering::Acquire) {
            if let Ok((mut s, _)) = sock1_listener.accept() {
                if done_srv1.load(Ordering::Acquire) { break; }
                let mut req = [0u8; 64];
                let _ = s.read(&mut req);
                let body = format!("{{\"option\":\"decoration:rounding\",\"int\":{}}}", rounding_srv.load(Ordering::Acquire));
                let _ = s.write_all(body.as_bytes());
            }
        }
    });

    let sock2_path = hypr_inst.join(".socket2.sock");
    let sock2_listener = UnixListener::bind(&sock2_path).expect("bind sock2");
    let (rounding_for_reload, done_srv2) = (Arc::clone(&rounding_val), Arc::clone(&done));
    let sock2_handle = thread::spawn(move || {
        let mut accepted = 0u32;
        while !done_srv2.load(Ordering::Acquire) {
            if let Ok((mut conn, _)) = sock2_listener.accept() {
                if done_srv2.load(Ordering::Acquire) { break; }
                accepted += 1;
                if accepted <= 2 { drop(conn); continue; }
                rounding_for_reload.store(12, Ordering::Release);
                let _ = conn.write_all(b"configreloaded>>\n");
                let _ = conn.flush();
            }
        }
    });

    let watcher = OmarchyThemeWatcher::new(OmarchyPaths {
        state_current_dir: current.clone(),
        config_dir: config_dir.clone(),
        xdg_runtime_dir: Some(rt_dir.clone()),
        hyprland_instance_signature: Some("test_inst".to_owned()),
    })
    .expect("init watcher");

    let live = watcher
        .start_watching_with_backoff(
            "core-live-01",
            ReconnectBackoff::new(Duration::from_millis(15), Duration::from_millis(60)),
        )
        .expect("start live watcher");

    let initial = live.receiver().recv_timeout(Duration::from_secs(3)).expect("initial event");
    assert_eq!(initial.tokens.generation, 10);
    assert!((initial.tokens.radius - 4.0).abs() < 0.01);

    let reloaded = recv_matching(live.receiver(), Duration::from_secs(3), |ev| {
        (ev.tokens.radius - 12.0).abs() < 0.01
    })
    .expect("expected configreloaded rounding=12 after reconnect");
    assert!((reloaded.tokens.radius - 12.0).abs() < 0.01);

    let staged = state_parent.join("staged_next");
    fs::create_dir_all(staged.join("theme")).expect("mkdir staged");
    fs::write(staged.join("theme.generation"), "11\n").expect("gen 11");
    fs::write(
        staged.join("theme/colors.toml"),
        "mode = \"light\"\nbackground = \"#f8fafc\"\nforeground = \"#cbd5e1\"\n",
    )
    .expect("colors 11");
    fs::rename(&current, state_parent.join("old_10")).expect("move old");
    fs::rename(&staged, &current).expect("atomic swap");

    let swapped = recv_matching(live.receiver(), Duration::from_secs(3), |ev| {
        ev.tokens.generation == 11
    })
    .expect("live atomic swap emitted gen 11");
    assert_eq!(swapped.event_type, "theme.changed");
    assert_eq!(swapped.tokens.mode, ThemeMode::Light);
    assert!(wcag_contrast_ratio(&swapped.tokens.fg, &swapped.tokens.bg).expect("ratio") >= WCAG_AA_TEXT_RATIO);

    drop(live);
    done.store(true, Ordering::Release);
    let _ = std::os::unix::net::UnixStream::connect(&sock1_path);
    let _ = std::os::unix::net::UnixStream::connect(&sock2_path);
    let _ = sock2_handle.join();
    let _ = sock1_handle.join();
}

#[cfg(unix)]
fn recv_matching(
    rx: &std::sync::mpsc::Receiver<gonow_omarchy::ThemeChangedEvent>,
    timeout: Duration,
    predicate: impl Fn(&gonow_omarchy::ThemeChangedEvent) -> bool,
) -> Option<gonow_omarchy::ThemeChangedEvent> {
    let deadline = std::time::Instant::now() + timeout;
    while std::time::Instant::now() < deadline {
        if let Ok(ev) = rx.recv_timeout(Duration::from_millis(200)) {
            if predicate(&ev) {
                return Some(ev);
            }
        }
    }
    None
}
