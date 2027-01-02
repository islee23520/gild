//! Pure-rustls HTTP client wrapper backed by `ureq`.

use std::fmt;
use std::io::Read;
use std::time::Duration;

use serde_json::Value;
use ureq::{Agent, AgentBuilder, Error as UreqError, Response};

use crate::types::GildClientError;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const READ_TIMEOUT: Duration = Duration::from_secs(20);
const WRITE_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_RESPONSE_BYTES: u64 = 8 * 1024 * 1024;

pub(crate) struct HttpClient {
    agent: Agent,
    base_url: String,
    bearer_token: Option<String>,
}

impl fmt::Debug for HttpClient {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("HttpClient")
            .field("base_url", &self.base_url)
            .field("has_bearer_token", &self.bearer_token.is_some())
            .finish()
    }
}

impl HttpClient {
    pub(crate) fn new(raw_url: &str, bearer_token: Option<&str>) -> Result<Self, GildClientError> {
        let base_url = normalize_base_url(raw_url)?;
        let token = match bearer_token.map(str::trim).filter(|s| !s.is_empty()) {
            Some(tok) if tok.chars().any(char::is_control) => {
                return Err(GildClientError::InvalidInput {
                    detail: "bearer token must not contain control characters".to_owned(),
                });
            }
            Some(tok) => Some(tok.to_owned()),
            None => None,
        };
        let agent = AgentBuilder::new()
            // Never follow redirects that could leak Authorization headers to another origin or HTTP.
            .redirects(0)
            .timeout_connect(CONNECT_TIMEOUT)
            .timeout_read(READ_TIMEOUT)
            .timeout_write(WRITE_TIMEOUT)
            .build();
        Ok(Self {
            agent,
            base_url,
            bearer_token: token,
        })
    }

    pub(crate) fn get_json(&self, path_and_query: &str) -> Result<Value, GildClientError> {
        let url = format!("{}{}", self.base_url, path_and_query);
        let mut req = self.agent.get(&url).set("Accept", "application/json");
        if let Some(tok) = &self.bearer_token {
            req = req.set("Authorization", &format!("Bearer {tok}"));
        }
        handle_response(req.call())
    }

    pub(crate) fn post_json(
        &self,
        path: &str,
        body: &Value,
    ) -> Result<Value, GildClientError> {
        let url = format!("{}{}", self.base_url, path);
        let mut req = self
            .agent
            .post(&url)
            .set("Accept", "application/json")
            .set("Content-Type", "application/json");
        if let Some(tok) = &self.bearer_token {
            req = req.set("Authorization", &format!("Bearer {tok}"));
        }
        let encoded = serde_json::to_vec(body).map_err(|err| GildClientError::Decode {
            detail: format!("serialize request body: {err}"),
        })?;
        handle_response(req.send_bytes(&encoded))
    }
}

fn handle_response(result: Result<Response, UreqError>) -> Result<Value, GildClientError> {
    match result {
        Ok(resp) => {
            let status = resp.status();
            if status >= 300 {
                // ureq returns 3xx responses as Ok when redirects(0) is configured.
                let text = read_body_text(resp).unwrap_or_default();
                return Err(classify_http_error(status, &text));
            }
            decode_json_body(resp)
        }
        Err(UreqError::Status(status, resp)) => {
            let text = read_body_text(resp).unwrap_or_default();
            Err(classify_http_error(status, &text))
        }
        Err(UreqError::Transport(err)) => Err(GildClientError::Transport {
            detail: err.to_string(),
        }),
    }
}

fn decode_json_body(resp: Response) -> Result<Value, GildClientError> {
    let text = read_body_text(resp)?;
    serde_json::from_str::<Value>(&text).map_err(|err| GildClientError::Decode {
        detail: format!("invalid JSON response: {err}"),
    })
}

fn read_body_text(resp: Response) -> Result<String, GildClientError> {
    let mut reader = resp.into_reader().take(MAX_RESPONSE_BYTES.saturating_add(1));
    let mut bytes = Vec::new();
    reader
        .read_to_end(&mut bytes)
        .map_err(|err| GildClientError::Transport {
            detail: format!("read response body: {err}"),
        })?;
    if bytes.len() as u64 > MAX_RESPONSE_BYTES {
        return Err(GildClientError::Decode {
            detail: "response body exceeds 8 MiB limit".to_owned(),
        });
    }
    String::from_utf8(bytes).map_err(|err| GildClientError::Decode {
        detail: format!("response is not valid UTF-8: {err}"),
    })
}

pub(crate) fn classify_http_error(status: u16, body: &str) -> GildClientError {
    if let Ok(json) = serde_json::from_str::<Value>(body) {
        let code = json.get("code").and_then(Value::as_str).unwrap_or("");
        let msg = json
            .get("error")
            .or_else(|| json.get("message"))
            .and_then(Value::as_str)
            .unwrap_or(body);
        if matches!(code, "e2ee_required" | "upgrade_required") {
            return GildClientError::E2eeRequired {
                detail: msg.to_owned(),
            };
        }
        return GildClientError::HttpStatus {
            status,
            detail: truncate_msg(msg),
        };
    }
    GildClientError::HttpStatus {
        status,
        detail: truncate_msg(body),
    }
}

fn truncate_msg(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.chars().count() <= 240 {
        return trimmed.to_owned();
    }
    trimmed.chars().take(240).collect()
}

pub(crate) fn normalize_base_url(raw: &str) -> Result<String, GildClientError> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err(invalid_url("base_url must not be empty"));
    }
    if trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(invalid_url(
            "base_url must not contain whitespace or control characters",
        ));
    }
    let (is_http, rest) = if let Some(r) = trimmed.strip_prefix("https://") {
        (false, r)
    } else if let Some(r) = trimmed.strip_prefix("http://") {
        (true, r)
    } else {
        return Err(invalid_url("base_url must use http:// or https://"));
    };
    if rest.contains(['?', '#', '\\']) {
        return Err(invalid_url(
            "base_url must not include query, fragment, or backslash",
        ));
    }
    let authority = rest.split('/').next().unwrap_or("");
    if authority.is_empty() || authority.starts_with(':') {
        return Err(invalid_url("base_url must include a valid host"));
    }
    if authority.contains('@') {
        return Err(invalid_url("base_url must not contain embedded credentials"));
    }
    let host = parse_authority_host(authority)?;
    if is_http && !is_strict_loopback(host) {
        return Err(invalid_url(
            "http:// is only allowed for loopback hosts (localhost, 127.0.0.1, [::1])",
        ));
    }
    Ok(trimmed.to_owned())
}

fn parse_authority_host(authority: &str) -> Result<&str, GildClientError> {
    let (host, port_opt) = if authority.starts_with('[') {
        let close = authority
            .find(']')
            .ok_or_else(|| invalid_url("unterminated IPv6 host literal"))?;
        let host = &authority[..=close];
        let tail = &authority[close + 1..];
        let port = if tail.is_empty() {
            None
        } else {
            Some(
                tail.strip_prefix(':')
                    .ok_or_else(|| invalid_url("invalid host/port syntax"))?,
            )
        };
        (host, port)
    } else {
        match authority.split_once(':') {
            Some((_, p)) if p.contains(':') => {
                return Err(invalid_url("IPv6 literals must be bracketed"));
            }
            Some((h, p)) => (h, Some(p)),
            None => (authority, None),
        }
    };
    if host.is_empty() || host.contains('%') || (host.starts_with('[') && host.len() <= 2) {
        return Err(invalid_url("base_url must include a valid host"));
    }
    if let Some(port) = port_opt {
        let valid_port = !port.is_empty()
            && port.bytes().all(|b| b.is_ascii_digit())
            && port.parse::<u16>().is_ok_and(|p| p > 0);
        if !valid_port {
            return Err(invalid_url("base_url port must be a valid number in 1..=65535"));
        }
    }
    Ok(host)
}

fn is_strict_loopback(host: &str) -> bool {
    host.eq_ignore_ascii_case("localhost") || host == "127.0.0.1" || host == "[::1]"
}

fn invalid_url(detail: &str) -> GildClientError {
    GildClientError::InvalidUrl {
        detail: detail.to_owned(),
    }
}

pub(crate) fn percent_encode_query(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(byte as char);
        } else {
            use std::fmt::Write as _;
            let _ = write!(out, "%{byte:02X}");
        }
    }
    out
}
