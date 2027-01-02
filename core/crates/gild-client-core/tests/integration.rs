use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{SystemTime, UNIX_EPOCH};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use gild_client_core::{GildClient, GildClientError, GildSession};
use gild_crypto::{
    generate_nonce, CryptoError, Direction, Envelope, FrameKind, HandshakeParams, IdentityKeypair,
    SessionCipher, SessionRegistry, KEY_BYTES, SESSION_ID_BYTES, SUITE_V2,
};
use serde_json::{json, Value};

fn make_client(base_url: &str, token: Option<&str>) -> GildClient {
    let arc = GildClient::new(base_url.to_owned(), token.map(str::to_owned))
        .expect("valid test client");
    std::sync::Arc::try_unwrap(arc).expect("single owner")
}

fn spawn_mock_server(
    handler: impl Fn(String, String, String, Option<String>) -> (u16, String, String) + Send + 'static,
) -> (String, thread::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock server");
    let addr = listener.local_addr().expect("mock addr");
    let handle = thread::spawn(move || {
        let (mut stream, _) = listener.accept().expect("accept");
        let mut buf = Vec::new();
        let mut temp = [0u8; 4096];
        let mut expected_len = 0usize;
        let mut header_end = None;
        loop {
            let n = stream.read(&mut temp).expect("read");
            if n == 0 {
                break;
            }
            buf.extend_from_slice(&temp[..n]);
            if header_end.is_none() {
                if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    header_end = Some(pos + 4);
                    let hdr = String::from_utf8_lossy(&buf[..pos]);
                    for line in hdr.lines() {
                        if let Some((k, v)) = line.split_once(':') {
                            if k.trim().eq_ignore_ascii_case("content-length") {
                                expected_len = v.trim().parse().unwrap_or(0);
                            }
                        }
                    }
                }
            }
            if let Some(end) = header_end {
                if buf.len() >= end + expected_len {
                    break;
                }
            }
        }
        let end = header_end.expect("http headers");
        let hdr_text = String::from_utf8_lossy(&buf[..end]).into_owned();
        let body = String::from_utf8_lossy(&buf[end..end + expected_len]).into_owned();
        let first_line = hdr_text.lines().next().unwrap_or("");
        let mut parts = first_line.split_whitespace();
        let method = parts.next().unwrap_or("").to_owned();
        let path = parts.next().unwrap_or("").to_owned();
        let auth = hdr_text.lines().find_map(|line| {
            let (k, v) = line.split_once(':')?;
            k.trim().eq_ignore_ascii_case("authorization").then(|| v.trim().to_owned())
        });
        let (status, reason, resp_body) = handler(method, path, body, auth);
        let resp = format!(
            "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{resp_body}",
            resp_body.len()
        );
        stream.write_all(resp.as_bytes()).expect("write response");
    });
    (format!("http://{addr}"), handle)
}

fn sample_session(
    address: &str,
    workspace: &str,
    status: &str,
    is_pinned: bool,
    created_ms: u64,
) -> GildSession {
    GildSession {
        address: address.to_owned(),
        machine: None,
        name: address.to_owned(),
        workspace: workspace.to_owned(),
        tab_label: String::new(),
        display_name: String::new(),
        session_title: String::new(),
        title: String::new(),
        cwd: "/workspace/demo".to_owned(),
        provider: "agy".to_owned(),
        status: status.to_owned(),
        parent: None,
        is_agent: true,
        is_sub_agent: false,
        is_direct_bot: false,
        is_pinned,
        fg_pid: 100,
        created_ms,
    }
}

#[test]
fn generate_keypair_matches_gild_crypto_identity() {
    let client = make_client("http://127.0.0.1:4178", None);
    let kp1 = client.generate_e2ee_keypair().expect("kp1");
    let kp2 = client.generate_e2ee_keypair().expect("kp2");
    assert_eq!(kp1.suite, SUITE_V2);
    assert_ne!(kp1.public_key_b64url, kp2.public_key_b64url);

    let secret_vec = URL_SAFE_NO_PAD.decode(&kp1.secret_key_b64url).expect("secret b64");
    let secret: [u8; KEY_BYTES] = secret_vec.try_into().expect("32-byte secret");
    let identity = IdentityKeypair::from_secret_bytes(secret);
    assert_eq!(kp1.public_key_b64url, identity.public_b64url());
    assert_eq!(kp1.safety_code, IdentityKeypair::safety_code(&identity.public_bytes()));
    assert_eq!(kp1.safety_code.len(), 14);
}

#[test]
fn parse_direct_bot_uri_handles_wire_dori_scheme() {
    let client = make_client("http://127.0.0.1:4178", None);
    assert_eq!(client.parse_direct_bot_uri("dori://local".to_owned()), Some("local".to_owned()));
    assert_eq!(client.parse_direct_bot_uri("  dori://peer-a  ".to_owned()), Some("peer-a".to_owned()));
    assert_eq!(
        client.parse_direct_bot_uri("DORI://node.01/inbox?x=1".to_owned()),
        Some("node.01".to_owned())
    );
    assert_eq!(client.parse_direct_bot_uri("https://example.com".to_owned()), None);
    assert_eq!(client.parse_direct_bot_uri("dori://".to_owned()), None);
    assert_eq!(client.parse_direct_bot_uri("dori://../bad".to_owned()), None);
    assert_eq!(client.parse_direct_bot_uri("dori://.hidden".to_owned()), None);
    assert_eq!(client.parse_direct_bot_uri("dori://bad host".to_owned()), None);
}

#[test]
fn group_sessions_orders_urgent_spaces_and_pinned_items_first() {
    let client = make_client("http://127.0.0.1:4178", None);
    let mut bot = sample_session("dori://local", "", "idle", false, 5);
    bot.name = String::new();
    bot.is_direct_bot = true;
    let sessions = vec![
        sample_session("t1", "alpha-app", "idle", false, 10),
        sample_session("t2", "gild-mobile", "done", false, 20),
        sample_session("t3", "Gild-Mobile", "working", false, 30),
        sample_session("t4", "zeta-ops", "idle", false, 40),
        sample_session("t5", "zeta-ops", "blocked", false, 50),
        sample_session("t6", "zeta-ops", "done", true, 1),
        bot,
    ];
    let groups = client.group_sessions_by_space(sessions);
    assert_eq!(groups.len(), 4);
    assert_eq!(groups[0].space, "zeta-ops");
    assert_eq!(groups[0].monogram, "ZO");
    assert_eq!(groups[0].blocked_count, 1);
    assert_eq!(groups[0].sessions[0].address, "t6");
    assert_eq!(groups[0].sessions[1].address, "t5");
    assert_eq!(groups[1].space, "gild-mobile");
    assert_eq!(groups[1].monogram, "GM");
    assert_eq!(groups[1].total_count, 2);
    assert_eq!(groups[1].working_count, 1);
    assert_eq!(groups[2].space, "alpha-app");
    assert_eq!(groups[3].space, "DirectBot");
}

#[test]
fn http_health_and_bearer_auth_work() {
    let (url, handle) = spawn_mock_server(|method, path, _body, auth| {
        assert_eq!(method, "GET");
        assert_eq!(path, "/api/health");
        assert_eq!(auth.as_deref(), Some("Bearer tok-123"));
        (
            200,
            "OK".to_owned(),
            json!({
                "ok": true,
                "version": "0.3.0",
                "coreId": "core-1",
                "e2eeSupported": true,
                "e2eeVersion": "gild-e2ee-v2",
                "e2eeSafetyCode": "ABCD-1234-EF56",
                "e2eePubKey": "pub",
                "capabilities": ["rpc_v2"],
                "hcConnected": true,
                "hostConnected": true,
                "doriDetected": true,
                "requireE2ee": false
            })
            .to_string(),
        )
    });
    let client = make_client(&url, Some("tok-123"));
    let health = client.health().expect("health");
    assert!(health.ok);
    assert!(health.direct_bot_detected);
    assert_eq!(health.e2ee_version, "gild-e2ee-v2");
    assert_eq!(health.capabilities, vec!["rpc_v2"]);
    handle.join().expect("server thread");
}

#[test]
fn http_state_chat_send_keys_and_dags_work() {
    let (url, handle) = spawn_mock_server(|method, path, _body, _auth| {
        assert_eq!(method, "GET");
        assert_eq!(path, "/api/state");
        (
            200,
            "OK".to_owned(),
            json!({
                "version": "0.3.0",
                "coreId": "c1",
                "e2eeVersion": "gild-e2ee-v2",
                "hcConnected": true,
                "hostConnected": true,
                "ts": 123456,
                "terminals": [
                    { "address": "t1", "workspace": "gild", "name": "Lead", "provider": "agy", "status": "working", "isAgent": true, "isSubAgent": false },
                    { "address": "dori://local", "workspace": "DirectBot", "name": "DirectBot", "provider": "dori", "status": "blocked", "isAgent": true, "isDori": true }
                ]
            })
            .to_string(),
        )
    });
    let client = make_client(&url, None);
    let snap = client.fetch_state().expect("state");
    assert_eq!(snap.sessions.len(), 2);
    assert_eq!(snap.root_agents.len(), 2);
    assert_eq!(snap.blocked.len(), 1);
    assert!(snap.blocked[0].is_direct_bot);
    assert_eq!(snap.spaces[0].space, "DirectBot");
    handle.join().expect("state thread");

    let (url, handle) = spawn_mock_server(|method, path, _body, _auth| {
        assert_eq!(method, "GET");
        assert_eq!(path, "/api/chat?address=peer-a%2Ft2&limit=10&maxTurns=10");
        (
            200,
            "OK".to_owned(),
            json!({
                "turns": [
                    { "role": "user", "text": "status?", "source": "direct" },
                    { "role": "agent", "text": "all green", "model": "neon", "workSummary": "ran tests" }
                ]
            })
            .to_string(),
        )
    });
    let turns = make_client(&url, None)
        .fetch_chat("peer-a/t2".to_owned(), 10)
        .expect("chat");
    assert_eq!(turns.len(), 2);
    assert_eq!(turns[1].text, "all green");
    handle.join().expect("chat thread");

    let (url, handle) = spawn_mock_server(|method, path, body, _auth| {
        assert_eq!(method, "POST");
        assert_eq!(path, "/api/send");
        let parsed: Value = serde_json::from_str(&body).expect("send body");
        assert_eq!(parsed, json!({ "address": "t1", "text": "hello" }));
        (200, "OK".to_owned(), json!({ "ok": true }).to_string())
    });
    assert!(make_client(&url, None).send_message("t1".to_owned(), "hello".to_owned()).expect("send"));
    handle.join().expect("send thread");

    let (url, handle) = spawn_mock_server(|method, path, body, _auth| {
        assert_eq!(method, "POST");
        assert_eq!(path, "/api/keys");
        let parsed: Value = serde_json::from_str(&body).expect("keys body");
        assert_eq!(parsed, json!({ "address": "t1", "keys": ["C-c"] }));
        (200, "OK".to_owned(), json!({ "ok": true }).to_string())
    });
    assert!(make_client(&url, None).send_keys("t1".to_owned(), "C-c".to_owned()).expect("keys"));
    handle.join().expect("keys thread");

    let (url, handle) = spawn_mock_server(|method, path, _body, _auth| {
        assert_eq!(method, "GET");
        assert_eq!(path, "/api/dags");
        (
            200,
            "OK".to_owned(),
            json!({
                "runs": [{
                    "key": "run-1",
                    "name": "Build",
                    "kind": "dag",
                    "phase": "verify",
                    "status": "running",
                    "total": 1,
                    "counts": { "running": 1, "completed": 0, "failed": 0, "pending": 0 },
                    "updatedAt": "2027-01-02 07:00:00",
                    "nodes": [{
                        "id": "n1",
                        "label": "Compile",
                        "status": "running",
                        "wave": 1,
                        "route": "deep-high",
                        "model": "neon",
                        "mode": "agent",
                        "deps": [],
                        "elapsedSec": 4.5,
                        "error": "",
                        "preview": "building"
                    }]
                }]
            })
            .to_string(),
        )
    });
    let dags = make_client(&url, None).fetch_dags().expect("dags");
    assert_eq!(dags.len(), 1);
    assert_eq!(dags[0].running_count, 1);
    assert_eq!(dags[0].nodes[0].elapsed_sec, Some(4.5));
    handle.join().expect("dags thread");
}

#[test]
fn error_mapping_and_validation_reject_bad_inputs() {
    assert!(matches!(
        GildClient::new("ftp://invalid".to_owned(), None),
        Err(GildClientError::InvalidUrl { .. })
    ));
    let local = make_client("http://127.0.0.1:4178", None);
    assert!(matches!(
        local.fetch_chat("  ".to_owned(), 10),
        Err(GildClientError::InvalidInput { .. })
    ));
    assert!(matches!(
        local.send_keys("t1".to_owned(), String::new()),
        Err(GildClientError::InvalidInput { .. })
    ));

    let (url, handle) = spawn_mock_server(|_m, _p, _b, _a| {
        (
            403,
            "Forbidden".to_owned(),
            json!({ "ok": false, "code": "e2ee_required", "error": "E2EE v2 envelope required" })
                .to_string(),
        )
    });
    assert!(matches!(
        make_client(&url, None).fetch_state(),
        Err(GildClientError::E2eeRequired { .. })
    ));
    handle.join().expect("403 thread");

    let (url, handle) = spawn_mock_server(|_m, _p, _b, _a| {
        (500, "Internal Server Error".to_owned(), "boom".to_owned())
    });
    assert!(matches!(
        make_client(&url, None).health(),
        Err(GildClientError::HttpStatus { status: 500, .. })
    ));
    handle.join().expect("500 thread");

    let (url, handle) = spawn_mock_server(|_m, _p, _b, _a| {
        (
            426,
            "Upgrade Required".to_owned(),
            json!({ "ok": false, "code": "upgrade_required", "error": "gild-e2ee-v2 required" })
                .to_string(),
        )
    });
    assert!(matches!(
        make_client(&url, None).health(),
        Err(GildClientError::E2eeRequired { .. })
    ));
    handle.join().expect("426 thread");

    let (url, handle) = spawn_mock_server(|_m, _p, _b, _a| {
        (200, "OK".to_owned(), "not-json".to_owned())
    });
    assert!(matches!(
        make_client(&url, None).health(),
        Err(GildClientError::Decode { .. })
    ));
    handle.join().expect("bad json thread");

    let (url, handle) = spawn_mock_server(|_m, _p, _b, _a| {
        (
            200,
            "OK".to_owned(),
            json!({
                "runs": [],
                "dags": [{
                    "key": "fallback-dag",
                    "name": "Fallback",
                    "status": "completed",
                    "nodes": [{ "id": "n1", "status": "completed" }]
                }]
            })
            .to_string(),
        )
    });
    let fallback = make_client(&url, None).fetch_dags().expect("dags fallback");
    assert_eq!(fallback.len(), 1);
    assert_eq!(fallback[0].key, "fallback-dag");
    assert_eq!(fallback[0].completed_count, 1);
    handle.join().expect("dags fallback thread");
}

fn spawn_n_mock_server(
    expected_requests: usize,
    handler: impl Fn(String, String, String, Option<String>) -> (u16, String, Vec<(String, String)>, String)
        + Send
        + Sync
        + 'static,
) -> (String, Arc<AtomicUsize>, thread::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind n mock server");
    let addr = listener.local_addr().expect("mock addr");
    let count = Arc::new(AtomicUsize::new(0));
    let count_srv = Arc::clone(&count);
    let handler = Arc::new(handler);
    let handle = thread::spawn(move || {
        for _ in 0..expected_requests {
            let (mut stream, _) = listener.accept().expect("accept");
            count_srv.fetch_add(1, Ordering::SeqCst);
            let mut buf = Vec::new();
            let mut temp = [0u8; 4096];
            let mut expected_len = 0usize;
            let mut header_end = None;
            loop {
                let n = stream.read(&mut temp).expect("read");
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&temp[..n]);
                if header_end.is_none() {
                    if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                        header_end = Some(pos + 4);
                        let hdr = String::from_utf8_lossy(&buf[..pos]);
                        for line in hdr.lines() {
                            if let Some((k, v)) = line.split_once(':') {
                                if k.trim().eq_ignore_ascii_case("content-length") {
                                    expected_len = v.trim().parse().unwrap_or(0);
                                }
                            }
                        }
                    }
                }
                if let Some(end) = header_end {
                    if buf.len() >= end + expected_len {
                        break;
                    }
                }
            }
            let end = header_end.expect("http headers");
            let hdr_text = String::from_utf8_lossy(&buf[..end]).into_owned();
            let body = String::from_utf8_lossy(&buf[end..end + expected_len]).into_owned();
            let first_line = hdr_text.lines().next().unwrap_or("");
            let mut parts = first_line.split_whitespace();
            let method = parts.next().unwrap_or("").to_owned();
            let path = parts.next().unwrap_or("").to_owned();
            let auth = hdr_text.lines().find_map(|line| {
                let (k, v) = line.split_once(':')?;
                k.trim()
                    .eq_ignore_ascii_case("authorization")
                    .then(|| v.trim().to_owned())
            });
            let (status, reason, extra_headers, resp_body) = handler(method, path, body, auth);
            let mut resp = format!(
                "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n",
                resp_body.len()
            );
            for (k, v) in extra_headers {
                resp.push_str(&format!("{k}: {v}\r\n"));
            }
            resp.push_str("\r\n");
            resp.push_str(&resp_body);
            stream.write_all(resp.as_bytes()).expect("write response");
        }
    });
    (format!("http://{addr}"), count, handle)
}

struct MockE2eeHost {
    host_core_id: String,
    host_id: IdentityKeypair,
    registry: SessionRegistry,
    sessions: HashMap<[u8; SESSION_ID_BYTES], (SessionCipher, u64)>,
    last_sid: Option<[u8; SESSION_ID_BYTES]>,
    last_ack: Option<Value>,
    last_res_env: Option<Envelope>,
}

impl MockE2eeHost {
    fn new(host_core_id: &str) -> Self {
        Self {
            host_core_id: host_core_id.to_owned(),
            host_id: IdentityKeypair::generate(),
            registry: SessionRegistry::new(),
            sessions: HashMap::new(),
            last_sid: None,
            last_ack: None,
            last_res_env: None,
        }
    }

    fn pub_b64(&self) -> String {
        self.host_id.public_b64url()
    }

    fn safety_code(&self) -> String {
        IdentityKeypair::safety_code(&self.host_id.public_bytes())
    }

    fn handle_hello(&mut self, hello: &Value) -> Value {
        assert_eq!(hello["type"].as_str(), Some("e2ee_hello"));
        assert_eq!(hello["v"].as_str(), Some(SUITE_V2));
        assert_eq!(hello["hostCoreId"].as_str(), Some(self.host_core_id.as_str()));
        let device_id = hello["deviceId"].as_str().expect("deviceId").to_owned();
        let client_id_pub_b64 = hello["clientIdPub"].as_str().expect("clientIdPub");
        let client_eph_pub_b64 = hello["clientEphPub"].as_str().expect("clientEphPub");
        assert_ne!(client_eph_pub_b64, client_id_pub_b64, "client must use fresh ephemeral key");

        let client_id_pub: [u8; KEY_BYTES] = URL_SAFE_NO_PAD
            .decode(client_id_pub_b64)
            .expect("clientIdPub b64")
            .try_into()
            .expect("32 bytes");
        let client_eph_pub: [u8; KEY_BYTES] = URL_SAFE_NO_PAD
            .decode(client_eph_pub_b64)
            .expect("clientEphPub b64")
            .try_into()
            .expect("32 bytes");
        let client_nonce: [u8; 16] = URL_SAFE_NO_PAD
            .decode(hello["clientNonce"].as_str().expect("clientNonce"))
            .expect("clientNonce b64")
            .try_into()
            .expect("16 bytes");

        let host_eph = IdentityKeypair::generate();
        let host_nonce = generate_nonce();
        let params = HandshakeParams {
            host_core_id: self.host_core_id.clone(),
            device_id: device_id.clone(),
            host_id_pub: self.host_id.public_bytes(),
            client_id_pub,
            host_eph_pub: host_eph.public_bytes(),
            client_eph_pub,
            client_nonce,
            host_nonce,
        };
        let keys = self
            .host_id
            .derive_host_session(&host_eph, &params)
            .expect("host derive");
        let session_id = keys.session_id;
        let confirm_host = URL_SAFE_NO_PAD.encode(keys.confirm_host);
        self.registry.register_session(session_id).expect("register sid");
        let cipher = SessionCipher::new(self.host_core_id.clone(), device_id.clone(), keys);
        self.sessions.insert(session_id, (cipher, 0));
        self.last_sid = Some(session_id);

        let ack = json!({
            "type": "e2ee_hello_ack",
            "v": SUITE_V2,
            "hostCoreId": self.host_core_id,
            "deviceId": device_id,
            "hostIdPub": self.host_id.public_b64url(),
            "hostEphPub": host_eph.public_b64url(),
            "hostNonce": URL_SAFE_NO_PAD.encode(host_nonce),
            "sessionId": URL_SAFE_NO_PAD.encode(session_id),
            "confirmHost": confirm_host,
        });
        self.last_ack = Some(ack.clone());
        ack
    }

    fn active_mut(&mut self) -> (&mut SessionCipher, &mut u64, &SessionRegistry) {
        let sid = self.last_sid.expect("handshake completed");
        let (cipher, seq) = self.sessions.get_mut(&sid).expect("active session");
        (cipher, seq, &self.registry)
    }
}

fn flip_b64_char(encoded: &str) -> String {
    let mut chars: Vec<char> = encoded.chars().collect();
    let idx = chars.len() / 2;
    chars[idx] = if chars[idx] == 'A' { 'B' } else { 'A' };
    chars.into_iter().collect()
}

#[test]
fn url_validation_rejects_non_loopback_http_and_embedded_creds_and_blocks_redirects() {
    let rejected = [
        "http://relay.example.com",
        "http://10.0.0.1:4178",
        "http://192.168.1.10:4178",
        "http://127.0.0.2:4178",
        "http://0.0.0.0:4178",
        "http://localhost.evil.com",
        "http://127.0.0.1.evil.com",
        "http://127.0.0.1\\@evil.com",
        "http://[0:0:0:0:0:0:0:1]:4178",
        "https://user:pass@relay.example.com",
        "https://user@relay.example.com",
        "https://@relay.example.com",
        "http://user:pass@127.0.0.1:4178",
        "https://relay.example.com:0",
        "https://relay.example.com:99999",
        "https://[]",
        "https://::1:4178",
    ];
    for bad in rejected {
        assert!(
            matches!(GildClient::new(bad.to_owned(), Some("tok".to_owned())), Err(GildClientError::InvalidUrl { .. })),
            "expected InvalidUrl for {bad}"
        );
    }

    let accepted = [
        "https://relay.example.com",
        "https://relay.example.com:8443/prefix",
        "http://localhost:4178",
        "http://127.0.0.1:4178",
        "http://[::1]:4178",
    ];
    for ok in accepted {
        let client = GildClient::new(ok.to_owned(), Some("secret-bearer".to_owned()))
            .unwrap_or_else(|e| panic!("expected ok for {ok}, got {e}"));
        assert!(
            !format!("{client:?}").contains("secret-bearer"),
            "Debug output must redact bearer token"
        );
    }

    let target_listener = TcpListener::bind("127.0.0.1:0").expect("bind redirect target");
    let target_addr = target_listener.local_addr().expect("target addr");
    target_listener.set_nonblocking(true).expect("nonblocking");
    let target_url = format!("http://{target_addr}/leak");
    let (url, _count, handle) = spawn_n_mock_server(1, move |_m, _p, _b, _a| {
        (
            302,
            "Found".to_owned(),
            vec![("Location".to_owned(), target_url.clone())],
            "{}".to_owned(),
        )
    });
    let res = make_client(&url, Some("secret-bearer")).health();
    assert!(matches!(res, Err(GildClientError::HttpStatus { status: 302, .. })));
    handle.join().expect("redirect server");
    assert!(
        matches!(target_listener.accept(), Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock),
        "redirect target must receive zero requests"
    );
}

#[test]
fn send_message_and_send_keys_require_strict_boolean_ok() {
    for raw_body in ["{}", "null", r#"{"ok":"yes"}"#, r#"{"ok":1}"#, r#"{"ok":null}"#] {
        let body_msg = raw_body.to_owned();
        let (url, handle) = spawn_mock_server(move |_m, _p, _b, _a| {
            (200, "OK".to_owned(), body_msg.clone())
        });
        assert!(
            matches!(
                make_client(&url, None).send_message("t1".to_owned(), "hi".to_owned()),
                Err(GildClientError::Decode { .. })
            ),
            "send_message must reject {raw_body}"
        );
        handle.join().expect("send_message bad ok thread");

        let body_keys = raw_body.to_owned();
        let (url, handle) = spawn_mock_server(move |_m, _p, _b, _a| {
            (200, "OK".to_owned(), body_keys.clone())
        });
        assert!(
            matches!(
                make_client(&url, None).send_keys("t1".to_owned(), "C-c".to_owned()),
                Err(GildClientError::Decode { .. })
            ),
            "send_keys must reject {raw_body}"
        );
        handle.join().expect("send_keys bad ok thread");
    }

    let (url, handle) = spawn_mock_server(|_m, _p, _b, _a| {
        (200, "OK".to_owned(), json!({ "ok": false }).to_string())
    });
    assert!(!make_client(&url, None).send_message("t1".to_owned(), "hi".to_owned()).expect("ok false"));
    handle.join().expect("ok false thread");
}

#[test]
fn require_e2ee_fails_closed_with_zero_plaintext_requests() {
    let first_health = Arc::new(std::sync::atomic::AtomicBool::new(true));
    let first_srv = Arc::clone(&first_health);
    let (url, count, handle) = spawn_n_mock_server(2, move |method, path, _body, _auth| {
        assert_eq!(method, "GET");
        assert_eq!(path, "/api/health");
        let require = first_srv.swap(false, Ordering::SeqCst);
        (
            200,
            "OK".to_owned(),
            vec![],
            json!({
                "ok": true,
                "version": "0.3.0",
                "requireE2ee": require,
                "e2eeSupported": true,
                "e2eeVersion": SUITE_V2
            })
            .to_string(),
        )
    });
    let client = make_client(&url, Some("tok"));
    assert!(client.health().expect("health 1").require_e2ee);
    assert_eq!(count.load(Ordering::SeqCst), 1);

    assert!(matches!(client.fetch_state(), Err(GildClientError::E2eeRequired { .. })));
    assert!(matches!(client.fetch_chat("t1".to_owned(), 5), Err(GildClientError::E2eeRequired { .. })));
    assert!(matches!(client.send_message("t1".to_owned(), "secret".to_owned()), Err(GildClientError::E2eeRequired { .. })));
    assert!(matches!(client.send_keys("t1".to_owned(), "C-c".to_owned()), Err(GildClientError::E2eeRequired { .. })));
    assert!(matches!(client.fetch_dags(), Err(GildClientError::E2eeRequired { .. })));
    assert_eq!(count.load(Ordering::SeqCst), 1, "no plaintext RPC may hit server");

    // Second health response returning requireE2ee: false cannot silently disarm e2ee_required.
    assert!(!client.health().expect("health 2").require_e2ee);
    assert_eq!(count.load(Ordering::SeqCst), 2);
    client.clear_e2ee_session();
    assert!(matches!(client.fetch_chat("t1".to_owned(), 5), Err(GildClientError::E2eeRequired { .. })));
    assert_eq!(count.load(Ordering::SeqCst), 2);
    handle.join().expect("fail-closed server");

    let fresh = make_client("http://127.0.0.1:1", None);
    fresh.set_e2ee_required(true);
    assert!(matches!(fresh.fetch_chat("t1".to_owned(), 1), Err(GildClientError::E2eeRequired { .. })));
    assert!(matches!(fresh.encrypt_rpc_envelope("{}".to_owned(), "a".to_owned()), Err(GildClientError::E2eeRequired { .. })));
}

#[test]
fn e2ee_v2_handshake_rpc_round_trip_and_attack_rejection() {
    let host = Arc::new(Mutex::new(MockE2eeHost::new("core-host-1")));
    let expected_host_pub = host.lock().expect("host lock").pub_b64();
    let expected_code = host.lock().expect("host lock").safety_code();
    let host_srv = Arc::clone(&host);
    let rpc_step = Arc::new(AtomicUsize::new(0));
    let rpc_step_srv = Arc::clone(&rpc_step);

    let (url, count, handle) = spawn_n_mock_server(9, move |method, path, body, _auth| {
        assert_eq!(method, "POST");
        let parsed: Value = serde_json::from_str(&body).expect("json body");
        if path == "/api/e2ee/handshake" {
            let mut h = host_srv.lock().expect("host lock");
            let ack = h.handle_hello(&parsed);
            return (200, "OK".to_owned(), vec![], ack.to_string());
        }
        assert_eq!(path, "/api/e2ee/rpc");
        assert!(!body.contains("TOP_SECRET_MSG"), "plaintext leaked in request");
        let req_env: Envelope = serde_json::from_value(parsed["e2ee"].clone()).expect("req env");
        let mut h = host_srv.lock().expect("host lock");
        let prev_res = h.last_res_env.clone();
        let (cipher, h2c_seq, reg) = h.active_mut();
        let pt = cipher
            .open_envelope(Direction::C2h, &req_env, reg)
            .expect("host open c2h");
        let inner: Value = serde_json::from_slice(&pt).expect("inner req");
        let rpc_path = inner["path"].as_str().unwrap_or("");
        *h2c_seq += 1;
        let seq = *h2c_seq;
        let step = rpc_step_srv.fetch_add(1, Ordering::SeqCst) + 1;

        if step == 6 {
            return (200, "OK".to_owned(), vec![], json!({ "ok": true, "turns": [] }).to_string());
        }
        if step == 8 {
            let replayed = prev_res.expect("previous response envelope");
            return (200, "OK".to_owned(), vec![], json!({ "ok": true, "e2ee": replayed }).to_string());
        }

        let (inner_status, inner_body) = match (inner["method"].as_str(), rpc_path) {
            (Some("GET"), "/api/state") => (
                200,
                json!({ "version": "0.3.0", "coreId": "c-e2ee", "terminals": [] }),
            ),
            (Some("GET"), p) if p.starts_with("/api/chat?") => (
                200,
                json!({ "turns": [{ "role": "agent", "text": "SECRET_REPLY" }] }),
            ),
            (Some("POST"), "/api/send") => {
                let b: Value = serde_json::from_str(inner["body"].as_str().expect("body str"))
                    .expect("send inner json");
                assert_eq!(b["text"], "TOP_SECRET_MSG");
                (200, json!({ "ok": true }))
            }
            (Some("POST"), "/api/keys") => (200, json!({ "ok": true })),
            (Some("GET"), "/api/dags") => (
                200,
                json!({ "runs": [{ "key": "d1", "name": "Sec", "status": "running", "nodes": [] }] }),
            ),
            _ => (404, json!({ "error": "unexpected" })),
        };
        let rpc_res = json!({
            "status": inner_status,
            "contentType": "application/json; charset=utf-8",
            "body": inner_body.to_string(),
        });
        let mut res_env = cipher
            .seal_envelope(
                Direction::H2c,
                seq,
                FrameKind::RpcRes,
                &req_env.stream_id,
                rpc_res.to_string().as_bytes(),
            )
            .expect("host seal");
        if step == 7 {
            res_env.ct = flip_b64_char(&res_env.ct);
        } else if step == 5 {
            h.last_res_env = Some(res_env.clone());
        }
        (200, "OK".to_owned(), vec![], json!({ "ok": true, "e2ee": res_env }).to_string())
    });

    let client = make_client(&url, None);
    client.set_e2ee_required(true);
    let client_kp = client.generate_e2ee_keypair().expect("client kp");
    let safety_code = client
        .establish_e2ee_session(
            client_kp.secret_key_b64url.clone(),
            "ios-device-1".to_owned(),
            "core-host-1".to_owned(),
            expected_host_pub.clone(),
        )
        .expect("establish e2ee");
    assert_eq!(safety_code, expected_code);
    assert!(client.is_e2ee_active());

    assert_eq!(client.fetch_state().expect("e2ee state").core_id, "c-e2ee");
    let turns = client.fetch_chat("t1".to_owned(), 5).expect("e2ee chat");
    assert_eq!(turns[0].text, "SECRET_REPLY");
    assert!(client.send_message("t1".to_owned(), "TOP_SECRET_MSG".to_owned()).expect("e2ee send"));
    assert!(client.send_keys("t1".to_owned(), "Enter".to_owned()).expect("e2ee keys"));
    assert_eq!(client.fetch_dags().expect("e2ee dags")[0].key, "d1");
    assert!(matches!(client.fetch_dags(), Err(GildClientError::E2eeRequired { .. })));
    assert!(matches!(client.fetch_state(), Err(GildClientError::Crypto { .. })));
    assert!(matches!(client.fetch_state(), Err(GildClientError::Crypto { .. })));
    assert_eq!(count.load(Ordering::SeqCst), 9);
    handle.join().expect("e2ee server");

    // Envelope helper round-trip, tamper, wrong AAD, cross-kind, and replay rejection.
    let helper_host = Arc::new(Mutex::new(MockE2eeHost::new("core-host-2")));
    let hh_pub = helper_host.lock().expect("hh lock").pub_b64();
    let hh_srv = Arc::clone(&helper_host);
    let (hurl, _hc, hhandle) = spawn_n_mock_server(1, move |method, path, body, _auth| {
        assert_eq!(method, "POST");
        assert_eq!(path, "/api/e2ee/handshake");
        let parsed: Value = serde_json::from_str(&body).expect("hello");
        let ack = hh_srv.lock().expect("hh lock").handle_hello(&parsed);
        (200, "OK".to_owned(), vec![], ack.to_string())
    });
    let helper = make_client(&hurl, None);
    let hkp = helper.generate_e2ee_keypair().expect("helper kp");
    helper
        .establish_e2ee_session(
            hkp.secret_key_b64url,
            "android-1".to_owned(),
            "core-host-2".to_owned(),
            hh_pub,
        )
        .expect("helper handshake");
    hhandle.join().expect("helper server");

    let enc_req = helper
        .encrypt_rpc_envelope(r#"{"ping":1}"#.to_owned(), "req-aad".to_owned())
        .expect("encrypt");
    let req_env: Envelope = serde_json::from_str(&enc_req).expect("env");
    let mut hh_guard = helper_host.lock().expect("hh lock");
    let (hcipher2, _seq, hreg2) = hh_guard.active_mut();
    let req_pt = hcipher2.open_envelope(Direction::C2h, &req_env, hreg2).expect("host open");
    assert_eq!(req_pt, br#"{"ping":1}"#);

    let ok_res = hcipher2
        .seal_envelope(Direction::H2c, 1, FrameKind::RpcRes, "req-aad", br#"{"pong":1}"#)
        .expect("seal res");
    let ok_json = serde_json::to_string(&ok_res).expect("res json");

    let mut tampered = ok_res.clone();
    tampered.ct.push('A');
    assert!(matches!(
        helper.decrypt_rpc_envelope(serde_json::to_string(&tampered).expect("t"), "req-aad".to_owned()),
        Err(GildClientError::Crypto { .. })
    ));
    assert!(matches!(
        helper.decrypt_rpc_envelope(ok_json.clone(), "wrong-aad".to_owned()),
        Err(GildClientError::Crypto { .. })
    ));
    let wrong_kind = hcipher2
        .seal_envelope(Direction::H2c, 2, FrameKind::SseEvent, "req-aad", br#"{"evt":1}"#)
        .expect("seal sse");
    assert!(matches!(
        helper.decrypt_rpc_envelope(serde_json::to_string(&wrong_kind).expect("w"), "req-aad".to_owned()),
        Err(GildClientError::Crypto { .. })
    ));
    assert_eq!(
        helper.decrypt_rpc_envelope(ok_json.clone(), "req-aad".to_owned()).expect("decrypt"),
        r#"{"pong":1}"#
    );
    assert!(matches!(
        helper.decrypt_rpc_envelope(ok_json, "req-aad".to_owned()),
        Err(GildClientError::Crypto { .. })
    ));

    helper.clear_e2ee_session();
    assert!(!helper.is_e2ee_active());
}

#[test]
fn e2ee_v2_handshake_rejects_unpinned_key_bad_confirm_replay_and_invalid_inputs() {
    let host = Arc::new(Mutex::new(MockE2eeHost::new("core-pin")));
    let host_pub = host.lock().expect("host lock").pub_b64();
    let other_host_pub = IdentityKeypair::generate().public_b64url();
    let host_srv = Arc::clone(&host);
    let mode = Arc::new(AtomicUsize::new(0));
    let mode_srv = Arc::clone(&mode);

    let (url, count, handle) = spawn_n_mock_server(6, move |method, path, body, _auth| {
        assert_eq!(method, "POST");
        assert_eq!(path, "/api/e2ee/handshake");
        let parsed: Value = serde_json::from_str(&body).expect("hello");
        let step = mode_srv.fetch_add(1, Ordering::SeqCst);
        let mut h = host_srv.lock().expect("host lock");
        let mut ack = match step {
            4 => h.last_ack.clone().expect("first ack to replay"),
            _ => h.handle_hello(&parsed),
        };
        match step {
            0 | 1 | 4 => {}
            2 => {
                let bad = flip_b64_char(ack["confirmHost"].as_str().expect("confirmHost"));
                ack["confirmHost"] = Value::String(bad);
            }
            3 => ack["hostCoreId"] = Value::String("wrong-core".to_owned()),
            5 => ack["type"] = Value::String("e2ee_wrong".to_owned()),
            _ => unreachable!(),
        }
        (200, "OK".to_owned(), vec![], ack.to_string())
    });

    let client = make_client(&url, None);
    let kp = client.generate_e2ee_keypair().expect("kp");
    let zero_key = URL_SAFE_NO_PAD.encode([0u8; KEY_BYTES]);
    assert!(matches!(
        client.establish_e2ee_session(kp.secret_key_b64url.clone(), " ".to_owned(), "core-pin".to_owned(), host_pub.clone()),
        Err(GildClientError::InvalidInput { .. })
    ));
    assert!(matches!(
        client.establish_e2ee_session(kp.secret_key_b64url.clone(), "dev-1".to_owned(), "".to_owned(), host_pub.clone()),
        Err(GildClientError::InvalidInput { .. })
    ));
    assert!(matches!(
        client.establish_e2ee_session(zero_key.clone(), "dev-1".to_owned(), "core-pin".to_owned(), host_pub.clone()),
        Err(GildClientError::Crypto { .. })
    ));
    assert!(matches!(
        client.establish_e2ee_session(kp.secret_key_b64url.clone(), "dev-1".to_owned(), "core-pin".to_owned(), zero_key),
        Err(GildClientError::Crypto { .. })
    ));
    assert_eq!(count.load(Ordering::SeqCst), 0, "invalid inputs must fail before HTTP");

    client
        .establish_e2ee_session(kp.secret_key_b64url.clone(), "dev-1".to_owned(), "core-pin".to_owned(), host_pub.clone())
        .expect("initial handshake");
    assert!(client.is_e2ee_active());
    assert!(matches!(
        client.establish_e2ee_session(kp.secret_key_b64url.clone(), "dev-1".to_owned(), "core-pin".to_owned(), other_host_pub),
        Err(GildClientError::Crypto { .. })
    ));
    assert!(matches!(
        client.establish_e2ee_session(kp.secret_key_b64url.clone(), "dev-1".to_owned(), "core-pin".to_owned(), host_pub.clone()),
        Err(GildClientError::Crypto { .. })
    ));
    assert!(matches!(
        client.establish_e2ee_session(kp.secret_key_b64url.clone(), "dev-1".to_owned(), "core-pin".to_owned(), host_pub.clone()),
        Err(GildClientError::Crypto { .. })
    ));
    assert!(matches!(
        client.establish_e2ee_session(kp.secret_key_b64url.clone(), "dev-1".to_owned(), "core-pin".to_owned(), host_pub.clone()),
        Err(GildClientError::Crypto { .. })
    ));
    assert!(matches!(
        client.establish_e2ee_session(kp.secret_key_b64url, "dev-1".to_owned(), "core-pin".to_owned(), host_pub),
        Err(GildClientError::Crypto { .. })
    ));
    assert!(client.is_e2ee_active(), "rejected handshakes must not drop active session");
    assert_eq!(count.load(Ordering::SeqCst), 6);
    handle.join().expect("negative handshake server");
}

struct TempDirGuard(PathBuf);

impl TempDirGuard {
    fn new(label: &str) -> Self {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock after epoch")
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "gild-client-core-{label}-{}-{nanos}",
            std::process::id()
        ));
        fs::create_dir_all(&path).expect("create temp dir");
        Self(path)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn durable_session_registry_persists_across_recreation_and_fails_closed() {
    let tmp = TempDirGuard::new("registry");
    let reg_path = tmp.path().join("nested").join("sub").join("sessions.json");
    let reg_str = reg_path.to_str().expect("utf8 path").to_owned();

    for bad_path in ["", "   ", "bad\0path.json", "/tmp/dir/"] {
        assert!(
            matches!(
                GildClient::new_with_storage(
                    "http://127.0.0.1:1".to_owned(),
                    None,
                    bad_path.to_owned(),
                ),
                Err(GildClientError::InvalidInput { .. })
            ),
            "expected InvalidInput for {bad_path:?}"
        );
    }

    let host = Arc::new(Mutex::new(MockE2eeHost::new("core-durable")));
    let host_pub = host.lock().expect("host lock").pub_b64();
    let host_srv = Arc::clone(&host);
    let step = Arc::new(AtomicUsize::new(0));
    let step_srv = Arc::clone(&step);
    let first_ack = Arc::new(Mutex::new(None::<Value>));
    let first_ack_srv = Arc::clone(&first_ack);
    let seen_sids = Arc::new(Mutex::new(Vec::<[u8; SESSION_ID_BYTES]>::new()));
    let seen_sids_srv = Arc::clone(&seen_sids);

    let (url, count, handle) = spawn_n_mock_server(4, move |method, path, body, _auth| {
        assert_eq!(method, "POST");
        assert_eq!(path, "/api/e2ee/handshake");
        let parsed: Value = serde_json::from_str(&body).expect("hello");
        let idx = step_srv.fetch_add(1, Ordering::SeqCst);
        let ack = if idx == 1 {
            first_ack_srv
                .lock()
                .expect("ack lock")
                .clone()
                .expect("client 1 ack")
        } else {
            let mut h = host_srv.lock().expect("host lock");
            let ack = h.handle_hello(&parsed);
            let sid = h.last_sid.expect("host sid");
            seen_sids_srv.lock().expect("sids lock").push(sid);
            if idx == 0 {
                *first_ack_srv.lock().expect("ack lock") = Some(ack.clone());
            }
            ack
        };
        (200, "OK".to_owned(), vec![], ack.to_string())
    });

    // Client 1 establishes session 1 and durably creates parent dirs + 0600 registry file.
    let client1 = GildClient::new_with_storage(url.clone(), None, reg_str.clone())
        .expect("client 1 with fresh missing registry");
    let kp = client1.generate_e2ee_keypair().expect("kp");
    client1
        .establish_e2ee_session(
            kp.secret_key_b64url.clone(),
            "ios-durable".to_owned(),
            "core-durable".to_owned(),
            host_pub.clone(),
        )
        .expect("client 1 handshake");
    assert!(client1.is_e2ee_active());
    assert!(reg_path.is_file());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::metadata(&reg_path).expect("stat").permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "registry file must be mode 0600");
    }
    let sid1 = seen_sids.lock().expect("sids lock")[0];
    let sid1_b64 = URL_SAFE_NO_PAD.encode(sid1);
    let persisted_v1: Value =
        serde_json::from_slice(&fs::read(&reg_path).expect("read registry")).expect("parse json");
    assert!(
        persisted_v1["seenSessions"]
            .as_array()
            .expect("seenSessions")
            .iter()
            .any(|v| v.as_str() == Some(sid1_b64.as_str())),
        "persisted registry must contain client 1 sessionId"
    );
    drop(client1);

    // Client 2 loads the same registry: sid1 is rejected both in loaded registry and on replay.
    let client2 = GildClient::new_with_storage(url.clone(), None, reg_str.clone())
        .expect("client 2 reloads registry");
    let mut loaded_after_c1 = SessionRegistry::load_from_path(&reg_path).expect("load registry");
    assert_eq!(
        loaded_after_c1.register_session(sid1),
        Err(CryptoError::SessionIdReused)
    );
    assert!(matches!(
        client2.establish_e2ee_session(
            kp.secret_key_b64url.clone(),
            "ios-durable".to_owned(),
            "core-durable".to_owned(),
            host_pub.clone(),
        ),
        Err(GildClientError::Crypto { .. })
    ));
    assert!(!client2.is_e2ee_active());

    // A fresh handshake on Client 2 succeeds and preserves sid1 alongside sid2 on disk.
    client2
        .establish_e2ee_session(
            kp.secret_key_b64url.clone(),
            "ios-durable".to_owned(),
            "core-durable".to_owned(),
            host_pub.clone(),
        )
        .expect("client 2 fresh handshake");
    assert!(client2.is_e2ee_active());
    let sid2 = seen_sids.lock().expect("sids lock")[1];
    assert_ne!(sid1, sid2);
    let mut loaded_after_c2 = SessionRegistry::load_from_path(&reg_path).expect("reload registry");
    assert_eq!(
        loaded_after_c2.register_session(sid1),
        Err(CryptoError::SessionIdReused)
    );
    assert_eq!(
        loaded_after_c2.register_session(sid2),
        Err(CryptoError::SessionIdReused)
    );

    // Persistence failure after handshake must return Crypto error and leave session inactive.
    let blocked_path = tmp.path().join("blocked.json");
    let client3 = GildClient::new_with_storage(
        url,
        None,
        blocked_path.to_str().expect("utf8 path").to_owned(),
    )
    .expect("client 3 before path becomes directory");
    fs::create_dir(&blocked_path).expect("replace target path with dir");
    assert!(matches!(
        client3.establish_e2ee_session(
            kp.secret_key_b64url,
            "ios-durable".to_owned(),
            "core-durable".to_owned(),
            host_pub,
        ),
        Err(GildClientError::Crypto { .. })
    ));
    assert!(!client3.is_e2ee_active());
    assert_eq!(count.load(Ordering::SeqCst), 4);
    handle.join().expect("durable handshake server");

    // Corrupt, directory, non-directory-parent, insecure-mode, and symlink paths fail closed.
    let corrupt_path = tmp.path().join("corrupt.json");
    fs::write(&corrupt_path, b"{not valid json").expect("write corrupt file");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&corrupt_path, fs::Permissions::from_mode(0o600)).expect("chmod 0600");
    }
    assert!(matches!(
        GildClient::new_with_storage(
            "http://127.0.0.1:1".to_owned(),
            None,
            corrupt_path.to_str().expect("utf8 path").to_owned(),
        ),
        Err(GildClientError::Crypto { .. })
    ));
    assert!(matches!(
        GildClient::new_with_storage(
            "http://127.0.0.1:1".to_owned(),
            None,
            blocked_path.to_str().expect("utf8 path").to_owned(),
        ),
        Err(GildClientError::Crypto { .. })
    ));
    let under_file = corrupt_path.join("child.json");
    assert!(matches!(
        GildClient::new_with_storage(
            "http://127.0.0.1:1".to_owned(),
            None,
            under_file.to_str().expect("utf8 path").to_owned(),
        ),
        Err(GildClientError::Crypto { .. })
    ));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let loose_path = tmp.path().join("loose.json");
        fs::copy(&reg_path, &loose_path).expect("copy registry");
        fs::set_permissions(&loose_path, fs::Permissions::from_mode(0o644)).expect("chmod 0644");
        assert!(matches!(
            GildClient::new_with_storage(
                "http://127.0.0.1:1".to_owned(),
                None,
                loose_path.to_str().expect("utf8 path").to_owned(),
            ),
            Err(GildClientError::Crypto { .. })
        ));
        let link_path = tmp.path().join("sessions-link.json");
        std::os::unix::fs::symlink(&reg_path, &link_path).expect("create symlink");
        assert!(matches!(
            GildClient::new_with_storage(
                "http://127.0.0.1:1".to_owned(),
                None,
                link_path.to_str().expect("utf8 path").to_owned(),
            ),
            Err(GildClientError::Crypto { .. })
        ));
    }
}

#[test]
fn overlapping_clients_preserve_all_sessions_and_reject_cross_client_replay() {
    let tmp = TempDirGuard::new("overlap");
    let overlap_dir = tmp.path().join("overlap");
    fs::create_dir_all(&overlap_dir).expect("create overlap dir");
    let reg_path = overlap_dir.join("sessions.json");
    let reg_str = reg_path.to_str().expect("utf8 path").to_owned();
    #[cfg(unix)]
    let alias_str = {
        let alias_dir = tmp.path().join("overlap-alias");
        std::os::unix::fs::symlink(&overlap_dir, &alias_dir).expect("symlink overlap dir");
        alias_dir
            .join("sessions.json")
            .to_str()
            .expect("utf8 alias path")
            .to_owned()
    };
    #[cfg(not(unix))]
    let alias_str = reg_str.clone();

    let host = Arc::new(Mutex::new(MockE2eeHost::new("core-overlap")));
    let host_pub = host.lock().expect("host lock").pub_b64();
    let host_srv = Arc::clone(&host);
    let step = Arc::new(AtomicUsize::new(0));
    let step_srv = Arc::clone(&step);
    let first_ack = Arc::new(Mutex::new(None::<Value>));
    let first_ack_srv = Arc::clone(&first_ack);
    let seen_sids = Arc::new(Mutex::new(Vec::<[u8; SESSION_ID_BYTES]>::new()));
    let seen_sids_srv = Arc::clone(&seen_sids);

    let (url, count, handle) = spawn_n_mock_server(3, move |method, path, body, _auth| {
        assert_eq!(method, "POST");
        assert_eq!(path, "/api/e2ee/handshake");
        let parsed: Value = serde_json::from_str(&body).expect("hello");
        let idx = step_srv.fetch_add(1, Ordering::SeqCst);
        let ack = if idx == 2 {
            first_ack_srv
                .lock()
                .expect("ack lock")
                .clone()
                .expect("client 1 ack")
        } else {
            let mut h = host_srv.lock().expect("host lock");
            let ack = h.handle_hello(&parsed);
            let sid = h.last_sid.expect("host sid");
            seen_sids_srv.lock().expect("sids lock").push(sid);
            if idx == 0 {
                *first_ack_srv.lock().expect("ack lock") = Some(ack.clone());
            }
            ack
        };
        (200, "OK".to_owned(), vec![], ack.to_string())
    });

    // Construct all overlapping clients before any handshake commits the file.
    let client1 = GildClient::new_with_storage(url.clone(), None, reg_str.clone())
        .expect("client 1 before file exists");
    let client2 = GildClient::new_with_storage(url.clone(), None, reg_str)
        .expect("client 2 before file exists");
    let client3 = GildClient::new_with_storage(url, None, alias_str)
        .expect("client 3 via alias before file exists");
    let kp = client1.generate_e2ee_keypair().expect("kp");

    client1
        .establish_e2ee_session(
            kp.secret_key_b64url.clone(),
            "ios-overlap".to_owned(),
            "core-overlap".to_owned(),
            host_pub.clone(),
        )
        .expect("client 1 handshake");
    client2
        .establish_e2ee_session(
            kp.secret_key_b64url.clone(),
            "ios-overlap".to_owned(),
            "core-overlap".to_owned(),
            host_pub.clone(),
        )
        .expect("client 2 handshake");
    assert!(client1.is_e2ee_active());
    assert!(client2.is_e2ee_active());

    let sids = seen_sids.lock().expect("sids lock").clone();
    assert_eq!(sids.len(), 2);
    assert_ne!(sids[0], sids[1]);
    let mut loaded = SessionRegistry::load_from_path(&reg_path).expect("load overlap registry");
    assert_eq!(loaded.register_session(sids[0]), Err(CryptoError::SessionIdReused));
    assert_eq!(loaded.register_session(sids[1]), Err(CryptoError::SessionIdReused));

    // Pre-existing client3 must reload disk state and reject replay of client1's sessionId.
    assert!(matches!(
        client3.establish_e2ee_session(
            kp.secret_key_b64url.clone(),
            "ios-overlap".to_owned(),
            "core-overlap".to_owned(),
            host_pub.clone(),
        ),
        Err(GildClientError::Crypto { .. })
    ));
    assert!(!client3.is_e2ee_active());
    assert_eq!(count.load(Ordering::SeqCst), 3);
    handle.join().expect("overlap mock server");

    // Concurrent contention across pre-constructed clients sharing the same canonical path
    // (including missing-parent directory creation with uppercase alias on macOS).
    let race_dir = tmp.path().join("race").join("newdir");
    let race_path = race_dir.join("sessions.json");
    let race_str = race_path.to_str().expect("utf8 race path").to_owned();
    #[cfg(target_os = "macos")]
    let race_alias_str = tmp
        .path()
        .join("race")
        .join("NEWDIR")
        .join("SESSIONS.JSON")
        .to_str()
        .expect("utf8 race alias")
        .to_owned();
    #[cfg(all(unix, not(target_os = "macos")))]
    let race_alias_str = {
        fs::create_dir_all(&race_dir).expect("create race dir");
        let alias_dir = tmp.path().join("race-alias");
        std::os::unix::fs::symlink(&race_dir, &alias_dir).expect("symlink race dir");
        alias_dir
            .join("sessions.json")
            .to_str()
            .expect("utf8 race alias")
            .to_owned()
    };
    #[cfg(not(unix))]
    let race_alias_str = race_str.clone();

    let race_clients_count = 6usize;
    let race_host = Arc::new(Mutex::new(MockE2eeHost::new("core-race")));
    let race_host_pub = race_host.lock().expect("race host lock").pub_b64();
    let race_sids = Arc::new(Mutex::new(Vec::<[u8; SESSION_ID_BYTES]>::new()));
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind race server");
    let race_url = format!("http://{}", listener.local_addr().expect("race addr"));
    let srv_host = Arc::clone(&race_host);
    let srv_sids = Arc::clone(&race_sids);
    let srv_handle = thread::spawn(move || {
        let mut workers = Vec::with_capacity(race_clients_count);
        for _ in 0..race_clients_count {
            let (mut stream, _) = listener.accept().expect("accept race conn");
            let h_arc = Arc::clone(&srv_host);
            let s_arc = Arc::clone(&srv_sids);
            workers.push(thread::spawn(move || {
                let mut buf = Vec::new();
                let mut temp = [0u8; 4096];
                let mut expected_len = 0usize;
                let mut header_end = None;
                loop {
                    let n = stream.read(&mut temp).expect("read");
                    if n == 0 {
                        break;
                    }
                    buf.extend_from_slice(&temp[..n]);
                    if header_end.is_none() {
                        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                            header_end = Some(pos + 4);
                            let hdr = String::from_utf8_lossy(&buf[..pos]);
                            for line in hdr.lines() {
                                if let Some((k, v)) = line.split_once(':') {
                                    if k.trim().eq_ignore_ascii_case("content-length") {
                                        expected_len = v.trim().parse().unwrap_or(0);
                                    }
                                }
                            }
                        }
                    }
                    if let Some(end) = header_end {
                        if buf.len() >= end + expected_len {
                            break;
                        }
                    }
                }
                let end = header_end.expect("race headers");
                let body = String::from_utf8_lossy(&buf[end..end + expected_len]).into_owned();
                let parsed: Value = serde_json::from_str(&body).expect("race hello");
                let ack = {
                    let mut h = h_arc.lock().expect("race host lock");
                    let ack = h.handle_hello(&parsed);
                    let sid = h.last_sid.expect("race sid");
                    s_arc.lock().expect("race sids lock").push(sid);
                    ack
                };
                let resp_body = ack.to_string();
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{resp_body}",
                    resp_body.len()
                );
                stream.write_all(resp.as_bytes()).expect("write race resp");
            }));
        }
        for w in workers {
            w.join().expect("race worker");
        }
    });

    let clients: Vec<_> = (0..race_clients_count)
        .map(|i| {
            let p = if i % 2 == 0 {
                race_str.clone()
            } else {
                race_alias_str.clone()
            };
            GildClient::new_with_storage(race_url.clone(), None, p)
                .expect("race client before commit")
        })
        .collect();
    let barrier = Arc::new(std::sync::Barrier::new(race_clients_count));
    let threads: Vec<_> = clients
        .into_iter()
        .map(|client| {
            let b = Arc::clone(&barrier);
            let secret = kp.secret_key_b64url.clone();
            let hpub = race_host_pub.clone();
            thread::spawn(move || {
                b.wait();
                client
                    .establish_e2ee_session(
                        secret,
                        "ios-race".to_owned(),
                        "core-race".to_owned(),
                        hpub,
                    )
                    .expect("concurrent handshake");
                assert!(client.is_e2ee_active());
            })
        })
        .collect();
    for t in threads {
        t.join().expect("client thread");
    }
    srv_handle.join().expect("race server");

    let recorded = race_sids.lock().expect("race sids lock").clone();
    assert_eq!(recorded.len(), race_clients_count);
    let mut race_loaded =
        SessionRegistry::load_from_path(&race_path).expect("load race registry");
    for sid in recorded {
        assert_eq!(
            race_loaded.register_session(sid),
            Err(CryptoError::SessionIdReused),
            "every concurrently committed sessionId must remain persisted"
        );
    }

    // Parent directory traversal alias (`missing/../sessions.json`) must be rejected
    // so it cannot overwrite an existing registry.
    let traversal_str = race_dir
        .join("missing")
        .join("..")
        .join("sessions.json")
        .to_str()
        .expect("utf8 traversal path")
        .to_owned();
    assert!(matches!(
        GildClient::new_with_storage(race_url, None, traversal_str),
        Err(GildClientError::InvalidInput { .. })
    ));
}
