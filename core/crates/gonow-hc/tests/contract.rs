use std::path::PathBuf;
use std::process::Command;

use gonow_hc::{
    AttachFrame, AttachOptions, HcClient, HcClientConfig, HcError, HcEvent, HelloHandshake,
    TerminalRunRequest, DEFAULT_ATTACH_CREDIT_BYTES,
};

struct TempTerminalGuard {
    address: Option<String>,
}

impl TempTerminalGuard {
    fn new(address: String) -> Self {
        Self {
            address: Some(address),
        }
    }

    fn address(&self) -> &str {
        self.address.as_deref().unwrap_or_default()
    }

    async fn cleanup(mut self, client: &HcClient) {
        if let Some(addr) = self.address.take() {
            let _ = client.terminal_kill(&addr).await;
            let _ = client.terminal_rm(&addr).await;
        }
    }
}

impl Drop for TempTerminalGuard {
    fn drop(&mut self) {
        if let Some(addr) = self.address.take() {
            let _ = Command::new("hc").args(["kill", &addr]).status();
            let _ = Command::new("hc").args(["rm", &addr]).status();
        }
    }
}

#[tokio::test]
async fn missing_hc_binary_returns_hc_not_found_and_hc_required_code() {
    let cfg = HcClientConfig {
        bin_override: Some(PathBuf::from("/nonexistent/gonow-hc-missing-bin")),
    };
    let err = HcClient::connect(cfg)
        .await
        .expect_err("missing hc binary must fail with HcError::HcNotFound");
    assert!(matches!(err, HcError::HcNotFound { .. }));
    assert_eq!(err.wire_code(), "hc_required");
    assert_eq!(err.compat_code(), Some("dori_host_required"));
}

#[test]
fn parse_server_status_extracts_canonical_core_id() {
    let raw = r#"{
        "core": { "id": "0123456789abcdef0123456789abcdef", "name": "example-host" },
        "version": "0.1.23",
        "pid": 4242,
        "uptime_ms": 987654,
        "holders": [],
        "live": 3,
        "finished": 1
    }"#;
    let status = HcClient::parse_server_status_json(raw).expect("valid status json");
    assert_eq!(status.core_id, "0123456789abcdef0123456789abcdef");
    assert_eq!(status.core_name, "example-host");
    assert_eq!(status.version, "0.1.23");
    assert_eq!(status.live, 3);
    assert_eq!(status.finished, 1);
}

#[tokio::test]
async fn connect_negotiates_framed_hello_before_terminal_attach() {
    let handshake = HelloHandshake::default();
    assert!(handshake.framed);

    let client = HcClient::connect(HcClientConfig::default())
        .await
        .expect("hc connect handshake");
    assert!(client.handshake().framed);
    assert!(!client.handshake().core.id.is_empty());
    let status = client.server_status().await.expect("live server.status");
    assert_eq!(status.core_id, client.handshake().core.id);
}

#[tokio::test]
async fn attach_defaults_to_observe_mode_and_enforces_credit_flow_control() {
    let client = HcClient::connect(HcClientConfig::default())
        .await
        .expect("hc connect");
    #[cfg(windows)]
    let argv = vec![
        "cmd.exe".to_owned(),
        "/C".to_owned(),
        "echo GONOW_HC_LIVE_SMOKE && ping -n 30 127.0.0.1 >nul".to_owned(),
    ];
    #[cfg(not(windows))]
    let argv = vec![
        "/bin/sh".to_owned(),
        "-c".to_owned(),
        "echo GONOW_HC_LIVE_SMOKE; sleep 30".to_owned(),
    ];
    let run = client
        .terminal_run(TerminalRunRequest {
            argv,
            name: Some(format!("gonow-hc-smoke-{}", std::process::id())),
            die_with_parent: Some(false),
            ..TerminalRunRequest::default()
        })
        .await
        .expect("spawn temporary live hc terminal");
    let address = run
        .get("address")
        .and_then(|v| v.as_str())
        .expect("terminal.run address")
        .to_owned();
    let guard = TempTerminalGuard::new(address);

    let opts = AttachOptions::observe_default(guard.address(), 100, 32);
    assert!(opts.observe);
    assert_eq!(opts.initial_credit, DEFAULT_ATTACH_CREDIT_BYTES);

    let mut session = client.terminal_attach(opts).await.expect("terminal attach");
    assert!(session.observe());
    assert_eq!(session.remaining_credit(), DEFAULT_ATTACH_CREDIT_BYTES);

    let resized = session
        .request_resize(80, 24)
        .await
        .expect("observe-mode resize check");
    assert!(
        !resized,
        "observe-mode viewer must not resize desktop geometry"
    );

    session.send_credit(65_536).await.expect("credit replenishment");
    let frame: Option<AttachFrame> = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        session.next_frame(),
    )
    .await
    .expect("attach frame timeout")
    .expect("next frame");
    assert!(frame.is_some());
    session.close().await.expect("clean close");

    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(2);
    let read_text = loop {
        let text = client
            .terminal_read(guard.address())
            .await
            .expect("terminal.read");
        if text.contains("GONOW_HC_LIVE_SMOKE") || tokio::time::Instant::now() >= deadline {
            break text;
        }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    };
    assert!(
        read_text.contains("GONOW_HC_LIVE_SMOKE"),
        "expected smoke marker in terminal.read output, got: {read_text:?}"
    );

    guard.cleanup(&client).await;
}

#[tokio::test]
async fn events_subscribe_streams_snapshot_and_live_events() {
    let client = HcClient::connect(HcClientConfig::default())
        .await
        .expect("hc connect");
    let mut sub = client.events_subscribe().await.expect("events.subscribe");
    let first = sub.next_event().await.expect("first event");
    assert!(matches!(first, Some(HcEvent::Snapshot { .. })));
}
