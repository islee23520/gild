use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;
use std::process::Command;
use std::time::{Duration, Instant};

use gonow_probes::{
    extract_fallback_turns, git_diff, git_short_log, git_status, parse_screen_footer,
    probe_jsonl_with_fallback, probe_sqlite_readonly, reduce_jsonl_lines, should_reconcile,
    AgentKind, JsonlTailer, ProbeError, TranscriptWatcher,
};
use rusqlite::Connection;
use tempfile::tempdir;

fn init_git_repo(dir: &Path, args: &[&str]) {
    let out = Command::new("git")
        .args(args)
        .current_dir(dir)
        .env("GIT_AUTHOR_NAME", "Example User")
        .env("GIT_AUTHOR_EMAIL", "example@example.invalid")
        .env("GIT_COMMITTER_NAME", "Example User")
        .env("GIT_COMMITTER_EMAIL", "example@example.invalid")
        .output()
        .expect("spawn git");
    assert!(out.status.success(), "git {:?} failed", args);
}

#[test]
fn tailer_buffers_unterminated_line_until_newline() {
    let dir = tempdir().expect("tempdir");
    let path = dir.path().join("partial.jsonl");
    fs::write(&path, "{\"role\":\"user\",\"text\":\"par").expect("write partial");

    let mut tailer = JsonlTailer::new(path.clone());
    assert!(tailer.poll_new_lines().expect("poll partial").is_empty());

    let mut fh = OpenOptions::new().append(true).open(&path).expect("append");
    writeln!(fh, "tial\"}}").expect("finish line");

    let lines = tailer.poll_new_lines().expect("poll complete");
    assert_eq!(lines, vec!["{\"role\":\"user\",\"text\":\"partial\"}"]);
}

#[test]
fn tailer_resets_when_file_truncated_and_recovers_after_bad_utf8_line() {
    let dir = tempdir().expect("tempdir");
    let path = dir.path().join("stream.jsonl");
    fs::write(&path, b"first line padded for truncation\nsecond line\n").expect("seed");

    let mut tailer = JsonlTailer::new(path.clone());
    assert_eq!(tailer.poll_new_lines().expect("initial").len(), 2);

    fs::write(&path, b"short\n").expect("truncate");
    assert_eq!(tailer.poll_new_lines().expect("after truncate"), vec!["short"]);

    let mut fh = OpenOptions::new().append(true).open(&path).expect("append");
    fh.write_all(b"\xff\xfe\n{\"role\":\"user\",\"text\":\"after-bad\"}\n")
        .expect("write bad then good");
    let err = tailer.poll_new_lines().expect_err("bad utf-8 must error");
    assert!(matches!(err, ProbeError::MalformedTranscript(_)));

    let mut fh = OpenOptions::new().append(true).open(&path).expect("append next");
    writeln!(fh, "{{\"role\":\"user\",\"text\":\"next\"}}").expect("write next");
    let recovered = tailer.poll_new_lines().expect("recovered poll");
    assert_eq!(recovered, vec!["{\"role\":\"user\",\"text\":\"next\"}"]);
}

#[test]
fn watcher_detects_atomic_rename_and_reconciles_on_interval() {
    let dir = tempdir().expect("tempdir");
    let target = dir.path().join("session.jsonl");
    fs::write(&target, "{\"role\":\"user\",\"text\":\"v1\"}\n").expect("seed");

    let interval = Duration::from_secs(10);
    let base = Instant::now();
    assert!(!should_reconcile(base, base + Duration::from_secs(9), interval));
    assert!(should_reconcile(base, base + interval, interval));

    let mut watcher = TranscriptWatcher::new(interval).expect("create watcher");
    watcher.set_last_reconcile(base);
    watcher.watch(&target).expect("watch file");
    assert_eq!(watcher.watched_count(), 1);

    let staged = dir.path().join("session.jsonl.tmp");
    fs::write(&staged, "{\"role\":\"assistant\",\"text\":\"v2\"}\n").expect("write staged");
    fs::rename(&staged, &target).expect("atomic rename");

    let expected = fs::canonicalize(&target).expect("canonical target");
    let deadline = Instant::now() + Duration::from_secs(2);
    let mut saw_target = false;
    while Instant::now() < deadline {
        let changed = watcher.drain_changes(base + Duration::from_millis(10));
        if changed.contains(&expected) {
            saw_target = true;
            break;
        }
        std::thread::yield_now();
    }
    assert!(saw_target, "parent directory watcher must observe atomic rename");

    let reconciled = watcher.drain_changes(base + interval);
    assert_eq!(reconciled, vec![expected]);
}

#[test]
fn footer_parser_handles_ansi_context_left_quotas_and_negative_case() {
    let codex_screen = "\x1b[32mStep complete\x1b[0m\n\x1b]0;title\x07gpt-x · 60% context left · codex 5h 91% · codex 7d 54%\n";
    let footer = parse_screen_footer(codex_screen);
    assert_eq!(footer.context_percent, Some(40));
    assert!(!footer.needs_answer);
    assert_eq!(footer.prompt_summary, None);
    assert_eq!(footer.quota_summary.as_deref(), Some("codex 5h 91% / codex 7d 54%"));

    let ratio_screen = "Status ready\n50K/100K (50%)\nG5h 74% · 3P7d 60%\n";
    let rf = parse_screen_footer(ratio_screen);
    assert_eq!(rf.context_percent, Some(50));
    assert_eq!(rf.quota_summary.as_deref(), Some("G5h 74% / 3P7d 60%"));

    let fallback_turns = extract_fallback_turns("Line one\n────\nctx 42% | 5h 80%\n");
    assert_eq!(fallback_turns.len(), 1);
    assert_eq!(fallback_turns[0].text, "Line one");
}

#[test]
fn agy_golden_transcript_unwraps_request_rolls_back_step_and_parses_timestamp() {
    let lines = [
        r#"{"step_index":1,"type":"USER_INPUT","source":"USER_EXPLICIT","created_at":"2026-01-02T03:04:05.250Z","content":"<USER_REQUEST>\nFix bug\n</USER_REQUEST>\n<ADDITIONAL_METADATA>x</ADDITIONAL_METADATA>"}"#,
        r#"{"step_index":2,"type":"PLANNER_RESPONSE","created_at":"2026-01-02T03:04:06Z","content":"Draft answer"}"#,
        r#"{"step_index":2,"type":"PLANNER_RESPONSE","created_at":"2026-01-02T03:04:07Z","content":"Final answer","tool_calls":[{"name":"ask_question","args":{"questions":[{"question":"Ship?","options":["Yes","No"]}]}}]}"#,
    ];
    let (turns, malformed) = reduce_jsonl_lines(lines, AgentKind::Agy);
    assert_eq!(malformed, 0);
    assert_eq!(turns.len(), 2);
    assert_eq!(turns[0].role, "user");
    assert_eq!(turns[0].text, "Fix bug");
    assert_eq!(turns[0].timestamp_ms, Some(1_767_323_045_250));
    assert_eq!(turns[1].role, "assistant");
    assert_eq!(turns[1].text, "Final answer\n\nShip?\n- Yes\n- No");
}

#[test]
fn codex_and_omo_golden_transcripts_filter_synthetic_items() {
    let codex_lines = [
        r#"{"type":"event_msg","timestamp":"2026-01-02T00:00:00Z","payload":{"type":"task_started"}}"#,
        r#"{"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"<environment_context>hidden</environment_context>"}]}}"#,
        r#"{"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"Implement probe"}]}}"#,
        r#"{"type":"response_item","payload":{"type":"message","role":"developer","content":"skip me"}}"#,
        r#"{"type":"response_item","payload":{"type":"function_call","name":"request_user_input","arguments":"{\"questions\":[{\"question\":\"Proceed?\",\"options\":[{\"label\":\"Go\"}]}]}"}}"#,
    ];
    let (cturns, cmal) = reduce_jsonl_lines(codex_lines, AgentKind::Codex);
    assert_eq!(cmal, 0);
    assert_eq!(cturns.len(), 2);
    assert_eq!(cturns[0].text, "Implement probe");
    assert_eq!(cturns[1].text, "Proceed?\n- Go");

    let omo_lines = [
        r#"{"type":"model_change","modelId":"example-model"}"#,
        r#"{"type":"message","timestamp":"2026-01-02T00:01:00Z","message":{"role":"user","content":[{"type":"text","text":"Review patch"}]}}"#,
        r#"{"type":"message","timestamp":"2026-01-02T00:01:05Z","message":{"role":"assistant","content":[{"type":"text","text":"Looks good"}]}}"#,
    ];
    let (oturns, omal) = reduce_jsonl_lines(omo_lines, AgentKind::Omo);
    assert_eq!(omal, 0);
    assert_eq!(oturns.len(), 2);
    assert_eq!(oturns[0].role, "user");
    assert_eq!(oturns[0].text, "Review patch");
    assert_eq!(oturns[1].role, "assistant");
    assert_eq!(oturns[1].text, "Looks good");
}

#[test]
fn jsonl_probe_retains_valid_turns_when_mixed_with_corrupt_line() {
    let dir = tempdir().expect("tempdir");
    let path = dir.path().join("mixed.jsonl");
    fs::write(
        &path,
        "{\"role\":\"user\",\"text\":\"kept\"}\n{broken json\n",
    )
    .expect("write mixed");

    let out = probe_jsonl_with_fallback(&path, AgentKind::Generic, Some("ctx 15%\n"))
        .expect("mixed fallback");
    assert!(out.degraded_to_hc_read);
    assert_eq!(out.turns.len(), 1);
    assert_eq!(out.turns[0].text, "kept");
    assert_eq!(out.footer.context_percent, Some(15));

    let bad = dir.path().join("only_bad.jsonl");
    fs::write(&bad, "{not json\n").expect("write bad");
    let err = probe_jsonl_with_fallback(&bad, AgentKind::Generic, None)
        .expect_err("all-corrupt without fallback must error");
    assert!(matches!(err, ProbeError::MalformedTranscript(_)));
}

#[test]
fn sqlite_probe_reads_valid_schemas_and_handles_locked_and_unknown_dbs() {
    let dir = tempdir().expect("tempdir");

    let ok_db = dir.path().join("turns.sqlite");
    {
        let conn = Connection::open(&ok_db).expect("create db");
        conn.execute_batch(
            "CREATE TABLE turns (role TEXT, text TEXT, timestamp_ms INTEGER);
             INSERT INTO turns VALUES ('user', 'hello', 1000);
             INSERT INTO turns VALUES ('agent', 'hi', 2000);",
        )
        .expect("seed db");
    }
    let ok = probe_sqlite_readonly(&ok_db, Some("ctx 25%\n")).expect("read valid db");
    assert!(!ok.degraded_to_hc_read);
    assert_eq!(ok.turns.len(), 2);
    assert_eq!(ok.turns[1].role, "assistant");
    assert_eq!(ok.turns[1].text, "hi");
    assert_eq!(ok.turns[1].timestamp_ms, Some(2000));
    assert_eq!(ok.footer.context_percent, Some(25));

    let locked_conn = Connection::open(&ok_db).expect("open locker");
    locked_conn.execute_batch("BEGIN EXCLUSIVE;").expect("lock db");
    let busy_err = probe_sqlite_readonly(&ok_db, None).expect_err("locked db must fail fast");
    assert!(matches!(busy_err, ProbeError::SqliteBusy));
    let degraded = probe_sqlite_readonly(&ok_db, Some("Fallback line\nctx 88%\n"))
        .expect("locked db degrades cleanly");
    assert!(degraded.degraded_to_hc_read);
    assert_eq!(degraded.turns[0].text, "Fallback line");
    assert_eq!(degraded.footer.context_percent, Some(88));
    locked_conn.execute_batch("ROLLBACK;").expect("unlock db");

    let unknown_db = dir.path().join("unknown.sqlite");
    {
        let conn = Connection::open(&unknown_db).expect("create unknown");
        conn.execute_batch(
            "PRAGMA user_version = 999;
             CREATE TABLE mystery (id INTEGER, payload BLOB);",
        )
        .expect("seed unknown");
    }
    let schema_err = probe_sqlite_readonly(&unknown_db, None).expect_err("unknown schema error");
    assert!(matches!(schema_err, ProbeError::SqliteCorrupt(_)));
    let schema_fallback = probe_sqlite_readonly(&unknown_db, Some("Screen text\n"))
        .expect("unknown schema fallback");
    assert!(schema_fallback.degraded_to_hc_read);
    assert_eq!(schema_fallback.turns[0].text, "Screen text");
}

#[test]
fn git_adapter_covers_staged_modified_diff_log_unborn_and_non_repo() {
    let non_repo = tempdir().expect("non-repo");
    assert!(matches!(git_status(non_repo.path()), Err(ProbeError::GitFailed(_))));

    let repo = tempdir().expect("repo");
    init_git_repo(repo.path(), &["init", "-b", "main"]);
    let unborn = git_status(repo.path()).expect("unborn status");
    assert_eq!(unborn.branch, "main");
    assert!(!unborn.dirty);
    assert!(git_short_log(repo.path(), 5).expect("unborn log").is_empty());

    fs::write(repo.path().join("a.txt"), "one\n").expect("write a");
    init_git_repo(repo.path(), &["add", "a.txt"]);
    init_git_repo(repo.path(), &["commit", "-m", "initial commit"]);

    fs::write(repo.path().join("a.txt"), "two\n").expect("modify a");
    fs::write(repo.path().join("b.txt"), "staged\n").expect("write b");
    init_git_repo(repo.path(), &["add", "b.txt"]);
    fs::write(repo.path().join("c.txt"), "untracked\n").expect("write c");

    let st = git_status(repo.path()).expect("dirty status");
    assert!(st.dirty);
    assert_eq!(st.staged, 1);
    assert_eq!(st.modified, 1);
    assert_eq!(st.untracked, 1);

    let diff = git_diff(repo.path()).expect("diff");
    assert!(diff.contains("-one") && diff.contains("+two"));

    let log = git_short_log(repo.path(), 5).expect("short log");
    assert_eq!(log.len(), 1);
    assert_eq!(log[0].subject, "initial commit");
}
