use std::fs;
use std::io::ErrorKind;
#[cfg(unix)]
use std::io::Write;
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::time::Duration;

use gonow_hc::{
    encode_frame, encode_resize, AttachFrame, AttachOptions, FileReadRequest, FileWriteRequest,
    FrameKind, HcClient, HcClientConfig, HcError, HcEvent, ReconnectPolicy,
    DEFAULT_ATTACH_CREDIT_BYTES,
};
use serde_json::{json, Value};
use tempfile::tempdir;
use tokio::sync::RwLock;

static SPAWN_GATE: RwLock<()> = RwLock::const_new(());

#[cfg(unix)]
async fn write_fake_hc(dir: &Path, body: &str) -> PathBuf {
    let _guard = SPAWN_GATE.write().await;
    let tmp = dir.join("fake-hc.tmp");
    let script = dir.join("fake-hc");
    let content = format!("#!/usr/bin/env python3\n{body}");
    {
        let mut file = fs::File::create(&tmp).expect("create fake hc tmp script");
        file.write_all(content.as_bytes())
            .expect("write fake hc tmp script");
        file.sync_all().expect("sync fake hc tmp script");
    }
    let mut perms = fs::metadata(&tmp).expect("stat tmp script").permissions();
    perms.set_mode(0o755);
    fs::set_permissions(&tmp, perms).expect("chmod tmp script");
    fs::rename(&tmp, &script).expect("rename fake hc script");
    script
}

#[cfg(windows)]
async fn write_fake_hc(dir: &Path, body: &str) -> PathBuf {
    let _guard = SPAWN_GATE.write().await;
    let py = dir.join("fake-hc.py");
    fs::write(&py, body).expect("write fake hc python script");
    let cmd = dir.join("fake-hc.cmd");
    fs::write(&cmd, "@echo off\r\npython -B -u \"%~dp0fake-hc.py\" %*\r\n")
        .expect("write fake hc cmd wrapper");
    cmd
}

fn is_executable_file_busy(err: &HcError) -> bool {
    match err {
        HcError::Io(io_err) => io_err.kind() == ErrorKind::ExecutableFileBusy,
        HcError::HcNotFound { .. }
        | HcError::NeedsFramed
        | HcError::Rpc { .. }
        | HcError::Disconnected
        | HcError::Protocol(_) => false,
    }
}

async fn connect_retry(config: HcClientConfig) -> Result<HcClient, HcError> {
    connect_with_reconnect_retry(config, ReconnectPolicy::default()).await
}

async fn connect_with_reconnect_retry(
    config: HcClientConfig,
    policy: ReconnectPolicy,
) -> Result<HcClient, HcError> {
    let mut attempt = 0usize;
    loop {
        let res = {
            let _guard = SPAWN_GATE.read().await;
            HcClient::connect_with_reconnect(config.clone(), policy).await
        };
        match res {
            Err(err) if is_executable_file_busy(&err) && attempt < 4 => {
                attempt += 1;
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            other => return other,
        }
    }
}

const FAKE_HELPERS: &str = r#"
import json, os, struct, sys

in_fd = sys.stdin.fileno()
out_fd = sys.stdout.fileno()
if os.name == "nt":
    import msvcrt
    msvcrt.setmode(in_fd, os.O_BINARY)
    msvcrt.setmode(out_fd, os.O_BINARY)

def send_frame(ch, kind, payload):
    os.write(out_fd, struct.pack("<IBI", ch, kind, len(payload)) + payload)

def read_exact(n):
    buf = b""
    while len(buf) < n:
        chunk = os.read(in_fd, n - len(buf))
        if not chunk:
            return None
        buf += chunk
    return buf

def read_frame():
    hdr = read_exact(9)
    if hdr is None:
        return None
    ch, kind, length = struct.unpack("<IBI", hdr)
    payload = read_exact(length) if length > 0 else b""
    if payload is None:
        return None
    return (ch, kind, payload)

def read_line():
    buf = b""
    while not buf.endswith(b"\n"):
        b = os.read(in_fd, 1)
        if not b:
            return None
        buf += b
    return json.loads(buf.decode())

def hello_ok():
    return {
        "generation": 1,
        "version": "0.1.23",
        "core": {"id": "fake-core-id-0001", "name": "fake-host"},
        "framed": True,
        "methods": ["hello", "server.status", "terminal.attach", "events.subscribe"],
        "features": ["framed", "attach", "events", "resize_notifications", "automatic_input"],
    }
"#;

struct EnvGuard {
    key: &'static str,
    prev: Option<std::ffi::OsString>,
}

impl Drop for EnvGuard {
    fn drop(&mut self) {
        if let Some(val) = self.prev.take() {
            std::env::set_var(self.key, val);
        } else {
            std::env::remove_var(self.key);
        }
    }
}

#[test]
fn frame_wire_header_uses_little_endian_layout() {
    let encoded = encode_frame(7, FrameKind::Resize, &encode_resize(132, 43)).expect("encode");
    assert_eq!(&encoded[0..4], &7u32.to_le_bytes());
    assert_eq!(encoded[4], FrameKind::Resize.as_wire());
    assert_eq!(&encoded[5..9], &4u32.to_le_bytes());
}

#[test]
fn reconnect_policy_bounds_backoff_and_prevents_overflow() {
    let policy = ReconnectPolicy {
        initial_delay: Duration::from_millis(50),
        max_delay: Duration::from_millis(160),
        max_attempts: 4,
    };
    assert_eq!(policy.delay_for_attempt(0), Some(Duration::from_millis(50)));
    assert_eq!(policy.delay_for_attempt(1), Some(Duration::from_millis(100)));
    assert_eq!(policy.delay_for_attempt(2), Some(Duration::from_millis(160)));
    assert_eq!(policy.delay_for_attempt(3), Some(Duration::from_millis(160)));
    assert_eq!(policy.delay_for_attempt(4), None);

    let wide = ReconnectPolicy {
        initial_delay: Duration::from_millis(50),
        max_delay: Duration::from_secs(5),
        max_attempts: u32::MAX,
    };
    assert_eq!(wide.delay_for_attempt(100), Some(Duration::from_secs(5)));
}

#[tokio::test]
async fn needs_framed_error_and_herdr_hc_bin_env_override() {
    let dir = tempdir().expect("tempdir");
    let script = write_fake_hc(
        dir.path(),
        &format!(
            "{FAKE_HELPERS}\nreq = read_line()\nassert req['method'] == 'hello' and req['params']['framed'] is True\nreply = {{'jsonrpc': '2.0', 'id': req['id'], 'error': {{'code': -32000, 'message': 'needs_framed', 'data': {{'kind': 'needs_framed'}}}}}}\nos.write(out_fd, (json.dumps(reply) + '\\n').encode())\n"
        ),
    )
    .await;
    let _guard = EnvGuard {
        key: "HERDR_HC_BIN",
        prev: std::env::var_os("HERDR_HC_BIN"),
    };
    std::env::set_var("HERDR_HC_BIN", &script);

    let err = connect_retry(HcClientConfig::default())
        .await
        .expect_err("needs_framed reply must fail");
    assert!(matches!(err, HcError::NeedsFramed));
    assert_eq!(err.wire_code(), "needs_framed");
}

#[tokio::test]
async fn attach_observe_and_interactive_credit_and_resize_wire_contract() {
    let dir = tempdir().expect("tempdir");
    let log_path = dir.path().join("frames.jsonl");
    let script = write_fake_hc(
        dir.path(),
        &format!(
            r#"{FAKE_HELPERS}
log = open({log:?}, "a", buffering=1)
req = read_line()
log.write(json.dumps({{"stage": "hello", "method": req["method"], "framed": req["params"]["framed"]}}) + "\n")
os.write(out_fd, (json.dumps({{"id": 1, "jsonrpc": "2.0", "result": hello_ok()}}) + "\n").encode())
while True:
    f = read_frame()
    if f is None:
        break
    ch, kind, payload = f
    if ch == 0 and kind == 0:
        msg = json.loads(payload.decode())
        if msg["method"] == "terminal.attach":
            obs = msg["params"]["observe"]
            log.write(json.dumps({{"stage": "attach", "observe": obs, "resize_notifications": msg["params"]["resize_notifications"]}}) + "\n")
            att_ch = 2 if obs else 3
            send_frame(0, 0, json.dumps({{"jsonrpc": "2.0", "id": msg["id"], "result": {{"channel": att_ch, "terminal": {{}}, "resize_notifications": True, "automatic_input": True}}}}).encode())
            send_frame(att_ch, 5, b"{{}}")
            send_frame(att_ch, 0, b"hello")
    else:
        log.write(json.dumps({{"ch": ch, "kind": kind, "hex": payload.hex()}}) + "\n")
"#,
            log = log_path.display().to_string()
        ),
    )
    .await;

    let client = connect_retry(HcClientConfig {
        bin_override: Some(script),
    })
    .await
    .expect("connect fake hc");

    let mut obs = client
        .terminal_attach(AttachOptions::observe_default("t9", 100, 32))
        .await
        .expect("observe attach");
    assert!(obs.resize_notifications());
    assert_eq!(obs.remaining_credit(), DEFAULT_ATTACH_CREDIT_BYTES);
    let data = obs.next_frame().await.expect("data frame");
    assert_eq!(data, Some(AttachFrame::Data(b"hello".to_vec())));
    assert_eq!(obs.remaining_credit(), DEFAULT_ATTACH_CREDIT_BYTES - 5);
    assert!(!obs.request_resize(80, 24).await.expect("observe resize"));
    assert!(obs.send_data(b"blocked").await.is_err());
    obs.send_credit(65_536).await.expect("send credit");
    assert_eq!(
        obs.remaining_credit(),
        DEFAULT_ATTACH_CREDIT_BYTES - 5 + 65_536
    );
    obs.close().await.expect("close observe");

    let mut ctl = client
        .terminal_attach(AttachOptions {
            address: "t9".to_owned(),
            cols: 100,
            rows: 32,
            observe: false,
            initial_credit: 4096,
        })
        .await
        .expect("interactive attach");
    assert!(ctl.request_resize(120, 40).await.expect("interactive resize"));
    ctl.send_data(b"ok").await.expect("interactive data");
    ctl.close().await.expect("close interactive");
    drop(client);

    let deadline = tokio::time::Instant::now() + Duration::from_secs(2);
    let recorded: Vec<Value> = loop {
        let lines: Vec<Value> = fs::read_to_string(&log_path)
            .unwrap_or_default()
            .lines()
            .filter_map(|l| serde_json::from_str(l).ok())
            .collect();
        let saw_data = lines
            .iter()
            .any(|r| r["ch"] == 3 && r["kind"] == 0 && r["hex"] == "6f6b");
        let saw_close = lines.iter().any(|r| r["ch"] == 3 && r["kind"] == 2);
        if (saw_data && saw_close) || tokio::time::Instant::now() >= deadline {
            break lines;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    };
    assert_eq!(recorded[0]["stage"], "hello");
    assert_eq!(recorded[0]["framed"], true);
    assert_eq!(recorded[1]["stage"], "attach");
    assert_eq!(recorded[1]["observe"], true);
    assert!(recorded.iter().any(|r| r["ch"] == 2 && r["kind"] == 1 && r["hex"] == "00000400"));
    assert!(recorded.iter().any(|r| r["ch"] == 2 && r["kind"] == 1 && r["hex"] == "00000100"));
    assert!(!recorded.iter().any(|r| r["ch"] == 2 && r["kind"] == 3));
    assert!(recorded.iter().any(|r| r["ch"] == 3 && r["kind"] == 3 && r["hex"] == "78002800"));
    assert!(recorded.iter().any(|r| r["ch"] == 3 && r["kind"] == 0 && r["hex"] == "6f6b"));
}

#[tokio::test]
async fn events_subscribe_handles_split_lines_heartbeat_and_missed_seq_floor() {
    let dir = tempdir().expect("tempdir");
    let script = write_fake_hc(
        dir.path(),
        &format!(
            r#"{FAKE_HELPERS}
req = read_line()
os.write(out_fd, (json.dumps({{"id": 1, "jsonrpc": "2.0", "result": hello_ok()}}) + "\n").encode())
f = read_frame()
msg = json.loads(f[2].decode())
send_frame(0, 0, json.dumps({{"jsonrpc": "2.0", "id": msg["id"], "result": {{"channel": 1, "seq": 10, "terminals": [{{"address": "t9"}}]}}}}).encode())
part1 = b'{{"jsonrpc":"2.0","method":"event","params":{{"seq":11,"type":"title"}}}}\n{{"jsonrpc":"2.0","method":"hear'
part2 = b'tbeat","params":{{}}}}\n{{"jsonrpc":"2.0","method":"missed","params":{{"seq":20}}}}\n{{"jsonrpc":"2.0","method":"event","params":{{"seq":18,"type":"stale"}}}}\n{{"jsonrpc":"2.0","method":"event","params":{{"seq":21,"type":"status"}}}}\n'
send_frame(1, 0, part1)
send_frame(1, 0, part2)
read_frame()
"#
        ),
    )
    .await;
    let client = connect_retry(HcClientConfig {
        bin_override: Some(script),
    })
    .await
    .expect("connect");
    let mut sub = client.events_subscribe().await.expect("subscribe");
    assert_eq!(
        sub.next_event().await.expect("snapshot"),
        Some(HcEvent::Snapshot {
            terminals: vec![json!({"address": "t9"})]
        })
    );
    assert_eq!(
        sub.next_event().await.expect("seq 11"),
        Some(HcEvent::Event(json!({"seq": 11, "type": "title"})))
    );
    assert_eq!(sub.next_event().await.expect("hb"), Some(HcEvent::Heartbeat));
    assert_eq!(sub.next_event().await.expect("missed"), Some(HcEvent::Missed));
    assert_eq!(sub.snapshot_seq(), 20);
    assert_eq!(
        sub.next_event().await.expect("seq 21"),
        Some(HcEvent::Event(json!({"seq": 21, "type": "status"})))
    );
}

#[tokio::test]
async fn reconnect_recovers_after_eof_with_bounded_backoff() {
    let dir = tempdir().expect("tempdir");
    let counter_path = dir.path().join("attempts");
    let script = write_fake_hc(
        dir.path(),
        &format!(
            r#"{FAKE_HELPERS}
counter = {counter:?}
count = int(open(counter).read()) + 1 if os.path.exists(counter) else 1
open(counter, "w").write(str(count))
req = read_line()
os.write(out_fd, (json.dumps({{"id": 1, "jsonrpc": "2.0", "result": hello_ok()}}) + "\n").encode())
f = read_frame()
msg = json.loads(f[2].decode())
if count == 1:
    sys.exit(0)
send_frame(0, 0, json.dumps({{"jsonrpc": "2.0", "id": msg["id"], "result": {{"core": {{"id": "fake-core-id-0001", "name": "fake-host"}}, "version": "0.1.23", "pid": 99, "uptime_ms": 10, "holders": [], "live": 1, "finished": 0}}}}).encode())
"#,
            counter = counter_path.display().to_string()
        ),
    )
    .await;
    let client = connect_with_reconnect_retry(
        HcClientConfig {
            bin_override: Some(script),
        },
        ReconnectPolicy {
            initial_delay: Duration::from_millis(5),
            max_delay: Duration::from_millis(20),
            max_attempts: 3,
        },
    )
    .await
    .expect("initial connect");

    let status = client.server_status().await.expect("recovered status");
    assert_eq!(status.core_id, "fake-core-id-0001");
    assert_eq!(fs::read_to_string(&counter_path).expect("attempts").trim(), "2");
}

#[tokio::test]
async fn terminal_file_and_machine_rpcs_roundtrip_over_framed_channel_zero() {
    let dir = tempdir().expect("tempdir");
    let script = write_fake_hc(
        dir.path(),
        &format!(
            r#"{FAKE_HELPERS}
req = read_line()
os.write(out_fd, (json.dumps({{"id": 1, "jsonrpc": "2.0", "result": hello_ok()}}) + "\n").encode())
while True:
    f = read_frame()
    if f is None:
        break
    msg = json.loads(f[2].decode())
    m = msg["method"]
    if m == "terminal.read":
        res = {{"text": "screen", "complete": True, "how": "screen", "why": None}}
    elif m == "terminal.list":
        res = {{"terminals": [], "machines": []}}
    elif m == "file.read":
        res = {{"data": "abc", "lines": 1}}
    elif m == "file.write":
        res = {{"ok": True}}
    elif m == "machine.list":
        res = {{"machines": [{{"name": "peer-a", "state": "connected"}}]}}
    elif m == "machine.connect":
        res = {{"name": "peer-a", "state": "connected"}}
    else:
        res = {{"method": m}}
    send_frame(0, 0, json.dumps({{"jsonrpc": "2.0", "id": msg["id"], "result": res}}).encode())
"#
        ),
    )
    .await;
    let client = connect_retry(HcClientConfig {
        bin_override: Some(script),
    })
    .await
    .expect("connect");
    assert_eq!(client.terminal_read("t9").await.expect("read"), "screen");
    assert_eq!(client.terminal_list(true).await.expect("list")["terminals"], json!([]));
    assert_eq!(
        client
            .file_read(FileReadRequest {
                path: "/tmp/demo".to_owned(),
                on: None,
                cwd: None,
                offset: None,
                limit: None,
            })
            .await
            .expect("file.read")["data"],
        "abc"
    );
    assert_eq!(
        client
            .file_write(FileWriteRequest {
                path: "/tmp/demo".to_owned(),
                data: "xyz".to_owned(),
                on: None,
                cwd: None,
            })
            .await
            .expect("file.write")["ok"],
        true
    );
    assert_eq!(
        client.machine_list().await.expect("machine.list")["machines"][0]["name"],
        "peer-a"
    );
    assert_eq!(
        client.machine_connect("peer-a").await.expect("machine.connect")["state"],
        "connected"
    );
}
