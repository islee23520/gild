//! Binary discovery, mandatory `hello` handshake, RPC error parsing, and reconnect backoff.

use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};

use crate::transport::Connection;
use crate::types::{HcClientConfig, HcError, HelloHandshake, HelloResult, ReconnectPolicy};

const MAX_HELLO_LINE_BYTES: usize = 4 * 1024 * 1024;
const HELLO_TIMEOUT: Duration = Duration::from_secs(15);
const ENV_HC_BIN: &str = "HERDR_HC_BIN";

pub(crate) async fn spawn_hc_connect(
    config: &HcClientConfig,
) -> Result<(Child, ChildStdin, BufReader<ChildStdout>, HelloResult), HcError> {
    let bin = resolve_hc_bin(config);
    let mut child = Command::new(&bin)
        .arg("connect")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|err| {
            if err.kind() == std::io::ErrorKind::NotFound {
                HcError::HcNotFound {
                    bin: bin.display().to_string(),
                }
            } else {
                HcError::Io(err)
            }
        })?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| HcError::Protocol("missing stdin pipe on hc connect".to_owned()))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| HcError::Protocol("missing stdout pipe on hc connect".to_owned()))?;
    let (handshake, stdout) =
        tokio::time::timeout(HELLO_TIMEOUT, hello_handshake(&mut stdin, stdout))
            .await
            .map_err(|_| HcError::Protocol("hello handshake timed out".to_owned()))??;
    Ok((child, stdin, stdout, handshake))
}

pub(crate) fn resolve_hc_bin(config: &HcClientConfig) -> PathBuf {
    if let Some(path) = &config.bin_override {
        return path.clone();
    }
    std::env::var_os(ENV_HC_BIN)
        .filter(|val| !val.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("hc"))
}

pub(crate) async fn reconnect_with_backoff(
    config: &HcClientConfig,
    policy: ReconnectPolicy,
) -> Result<Arc<Connection>, HcError> {
    let mut attempt = 0u32;
    loop {
        match Connection::spawn(config).await {
            Ok(conn) => return Ok(conn),
            Err(err) if matches!(err, HcError::HcNotFound { .. } | HcError::NeedsFramed) => {
                return Err(err);
            }
            Err(err) => {
                let Some(delay) = policy.delay_for_attempt(attempt) else {
                    return Err(err);
                };
                tracing::warn!(attempt, delay_ms = delay.as_millis(), %err, "hc reconnect backoff");
                tokio::time::sleep(delay).await;
                attempt = attempt.saturating_add(1);
            }
        }
    }
}

pub(crate) async fn hello_handshake(
    stdin: &mut ChildStdin,
    stdout: ChildStdout,
) -> Result<(HelloResult, BufReader<ChildStdout>), HcError> {
    let req = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "hello",
        "params": HelloHandshake::default(),
    });
    let mut encoded = serde_json::to_vec(&req)
        .map_err(|err| HcError::Protocol(format!("hello encode: {err}")))?;
    encoded.push(b'\n');
    stdin.write_all(&encoded).await?;
    stdin.flush().await?;

    let mut reader = BufReader::new(stdout);
    let line = read_bounded_line(&mut reader, MAX_HELLO_LINE_BYTES).await?;
    let msg: Value = serde_json::from_slice(&line)
        .map_err(|err| HcError::Protocol(format!("hello json: {err}")))?;
    let result_val = parse_rpc_result(&msg)?;
    let hello: HelloResult = serde_json::from_value(result_val)
        .map_err(|err| HcError::Protocol(format!("hello result: {err}")))?;
    if !hello.framed {
        return Err(HcError::NeedsFramed);
    }
    if hello.core.id.is_empty() {
        return Err(HcError::Protocol("hello reply missing core.id".to_owned()));
    }
    Ok((hello, reader))
}

async fn read_bounded_line(
    reader: &mut BufReader<ChildStdout>,
    limit: usize,
) -> Result<Vec<u8>, HcError> {
    let mut buf = Vec::new();
    loop {
        let chunk = reader.fill_buf().await?;
        if chunk.is_empty() {
            return Err(HcError::Disconnected);
        }
        if let Some(pos) = chunk.iter().position(|b| *b == b'\n') {
            if buf.len().saturating_add(pos) > limit {
                return Err(HcError::Protocol("hello line exceeded limit".to_owned()));
            }
            buf.extend_from_slice(&chunk[..pos]);
            reader.consume(pos.saturating_add(1));
            return Ok(buf);
        }
        if buf.len().saturating_add(chunk.len()) > limit {
            return Err(HcError::Protocol("hello line exceeded limit".to_owned()));
        }
        let consumed = chunk.len();
        buf.extend_from_slice(chunk);
        reader.consume(consumed);
    }
}

pub(crate) fn parse_rpc_result(msg: &Value) -> Result<Value, HcError> {
    if let Some(err_obj) = msg.get("error") {
        let code = err_obj.get("code").and_then(Value::as_i64).unwrap_or(-32000);
        let message = err_obj
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("rpc error")
            .to_owned();
        let kind = err_obj
            .get("data")
            .and_then(|d| d.get("kind"))
            .and_then(Value::as_str)
            .map(str::to_owned);
        if kind.as_deref() == Some("needs_framed") || message == "needs_framed" {
            return Err(HcError::NeedsFramed);
        }
        return Err(HcError::Rpc {
            code,
            message,
            kind,
        });
    }
    msg.get("result")
        .cloned()
        .ok_or_else(|| HcError::Protocol("rpc reply missing both result and error".to_owned()))
}
