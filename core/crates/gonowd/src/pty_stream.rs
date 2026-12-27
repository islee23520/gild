//! 60fps PTY WebSocket handler (`/api/pty/ws`) supporting `CREDIT`, `observe`, and compact `0x02`.

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use gonow_crypto::{Envelope, FrameKind, SessionCipher};
use gonow_hc::{AttachFrame, AttachOptions, DEFAULT_ATTACH_CREDIT_BYTES};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::runtime::DaemonState;
use crate::streams::validate_stream_e2ee;

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PtyQuery {
    pub address: Option<String>,
    pub cols: Option<u16>,
    pub rows: Option<u16>,
    pub observe: Option<String>,
    pub sid: Option<String>,
    pub e2ee: Option<String>,
    pub format: Option<String>,
    pub stream_id: Option<String>,
}

struct PtySessionParams {
    address: String,
    cols: u16,
    rows: u16,
    observe: bool,
    e2ee_sid: Option<String>,
    use_binary: bool,
    expected_stream_id: Option<String>,
}

pub async fn pty_ws(
    State(state): State<DaemonState>,
    headers: HeaderMap,
    Query(query): Query<PtyQuery>,
    ws: WebSocketUpgrade,
) -> Response {
    let e2ee_sid = match validate_stream_e2ee(&state, &headers, query.e2ee.as_deref(), query.sid.as_deref()) {
        Ok(sid) => sid,
        Err(resp) => return resp,
    };
    let Some(address) = query.address.filter(|s| !s.trim().is_empty()) else {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "address required" }))).into_response();
    };
    let params = PtySessionParams {
        address,
        cols: query.cols.unwrap_or(100).clamp(40, 240),
        rows: query.rows.unwrap_or(32).clamp(12, 100),
        observe: query.observe.as_deref() != Some("0") && query.observe.as_deref() != Some("false"),
        e2ee_sid,
        use_binary: query.format.as_deref() == Some("binary"),
        expected_stream_id: query.stream_id.filter(|s| !s.trim().is_empty()),
    };
    ws.on_upgrade(move |socket| run_pty_ws(state, socket, params))
}

async fn run_pty_ws(state: DaemonState, mut socket: WebSocket, params: PtySessionParams) {
    let Some(hc) = state.hc() else {
        if send_pty_ctrl(&state, &mut socket, &params, &DaemonState::hc_required_payload()).await.is_err() {
            tracing::debug!("pty client closed before hc_required notice");
        }
        return;
    };
    let mut opts = AttachOptions::observe_default(&params.address, params.cols, params.rows);
    opts.observe = params.observe;
    opts.initial_credit = DEFAULT_ATTACH_CREDIT_BYTES;
    let mut attach = match hc.terminal_attach(opts).await {
        Ok(s) => s,
        Err(err) => {
            let notice = json!({ "type": "error", "code": err.wire_code(), "error": err.to_string() });
            if send_pty_ctrl(&state, &mut socket, &params, &notice).await.is_err() {
                tracing::debug!("pty client closed before attach error notice");
            }
            return;
        }
    };
    let meta = json!({
        "type": "meta",
        "address": params.address,
        "cols": params.cols,
        "rows": params.rows,
        "observe": params.observe,
        "resizeNotifications": attach.resize_notifications(),
        "automaticInput": attach.automatic_input(),
    });
    if send_pty_ctrl(&state, &mut socket, &params, &meta).await.is_err() {
        return;
    }

    let mut bound_stream_id = params.expected_stream_id.clone();
    loop {
        tokio::select! {
            frame = attach.next_frame() => match frame {
                Ok(Some(AttachFrame::Data(bytes))) => {
                    if send_pty_frame(&state, &mut socket, &params, FrameKind::PtyData, &bytes).await.is_err() {
                        break;
                    }
                }
                Ok(Some(AttachFrame::Resize { cols, rows })) => {
                    let msg = json!({ "type": "resize", "cols": cols, "rows": rows });
                    if send_pty_ctrl(&state, &mut socket, &params, &msg).await.is_err() {
                        break;
                    }
                }
                Ok(Some(AttachFrame::Close)) | Ok(None) | Err(_) => {
                    if send_pty_ctrl(&state, &mut socket, &params, &json!({ "type": "exit", "code": 0 })).await.is_err() {
                        tracing::debug!("pty client closed before exit notice");
                    }
                    break;
                }
                Ok(Some(AttachFrame::Focus(_) | AttachFrame::Credit(_))) => {}
            },
            incoming = socket.recv() => match incoming {
                Some(Ok(msg)) => {
                    if !handle_pty_inbound(&state, &mut attach, params.e2ee_sid.as_deref(), &mut bound_stream_id, msg).await {
                        break;
                    }
                }
                None | Some(Err(_)) => break,
            }
        }
    }
    if let Err(err) = attach.close().await {
        tracing::debug!(%err, "terminal.attach close ignored");
    }
}

async fn handle_pty_inbound(
    state: &DaemonState,
    attach: &mut gonow_hc::AttachSession,
    e2ee_sid: Option<&str>,
    bound_stream_id: &mut Option<String>,
    msg: Message,
) -> bool {
    let (kind, payload) = match (e2ee_sid, msg) {
        (_, Message::Close(_)) => return false,
        (_, Message::Ping(_) | Message::Pong(_)) => return true,
        (Some(sid), Message::Binary(bin)) => {
            let Ok(env) = SessionCipher::decode_compact_pty_frame(&bin) else { return false; };
            let Some(pt) = open_and_verify_pty_env(state, sid, bound_stream_id, &env) else { return false; };
            (env.kind, pt)
        }
        (Some(sid), Message::Text(txt)) => {
            let Ok(env) = serde_json::from_str::<Envelope>(txt.as_str()) else { return false; };
            let Some(pt) = open_and_verify_pty_env(state, sid, bound_stream_id, &env) else { return false; };
            (env.kind, pt)
        }
        (None, Message::Text(txt)) => (FrameKind::PtyCtrl, txt.as_bytes().to_vec()),
        (None, Message::Binary(bin)) => return attach.send_data(&bin).await.is_ok(),
    };
    if kind == FrameKind::PtyData {
        return attach.send_data(&payload).await.is_ok();
    }
    let Ok(ctrl) = serde_json::from_slice::<Value>(&payload) else {
        return e2ee_sid.is_none() && attach.send_data(&payload).await.is_ok();
    };
    match ctrl.get("type").and_then(Value::as_str) {
        Some("input") => {
            let data = ctrl.get("data").and_then(Value::as_str).unwrap_or("");
            attach.send_data(data.as_bytes()).await.is_ok()
        }
        Some("resize") => {
            let c = ctrl.get("cols").and_then(Value::as_u64).and_then(|v| u16::try_from(v).ok()).unwrap_or(100);
            let r = ctrl.get("rows").and_then(Value::as_u64).and_then(|v| u16::try_from(v).ok()).unwrap_or(32);
            attach.request_resize(c, r).await.is_ok()
        }
        Some("credit") => {
            let bytes = ctrl.get("bytes").and_then(Value::as_u64).and_then(|v| u32::try_from(v).ok()).unwrap_or(0);
            attach.send_credit(bytes).await.is_ok()
        }
        Some("focus") => {
            let focused = ctrl.get("focused").and_then(Value::as_bool).unwrap_or(true);
            attach.send_focus(focused).await.is_ok()
        }
        Some("close") => false,
        _ => true,
    }
}

async fn send_pty_ctrl(
    state: &DaemonState,
    socket: &mut WebSocket,
    params: &PtySessionParams,
    payload: &Value,
) -> Result<(), ()> {
    let raw = serde_json::to_vec(payload).unwrap_or_else(|_| b"{}".to_vec());
    send_pty_frame(state, socket, params, FrameKind::PtyCtrl, &raw).await
}

fn open_and_verify_pty_env(
    state: &DaemonState,
    e2ee_sid: &str,
    bound_stream_id: &mut Option<String>,
    env: &Envelope,
) -> Option<Vec<u8>> {
    if env.sid != e2ee_sid || !matches!(env.kind, FrameKind::PtyData | FrameKind::PtyCtrl) {
        return None;
    }
    if env.stream_id.is_empty() {
        return None;
    }
    let (_, _, pt) = state.e2ee.open_c2h(env).ok()?;
    match bound_stream_id {
        Some(expected) if expected != &env.stream_id => return None,
        Some(_) => {}
        None => *bound_stream_id = Some(env.stream_id.clone()),
    }
    Some(pt)
}

async fn send_pty_frame(
    state: &DaemonState,
    socket: &mut WebSocket,
    params: &PtySessionParams,
    kind: FrameKind,
    raw: &[u8],
) -> Result<(), ()> {
    let msg = match params.e2ee_sid.as_deref() {
        Some(sid) => {
            let env = state.e2ee.seal_h2c(sid, kind, "pty", raw).map_err(|_| ())?;
            if params.use_binary {
                let bytes = SessionCipher::encode_compact_pty_frame(&env).map_err(|_| ())?;
                Message::Binary(bytes.into())
            } else {
                Message::Text(serde_json::to_string(&env).map_err(|_| ())?.into())
            }
        }
        None => match kind {
            FrameKind::PtyData => Message::Binary(raw.to_vec().into()),
            _ => Message::Text(String::from_utf8_lossy(raw).into_owned().into()),
        },
    };
    socket.send(msg).await.map_err(|_| ())
}
