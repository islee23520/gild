//! Streaming handle for `events.subscribe`.

use std::collections::VecDeque;
use std::sync::Arc;

use serde_json::Value;
use tokio::sync::mpsc;

use crate::frame::{encode_credit, FrameKind, MAX_FRAME_PAYLOAD_LEN};
use crate::transport::{ChannelPacket, Connection};
use crate::types::{HcError, HcEvent, DEFAULT_ATTACH_CREDIT_BYTES};

const EVENT_CREDIT_REPLENISH_THRESHOLD: u32 = DEFAULT_ATTACH_CREDIT_BYTES / 4;

/// Streaming handle for `events.subscribe`.
#[derive(Debug)]
pub struct EventSubscription {
    conn: Arc<Connection>,
    channel: Option<u32>,
    rx: Option<mpsc::UnboundedReceiver<ChannelPacket>>,
    pending: VecDeque<HcEvent>,
    line_buf: Vec<u8>,
    min_event_seq: u64,
    unacked_bytes: u32,
    closed: bool,
}

impl EventSubscription {
    pub(crate) fn new(
        conn: Arc<Connection>,
        channel: Option<u32>,
        seq: u64,
        terminals: Vec<Value>,
        rx: Option<mpsc::UnboundedReceiver<ChannelPacket>>,
    ) -> Self {
        let mut pending = VecDeque::with_capacity(1);
        pending.push_back(HcEvent::Snapshot { terminals });
        Self {
            conn,
            channel,
            rx,
            pending,
            line_buf: Vec::new(),
            min_event_seq: seq,
            unacked_bytes: 0,
            closed: false,
        }
    }

    /// Returns the last snapshot sequence floor observed on this subscription.
    #[must_use]
    pub fn snapshot_seq(&self) -> u64 {
        self.min_event_seq
    }

    pub async fn next_event(&mut self) -> Result<Option<HcEvent>, HcError> {
        loop {
            if let Some(event) = self.pending.pop_front() {
                return Ok(Some(event));
            }
            if self.closed {
                return Ok(None);
            }
            let Some(rx) = self.rx.as_mut() else {
                self.closed = true;
                return Ok(None);
            };
            let Some(ChannelPacket::Frame(kind, payload)) = rx.recv().await else {
                self.closed = true;
                return Err(HcError::Disconnected);
            };
            match kind {
                FrameKind::Data => {
                    self.ingest_data(&payload).await?;
                }
                FrameKind::Close => {
                    self.closed = true;
                    if let Some(ch) = self.channel {
                        self.conn.remove_channel(ch);
                    }
                    return Ok(None);
                }
                FrameKind::Credit
                | FrameKind::Resize
                | FrameKind::Focus
                | FrameKind::Facts
                | FrameKind::AutomaticInput
                | FrameKind::SizeControl => {}
            }
        }
    }

    async fn ingest_data(&mut self, payload: &[u8]) -> Result<(), HcError> {
        if self.line_buf.len().saturating_add(payload.len()) > MAX_FRAME_PAYLOAD_LEN {
            return Err(HcError::Protocol(
                "events.subscribe line buffer exceeded".to_owned(),
            ));
        }
        self.line_buf.extend_from_slice(payload);
        let received = u32::try_from(payload.len()).unwrap_or(u32::MAX);
        self.unacked_bytes = self.unacked_bytes.saturating_add(received);

        while let Some(pos) = self.line_buf.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = self.line_buf.drain(..=pos).collect();
            let trimmed = line.strip_suffix(b"\n").unwrap_or(&line);
            if trimmed.iter().all(u8::is_ascii_whitespace) {
                continue;
            }
            let msg: Value = serde_json::from_slice(trimmed)
                .map_err(|err| HcError::Protocol(format!("events json line: {err}")))?;
            if let Some(event) = parse_event_notification(msg, &mut self.min_event_seq) {
                self.pending.push_back(event);
            }
        }

        if let Some(ch) = self.channel {
            if self.unacked_bytes >= EVENT_CREDIT_REPLENISH_THRESHOLD {
                let bytes = self.unacked_bytes;
                self.unacked_bytes = 0;
                self.conn
                    .send_frame(ch, FrameKind::Credit, encode_credit(bytes).to_vec())
                    .await?;
            }
        }
        Ok(())
    }
}

impl Drop for EventSubscription {
    fn drop(&mut self) {
        if !self.closed {
            self.closed = true;
            if let Some(ch) = self.channel {
                self.conn.try_send_close(ch);
            }
        }
    }
}

fn parse_event_notification(msg: Value, min_event_seq: &mut u64) -> Option<HcEvent> {
    let method = msg.get("method").and_then(Value::as_str)?;
    let params = msg.get("params").cloned().unwrap_or(Value::Null);
    match method {
        "event" => {
            if let Some(seq) = params.get("seq").and_then(Value::as_u64) {
                if seq <= *min_event_seq {
                    return None;
                }
            }
            Some(HcEvent::Event(params))
        }
        "heartbeat" => Some(HcEvent::Heartbeat),
        "missed" => {
            if let Some(seq) = params.get("seq").and_then(Value::as_u64) {
                *min_event_seq = (*min_event_seq).max(seq);
            }
            Some(HcEvent::Missed)
        }
        other => {
            tracing::trace!(method = other, "ignoring unknown events.subscribe notification");
            None
        }
    }
}
