//! Real-time SSE (`/api/events`) and loopback QuickJS WebSocket (`/api/events/ws`).

use std::collections::VecDeque;
use std::convert::Infallible;
use std::net::SocketAddr;
use std::time::Duration;

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{ConnectInfo, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::Json;
use futures_util::stream;
use gild_crypto::FrameKind;
use serde::Deserialize;
use serde_json::json;
use tokio::sync::broadcast::error::RecvError;

use crate::events::{EventHub, ResumeBatch, RingEvent};
pub use crate::pty_stream::pty_ws;
use crate::runtime::DaemonState;

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EventsQuery {
    pub last_event_id: Option<String>,
    pub sid: Option<String>,
    pub e2ee: Option<String>,
}

pub async fn sse_events(
    State(state): State<DaemonState>,
    headers: HeaderMap,
    Query(query): Query<EventsQuery>,
) -> Response {
    let e2ee_sid = match validate_stream_e2ee(&state, &headers, query.e2ee.as_deref(), query.sid.as_deref()) {
        Ok(sid) => sid,
        Err(resp) => return resp,
    };
    let cursor = headers
        .get("last-event-id")
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned)
        .or(query.last_event_id);
    let (batch, rx) = state.events.subscribe(cursor.as_deref());
    let (initial, last_seq) = collect_initial_events(batch);

    let core_id = state.core_id.clone();
    let st = state.clone();
    let sse_stream = stream::unfold(
        (VecDeque::from(initial), rx, last_seq),
        move |(mut pending, mut rx, mut last_seq)| {
            let st = st.clone();
            let e2ee_sid = e2ee_sid.clone();
            let core_id = core_id.clone();
            async move {
                if let Some(ev) = pending.pop_front() {
                    let evt = build_sse_event(&st, &core_id, e2ee_sid.as_deref(), &ev)?;
                    return Some((Ok::<Event, Infallible>(evt), (pending, rx, last_seq)));
                }
                loop {
                    match rx.recv().await {
                        Ok(ev) => {
                            if ev.seq <= last_seq {
                                continue;
                            }
                            last_seq = ev.seq;
                            if let Some(ref sid) = e2ee_sid {
                                st.e2ee.has_active_session(sid)?;
                            }
                            let evt = build_sse_event(&st, &core_id, e2ee_sid.as_deref(), &ev)?;
                            return Some((Ok::<Event, Infallible>(evt), (pending, rx, last_seq)));
                        }
                        Err(RecvError::Lagged(_)) => {
                            let ev = resync_ring_event(&st.events, "buffer_overflow");
                            last_seq = ev.seq;
                            let evt = build_sse_event(&st, &core_id, e2ee_sid.as_deref(), &ev)?;
                            return Some((Ok::<Event, Infallible>(evt), (pending, rx, last_seq)));
                        }
                        Err(RecvError::Closed) => return None,
                    }
                }
            }
        },
    );

    Sse::new(sse_stream)
        .keep_alive(KeepAlive::new().interval(Duration::from_secs(15)).text("keepalive"))
        .into_response()
}

pub async fn events_ws(
    State(state): State<DaemonState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(query): Query<EventsQuery>,
    ws: WebSocketUpgrade,
) -> Response {
    if !peer.ip().is_loopback() {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "ok": false, "code": "loopback_only", "error": "/api/events/ws is loopback only" })),
        )
            .into_response();
    }
    let e2ee_sid = match validate_stream_e2ee(&state, &headers, query.e2ee.as_deref(), query.sid.as_deref()) {
        Ok(sid) => sid,
        Err(resp) => return resp,
    };
    let cursor = query.last_event_id.clone();
    ws.write_buffer_size(128 * 1024)
        .max_write_buffer_size(2 * 1024 * 1024)
        .max_message_size(2 * 1024 * 1024)
        .on_upgrade(move |socket| run_events_ws(state, socket, cursor, e2ee_sid))
}

async fn run_events_ws(
    state: DaemonState,
    mut socket: WebSocket,
    cursor: Option<String>,
    e2ee_sid: Option<String>,
) {
    let (batch, mut rx) = state.events.subscribe(cursor.as_deref());
    let (initial, mut last_seq) = collect_initial_events(batch);
    for ev in initial {
        if send_ws_event(&state, &mut socket, e2ee_sid.as_deref(), &ev).await.is_err() {
            return;
        }
    }
    let mut shutdown_rx = state.shutdown_tx.subscribe();
    let mut ping_tick = tokio::time::interval(Duration::from_secs(20));
    ping_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    ping_tick.tick().await;
    loop {
        tokio::select! {
            _ = shutdown_rx.changed() => {
                if *shutdown_rx.borrow() { break; }
            }
            _ = ping_tick.tick() => {
                if socket.send(Message::Ping(Vec::new().into())).await.is_err() {
                    break;
                }
            }
            incoming = socket.recv() => {
                if matches!(incoming, None | Some(Err(_)) | Some(Ok(Message::Close(_)))) {
                    break;
                }
            }
            ev = rx.recv() => match ev {
                Ok(ev) => {
                    if ev.seq <= last_seq { continue; }
                    last_seq = ev.seq;
                    if let Some(ref sid) = e2ee_sid {
                        if state.e2ee.has_active_session(sid).is_none() { break; }
                    }
                    if send_ws_event(&state, &mut socket, e2ee_sid.as_deref(), &ev).await.is_err() {
                        break;
                    }
                }
                Err(RecvError::Lagged(_)) => {
                    let resync = resync_ring_event(&state.events, "buffer_overflow");
                    last_seq = resync.seq;
                    if send_ws_event(&state, &mut socket, e2ee_sid.as_deref(), &resync).await.is_err() {
                        break;
                    }
                }
                Err(RecvError::Closed) => break,
            }
        }
    }
}

pub(crate) fn validate_stream_e2ee(
    state: &DaemonState,
    headers: &HeaderMap,
    query_e2ee: Option<&str>,
    query_sid: Option<&str>,
) -> Result<Option<String>, Response> {
    let ver = headers
        .get("x-gild-e2ee")
        .and_then(|v| v.to_str().ok())
        .or(query_e2ee)
        .map(str::trim);
    if matches!(ver, Some("v1" | "gild-e2ee-v1")) {
        return Err((
            StatusCode::UPGRADE_REQUIRED,
            Json(json!({ "ok": false, "code": "upgrade_required", "error": "gild-e2ee-v2 required" })),
        )
            .into_response());
    }
    if let Some(sid) = query_sid.map(str::trim).filter(|s| !s.is_empty()) {
        return if state.e2ee.has_active_session(sid).is_some() {
            Ok(Some(sid.to_owned()))
        } else {
            Err((
                StatusCode::FORBIDDEN,
                Json(json!({ "ok": false, "code": "e2ee_required", "error": "active gild-e2ee-v2 session required" })),
            )
                .into_response())
        };
    }
    if state.config.require_e2ee {
        return Err((
            StatusCode::FORBIDDEN,
            Json(json!({ "ok": false, "code": "e2ee_required", "error": "E2EE v2 envelope required" })),
        )
            .into_response());
    }
    Ok(None)
}

fn collect_initial_events(batch: ResumeBatch) -> (Vec<RingEvent>, u64) {
    match batch {
        ResumeBatch::Events(events) => {
            let last_seq = events.iter().map(|e| e.seq).max().unwrap_or(0);
            (events, last_seq)
        }
        ResumeBatch::Resync { reason, latest_seq } => {
            let payload = serde_json::to_vec(&EventHub::resync_payload(&reason, latest_seq)).unwrap_or_else(|_| b"{}".to_vec());
            (vec![RingEvent { seq: latest_seq, event_type: "resync".to_owned(), payload }], latest_seq)
        }
    }
}

fn resync_ring_event(hub: &EventHub, reason: &str) -> RingEvent {
    let latest = hub.latest_seq();
    let payload = serde_json::to_vec(&EventHub::resync_payload(reason, latest)).unwrap_or_else(|_| b"{}".to_vec());
    RingEvent { seq: latest, event_type: "resync".to_owned(), payload }
}

fn build_sse_event(state: &DaemonState, core_id: &str, e2ee_sid: Option<&str>, ev: &RingEvent) -> Option<Event> {
    let data = if let Some(sid) = e2ee_sid {
        let env = state.e2ee.seal_h2c(sid, FrameKind::SseEvent, "events", &ev.payload).ok()?;
        serde_json::to_string(&env).ok()?
    } else {
        String::from_utf8_lossy(&ev.payload).into_owned()
    };
    Some(Event::default().id(format!("{core_id}:{}", ev.seq)).event(ev.event_type.clone()).data(data))
}

async fn send_ws_event(state: &DaemonState, socket: &mut WebSocket, e2ee_sid: Option<&str>, ev: &RingEvent) -> Result<(), axum::Error> {
    let text = if let Some(sid) = e2ee_sid {
        let Ok(env) = state.e2ee.seal_h2c(sid, FrameKind::SseEvent, "events", &ev.payload) else {
            return Ok(());
        };
        serde_json::to_string(&env).unwrap_or_default()
    } else {
        String::from_utf8_lossy(&ev.payload).into_owned()
    };
    socket.send(Message::Text(text.into())).await
}
