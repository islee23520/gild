use std::ffi::OsStr;
use std::net::SocketAddr;
use std::os::unix::fs::PermissionsExt;
use std::time::Duration;

use axum::extract::ws::{Message as AxumWsMsg, WebSocket, WebSocketUpgrade};
use axum::routing::get;
use axum::Router;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use futures_util::{SinkExt, StreamExt};
use gonow_crypto::{
    generate_nonce, verify_confirm_host, Direction, Envelope, FrameKind, HandshakeParams,
    IdentityKeypair, SessionCipher, SessionRegistry, SUITE_V2,
};
use gonowd::cli::{run_cli, verify_and_install_update};
use gonowd::e2ee_sessions::{E2eeHello, E2eeHelloAck};
use gonowd::relay_client::run_relay_tunnel;
use gonowd::transport::{probe_doriface_status, DorifaceStatus};
use gonowd::{build_router, run_doctor_with_path, DaemonConfig, DaemonState};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tempfile::tempdir;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::Message as ClientWsMsg;

const FAKE_HC_PY: &str = r#"#!/usr/bin/env python3
import json, struct, sys

CORE_ID = "aa11bb22cc33dd44ee55ff6677889900"
FRAME_DATA, FRAME_CREDIT, FRAME_CLOSE, FRAME_RESIZE, FRAME_FOCUS = 0, 1, 2, 3, 4

def write_frame(ch, kind, payload):
    hdr = struct.pack("<IBI", ch, kind, len(payload))
    sys.stdout.buffer.write(hdr + payload)
    sys.stdout.buffer.flush()

def read_frame():
    hdr = sys.stdin.buffer.read(9)
    if len(hdr) < 9:
        return None
    ch, kind, length = struct.unpack("<IBI", hdr)
    payload = sys.stdin.buffer.read(length) if length else b""
    return ch, kind, payload

if len(sys.argv) >= 4 and sys.argv[1] == "server" and sys.argv[2] == "status":
    print(json.dumps({
        "core": {"id": CORE_ID, "name": "test-core"},
        "version": "1.3.2", "pid": 4242, "uptime_ms": 1200, "live": 1, "finished": 0
    }))
    sys.exit(0)

if len(sys.argv) >= 2 and sys.argv[1] == "--version":
    print("hc 1.3.2")
    sys.exit(0)

if len(sys.argv) >= 2 and sys.argv[1] == "connect":
    line = sys.stdin.buffer.readline()
    if not line:
        sys.exit(0)
    hello_req = json.loads(line.decode("utf-8"))
    assert hello_req.get("method") == "hello" and hello_req.get("params", {}).get("framed") is True
    resp = {
        "jsonrpc": "2.0", "id": hello_req["id"],
        "result": {
            "generation": 1, "version": "1.3.2",
            "core": {"id": CORE_ID, "name": "test-core"},
            "framed": True, "methods": ["terminal.list", "terminal.attach", "events.subscribe"],
            "features": ["framed", "resize_notifications"]
        }
    }
    sys.stdout.buffer.write((json.dumps(resp) + "\n").encode("utf-8"))
    sys.stdout.buffer.flush()

    while True:
        pkt = read_frame()
        if pkt is None:
            break
        ch, kind, payload = pkt
        if ch == 0 and kind == FRAME_DATA:
            req = json.loads(payload.decode("utf-8"))
            rid = req.get("id")
            method = req.get("method")
            if method == "terminal.list":
                res = [{"address": "t1", "status": "idle", "name": "shell"}]
            elif method == "events.subscribe":
                res = {"channel": 2, "seq": 1, "terminals": [{"address": "t1"}]}
            elif method == "terminal.attach":
                res = {"channel": 3, "resize_notifications": True, "automatic_input": False}
            elif method == "server.status":
                res = {"core": {"id": CORE_ID, "name": "test-core"}, "version": "1.3.2", "pid": 4242, "uptime_ms": 1200, "live": 1, "finished": 0}
            elif method == "terminal.send":
                res = {"ok": True}
            else:
                res = {"ok": True}
            body = (json.dumps({"jsonrpc": "2.0", "id": rid, "result": res}) + "\n").encode("utf-8")
            write_frame(0, FRAME_DATA, body)
        elif ch == 3 and kind == FRAME_DATA:
            write_frame(3, FRAME_DATA, b"ECHO:" + payload)
        elif ch == 3 and kind == FRAME_CLOSE:
            write_frame(3, FRAME_CLOSE, b"")
"#;

async fn spawn_http_server(state: DaemonState) -> (SocketAddr, tokio::sync::watch::Sender<bool>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("local_addr");
    let shutdown_tx = state.shutdown_tx.clone();
    let mut rx = shutdown_tx.subscribe();
    let app = build_router(state);
    tokio::spawn(async move {
        axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>())
            .with_graceful_shutdown(async move {
                let _ = rx.changed().await;
            })
            .await
            .expect("serve");
    });
    (addr, shutdown_tx)
}

async fn http_req(
    addr: SocketAddr,
    method: &str,
    path: &str,
    headers: &[(&str, &str)],
    body: Option<&str>,
) -> (u16, String) {
    let mut stream = TcpStream::connect(addr).await.expect("connect");
    let payload = body.unwrap_or("");
    let mut req = format!("{method} {path} HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n");
    for (k, v) in headers {
        req.push_str(&format!("{k}: {v}\r\n"));
    }
    if !payload.is_empty() {
        req.push_str(&format!(
            "Content-Type: application/json\r\nContent-Length: {}\r\n",
            payload.len()
        ));
    }
    req.push_str("\r\n");
    req.push_str(payload);
    stream.write_all(req.as_bytes()).await.expect("write req");
    let mut buf = Vec::new();
    stream.read_to_end(&mut buf).await.expect("read resp");
    let text = String::from_utf8_lossy(&buf).into_owned();
    let (head, resp_body) = text.split_once("\r\n\r\n").expect("http separator");
    let status: u16 = head
        .lines()
        .next()
        .expect("status line")
        .split_whitespace()
        .nth(1)
        .expect("status code")
        .parse()
        .expect("u16 status");
    (status, resp_body.to_owned())
}

fn client_handshake(core_id: &str, device_id: &str) -> (IdentityKeypair, IdentityKeypair, [u8; 16], E2eeHello) {
    let client_id = IdentityKeypair::generate();
    let client_eph = IdentityKeypair::generate();
    let client_nonce = generate_nonce();
    let hello = E2eeHello {
        msg_type: "e2ee_hello".to_owned(),
        v: SUITE_V2.to_owned(),
        host_core_id: core_id.to_owned(),
        device_id: device_id.to_owned(),
        client_id_pub: client_id.public_b64url(),
        client_eph_pub: client_eph.public_b64url(),
        client_nonce: URL_SAFE_NO_PAD.encode(client_nonce),
    };
    (client_id, client_eph, client_nonce, hello)
}

fn finish_client_cipher(
    core_id: &str,
    device_id: &str,
    client_id: &IdentityKeypair,
    client_eph: &IdentityKeypair,
    client_nonce: [u8; 16],
    ack: &E2eeHelloAck,
) -> (String, SessionCipher) {
    let host_id_pub: [u8; 32] = URL_SAFE_NO_PAD.decode(&ack.host_id_pub).expect("host_id").try_into().expect("32b");
    let host_eph_pub: [u8; 32] = URL_SAFE_NO_PAD.decode(&ack.host_eph_pub).expect("host_eph").try_into().expect("32b");
    let host_nonce: [u8; 16] = URL_SAFE_NO_PAD.decode(&ack.host_nonce).expect("host_nonce").try_into().expect("16b");
    let confirm: [u8; 32] = URL_SAFE_NO_PAD.decode(&ack.confirm_host).expect("confirm").try_into().expect("32b");
    let params = HandshakeParams {
        host_core_id: core_id.to_owned(),
        device_id: device_id.to_owned(),
        host_id_pub,
        client_id_pub: client_id.public_bytes(),
        host_eph_pub,
        client_eph_pub: client_eph.public_bytes(),
        client_nonce,
        host_nonce,
    };
    let keys = client_id.derive_client_session(client_eph, &params).expect("derive client keys");
    verify_confirm_host(&keys, &confirm).expect("confirmHost valid");
    let cipher = SessionCipher::new(core_id.to_owned(), device_id.to_owned(), keys);
    (ack.session_id.clone(), cipher)
}

#[tokio::test]
async fn zero_doriterm_isolated_env_and_doriface_status_classification() {
    let home = tempdir().expect("home");
    let cfg_dir = tempdir().expect("cfg");
    let report = run_doctor_with_path(None, home.path(), Some(OsStr::new("")));
    assert!(!report.hc_connected);
    assert!(report.core_id.is_none());
    assert_eq!(report.doriface_status, "absent");
    assert!(!report.dori_detected);
    assert_eq!(report.e2ee_version, SUITE_V2);

    let bin_dir = tempdir().expect("bin");
    let fake_bin = bin_dir.path().join("doriface-host");
    std::fs::write(&fake_bin, b"#!/bin/sh\n").expect("write bin");
    assert_eq!(probe_doriface_status(home.path(), Some(bin_dir.path().as_os_str())), DorifaceStatus::Unpaired);

    std::fs::create_dir_all(home.path().join(".doriface")).expect("mkdir");
    std::fs::write(home.path().join(".doriface/status.json"), r#"{"revoked":true}"#).expect("write");
    assert_eq!(probe_doriface_status(home.path(), None), DorifaceStatus::Revoked);
    std::fs::write(home.path().join(".doriface/status.json"), r#"{"status":"stopped"}"#).expect("write");
    assert_eq!(probe_doriface_status(home.path(), None), DorifaceStatus::Stopped);
    std::fs::write(home.path().join(".doriface/status.json"), r#"{"status":"connected"}"#).expect("write");
    assert_eq!(probe_doriface_status(home.path(), None), DorifaceStatus::Connected);

    let empty_home = tempdir().expect("empty home");
    let mut cfg = DaemonConfig::with_defaults(
        empty_home.path().to_path_buf(),
        cfg_dir.path().to_path_buf(),
        "127.0.0.1:0".parse().expect("addr"),
    );
    cfg.hc_bin = Some(empty_home.path().join("missing-hc"));
    cfg.require_e2ee = false;
    let state = DaemonState::new_with_path_env(cfg, Some(OsStr::new(""))).expect("state");
    let (addr, shutdown) = spawn_http_server(state).await;

    let (st, body) = http_req(addr, "GET", "/api/state", &[], None).await;
    assert_eq!(st, 200);
    let state_json: Value = serde_json::from_str(&body).expect("json");
    assert!(state_json["dori"].is_null());
    assert_eq!(state_json["dorifaceStatus"], "absent");

    let (st, body) = http_req(addr, "POST", "/api/send", &[], Some(r#"{"address":"t1","text":"hi"}"#)).await;
    assert_eq!(st, 503);
    let err_json: Value = serde_json::from_str(&body).expect("json");
    assert_eq!(err_json["code"], "hc_required");
    assert_eq!(err_json["compatCode"], "dori_host_required");
    let _ = shutdown.send(true);
}

#[tokio::test]
async fn require_e2ee_blocks_plaintext_allows_v2_rpc_media_and_enforces_revocation() {
    let home = tempdir().expect("home");
    let cfg_dir = tempdir().expect("cfg");
    let mut cfg = DaemonConfig::with_defaults(
        home.path().to_path_buf(),
        cfg_dir.path().to_path_buf(),
        "127.0.0.1:0".parse().expect("addr"),
    );
    cfg.require_e2ee = true;
    cfg.auto_approve_pairing = true;
    let state = DaemonState::new_with_path_env(cfg, Some(OsStr::new(""))).expect("state");
    let core_id = state.core_id.clone();
    let (addr, shutdown) = spawn_http_server(state).await;

    for (method, path) in [("GET", "/api/state"), ("GET", "/api/chat?address=t1"), ("POST", "/api/send"), ("GET", "/api/events")] {
        let (st, body) = http_req(addr, method, path, &[], None).await;
        assert_eq!(st, 403, "{method} {path} must return 403: {body}");
    }
    let (st, _) = http_req(addr, "GET", "/api/state", &[("x-gonow-e2ee", SUITE_V2)], None).await;
    assert_eq!(st, 403, "spoofed header must not bypass encryption");
    let (st, _) = http_req(addr, "GET", "/api/state", &[("x-gonow-e2ee", "gonow-e2ee-v1")], None).await;
    assert_eq!(st, 426);

    let (st, _) = http_req(addr, "GET", "/api/health", &[], None).await;
    assert_eq!(st, 200);

    let (cid, ceph, cnonce, hello) = client_handshake(&core_id, "dev-a");
    let hello_json = serde_json::to_string(&hello).expect("ser hello");
    let (st, ack_body) = http_req(addr, "POST", "/api/e2ee/handshake", &[], Some(&hello_json)).await;
    assert_eq!(st, 200, "handshake failed: {ack_body}");
    let ack: E2eeHelloAck = serde_json::from_str(&ack_body).expect("ack");
    let (_sid, mut client_cipher) = finish_client_cipher(&core_id, "dev-a", &cid, &ceph, cnonce, &ack);
    let client_reg = SessionRegistry::new();

    let inner = json!({ "method": "GET", "path": "/api/state" }).to_string();
    let req_env = client_cipher.seal_envelope(Direction::C2h, 1, FrameKind::RpcReq, "req-1", inner.as_bytes()).expect("seal");
    let rpc_body = json!({ "e2ee": req_env }).to_string();
    let (st, res_body) = http_req(addr, "POST", "/api/e2ee/rpc", &[], Some(&rpc_body)).await;
    assert_eq!(st, 200, "rpc failed: {res_body}");
    let res_val: Value = serde_json::from_str(&res_body).expect("res json");
    let res_env: Envelope = serde_json::from_value(res_val["e2ee"].clone()).expect("res env");
    let pt = client_cipher.open_envelope(Direction::H2c, &res_env, &client_reg).expect("open res");
    let inner_res: Value = serde_json::from_slice(&pt).expect("inner res");
    assert_eq!(inner_res["status"], 200);
    let state_payload: Value = serde_json::from_str(inner_res["body"].as_str().expect("body str")).expect("state");
    assert_eq!(state_payload["coreId"], core_id);

    let media_bytes = vec![0x42u8; 70_000];
    let chunks = client_cipher.seal_media_chunks(Direction::C2h, 2, "img-1", &media_bytes).expect("chunks");
    assert_eq!(chunks.len(), 2);
    let (st, b1) = http_req(addr, "POST", "/api/e2ee/media", &[], Some(&json!({ "e2ee": chunks[0] }).to_string())).await;
    assert_eq!(st, 200, "chunk0: {b1}");
    let (st, b2) = http_req(addr, "POST", "/api/e2ee/media", &[], Some(&json!({ "e2ee": chunks[1] }).to_string())).await;
    assert_eq!(st, 200, "chunk1: {b2}");
    let m2: Value = serde_json::from_str(&b2).expect("m2");
    let m_env: Envelope = serde_json::from_value(m2["e2ee"].clone()).expect("m env");
    let m_pt = client_cipher.open_envelope(Direction::H2c, &m_env, &client_reg).expect("open m");
    let m_res: Value = serde_json::from_slice(&m_pt).expect("m res");
    assert_eq!(m_res["bytes"], 70_000);

    let (st, _) = http_req(addr, "POST", "/api/auth/devices/revoke", &[], Some(r#"{"deviceId":"dev-a"}"#)).await;
    assert_eq!(st, 200);
    let denied = client_cipher.seal_envelope(Direction::C2h, 4, FrameKind::RpcReq, "req-2", inner.as_bytes()).expect("seal2");
    let (st, _) = http_req(addr, "POST", "/api/e2ee/rpc", &[], Some(&json!({ "e2ee": denied }).to_string())).await;
    assert_eq!(st, 403);
    let _ = shutdown.send(true);
}

#[tokio::test]
async fn loopback_events_ws_pushes_under_200ms_and_emits_resync_on_overflow() {
    let home = tempdir().expect("home");
    let cfg_dir = tempdir().expect("cfg");
    let mut cfg = DaemonConfig::with_defaults(
        home.path().to_path_buf(),
        cfg_dir.path().to_path_buf(),
        "127.0.0.1:0".parse().expect("addr"),
    );
    cfg.require_e2ee = false;
    let state = DaemonState::new_with_path_env(cfg, Some(OsStr::new(""))).expect("state");
    let core_id = state.core_id.clone();
    let events = state.events.clone();
    let (addr, shutdown) = spawn_http_server(state).await;

    let (mut ws, _) = connect_async(format!("ws://{addr}/api/events/ws")).await.expect("connect ws");
    events.publish_json("theme.changed", &json!({ "type": "theme.changed", "generation": 7 }));
    let msg = tokio::time::timeout(Duration::from_millis(200), ws.next())
        .await
        .expect("event arrived <200ms")
        .expect("stream item")
        .expect("ws ok");
    let txt = msg.into_text().expect("text frame");
    let parsed: Value = serde_json::from_str(&txt).expect("json");
    assert_eq!(parsed["type"], "theme.changed");
    assert_eq!(parsed["generation"], 7);
    let _ = ws.close(None).await;

    for i in 2..=70u64 {
        events.publish_json("state", &json!({ "type": "state", "i": i }));
    }

    let (mut ws_resync, _) = connect_async(format!("ws://{addr}/api/events/ws?lastEventId={core_id}:1"))
        .await
        .expect("ws resync");
    let resync_msg = tokio::time::timeout(Duration::from_millis(200), ws_resync.next())
        .await
        .expect("resync <200ms")
        .expect("item")
        .expect("ok");
    let resync_val: Value = serde_json::from_str(&resync_msg.into_text().expect("text")).expect("json");
    assert_eq!(resync_val["type"], "resync");
    assert_eq!(resync_val["reason"], "buffer_overflow");
    assert_eq!(resync_val["latestSeq"], 70);
    let _ = ws_resync.close(None).await;

    let mut sse_stream = TcpStream::connect(addr).await.expect("sse conn");
    let sse_req = format!("GET /api/events HTTP/1.1\r\nHost: {addr}\r\nLast-Event-ID: {core_id}:1\r\nConnection: close\r\n\r\n");
    sse_stream.write_all(sse_req.as_bytes()).await.expect("write sse");
    let mut sse_buf = vec![0u8; 4096];
    let n = tokio::time::timeout(Duration::from_millis(200), sse_stream.read(&mut sse_buf))
        .await
        .expect("sse chunk <200ms")
        .expect("read sse");
    let chunk = String::from_utf8_lossy(&sse_buf[..n]);
    assert!(chunk.contains("event: resync"), "expected resync SSE event, got: {chunk}");
    assert!(chunk.contains("\"buffer_overflow\""), "expected buffer_overflow reason: {chunk}");
    let _ = shutdown.send(true);
}

#[tokio::test]
async fn relay_tunnel_and_binary_pty_ws_round_trip_with_fake_hc() {
    let home = tempdir().expect("home");
    let cfg_dir = tempdir().expect("cfg");
    let hc_path = home.path().join("fake-hc");
    std::fs::write(&hc_path, FAKE_HC_PY).expect("write fake hc");
    std::fs::set_permissions(&hc_path, std::fs::Permissions::from_mode(0o755)).expect("chmod");

    let (relay_tx, mut relay_rx) = tokio::sync::mpsc::channel::<Value>(16);
    let (sse_ready_tx, sse_ready_rx) = tokio::sync::oneshot::channel::<()>();
    let sse_ready_tx = std::sync::Arc::new(tokio::sync::Mutex::new(Some(sse_ready_tx)));
    let relay_listener = TcpListener::bind("127.0.0.1:0").await.expect("relay bind");
    let relay_addr = relay_listener.local_addr().expect("relay addr");
    let (done_tx, done_rx) = tokio::sync::oneshot::channel::<()>();
    let core_id = "aa11bb22cc33dd44ee55ff6677889900".to_owned();
    let expected_core = core_id.clone();
    let relay_app = Router::new().route(
        "/api/host/ws",
        get(move |ws: WebSocketUpgrade| {
            let core = expected_core.clone();
            let tx = relay_tx.clone();
            let ready = std::sync::Arc::clone(&sse_ready_tx);
            async move {
                ws.on_upgrade(move |socket: WebSocket| mock_relay_session(socket, core, tx, ready))
            }
        }),
    );
    tokio::spawn(async move {
        axum::serve(relay_listener, relay_app)
            .with_graceful_shutdown(async { let _ = done_rx.await; })
            .await
            .expect("relay serve");
    });

    let mut cfg = DaemonConfig::with_defaults(
        home.path().to_path_buf(),
        cfg_dir.path().to_path_buf(),
        "127.0.0.1:0".parse().expect("addr"),
    );
    cfg.hc_bin = Some(hc_path);
    cfg.require_e2ee = true;
    cfg.auto_approve_pairing = true;
    let state = DaemonState::new_with_path_env(cfg, Some(OsStr::new(""))).expect("state");
    assert!(state.connect_hc().await, "fake hc connect failed");
    assert_eq!(state.core_id, core_id);

    let (http_addr, shutdown) = spawn_http_server(state.clone()).await;
    let events_for_relay = state.events.clone();
    let relay_events_task = tokio::spawn(async move {
        if sse_ready_rx.await.is_ok() {
            events_for_relay.publish_json("theme.changed", &json!({ "type": "theme.changed", "generation": 9 }));
        }
    });
    tokio::spawn(run_relay_tunnel(state.clone(), format!("http://{relay_addr}"), Some("tok".to_owned()), shutdown.subscribe()));

    let outcome = tokio::time::timeout(Duration::from_secs(3), relay_rx.recv())
        .await
        .expect("relay result timeout")
        .expect("relay result");
    assert_eq!(outcome["ok"], true, "relay check failed: {outcome}");

    let (cid, ceph, cnonce, hello) = client_handshake(&core_id, "pty-dev");
    let (_, ack_body) = http_req(http_addr, "POST", "/api/e2ee/handshake", &[], Some(&serde_json::to_string(&hello).expect("ser"))).await;
    let ack: E2eeHelloAck = serde_json::from_str(&ack_body).expect("ack");
    let (sid, mut cipher) = finish_client_cipher(&core_id, "pty-dev", &cid, &ceph, cnonce, &ack);
    let reg = SessionRegistry::new();

    let (mut pty_ws, _) = connect_async(format!("ws://{http_addr}/api/pty/ws?address=t1&observe=1&sid={sid}&format=binary"))
        .await
        .expect("pty ws");
    let meta_bin = tokio::time::timeout(Duration::from_secs(2), pty_ws.next()).await.expect("meta timeout").expect("meta").expect("ok");
    let meta_env = SessionCipher::decode_compact_pty_frame(&meta_bin.into_data()).expect("decode meta");
    let meta_pt = cipher.open_envelope(Direction::H2c, &meta_env, &reg).expect("open meta");
    let meta_json: Value = serde_json::from_slice(&meta_pt).expect("meta json");
    assert_eq!(meta_json["type"], "meta");
    assert_eq!(meta_json["observe"], true);

    let credit_env = cipher.seal_envelope(Direction::C2h, 1, FrameKind::PtyCtrl, "pty", br#"{"type":"credit","bytes":4096}"#).expect("seal credit");
    pty_ws.send(ClientWsMsg::Binary(SessionCipher::encode_compact_pty_frame(&credit_env).expect("enc").into())).await.expect("send credit");
    let _ = pty_ws.close(None).await;

    let _ = shutdown.send(true);
    let _ = done_tx.send(());
    relay_events_task.await.expect("relay events task");
}

async fn mock_relay_session(
    mut socket: WebSocket,
    core_id: String,
    result_tx: tokio::sync::mpsc::Sender<Value>,
    sse_ready_tx: std::sync::Arc<tokio::sync::Mutex<Option<tokio::sync::oneshot::Sender<()>>>>,
) {
    socket.send(AxumWsMsg::Text(json!({ "type": "welcome" }).to_string().into())).await.expect("welcome");
    let hello_msg: Value = serde_json::from_str(&socket.recv().await.expect("hello").expect("ok").into_text().expect("txt")).expect("json");
    assert_eq!(hello_msg["type"], "hello");
    assert_eq!(hello_msg["hostCoreId"], core_id);
    assert_eq!(hello_msg["e2eeVersion"], SUITE_V2);
    assert_eq!(hello_msg["hcVerified"], true);
    socket.send(AxumWsMsg::Text(json!({ "type": "welcome", "trusted": true }).to_string().into())).await.expect("trusted welcome");

    socket.send(AxumWsMsg::Text(json!({ "type": "rpc_req", "id": "plain-1", "method": "GET", "path": "/api/state" }).to_string().into())).await.expect("plain rpc");
    let plain_res: Value = serde_json::from_str(&socket.recv().await.expect("plain res").expect("ok").into_text().expect("txt")).expect("json");
    assert_eq!(plain_res["type"], "rpc_res", "expected rpc_res, not duplicate hello loop: {plain_res}");
    assert_eq!(plain_res["status"], 403);

    let (cid, ceph, cnonce, e2ee_hello) = client_handshake(&core_id, "relay-dev");
    socket.send(AxumWsMsg::Text(json!({ "type": "e2ee_handshake", "id": "hs-1", "message": e2ee_hello }).to_string().into())).await.expect("send e2ee_handshake");
    let hs_res: Value = serde_json::from_str(&socket.recv().await.expect("hs res").expect("ok").into_text().expect("txt")).expect("json");
    assert_eq!(hs_res["type"], "e2ee_handshake_res");
    assert_eq!(hs_res["id"], "hs-1");
    let ack: E2eeHelloAck = serde_json::from_value(hs_res["message"].clone()).expect("ack");
    let (_sid, mut cipher) = finish_client_cipher(&core_id, "relay-dev", &cid, &ceph, cnonce, &ack);
    let reg = SessionRegistry::new();

    let req_env = cipher.seal_envelope(Direction::C2h, 1, FrameKind::RpcReq, "r1", br#"{"method":"GET","path":"/api/state"}"#).expect("seal");
    socket.send(AxumWsMsg::Text(json!({ "type": "rpc_req", "id": "enc-1", "e2ee": req_env }).to_string().into())).await.expect("send enc rpc");
    let enc_res: Value = serde_json::from_str(&socket.recv().await.expect("enc res").expect("ok").into_text().expect("txt")).expect("json");
    let res_env: Envelope = serde_json::from_value(enc_res["e2ee"].clone()).expect("env");
    let pt = cipher.open_envelope(Direction::H2c, &res_env, &reg).expect("open");
    let inner: Value = serde_json::from_slice(&pt).expect("inner");
    assert_eq!(inner["status"], 200);

    socket.send(AxumWsMsg::Text(json!({ "type": "sse_open", "sid": "s1", "deviceId": "relay-dev", "e2ee": true }).to_string().into())).await.expect("sse open");
    socket.send(AxumWsMsg::Text(json!({ "type": "pty_open", "sid": "p1", "deviceId": "relay-dev", "address": "t1", "observe": false }).to_string().into())).await.expect("pty open");
    let in_env = cipher.seal_envelope(Direction::C2h, 2, FrameKind::PtyCtrl, "p1", br#"{"type":"input","data":"ping"}"#).expect("seal in");
    socket.send(AxumWsMsg::Text(json!({ "type": "pty_e2ee_frame", "sid": "p1", "e2ee": in_env }).to_string().into())).await.expect("pty in");
    let mut saw_pty = false;
    let mut saw_sse = false;
    let mut notified_sse = false;
    while !(saw_pty && saw_sse) {
        let out_msg: Value = serde_json::from_str(&socket.recv().await.expect("out").expect("ok").into_text().expect("txt")).expect("json");
        assert_ne!(out_msg["type"], "hello", "must not resend hello");
        let out_env: Envelope = serde_json::from_value(out_msg["e2ee"].clone()).expect("env");
        let out_pt = cipher.open_envelope(Direction::H2c, &out_env, &reg).expect("open out");
        if out_msg["type"] == "pty_e2ee_frame" {
            assert_eq!(out_msg["sid"], "p1");
            assert_eq!(out_pt, b"ECHO:ping");
            saw_pty = true;
            if !notified_sse {
                notified_sse = true;
                if let Some(tx) = sse_ready_tx.lock().await.take() {
                    let _ = tx.send(());
                }
            }
        } else if out_msg["type"] == "sse_event" {
            assert_eq!(out_msg["sid"], "s1");
            let ev: Value = serde_json::from_slice(&out_pt).expect("ev json");
            assert_eq!(ev["type"], "theme.changed");
            saw_sse = true;
        }
    }

    socket.send(AxumWsMsg::Text(json!({ "type": "device_revoked", "deviceId": "relay-dev" }).to_string().into())).await.expect("revoke");
    let blocked_env = cipher.seal_envelope(Direction::C2h, 3, FrameKind::RpcReq, "r2", br#"{"method":"GET","path":"/api/state"}"#).expect("seal3");
    socket.send(AxumWsMsg::Text(json!({ "type": "rpc_req", "id": "enc-2", "e2ee": blocked_env }).to_string().into())).await.expect("send enc2");
    let blocked_res: Value = serde_json::from_str(&socket.recv().await.expect("res2").expect("ok").into_text().expect("txt")).expect("json");
    assert_eq!(blocked_res["status"], 403);

    let _ = result_tx.send(json!({ "ok": true })).await;
}

#[tokio::test]
async fn manual_verified_update_enforces_sha256_match() {
    let dir = tempdir().expect("dir");
    let staged = dir.path().join("gonowd.new");
    let dest = dir.path().join("gonowd");
    std::fs::write(&staged, b"new-binary-payload").expect("write staged");
    std::fs::write(&dest, b"old-binary-payload").expect("write dest");
    let valid_sha = hex::encode(Sha256::digest(b"new-binary-payload"));

    let bad = verify_and_install_update(&staged, &"0".repeat(64), Some(&dest));
    assert!(bad.is_err());
    assert_eq!(std::fs::read(&dest).expect("read dest"), b"old-binary-payload");

    let got = verify_and_install_update(&staged, &valid_sha, Some(&dest)).expect("install ok");
    assert_eq!(got, valid_sha);
    assert_eq!(std::fs::read(&dest).expect("read dest"), b"new-binary-payload");
    assert_eq!(std::fs::metadata(&dest).expect("meta").permissions().mode() & 0o111, 0o111);

    let no_hash = run_cli(&["update".to_owned()]).await;
    assert!(no_hash.is_err());
}

#[tokio::test]
async fn security_guards_revoke_auth_file_guard_and_bounded_e2ee_maps() {
    let home = tempdir().expect("home");
    let cfg_dir = tempdir().expect("cfg");
    let mut cfg = DaemonConfig::with_defaults(
        home.path().to_path_buf(),
        cfg_dir.path().to_path_buf(),
        "127.0.0.1:0".parse().expect("addr"),
    );
    cfg.require_e2ee = true;
    cfg.auto_approve_pairing = true;
    cfg.relay_token = Some("host-secret-tok".to_owned());
    let state = DaemonState::new_with_path_env(cfg, Some(OsStr::new(""))).expect("state");
    let core_id = state.core_id.clone();

    assert_eq!(
        gonowd::evaluate_e2ee_gate(true, "/api/auth/devices/revoke", None),
        gonowd::E2eePolicyDecision::RejectE2eeRequired { status: 403, code: "e2ee_required" }
    );

    let router = build_router(state.clone());
    let unauth_req = axum::http::Request::builder()
        .method("POST")
        .uri("/api/auth/devices/revoke")
        .header("content-type", "application/json")
        .body(axum::body::Body::from(r#"{"deviceId":"dev-x"}"#))
        .expect("req");
    let unauth_res = tower::ServiceExt::oneshot(router.clone(), unauth_req).await.expect("oneshot");
    assert_eq!(unauth_res.status(), axum::http::StatusCode::FORBIDDEN);

    let auth_req = axum::http::Request::builder()
        .method("POST")
        .uri("/api/auth/devices/revoke")
        .header("content-type", "application/json")
        .header("authorization", "Bearer host-secret-tok")
        .body(axum::body::Body::from(r#"{"deviceId":"dev-x"}"#))
        .expect("req");
    let auth_res = tower::ServiceExt::oneshot(router, auth_req).await.expect("oneshot");
    assert_eq!(auth_res.status(), axum::http::StatusCode::OK);

    let (addr, shutdown) = spawn_http_server(state.clone()).await;
    let (cid, ceph, cnonce, hello) = client_handshake(&core_id, "guard-dev");
    let (st, ack_body) = http_req(addr, "POST", "/api/e2ee/handshake", &[], Some(&serde_json::to_string(&hello).expect("ser"))).await;
    assert_eq!(st, 200);
    let ack: E2eeHelloAck = serde_json::from_str(&ack_body).expect("ack");
    let (_sid, mut cipher) = finish_client_cipher(&core_id, "guard-dev", &cid, &ceph, cnonce, &ack);
    let reg = SessionRegistry::new();

    let secret_path = cfg_dir.path().join("e2ee-v2-identity.json");
    let art_inner = json!({ "method": "GET", "path": format!("/api/artifact?path={}", secret_path.display()) }).to_string();
    let req1 = cipher.seal_envelope(Direction::C2h, 1, FrameKind::RpcReq, "g1", art_inner.as_bytes()).expect("seal");
    let (_, res1_raw) = http_req(addr, "POST", "/api/e2ee/rpc", &[], Some(&json!({ "e2ee": req1 }).to_string())).await;
    let res1_env: Envelope = serde_json::from_value(serde_json::from_str::<Value>(&res1_raw).expect("j")["e2ee"].clone()).expect("env");
    let res1_inner: Value = serde_json::from_slice(&cipher.open_envelope(Direction::H2c, &res1_env, &reg).expect("open")).expect("inner");
    assert_eq!(res1_inner["status"], 403);

    let txt_path = home.path().join("notes.txt");
    std::fs::write(&txt_path, b"not-an-image").expect("write txt");
    let img_inner = json!({ "method": "GET", "path": format!("/api/image?path={}", txt_path.display()) }).to_string();
    let req2 = cipher.seal_envelope(Direction::C2h, 2, FrameKind::RpcReq, "g2", img_inner.as_bytes()).expect("seal");
    let (_, res2_raw) = http_req(addr, "POST", "/api/e2ee/rpc", &[], Some(&json!({ "e2ee": req2 }).to_string())).await;
    let res2_env: Envelope = serde_json::from_value(serde_json::from_str::<Value>(&res2_raw).expect("j")["e2ee"].clone()).expect("env");
    let res2_inner: Value = serde_json::from_slice(&cipher.open_envelope(Direction::H2c, &res2_env, &reg).expect("open")).expect("inner");
    assert_eq!(res2_inner["status"], 403);

    let bad_kind = cipher.seal_envelope(Direction::C2h, 3, FrameKind::PtyCtrl, "g3", br#"{"type":"input","data":"x"}"#).expect("seal");
    let (st, _) = http_req(addr, "POST", "/api/e2ee/rpc", &[], Some(&json!({ "e2ee": bad_kind }).to_string())).await;
    assert_eq!(st, 403);

    let mut upload_cipher = cipher;
    for i in 0..40u32 {
        let chunks = upload_cipher
            .seal_media_chunks(Direction::C2h, 10 + u64::from(i) * 2, &format!("up-{i}"), &vec![1u8; 70_000])
            .expect("seal upload");
        let _ = state.e2ee.push_media_chunk_c2h(&chunks[0]).expect("push chunk0");
    }
    assert!(state.e2ee.media_upload_count() <= 32, "media_uploads exceeded 32: {}", state.e2ee.media_upload_count());

    for i in 0..140u32 {
        let (_, _, _, h) = client_handshake(&core_id, &format!("cap-dev-{i}"));
        let _ = state.e2ee.handle_hello(&h).expect("cap hello");
    }
    assert!(state.e2ee.session_count() <= 128, "sessions exceeded 128: {}", state.e2ee.session_count());

    let _ = shutdown.send(true);
}

#[tokio::test]
async fn relay_e2ee_media_upload_and_kind_guards() {
    let home = tempdir().expect("home");
    let cfg_dir = tempdir().expect("cfg");
    let (relay_tx, mut relay_rx) = tokio::sync::mpsc::channel::<Value>(4);
    let relay_listener = TcpListener::bind("127.0.0.1:0").await.expect("relay bind");
    let relay_addr = relay_listener.local_addr().expect("relay addr");
    let (done_tx, done_rx) = tokio::sync::oneshot::channel::<()>();

    let mut cfg = DaemonConfig::with_defaults(
        home.path().to_path_buf(),
        cfg_dir.path().to_path_buf(),
        "127.0.0.1:0".parse().expect("addr"),
    );
    cfg.hc_bin = Some(home.path().join("missing-hc"));
    cfg.require_e2ee = true;
    cfg.auto_approve_pairing = true;
    let state = DaemonState::new_with_path_env(cfg, Some(OsStr::new(""))).expect("state");
    let core_id = state.core_id.clone();
    let expected_core = core_id.clone();

    let relay_app = Router::new().route(
        "/api/host/ws",
        get(move |ws: WebSocketUpgrade| {
            let core = expected_core.clone();
            let tx = relay_tx.clone();
            async move {
                ws.on_upgrade(move |mut socket: WebSocket| async move {
                    socket.send(AxumWsMsg::Text(json!({ "type": "welcome" }).to_string().into())).await.expect("welcome");
                    let _hello = socket.recv().await.expect("hello").expect("ok");
                    socket.send(AxumWsMsg::Text(json!({ "type": "welcome", "trusted": true }).to_string().into())).await.expect("trusted");

                    let (cid, ceph, cnonce, e2ee_hello) = client_handshake(&core, "media-dev");
                    socket.send(AxumWsMsg::Text(json!({ "type": "e2ee_handshake", "id": "hs-m", "message": e2ee_hello }).to_string().into())).await.expect("hs");
                    let hs_res: Value = serde_json::from_str(&socket.recv().await.expect("hs res").expect("ok").into_text().expect("txt")).expect("json");
                    let ack: E2eeHelloAck = serde_json::from_value(hs_res["message"].clone()).expect("ack");
                    let (_sid, mut cipher) = finish_client_cipher(&core, "media-dev", &cid, &ceph, cnonce, &ack);
                    let reg = SessionRegistry::new();

                    let payload = vec![0x5Au8; 70 * 1024];
                    let chunks = cipher.seal_media_chunks(Direction::C2h, 1, "up-relay-1", &payload).expect("seal media");
                    assert_eq!(chunks.len(), 2);

                    socket.send(AxumWsMsg::Text(json!({ "type": "rpc_req", "id": "bad-rpc", "e2ee": chunks[0] }).to_string().into())).await.expect("bad rpc");
                    let bad_rpc: Value = serde_json::from_str(&socket.recv().await.expect("bad rpc res").expect("ok").into_text().expect("txt")).expect("json");
                    assert_eq!(bad_rpc["type"], "rpc_res");
                    assert_eq!(bad_rpc["id"], "bad-rpc");
                    assert_eq!(bad_rpc["status"], 403);
                    assert_eq!(bad_rpc["code"], "invalid_kind");

                    let pty_env = cipher.seal_envelope(Direction::C2h, 3, FrameKind::PtyCtrl, "p1", br#"{"type":"input","data":"x"}"#).expect("seal pty");
                    socket.send(AxumWsMsg::Text(json!({ "type": "e2ee_media", "id": "bad-med", "e2ee": pty_env }).to_string().into())).await.expect("bad med");
                    let bad_med: Value = serde_json::from_str(&socket.recv().await.expect("bad med res").expect("ok").into_text().expect("txt")).expect("json");
                    assert_eq!(bad_med["type"], "rpc_res");
                    assert_eq!(bad_med["id"], "bad-med");
                    assert_eq!(bad_med["status"], 403);
                    assert_eq!(bad_med["ok"], false);
                    assert_eq!(bad_med["code"], "invalid_kind");

                    socket.send(AxumWsMsg::Text(json!({ "type": "e2ee_media", "id": "med-0", "e2ee": chunks[0] }).to_string().into())).await.expect("med 0");
                    let r0: Value = serde_json::from_str(&socket.recv().await.expect("r0").expect("ok").into_text().expect("txt")).expect("json");
                    assert_eq!(r0["type"], "rpc_res");
                    assert_eq!(r0["id"], "med-0");
                    assert_eq!(r0["status"], 200);
                    assert_eq!(r0["ok"], true);
                    assert_eq!(r0["complete"], false);
                    assert!(r0.get("e2ee").is_none());

                    socket.send(AxumWsMsg::Text(json!({ "type": "e2ee_media", "id": "med-1", "e2ee": chunks[1] }).to_string().into())).await.expect("med 1");
                    let r1: Value = serde_json::from_str(&socket.recv().await.expect("r1").expect("ok").into_text().expect("txt")).expect("json");
                    assert_eq!(r1["type"], "rpc_res");
                    assert_eq!(r1["id"], "med-1");
                    assert_eq!(r1["status"], 200);
                    assert_eq!(r1["ok"], true);
                    assert_eq!(r1["complete"], true);
                    let ack_env: Envelope = serde_json::from_value(r1["e2ee"].clone()).expect("ack env");
                    assert_eq!(ack_env.kind, FrameKind::RpcRes);
                    let ack_pt = cipher.open_envelope(Direction::H2c, &ack_env, &reg).expect("open ack");
                    let ack_json: Value = serde_json::from_slice(&ack_pt).expect("ack json");
                    assert_eq!(ack_json["ok"], true);
                    assert_eq!(ack_json["complete"], true);
                    assert_eq!(ack_json["bytes"], 70 * 1024);

                    let _ = tx.send(json!({ "ok": true })).await;
                })
            }
        }),
    );
    tokio::spawn(async move {
        axum::serve(relay_listener, relay_app)
            .with_graceful_shutdown(async { let _ = done_rx.await; })
            .await
            .expect("relay serve");
    });

    let (_http_addr, shutdown) = spawn_http_server(state.clone()).await;
    tokio::spawn(run_relay_tunnel(state, format!("http://{relay_addr}"), Some("tok".to_owned()), shutdown.subscribe()));
    let outcome = tokio::time::timeout(Duration::from_secs(3), relay_rx.recv())
        .await
        .expect("relay media timeout")
        .expect("relay media result");
    assert_eq!(outcome["ok"], true);
    let _ = shutdown.send(true);
    let _ = done_tx.send(());
}
