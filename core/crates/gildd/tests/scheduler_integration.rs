use std::ffi::OsStr;
use std::net::SocketAddr;
use std::os::unix::fs::PermissionsExt;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use gildd::events::EventHub;
use gildd::rpc_data::dispatch_inner_rpc;
use gildd::scheduler::{
    default_tasks, tasks_for_workspaces, ScheduledTask, SchedulerHandle, TaskOutput, TaskRunner,
    TaskStatus, DEFAULT_SCHEDULER_INTERVAL_SEC,
};
use gildd::{build_router, evaluate_e2ee_gate, DaemonConfig, DaemonState, E2eePolicyDecision};
use serde_json::{json, Value};
use tempfile::tempdir;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Notify;
use tower::ServiceExt;

fn one_task(id: &str) -> Vec<ScheduledTask> {
    vec![ScheduledTask {
        id: id.to_owned(),
        args: vec!["doctor".to_owned(), "--json".to_owned()],
        min_interval_sec: 0,
        timeout_sec: 10,
        cwd: None,
    }]
}

async fn raw_http(addr: SocketAddr, method: &str, path: &str, body: Option<&str>) -> (u16, String) {
    let mut stream = TcpStream::connect(addr).await.expect("connect loopback");
    let payload = body.unwrap_or("");
    let req = format!(
        "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{payload}",
        payload.len()
    );
    stream.write_all(req.as_bytes()).await.expect("write req");
    let mut buf = String::new();
    stream.read_to_string(&mut buf).await.expect("read resp");
    let (head, resp_body) = buf.split_once("\r\n\r\n").unwrap_or((&buf, ""));
    let status = head
        .lines()
        .next()
        .and_then(|l| l.split_whitespace().nth(1))
        .and_then(|s| s.parse::<u16>().ok())
        .unwrap_or(0);
    (status, resp_body.to_owned())
}

#[tokio::test]
async fn change_only_strips_volatile_json_keys_and_suppresses_duplicate_sse() {
    let dir = tempdir().expect("tempdir");
    let events = EventHub::new("core-test-1".to_owned());
    let (_batch, mut rx) = events.subscribe(None);
    let call = Arc::new(AtomicUsize::new(0));
    let call_ref = call.clone();
    let runner: TaskRunner = Arc::new(move |_task| {
        let idx = call_ref.fetch_add(1, Ordering::SeqCst);
        Box::pin(async move {
            let stdout = match idx {
                0 => json!({
                    "ok": true,
                    "count": 3,
                    "ts": 1000,
                    "timestamp": "2027-01-01T00:00:00Z",
                    "checkedAt": "2027-01-01T00:00:00Z",
                    "generatedAt": "2027-01-01T00:00:00Z",
                    "elapsed_ms": 12,
                    "duration_ms": 15,
                    "ranAtMs": 1000,
                    "updatedAt": 1000,
                    "nested": { "ts": 1, "items": [{ "checkedAt": "a", "name": "alpha" }] }
                }),
                1 => json!({
                    "ok": true,
                    "count": 3,
                    "ts": 9999,
                    "timestamp": "2027-01-02T00:00:00Z",
                    "checkedAt": "2027-01-02T00:00:00Z",
                    "generatedAt": "2027-01-02T00:00:00Z",
                    "elapsed_ms": 88,
                    "duration_ms": 99,
                    "ranAtMs": 9999,
                    "updatedAt": 9999,
                    "nested": { "ts": 2, "items": [{ "checkedAt": "b", "name": "alpha" }] }
                }),
                _ => json!({
                    "ok": true,
                    "count": 4,
                    "ts": 10000,
                    "nested": { "ts": 3, "items": [{ "checkedAt": "c", "name": "alpha" }] }
                }),
            };
            TaskOutput {
                status: TaskStatus::Ok,
                exit_code: Some(0),
                stdout: stdout.to_string(),
                stderr: String::new(),
            }
        })
    });

    let handle = SchedulerHandle::with_runner(
        dir.path().to_path_buf(),
        one_task("fleet_health"),
        true,
        300,
        runner,
    );

    let first = handle.tick(&events, false).await;
    assert!(first.ok && !first.skipped_busy && first.changed);
    assert_eq!(first.results.len(), 1);
    assert!(first.results[0].changed);
    let ev1 = rx.try_recv().expect("first scheduler.updated SSE");
    assert_eq!(ev1.event_type, "scheduler.updated");

    let second = handle.tick(&events, false).await;
    assert!(second.ok && !second.skipped_busy && !second.changed);
    assert_eq!(second.results.len(), 1);
    assert!(!second.results[0].changed);
    assert!(rx.try_recv().is_err(), "duplicate SSE must be suppressed");

    let state_path = dir.path().join(".scheduler-state.json");
    assert!(state_path.is_file());
    assert!(!dir.path().join(".scheduler-state.json.tmp").exists());
    let mode = std::fs::metadata(&state_path).expect("meta").permissions().mode() & 0o777;
    assert_eq!(mode, 0o600);

    let third = handle.tick(&events, false).await;
    assert!(third.changed);
    let ev3 = rx.try_recv().expect("third scheduler.updated SSE on real diff");
    assert_eq!(ev3.event_type, "scheduler.updated");
}

#[tokio::test]
async fn concurrent_tick_returns_skipped_busy() {
    let dir = tempdir().expect("tempdir");
    let events = EventHub::new("core-test-2".to_owned());
    let started = Arc::new(Notify::new());
    let release = Arc::new(Notify::new());
    let started_ref = started.clone();
    let release_ref = release.clone();
    let runner: TaskRunner = Arc::new(move |_task| {
        let s = started_ref.clone();
        let r = release_ref.clone();
        Box::pin(async move {
            s.notify_one();
            r.notified().await;
            TaskOutput {
                status: TaskStatus::Ok,
                exit_code: Some(0),
                stdout: r#"{"ok":true}"#.to_owned(),
                stderr: String::new(),
            }
        })
    });

    let handle = SchedulerHandle::with_runner(
        dir.path().to_path_buf(),
        one_task("memory_audit"),
        true,
        60,
        runner,
    );
    let h1 = handle.clone();
    let e1 = events.clone();
    let task = tokio::spawn(async move { h1.tick(&e1, true).await });
    started.notified().await;

    assert!(handle.status().busy);
    let busy_report = handle.tick(&events, true).await;
    assert!(busy_report.skipped_busy);
    let busy_json = serde_json::to_value(&busy_report).expect("serialize");
    assert_eq!(busy_json["skippedBusy"], true);

    release.notify_one();
    let first = task.await.expect("first tick join");
    assert!(!first.skipped_busy);
    assert!(!handle.status().busy);
}

#[tokio::test]
async fn missing_binary_records_skipped_missing_bin_and_clamps_interval() {
    let dir = tempdir().expect("tempdir");
    let events = EventHub::new("core-test-3".to_owned());
    let missing = dir.path().join("no-such-gild-binary");
    let handle = SchedulerHandle::new(dir.path().to_path_buf(), Some(missing), true, 3);
    assert_eq!(handle.interval_sec(), 10);

    let report = handle.tick(&events, true).await;
    assert!(report.ok);
    assert_eq!(report.results.len(), default_tasks().len());
    for rec in &report.results {
        assert_eq!(rec.status, TaskStatus::SkippedMissingBin);
        let val = serde_json::to_value(rec).expect("serialize record");
        assert_eq!(val["status"], "skippedMissingBin");
    }
    let expected_ids: Vec<&str> = vec![
        "memory_autolink",
        "memory_debloat",
        "memory_audit",
        "fleet_health",
        "canvas_schedule_tick",
    ];
    let got_ids: Vec<&str> = report.results.iter().map(|r| r.id.as_str()).collect();
    assert_eq!(got_ids, expected_ids);
}

#[tokio::test]
async fn exit_code_2_and_paused_json_set_paused_hotl_and_emit_sse() {
    let dir = tempdir().expect("tempdir");
    let events = EventHub::new("core-test-4".to_owned());
    let (_batch, mut rx) = events.subscribe(None);
    let script = dir.path().join("fake-gild.sh");
    std::fs::write(&script, "#!/bin/sh\necho '{\"ok\":true,\"stage\":\"gate\"}'\nexit 2\n")
        .expect("write script");
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).expect("chmod");

    let s = script.clone();
    let exit2_err_runner: TaskRunner = Arc::new(move |task: ScheduledTask| {
        let s = s.clone();
        Box::pin(async move {
            let out = tokio::process::Command::new(&s)
                .args(&task.args)
                .output()
                .await
                .expect("run fake script");
            TaskOutput {
                status: TaskStatus::Error,
                exit_code: out.status.code(),
                stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
                stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
            }
        })
    });
    let real_handle = SchedulerHandle::with_runner(
        dir.path().join("sub1"),
        one_task("canvas_schedule_tick"),
        true,
        60,
        exit2_err_runner,
    );

    let r1 = real_handle.tick(&events, true).await;
    assert_eq!(r1.paused_hotl, vec!["canvas_schedule_tick"]);
    let r1_json = serde_json::to_value(&r1).expect("ser");
    assert_eq!(r1_json["pausedHotl"], json!(["canvas_schedule_tick"]));
    assert_eq!(rx.try_recv().expect("sse 1").event_type, "scheduler.updated");

    // Repeat identical exit-code-2 tick: changed == false, yet pausedHotl STILL emits SSE.
    let r2 = real_handle.tick(&events, true).await;
    assert!(!r2.changed);
    assert_eq!(r2.paused_hotl, vec!["canvas_schedule_tick"]);
    assert_eq!(rx.try_recv().expect("sse 2 while paused").event_type, "scheduler.updated");

    // JSON status=="paused" and non-empty paused array also trigger pausedHotl.
    let runner_json_paused: TaskRunner = Arc::new(|task| {
        Box::pin(async move {
            let stdout = if task.id == "t_status" {
                r#"{"ok":true,"status":"paused"}"#
            } else {
                r#"{"ok":true,"paused":["approval-1"]}"#
            };
            TaskOutput {
                status: TaskStatus::Ok,
                exit_code: Some(0),
                stdout: stdout.to_owned(),
                stderr: String::new(),
            }
        })
    });
    let h_json = SchedulerHandle::with_runner(
        dir.path().join("sub2"),
        vec![
            ScheduledTask { id: "t_status".to_owned(), args: vec![], min_interval_sec: 0, timeout_sec: 5, cwd: None },
            ScheduledTask { id: "t_arr".to_owned(), args: vec![], min_interval_sec: 0, timeout_sec: 5, cwd: None },
        ],
        true,
        60,
        runner_json_paused,
    );
    let r3 = h_json.tick(&events, true).await;
    assert_eq!(r3.paused_hotl, vec!["t_status", "t_arr"]);
    assert_eq!(rx.try_recv().expect("sse 3").event_type, "scheduler.updated");

    // Direct process runner also treats real exit code 2 cleanly as pausedHotl.
    let proc_handle = SchedulerHandle::new(dir.path().join("sub3"), Some(script), true, 60);
    let r4 = proc_handle.tick(&events, true).await;
    assert_eq!(r4.paused_hotl.len(), 5);
    assert_eq!(r4.results[0].exit_code, Some(2));
    assert_eq!(r4.results[0].status, TaskStatus::Ok);
}

#[tokio::test]
async fn require_e2ee_guards_scheduler_routes_and_exposes_readonly_rpc_data() {
    let home = tempdir().expect("home");
    let cfg_dir = tempdir().expect("cfg");
    let mut cfg = DaemonConfig::with_defaults(
        home.path().to_path_buf(),
        cfg_dir.path().to_path_buf(),
        "127.0.0.1:0".parse().expect("addr"),
    );
    cfg.require_e2ee = true;
    cfg.relay_token = Some("host-secret-tok".to_owned());
    cfg.gild_bin = Some(cfg_dir.path().join("missing-gild-bin"));

    let state = DaemonState::new_with_path_env(cfg, Some(OsStr::new(""))).expect("state");
    assert_eq!(
        evaluate_e2ee_gate(true, "/api/scheduler/status", None),
        E2eePolicyDecision::RejectE2eeRequired { status: 403, code: "e2ee_required" }
    );
    assert_eq!(
        evaluate_e2ee_gate(true, "/api/scheduler/tick", None),
        E2eePolicyDecision::RejectE2eeRequired { status: 403, code: "e2ee_required" }
    );

    let router = build_router(state.clone());

    // Non-loopback (no ConnectInfo) without valid bearer -> 403.
    let req_status_unauth = Request::builder()
        .method("GET")
        .uri("/api/scheduler/status")
        .body(Body::empty())
        .expect("req");
    assert_eq!(
        router.clone().oneshot(req_status_unauth).await.expect("res").status(),
        StatusCode::FORBIDDEN
    );

    let req_tick_unauth = Request::builder()
        .method("POST")
        .uri("/api/scheduler/tick")
        .body(Body::from("{}"))
        .expect("req");
    assert_eq!(
        router.clone().oneshot(req_tick_unauth).await.expect("res").status(),
        StatusCode::FORBIDDEN
    );

    // Non-loopback with valid host bearer -> 200.
    let req_status_bearer = Request::builder()
        .method("GET")
        .uri("/api/scheduler/status")
        .header("authorization", "Bearer host-secret-tok")
        .body(Body::empty())
        .expect("req");
    assert_eq!(
        router.clone().oneshot(req_status_bearer).await.expect("res").status(),
        StatusCode::OK
    );

    let req_tick_bearer = Request::builder()
        .method("POST")
        .uri("/api/scheduler/tick")
        .header("authorization", "Bearer host-secret-tok")
        .header("content-type", "application/json")
        .body(Body::from("{}"))
        .expect("req");
    assert_eq!(
        router.clone().oneshot(req_tick_bearer).await.expect("res").status(),
        StatusCode::OK
    );

    // Oversized body (> 4 KB) rejected cleanly.
    let big_body = "x".repeat(4097);
    let req_tick_big = Request::builder()
        .method("POST")
        .uri("/api/scheduler/tick")
        .header("authorization", "Bearer host-secret-tok")
        .body(Body::from(big_body))
        .expect("req");
    assert_eq!(
        router.oneshot(req_tick_big).await.expect("res").status(),
        StatusCode::PAYLOAD_TOO_LARGE
    );

    // Real TCP loopback -> 200 without bearer.
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("local_addr");
    let mut rx = state.shutdown_tx.subscribe();
    let app = build_router(state.clone());
    tokio::spawn(async move {
        axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>())
            .with_graceful_shutdown(async move {
                let _ = rx.changed().await;
            })
            .await
            .expect("serve");
    });

    let (st_status, body_status) = raw_http(addr, "GET", "/api/scheduler/status", None).await;
    assert_eq!(st_status, 200);
    let parsed_status: Value = serde_json::from_str(&body_status).expect("status json");
    assert_eq!(parsed_status["ok"], true);

    let (st_tick, body_tick) = raw_http(addr, "POST", "/api/scheduler/tick", Some("{}")).await;
    assert_eq!(st_tick, 200);
    let parsed_tick: Value = serde_json::from_str(&body_tick).expect("tick json");
    assert_eq!(parsed_tick["skippedBusy"], false);

    let _ = state.shutdown_tx.send(true);

    // E2EE v2 inner RPC exposes read-only GET /api/scheduler/status, NOT POST /api/scheduler/tick.
    let rpc_status = dispatch_inner_rpc(&state, "GET", "/api/scheduler/status", None).await;
    assert_eq!(rpc_status.status, 200);
    let rpc_val: Value = serde_json::from_slice(&rpc_status.body).expect("rpc json");
    assert_eq!(rpc_val["ok"], true);
    assert_eq!(rpc_val["configuredTasks"].as_array().map(Vec::len), Some(5));

    let rpc_tick = dispatch_inner_rpc(&state, "POST", "/api/scheduler/tick", Some("{}")).await;
    assert_eq!(rpc_tick.status, 404);
}

#[tokio::test]
async fn default_canvas_task_alignment_and_start_based_last_run_at_ms() {
    assert_eq!(DEFAULT_SCHEDULER_INTERVAL_SEC, 60);
    let tasks = default_tasks();
    let canvas_task = tasks
        .iter()
        .find(|t| t.id == "canvas_schedule_tick")
        .expect("canvas_schedule_tick");
    assert_eq!(canvas_task.min_interval_sec, 0);
    assert_eq!(canvas_task.timeout_sec, 600);
    assert!(canvas_task.args.windows(2).any(|w| w == ["--timeout", "180"]));
    assert!(canvas_task.args.windows(2).any(|w| w == ["--max-total-sec", "540"]));

    let dir = tempdir().expect("tempdir");
    let events = EventHub::new("host-test".to_owned());
    let runner: TaskRunner = Arc::new(|_task| {
        Box::pin(async move {
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
            TaskOutput {
                status: TaskStatus::Ok,
                exit_code: Some(0),
                stdout: r#"{"ok":true}"#.to_owned(),
                stderr: String::new(),
            }
        })
    });
    let sched = SchedulerHandle::with_runner(
        dir.path().to_path_buf(),
        vec![ScheduledTask {
            id: "slow_task".to_owned(),
            args: vec![],
            min_interval_sec: 1,
            timeout_sec: 10,
            cwd: None,
        }],
        true,
        60,
        runner,
    );
    let report = sched.tick(&events, false).await;
    assert_eq!(report.results.len(), 1);
    let rec = &report.results[0];
    assert!(
        report.ran_at_ms.saturating_sub(rec.last_run_at_ms) >= 200,
        "last_run_at_ms should record task start, not completion (start={}, ran={})",
        rec.last_run_at_ms,
        report.ran_at_ms
    );
}

#[test]
fn tasks_for_workspaces_generates_per_workspace_canvas_tasks_and_preserves_default() {
    let empty = tasks_for_workspaces(&[]);
    assert_eq!(empty.len(), 5);
    assert_eq!(empty[4].id, "canvas_schedule_tick");
    assert_eq!(empty[4].cwd, None);

    let single = tasks_for_workspaces(&[std::path::PathBuf::from("/srv/alpha")]);
    assert_eq!(single.len(), 5);
    assert_eq!(single[4].id, "canvas_schedule_tick");
    assert_eq!(single[4].cwd, Some(std::path::PathBuf::from("/srv/alpha")));

    let multi = tasks_for_workspaces(&[
        std::path::PathBuf::from("/srv/alpha-repo"),
        std::path::PathBuf::from("/srv/beta_repo"),
    ]);
    assert_eq!(multi.len(), 6);
    assert_eq!(multi[4].id, "canvas_schedule_tick:1:alpha-repo");
    assert_eq!(multi[4].cwd, Some(std::path::PathBuf::from("/srv/alpha-repo")));
    assert_eq!(multi[5].id, "canvas_schedule_tick:2:beta_repo");
    assert_eq!(multi[5].cwd, Some(std::path::PathBuf::from("/srv/beta_repo")));
    assert_eq!(multi[5].min_interval_sec, 0);
    assert_eq!(multi[5].timeout_sec, 600);
}
