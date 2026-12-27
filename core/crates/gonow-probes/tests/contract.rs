use std::fs::{self, OpenOptions};
use std::io::Write;
use std::process::Command;

use gonow_probes::{
    git_status, parse_screen_footer, probe_jsonl_with_fallback, probe_sqlite_readonly, AgentKind,
    JsonlTailer,
};
use tempfile::tempdir;

#[test]
fn jsonl_tailer_tracks_inode_offset_and_survives_atomic_rename() {
    let dir = tempdir().expect("tempdir");
    let log_path = dir.path().join("transcript.jsonl");
    fs::write(&log_path, "{\"role\":\"user\",\"text\":\"one\"}\n{\"role\":\"assistant\",\"text\":\"two\"}\n")
        .expect("seed jsonl");

    let mut tailer = JsonlTailer::new(log_path.clone());
    let first = tailer.poll_new_lines().expect("initial poll");
    assert_eq!(first.len(), 2);
    let first_cursor = tailer.cursor().expect("cursor recorded");
    assert!(first_cursor.offset > 0);

    {
        let mut fh = OpenOptions::new().append(true).open(&log_path).expect("append");
        writeln!(fh, "{{\"role\":\"user\",\"text\":\"three\"}}").expect("write third");
    }
    let appended = tailer.poll_new_lines().expect("incremental poll");
    assert_eq!(appended.len(), 1);
    assert!(appended[0].contains("three"));

    let staged = dir.path().join("transcript.jsonl.tmp");
    fs::write(&staged, "{\"role\":\"assistant\",\"text\":\"rotated\"}\n").expect("write staged");
    fs::rename(&staged, &log_path).expect("atomic rename");

    let rotated = tailer.poll_new_lines().expect("post-rename poll");
    assert_eq!(rotated.len(), 1);
    assert!(rotated[0].contains("rotated"));
}

#[test]
fn sqlite_probe_degrades_to_hc_read_fallback_on_corrupt_database() {
    let dir = tempdir().expect("tempdir");
    let db_path = dir.path().join("corrupt.sqlite");
    fs::write(&db_path, b"not a valid sqlite database header").expect("write corrupt db");

    let fallback = "Assistant ready\nctx 42% | 5h 80%\n";
    let out = probe_sqlite_readonly(&db_path, Some(fallback)).expect("graceful fallback");
    assert!(out.degraded_to_hc_read);
    assert_eq!(out.footer.context_percent, Some(42));
}

#[test]
fn jsonl_probe_degrades_to_hc_read_fallback_on_truncated_utf8() {
    let dir = tempdir().expect("tempdir");
    let path = dir.path().join("broken.jsonl");
    fs::write(&path, [0xff, 0xfe, b'{', b'"', b'x']).expect("write broken bytes");

    let fallback = "Working on patch\nNEEDS ANSWER: Proceed? [y/N]\nctx 61%\n";
    let out = probe_jsonl_with_fallback(&path, AgentKind::Agy, Some(fallback))
        .expect("graceful jsonl fallback");
    assert!(out.degraded_to_hc_read);
    assert!(out.footer.needs_answer);
    assert_eq!(out.footer.context_percent, Some(61));
}

#[test]
fn screen_footer_parser_extracts_ctx_quota_and_needs_answer() {
    let screen = "\
Step 3 complete
NEEDS ANSWER: Approve migration plan? (y/n)
model-a | ctx 74% | quota 5h 88% / 7d 62%
";
    let footer = parse_screen_footer(screen);
    assert_eq!(footer.context_percent, Some(74));
    assert!(footer.needs_answer);
    assert!(footer.quota_summary.as_deref().unwrap_or_default().contains("88%"));
}

#[test]
fn git_cli_adapter_reports_branch_and_untracked_files() {
    let dir = tempdir().expect("tempdir");
    let run_git = |args: &[&str]| {
        let out = Command::new("git")
            .args(args)
            .current_dir(dir.path())
            .env("GIT_AUTHOR_NAME", "Example User")
            .env("GIT_AUTHOR_EMAIL", "example@example.invalid")
            .env("GIT_COMMITTER_NAME", "Example User")
            .env("GIT_COMMITTER_EMAIL", "example@example.invalid")
            .output()
            .expect("spawn git");
        assert!(out.status.success(), "git {:?} failed", args);
    };

    run_git(&["init", "-b", "main"]);
    fs::write(dir.path().join("README.md"), "# demo\n").expect("write readme");
    run_git(&["add", "README.md"]);
    run_git(&["commit", "-m", "initial"]);
    fs::write(dir.path().join("untracked.txt"), "pending\n").expect("write untracked");

    let st = git_status(dir.path()).expect("git status");
    assert_eq!(st.branch, "main");
    assert!(st.dirty);
    assert_eq!(st.untracked, 1);
}
