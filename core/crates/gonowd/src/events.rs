//! Bounded per-host SSE/WS ring buffer (`64` events / `1 MiB`) and broadcast fanout hub.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::broadcast;

/// Bounded per-host SSE/WS ring buffer limits (`wire-v2.md` §4.1).
pub const RING_MAX_EVENTS: usize = 64;
pub const RING_MAX_BYTES: usize = 1_048_576;
const BROADCAST_CAPACITY: usize = 128;

/// Single event stored in the bounded per-host SSE/WS ring buffer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RingEvent {
    pub seq: u64,
    pub event_type: String,
    pub payload: Vec<u8>,
}

/// Outcome of resuming an SSE/WS stream from `Last-Event-ID`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ResumeBatch {
    Events(Vec<RingEvent>),
    Resync { reason: String, latest_seq: u64 },
}

/// Bounded per-host SSE/WS ring buffer (`64` events / `1 MiB` cumulative bytes).
#[derive(Debug)]
pub struct EventRingBuffer {
    host_core_id: String,
    next_seq: u64,
    total_bytes: usize,
    events: VecDeque<RingEvent>,
}

impl EventRingBuffer {
    #[must_use]
    pub fn new(host_core_id: String) -> Self {
        Self {
            host_core_id,
            next_seq: 1,
            total_bytes: 0,
            events: VecDeque::new(),
        }
    }

    pub fn push(&mut self, event_type: &str, payload: Vec<u8>) -> u64 {
        let seq = self.next_seq;
        self.next_seq = self.next_seq.saturating_add(1);

        let payload_len = payload.len();
        if payload_len > RING_MAX_BYTES {
            self.events.clear();
            self.total_bytes = 0;
            return seq;
        }

        self.total_bytes = self.total_bytes.saturating_add(payload_len);
        self.events.push_back(RingEvent {
            seq,
            event_type: event_type.to_owned(),
            payload,
        });

        while self.events.len() > RING_MAX_EVENTS || self.total_bytes > RING_MAX_BYTES {
            let Some(evicted) = self.events.pop_front() else {
                self.total_bytes = 0;
                break;
            };
            self.total_bytes = self.total_bytes.saturating_sub(evicted.payload.len());
        }
        seq
    }

    #[must_use]
    pub fn resume_from(&self, last_event_id: Option<&str>) -> ResumeBatch {
        let Some(raw) = last_event_id.map(str::trim).filter(|s| !s.is_empty()) else {
            return ResumeBatch::Events(Vec::new());
        };
        let latest_seq = self.latest_seq();
        let Some((core_id, seq_str)) = raw.rsplit_once(':') else {
            return ResumeBatch::Resync {
                reason: "invalid_cursor".to_owned(),
                latest_seq,
            };
        };
        if core_id != self.host_core_id {
            return ResumeBatch::Resync {
                reason: "epoch_mismatch".to_owned(),
                latest_seq,
            };
        }
        let Ok(cursor) = seq_str.parse::<u64>() else {
            return ResumeBatch::Resync {
                reason: "invalid_cursor".to_owned(),
                latest_seq,
            };
        };
        if cursor > latest_seq {
            return ResumeBatch::Resync {
                reason: "cursor_ahead".to_owned(),
                latest_seq,
            };
        }
        if cursor == latest_seq {
            return ResumeBatch::Events(Vec::new());
        }
        let Some(oldest) = self.events.front().map(|e| e.seq) else {
            return ResumeBatch::Resync {
                reason: "buffer_overflow".to_owned(),
                latest_seq,
            };
        };
        if cursor.saturating_add(1) < oldest {
            return ResumeBatch::Resync {
                reason: "buffer_overflow".to_owned(),
                latest_seq,
            };
        }
        let replay = self
            .events
            .iter()
            .filter(|ev| ev.seq > cursor)
            .cloned()
            .collect();
        ResumeBatch::Events(replay)
    }

    #[must_use]
    pub fn host_core_id(&self) -> &str {
        &self.host_core_id
    }

    #[must_use]
    pub fn latest_seq(&self) -> u64 {
        self.next_seq.saturating_sub(1)
    }

    #[must_use]
    pub fn len(&self) -> usize {
        self.events.len()
    }

    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.events.is_empty()
    }

    #[must_use]
    pub fn total_bytes(&self) -> usize {
        self.total_bytes
    }
}

/// Thread-safe event hub pairing a bounded ring buffer with low-latency broadcast fanout.
#[derive(Clone)]
pub struct EventHub {
    host_core_id: String,
    ring: Arc<Mutex<EventRingBuffer>>,
    tx: broadcast::Sender<RingEvent>,
}

impl std::fmt::Debug for EventHub {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("EventHub")
            .field("host_core_id", &self.host_core_id)
            .field("latest_seq", &self.latest_seq())
            .finish()
    }
}

impl EventHub {
    #[must_use]
    pub fn new(host_core_id: String) -> Self {
        let (tx, _) = broadcast::channel(BROADCAST_CAPACITY);
        let ring = Arc::new(Mutex::new(EventRingBuffer::new(host_core_id.clone())));
        Self {
            host_core_id,
            ring,
            tx,
        }
    }

    #[must_use]
    pub fn host_core_id(&self) -> &str {
        &self.host_core_id
    }

    #[must_use]
    pub fn latest_seq(&self) -> u64 {
        let guard = match self.ring.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        guard.latest_seq()
    }

    /// Publishes an event into the ring buffer and immediately fans out to live subscribers.
    pub fn publish_json(&self, event_type: &str, payload: &Value) -> u64 {
        let bytes = serde_json::to_vec(payload).unwrap_or_else(|_| b"{}".to_vec());
        self.publish_bytes(event_type, bytes)
    }

    /// Publishes raw UTF-8 JSON bytes into the ring buffer and fans out to live subscribers.
    pub fn publish_bytes(&self, event_type: &str, payload: Vec<u8>) -> u64 {
        let seq = {
            let mut guard = match self.ring.lock() {
                Ok(g) => g,
                Err(poisoned) => poisoned.into_inner(),
            };
            guard.push(event_type, payload.clone())
        };
        if payload.len() <= RING_MAX_BYTES {
            let ev = RingEvent {
                seq,
                event_type: event_type.to_owned(),
                payload,
            };
            if self.tx.send(ev).is_err() {
                tracing::trace!(seq, event_type, "event published with no active listeners");
            }
        }
        seq
    }

    /// Subscribes BEFORE snapshotting `resume_from` so no concurrent event is lost.
    #[must_use]
    pub fn subscribe(&self, last_event_id: Option<&str>) -> (ResumeBatch, broadcast::Receiver<RingEvent>) {
        let rx = self.tx.subscribe();
        let batch = {
            let guard = match self.ring.lock() {
                Ok(g) => g,
                Err(poisoned) => poisoned.into_inner(),
            };
            guard.resume_from(last_event_id)
        };
        (batch, rx)
    }

    #[must_use]
    pub fn format_event_id(&self, seq: u64) -> String {
        format!("{}:{seq}", self.host_core_id)
    }

    #[must_use]
    pub fn resync_payload(reason: &str, latest_seq: u64) -> Value {
        json!({
            "type": "resync",
            "reason": reason,
            "latestSeq": latest_seq,
            "ts": now_epoch_ms(),
        })
    }
}

#[must_use]
pub fn now_epoch_ms() -> u64 {
    let dur = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    u64::try_from(dur.as_millis()).unwrap_or(u64::MAX)
}
