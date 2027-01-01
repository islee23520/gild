#![expect(
    clippy::expect_used,
    reason = "integration tests assert binary invariants"
)]

use serde_json::{Value, json};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};

fn cleanup_dir(path: &Path) {
    if path.exists() {
        std::fs::remove_dir_all(path).expect("cleanup temp dir");
    }
}

fn scripts_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("plugins")
        .join("omo-native")
        .join("scripts")
}

fn run_bin_raw(
    args: &[&str],
    stdin_data: &str,
    surface_dir: &Path,
    tmp_override: Option<&Path>,
    scripts_override: Option<&Path>,
) -> Output {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_gild-agent-core"));
    cmd.args(args)
        .env("OMO_SURFACE_BASE", surface_dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(td) = tmp_override {
        cmd.env("TMPDIR", td).env("TEMP", td).env("TMP", td);
    }
    if let Some(sd) = scripts_override {
        cmd.env("OMO_NATIVE_SCRIPTS_DIR", sd);
    }
    let mut child = cmd.spawn().expect("spawn gild-agent-core");
    if let Some(mut sin) = child.stdin.take() {
        sin.write_all(stdin_data.as_bytes()).expect("write stdin");
    }
    child.wait_with_output().expect("wait output")
}

fn run_bin(
    args: &[&str],
    stdin_data: &str,
    surface_dir: &Path,
    tmp_override: Option<&Path>,
    scripts_override: Option<&Path>,
) -> String {
    let out = run_bin_raw(
        args,
        stdin_data,
        surface_dir,
        tmp_override,
        scripts_override,
    );
    assert!(
        out.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8(out.stdout).expect("utf8 stdout")
}

#[test]
fn pre_tool_fast_path_and_python_delegation_enforce_all_guards() {
    let tmp = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("target")
        .join(format!("agy-core-it-{}", std::process::id()));
    cleanup_dir(&tmp);
    let surf = tmp.join("surface");
    std::fs::create_dir_all(&surf).expect("mkdir");
    let sd = scripts_dir();
    let sd_opt = sd.is_dir().then_some(sd.as_path());

    let safe_payload = json!({
        "conversationId": "it-conv-1",
        "cwd": tmp.to_string_lossy(),
        "toolCall": {"name": "run_command", "args": {"CommandLine": "git status"}}
    })
    .to_string();
    let safe_v: Value = serde_json::from_str(&run_bin(
        &["hook", "pre-tool"],
        &safe_payload,
        &surf,
        None,
        sd_opt,
    ))
    .expect("valid json");
    assert_eq!(safe_v["decision"], "allow");

    if let Some(scripts) = sd_opt {
        let delegated_cases = [
            ("rm -rf /", "deny"),
            ("git push --force origin main", "deny"),
            ("git push --force origin feat-x", "force_ask"),
            ("git reset --hard HEAD~1", "force_ask"),
            ("python3 extract_cookies.py", "deny"),
            (
                "git commit -m 'msg\n\nCo-Authored-By: Bot <bot@example.com>'",
                "deny",
            ),
        ];
        for (cmd, expected) in delegated_cases {
            let payload = json!({
                "conversationId": "it-conv-1",
                "cwd": tmp.to_string_lossy(),
                "toolCall": {"name": "run_command", "args": {"CommandLine": cmd}}
            })
            .to_string();
            let raw = run_bin(&["hook", "pre-tool"], &payload, &surf, None, Some(scripts));
            let parsed: Value = serde_json::from_str(&raw).expect("valid json");
            assert_eq!(parsed["decision"], expected, "cmd={cmd} raw={raw}");
        }
    }
    cleanup_dir(&tmp);
}

#[test]
fn write_existing_file_denied_before_read_and_allowed_after_post_tool_read() {
    let tmp = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("target")
        .join(format!("agy-core-rw-{}", std::process::id()));
    cleanup_dir(&tmp);
    let surf = tmp.join("surface");
    let work = tmp.join("workspace");
    let isolated_tmp = tmp.join("isolated-tmp");
    std::fs::create_dir_all(&surf).expect("mkdir surf");
    std::fs::create_dir_all(&work).expect("mkdir work");
    std::fs::create_dir_all(&isolated_tmp).expect("mkdir tmp");
    let target = work.join("app.rs");
    std::fs::write(&target, "fn main() {}\n").expect("write target");

    let write_payload = json!({
        "conversationId": "it-rw-1",
        "cwd": work.to_string_lossy(),
        "toolCall": {"name": "write_file", "args": {"Path": target.to_string_lossy()}}
    })
    .to_string();
    let sd = scripts_dir();
    let sd_opt = sd.is_dir().then_some(sd.as_path());
    if let Some(scripts) = sd_opt {
        let v1: Value = serde_json::from_str(&run_bin(
            &["hook", "pre-tool"],
            &write_payload,
            &surf,
            Some(&isolated_tmp),
            Some(scripts),
        ))
        .expect("json");
        assert_eq!(v1["decision"], "deny");
    }

    let read_payload = json!({
        "conversationId": "it-rw-1",
        "cwd": work.to_string_lossy(),
        "stepIdx": 5,
        "toolCall": {"name": "read_file", "args": {"Path": target.to_string_lossy()}}
    })
    .to_string();
    let post_out = run_bin(
        &["hook", "post-tool"],
        &read_payload,
        &surf,
        Some(&isolated_tmp),
        sd_opt,
    );
    assert_eq!(post_out, "{}");

    let v2: Value = serde_json::from_str(&run_bin(
        &["hook", "pre-tool"],
        &write_payload,
        &surf,
        Some(&isolated_tmp),
        None,
    ))
    .expect("json");
    assert_eq!(v2["decision"], "allow");
    cleanup_dir(&tmp);
}

#[test]
fn redact_utf8_and_delegate_error_single_json_contract() {
    let tmp = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("target")
        .join(format!("agy-core-red-{}", std::process::id()));
    cleanup_dir(&tmp);
    let surf = tmp.join("surface");
    let bad_scripts = tmp.join("bad-scripts");
    std::fs::create_dir_all(&surf).expect("mkdir surf");
    std::fs::create_dir_all(&bad_scripts).expect("mkdir scripts");
    let ver = run_bin(&["--version"], "", &surf, None, None);
    assert_eq!(ver.trim(), format!("gild-agent-core {}", env!("CARGO_PKG_VERSION")));
    let red = run_bin(
        &["redact"],
        "안녕하세요 Bearer   secret_token_999 token=ghp_1234567890abcdef1234",
        &surf,
        None,
        None,
    );
    assert!(red.contains("안녕하세요 Bearer [REDACTED]"));
    assert!(!red.contains("secret_token_999"));
    assert!(!red.contains("ghp_123456"));

    std::fs::write(
        bad_scripts.join("hook_pre_tool.py"),
        "import sys; print('{\"decision\":\"deny\",\"reason\":\"boom\"}'); sys.exit(2)\n",
    )
    .expect("write mock script");
    let payload = json!({
        "conversationId": "it-err-1",
        "cwd": tmp.to_string_lossy(),
        "toolCall": {"name": "invoke_subagent", "args": {"TypeName": "explore"}}
    })
    .to_string();
    let out = run_bin_raw(
        &["hook", "pre-tool"],
        &payload,
        &surf,
        None,
        Some(&bad_scripts),
    );
    assert_eq!(out.status.code(), Some(2));
    let stdout = String::from_utf8(out.stdout).expect("utf8");
    let parsed: Value = serde_json::from_str(stdout.trim()).expect("exactly one json object");
    assert_eq!(parsed["decision"], "deny");

    std::fs::write(
        bad_scripts.join("hook_pre_tool.py"),
        "import sys; sys.stderr.write('leak Bearer abc~secret_999\\n'); sys.exit(7)\n",
    )
    .expect("write mock empty-stdout script");
    let out2 = run_bin_raw(
        &["hook", "pre-tool"],
        &payload,
        &surf,
        None,
        Some(&bad_scripts),
    );
    assert_eq!(out2.status.code(), Some(7));
    let stderr2 = String::from_utf8(out2.stderr).expect("utf8");
    assert!(!stderr2.contains("abc~secret_999"));
    assert!(stderr2.contains("Bearer [REDACTED]"));
    cleanup_dir(&tmp);
}

#[test]
fn hook_stop_fast_path_and_delegation_parity() {
    let tmp = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("target")
        .join(format!("agy-core-stop-{}", std::process::id()));
    cleanup_dir(&tmp);
    let surf = tmp.join("surface");
    let mock_scripts = tmp.join("scripts");
    std::fs::create_dir_all(&surf).expect("mkdir surf");
    std::fs::create_dir_all(&mock_scripts).expect("mkdir scripts");
    std::fs::write(
        mock_scripts.join("hook_stop.py"),
        "import sys; sys.stdin.read(); print('{\"decision\":\"continue\",\"reason\":\"delegated\"}')\n",
    )
    .expect("write mock hook_stop.py");

    let clean_tmp =
        std::env::temp_dir().join(format!("agy-core-stop-clean-{}", std::process::id()));
    let omo_parent = std::env::temp_dir().join(format!("agy-core-stop-omo-{}", std::process::id()));
    let omo_child = omo_parent.join("nested").join("pkg");
    cleanup_dir(&clean_tmp);
    cleanup_dir(&omo_parent);
    std::fs::create_dir_all(&clean_tmp).expect("mkdir clean_tmp");
    std::fs::create_dir_all(omo_parent.join(".omo")).expect("mkdir explicit .omo");
    std::fs::create_dir_all(&omo_child).expect("mkdir omo_child");

    // 1. Provably side-effect-free payloads short-circuit in Rust without calling mock hook_stop.py
    for fast_payload in [
        json!({"conversationId": ""}),
        json!({"conversationId": "s1", "terminationReason": "NO_TOOL_CALL", "fullyIdle": false}),
        json!({"conversationId": "s1", "terminationReason": "NO_TOOL_CALL", "willRetry": true}),
        json!({"conversationId": "s1", "terminationReason": "NO_TOOL_CALL", "executionNum": 15}),
        json!({"conversationId": "s1", "terminationReason": "NO_TOOL_CALL", "cwd": clean_tmp.to_string_lossy()}),
    ] {
        let out = run_bin(
            &["hook", "stop"],
            &fast_payload.to_string(),
            &surf,
            None,
            Some(&mock_scripts),
        );
        assert_eq!(
            out.trim(),
            "{}",
            "expected Rust fast-path for {fast_payload}"
        );
    }

    // 2. Interrupt-with-retry, numeric conversationId, hasPendingQuestion, prose, explicit ancestor .omo/,
    //    and deeply nested JSON (>128 depth) MUST delegate to Python.
    let deep_payload = format!(
        "{{\"conversationId\":\"s2\",\"terminationReason\":\"NO_TOOL_CALL\",\"finalModelOutput\":\"All tests passed.\",\"extra\":{}0{}}}",
        "[".repeat(132),
        "]".repeat(132)
    );
    for deleg_raw in [
        json!({"conversationId": "s2", "terminationReason": "ERROR", "willRetry": true}).to_string(),
        json!({"conversationId": 7, "terminationReason": "ERROR"}).to_string(),
        json!({"conversationId": "s2", "terminationReason": "NO_TOOL_CALL", "aborted": true, "fullyIdle": false}).to_string(),
        json!({"conversationId": "s2", "terminationReason": "NO_TOOL_CALL", "hasPendingQuestion": true}).to_string(),
        json!({"conversationId": "s2", "terminationReason": "NO_TOOL_CALL", "finalModelOutput": "All tests passed."}).to_string(),
        json!({"conversationId": "s2", "terminationReason": "NO_TOOL_CALL", "cwd": omo_child.to_string_lossy()}).to_string(),
        deep_payload,
    ] {
        let out = run_bin(
            &["hook", "stop"],
            &deleg_raw,
            &surf,
            None,
            Some(&mock_scripts),
        );
        let parsed: Value = serde_json::from_str(out.trim()).expect("delegated json");
        assert_eq!(
            parsed["decision"], "continue",
            "expected delegation for {deleg_raw}"
        );
    }

    // 3. Relative cwd "." inside a directory with an explicit ancestor .omo/ MUST delegate to Python.
    let mut rel_cmd = Command::new(env!("CARGO_BIN_EXE_gild-agent-core"));
    rel_cmd
        .args(["hook", "stop"])
        .current_dir(&omo_child)
        .env("OMO_SURFACE_BASE", &surf)
        .env("OMO_NATIVE_SCRIPTS_DIR", &mock_scripts)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut rel_child = rel_cmd.spawn().expect("spawn relative stop");
    if let Some(mut stdin) = rel_child.stdin.take() {
        stdin
            .write_all(br#"{"conversationId":"s3","terminationReason":"NO_TOOL_CALL","cwd":"."}"#)
            .expect("write rel payload");
    }
    let rel_out = rel_child.wait_with_output().expect("wait rel stop");
    assert!(rel_out.status.success());
    let rel_parsed: Value =
        serde_json::from_str(String::from_utf8_lossy(&rel_out.stdout).trim()).expect("rel json");
    assert_eq!(rel_parsed["decision"], "continue");

    cleanup_dir(&clean_tmp);
    cleanup_dir(&omo_parent);
    cleanup_dir(&tmp);
}

#[path = "../src/sha256.rs"]
#[allow(dead_code)]
mod sha256_helper;

fn run_statusline(tmp: &Path, payload: &Value, no_color: bool) -> String {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_gild-agent-core"));
    cmd.args(["statusline"])
        .env("HOME", tmp)
        .env("OMO_SURFACE_BASE", tmp.join("surface"))
        .env("OMO_MEMORY_HOME", tmp.join("memory"))
        .env("OMO_STATUSLINE_PREFS_PATH", tmp.join("prefs.json"))
        .env(
            "OMO_STATUSLINE_SNAPSHOT_PATH",
            tmp.join("statusline-last.json"),
        )
        .env("OMO_AGY_USAGE_CACHE_PATH", tmp.join("agy-usage.json"))
        .env("OMO_CODEX_RATE_LIMITS_PATH", tmp.join("codex-rl.json"))
        .env("OMO_CLAUDE_RATE_LIMITS_PATH", tmp.join("claude-rl.json"))
        .env("OMO_AGY_ACCOUNT_CACHE_PATH", tmp.join("agy-account.json"))
        .env("OMO_AGY_SETTINGS_PATH", tmp.join("settings.json"))
        .env("OMO_AGY_CONFIG_PATH", tmp.join("agy-omo.jsonc"))
        .env("TERM", "xterm-256color")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if no_color {
        cmd.env("NO_COLOR", "1");
    } else {
        cmd.env_remove("NO_COLOR");
    }
    let mut child = cmd.spawn().expect("spawn statusline");
    if let Some(mut sin) = child.stdin.take() {
        sin.write_all(payload.to_string().as_bytes())
            .expect("write payload");
    }
    let out = child.wait_with_output().expect("wait statusline");
    assert!(
        out.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8(out.stdout).expect("utf8 stdout")
}

fn now_secs() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .expect("unix epoch")
        .as_secs_f64()
}

#[test]
fn statusline_wave0_snapshot_allowlist_and_bar_widths_and_unicode() {
    let tmp = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("target")
        .join(format!("agy-core-sl-w0-{}", std::process::id()));
    cleanup_dir(&tmp);
    std::fs::create_dir_all(tmp.join("surface")).expect("mkdir");

    // 1. Snapshot allowlist strips arbitrary secrets/unknown keys and caps subagents to 16
    let mut subs = Vec::new();
    for i in 0..20 {
        subs.push(json!({
            "name": format!("sub-{i}"),
            "role": "worker",
            "status": "running",
            "model": "codex",
            "secret_env": "leaked"
        }));
    }
    let payload = json!({
        "terminal_width": 94,
        "conversation_id": "conv-snap-allowlist",
        "agent_state": "working",
        "cwd": tmp.to_string_lossy(),
        "context_window": {
            "used_percentage": 42.0,
            "context_window_size": 200_000,
            "total_input_tokens": 1000,
            "total_output_tokens": 500,
            "secret_api_key": "sk-secret-value"
        },
        "quota": {
            "gemini-weekly": {
                "remaining_fraction": 0.50,
                "reset_in_seconds": 302_400
            }
        },
        "subagents": subs,
        "secret_token": "ghp_secret123",
        "transcript": "private messages"
    });
    std::fs::write(
        tmp.join("prefs.json"),
        json!({"quota_mode": "bars", "show_pace": false}).to_string(),
    )
    .expect("write prefs");
    let out_94 = run_statusline(&tmp, &payload, true);
    assert!(out_94.contains("G7d 50% ███░░"), "out_94={out_94}");

    let snap: Value = serde_json::from_str(
        &std::fs::read_to_string(tmp.join("statusline-last.json")).expect("read snap"),
    )
    .expect("parse snap");
    assert!(snap.get("secret_token").is_none());
    assert!(snap.get("transcript").is_none());
    assert!(snap["context_window"].get("secret_api_key").is_none());
    assert_eq!(
        snap["context_window"].as_object().map(serde_json::Map::len),
        Some(4)
    );
    let snap_subs = snap["subagents"].as_array().expect("subagents array");
    assert_eq!(snap_subs.len(), 16);
    assert!(snap_subs[0].get("secret_env").is_none());

    // 2. Breakpoint parity at terminal_width=76 (avail=74 -> 4) & 54 (avail=52 -> 3) & 53 (avail=51 -> 0)
    let mut p76 = payload.clone();
    p76["terminal_width"] = json!(76);
    let out_76 = run_statusline(&tmp, &p76, true);
    assert!(out_76.contains("G7d 50% ██░░"), "out_76={out_76}");

    let mut p54 = payload.clone();
    p54["terminal_width"] = json!(54);
    let out_54 = run_statusline(&tmp, &p54, true);
    assert!(out_54.contains("G7d 50% ██░"), "out_54={out_54}");

    let mut p53 = payload.clone();
    p53["terminal_width"] = json!(53);
    let out_53 = run_statusline(&tmp, &p53, true);
    assert!(
        out_53.contains("G7d 50%") && !out_53.contains('█') && !out_53.contains('░'),
        "out_53={out_53}"
    );

    // 3. Combining marks & variation selectors have zero width so account email isn't truncated early
    std::fs::write(
        tmp.join("agy-account.json"),
        json!({
            "ts": now_secs(),
            "signed_in": true,
            "account": "e\u{0301}user\u{200B}\u{FE0F}@x.io"
        })
        .to_string(),
    )
    .expect("write acct");
    let out_uni = run_statusline(&tmp, &payload, true);
    assert!(
        out_uni.contains("e\u{0301}user\u{200B}\u{FE0F}@x.io"),
        "out_uni={out_uni}"
    );

    cleanup_dir(&tmp);
}

#[test]
fn statusline_wave0_worktree_commondir_and_kibitz_sha_suffix() {
    let tmp = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("target")
        .join(format!("agy-core-sl-wt-{}", std::process::id()));
    cleanup_dir(&tmp);
    let main_repo = tmp.join("main-repo");
    let wt_dir = tmp.join("wt-dir");
    let wt_git = main_repo.join(".git").join("worktrees").join("wt-1");
    std::fs::create_dir_all(&wt_git).expect("mkdir wt_git");
    std::fs::create_dir_all(&wt_dir).expect("mkdir wt_dir");
    std::fs::create_dir_all(tmp.join("surface")).expect("mkdir surface");
    std::fs::write(wt_git.join("commondir"), "../..\n").expect("write commondir");
    std::fs::write(wt_git.join("HEAD"), "ref: refs/heads/feat-wt\n").expect("write HEAD");
    std::fs::write(
        wt_dir.join(".git"),
        format!("gitdir: {}\n", wt_git.display()),
    )
    .expect("write .git file");

    let canon_main = std::fs::canonicalize(&main_repo).expect("canon main");
    let main_id = format!(
        "main-repo-{}",
        sha256_helper::sha256_prefix(&canon_main.to_string_lossy(), 8)
    );
    let mem_repo_git = tmp
        .join("memory")
        .join("agents")
        .join(&main_id)
        .join("repo")
        .join(".git");
    std::fs::create_dir_all(&mem_repo_git).expect("mkdir mem git");
    std::fs::write(mem_repo_git.join("HEAD"), "ref: refs/heads/main\n").expect("write mem HEAD");

    let cid = "conv:sub/123::abc";
    let sc = format!("conv_sub_123_abc-{}", sha256_helper::sha256_prefix(cid, 8));
    let ledger_dir = tmp
        .join("memory")
        .join("agents")
        .join(&main_id)
        .join("runtime")
        .join("recall")
        .join("ledger");
    std::fs::create_dir_all(&ledger_dir).expect("mkdir ledger");
    std::fs::write(
        ledger_dir.join(format!("{sc}.json")),
        json!({"surfaced": {"notes/a.md": 1, "notes/b.md": 2}}).to_string(),
    )
    .expect("write ledger");

    let payload = json!({
        "terminal_width": 120,
        "conversation_id": cid,
        "cwd": wt_dir.to_string_lossy(),
        "agent_state": "ready",
        "vcs": {"branch": "ignored", "dirty": false}
    });
    std::fs::write(
        tmp.join("prefs.json"),
        json!({"show_vcs": true}).to_string(),
    )
    .expect("prefs");
    let out = run_statusline(&tmp, &payload, true);
    assert!(out.contains("mem:main-repo"), "out={out}");
    assert!(out.contains("kibitz:2"), "out={out}");
    assert!(out.contains("feat-wt"), "out={out}");

    cleanup_dir(&tmp);
}

#[test]
fn statusline_wave2_quota_aging_and_pace_marker() {
    let tmp = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("target")
        .join(format!("agy-core-sl-w2-pace-{}", std::process::id()));
    cleanup_dir(&tmp);
    std::fs::create_dir_all(tmp.join("surface")).expect("mkdir surface");
    let now = now_secs();

    // Cached quota aging: 10860s (3h1m) written 3600s ago -> ~7260s (2h0m/2h1m), NOT 3h1m
    // Also test RFC3339 `reset_time` aging on `3p-weekly`
    std::fs::write(
        tmp.join("agy-usage.json"),
        json!({
            "ts": now - 3600.0,
            "quota": {
                "gemini-weekly": {
                    "remaining_fraction": 0.50,
                    "reset_in_seconds": 10_860.0
                },
                "3p-weekly": {
                    "remaining_fraction": 0.50,
                    "reset_in_seconds": 302_400.0
                }
            }
        })
        .to_string(),
    )
    .expect("write agy cache");

    std::fs::write(
        tmp.join("prefs.json"),
        json!({"quota_mode": "bars", "show_pace": true, "pace_unicode": false}).to_string(),
    )
    .expect("write prefs");

    let payload = json!({
        "terminal_width": 120,
        "conversation_id": "conv-wave2-pace",
        "cwd": tmp.to_string_lossy(),
        "agent_state": "working"
    });
    let out = run_statusline(&tmp, &payload, true);
    assert!(out.contains("G7d 50%"), "missing aged quota: {out}");
    assert!(
        out.contains("2h0m") || out.contains("2h1m"),
        "expected aged ~2h countdown: {out}"
    );
    assert!(!out.contains("3h"), "un-aged 3h countdown leaked: {out}");
    assert!(
        out.contains("3P7d 50% ██|░░"),
        "missing ASCII pace marker: {out}"
    );

    // Opt-in unicode pace glyph '┊' & color tint when behind pace
    std::fs::write(
        tmp.join("prefs.json"),
        json!({"quota_mode": "bars", "show_pace": true, "pace_unicode": true}).to_string(),
    )
    .expect("write uni prefs");
    let mut p_uni = payload;
    p_uni["quota"] = json!({
        "gemini-weekly": {
            "remaining_fraction": 0.15,
            "reset_in_seconds": 362_880.0
        }
    });
    let out_uni = run_statusline(&tmp, &p_uni, false);
    assert!(
        out_uni.contains('┊'),
        "missing unicode pace marker: {out_uni}"
    );
    assert!(
        out_uni.contains("\x1b[31m┊\x1b[0m"),
        "expected red behind-pace tint: {out_uni:?}"
    );

    cleanup_dir(&tmp);
}

fn write_wave2_cap(surf_conv: &Path, cid: &str) {
    let body = json!({
        "schemaVersion": 1,
        "seq": 7,
        "conv_id": cid,
        "modes": {"keywords": ["ULW"], "armed": true, "goal_loop": "running", "compound_mode": "ulw-loop"},
        "capabilities": {"by_role": {"skill_catalog": {"server": "skill-catalog", "connected": true, "calls": 2, "loaded_skills": ["debugging", "programming"]}}, "recent_events": []},
        "memfs": {"enabled": true, "head_sha": "deadbeef12345678", "system_tokens_est": 500, "system_token_cap": 2000, "reflection_due": true, "dream_overdue": true, "kibitz": {"surfaced_count": 3, "last_paths": ["notes/a.md", "/etc/passwd", "notes/b.md"]}},
        "guardrails": {"claim_unverified": true, "doom_loop_active": false, "doom_loop_max_streak": 0, "stale_guard_active": false, "edit_verify_pending": true, "nested_pending": 2, "compaction_epoch": 3, "alert_count": 1}
    });
    std::fs::write(surf_conv.join("capabilities_memory.json"), body.to_string())
        .expect("write cap");
}

#[test]
fn statusline_wave2_priority_trust_pill_hc_parked_and_omo_summary() {
    let tmp = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("target")
        .join(format!("agy-core-sl-w2-trust-{}", std::process::id()));
    cleanup_dir(&tmp);
    let cid = "conv-wave2-trust";
    let surf_conv = tmp
        .join("surface")
        .join(sha256_helper::sha256_prefix(cid, 24));
    std::fs::create_dir_all(&surf_conv).expect("mkdir surf_conv");
    let now = now_secs();
    write_wave2_cap(&surf_conv, cid);

    std::fs::write(
        tmp.join("surface").join("_hc_lanes.json"),
        json!({
            "lanes": {
                "l1": {"conv_id": cid, "status": "running", "ts": now, "template": "codex-sol"},
                "l2": {"conv_id": cid, "status": "paused", "ts": now, "template": "claude-opus"}
            }
        })
        .to_string(),
    )
    .expect("write hc lanes");

    let ws = tmp.join("ws");
    std::fs::create_dir_all(&ws).expect("mkdir ws");
    let canon_ws = std::fs::canonicalize(&ws).expect("canon ws");
    let ws_id = format!(
        "ws-{}",
        sha256_helper::sha256_prefix(&canon_ws.to_string_lossy(), 8)
    );
    let mem_git = tmp
        .join("memory")
        .join("agents")
        .join(&ws_id)
        .join("repo")
        .join(".git");
    std::fs::create_dir_all(&mem_git).expect("mkdir mem git");
    std::fs::write(mem_git.join("HEAD"), "ref: refs/heads/main\n").expect("write mem HEAD");

    let payload = json!({
        "terminal_width": 120,
        "conversation_id": cid,
        "cwd": ws.to_string_lossy(),
        "agent_state": "working",
        "quota": {"gemini-weekly": {"remaining_fraction": 0.80, "reset_in_seconds": 400_000.0}}
    });
    let out = run_statusline(&tmp, &payload, true);
    assert!(out.contains("!claim"), "missing trust pill: {out}");
    assert!(out.contains("hc ▶1 ⏸1"), "missing hc split: {out}");
    assert!(
        out.contains("ref!") && out.contains("dream!"),
        "missing mem due badges: {out}"
    );

    let snap: Value = serde_json::from_str(
        &std::fs::read_to_string(tmp.join("statusline-last.json")).expect("read snap"),
    )
    .expect("parse snap");
    let sum = &snap["omo_summary"];
    for legacy_k in [
        "seq",
        "keywords",
        "armed",
        "goal_loop",
        "compound_mode",
        "memfs_head",
        "memfs_tokens_est",
        "kibitz_count",
        "active_cap_roles",
    ] {
        assert!(sum.get(legacy_k).is_some(), "missing legacy key {legacy_k}");
    }
    assert_eq!(sum["reflection_due"], true);
    assert_eq!(sum["dream_overdue"], true);
    assert_eq!(sum["system_token_cap"], 2000);
    assert_eq!(sum["kibitz_paths"], json!(["notes/a.md", "notes/b.md"]));
    assert_eq!(sum["loaded_skills"], json!(["debugging", "programming"]));
    assert_eq!(sum["guardrails"]["claim_unverified"], true);
    assert_eq!(sum["guardrails"]["edit_verify_pending"], true);
    assert_eq!(sum["guardrails"]["nested_pending"], 2);
    assert_eq!(sum["guardrails"]["compaction_epoch"], 3);
    assert_eq!(sum["guardrails"]["alert_count"], 1);
    cleanup_dir(&tmp);
}

#[test]
fn statusline_wave2_tight_widths_and_healthy_cap_size_guard() {
    let tmp = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("target")
        .join(format!("agy-core-sl-w2-tight-{}", std::process::id()));
    cleanup_dir(&tmp);
    let cid = "conv-wave2-tight";
    let surf_conv = tmp
        .join("surface")
        .join(sha256_helper::sha256_prefix(cid, 24));
    std::fs::create_dir_all(&surf_conv).expect("mkdir surf_conv");
    write_wave2_cap(&surf_conv, cid);

    let payload = json!({
        "terminal_width": 120,
        "conversation_id": cid,
        "cwd": tmp.to_string_lossy(),
        "agent_state": "working",
        "quota": {"gemini-weekly": {"remaining_fraction": 0.80, "reset_in_seconds": 400_000.0}}
    });
    for tw in [44_u64, 60] {
        let mut p_tight = payload.clone();
        p_tight["terminal_width"] = json!(tw);
        let tight_out = run_statusline(&tmp, &p_tight, true);
        let first_line = tight_out.lines().next().unwrap_or("");
        assert!(first_line.contains("!claim"), "tw={tw} line1={first_line}");
        for ln in tight_out.lines() {
            assert!(
                ln.chars().count() <= usize::try_from(tw).expect("tw") - 2,
                "tw={tw} overflowed: {ln}"
            );
        }
    }

    // Healthy session emits zero trust pill, and >32 KiB cap file is ignored
    std::fs::write(
        surf_conv.join("capabilities_memory.json"),
        json!({
            "schemaVersion": 1,
            "seq": 8,
            "conv_id": cid,
            "guardrails": {"claim_unverified": false, "doom_loop_active": false, "stale_guard_active": false, "alert_count": 0}
        })
        .to_string(),
    )
    .expect("write healthy cap");
    let out_healthy = run_statusline(&tmp, &payload, true);
    assert!(
        !out_healthy.contains('!'),
        "healthy must be silent: {out_healthy}"
    );

    let big_pad = "x".repeat(33 * 1024);
    std::fs::write(
        surf_conv.join("capabilities_memory.json"),
        json!({
            "schemaVersion": 1,
            "seq": 9,
            "conv_id": cid,
            "pad": big_pad,
            "guardrails": {"claim_unverified": true, "alert_count": 1}
        })
        .to_string(),
    )
    .expect("write oversized cap");
    let out_oversized = run_statusline(&tmp, &payload, true);
    assert!(
        !out_oversized.contains("!claim"),
        "oversized >32 KiB cap file should be ignored: {out_oversized}"
    );

    cleanup_dir(&tmp);
}
