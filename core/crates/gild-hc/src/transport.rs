//! Framed stdio connection lifecycle and channel/RPC multiplexing.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use tokio::process::Child;
use tokio::sync::{mpsc, oneshot};

use crate::frame::{FrameKind, RawFrame, RPC_CHANNEL};
use crate::handshake::{parse_rpc_result, spawn_hc_connect};
use crate::transport_io::{drain_stderr, run_reader, run_writer};
use crate::types::{HcClientConfig, HcError, HelloResult};

const WRITER_QUEUE_CAPACITY: usize = 256;

#[derive(Debug)]
pub(crate) struct OutgoingFrame {
    pub(crate) channel: u32,
    pub(crate) kind: FrameKind,
    pub(crate) payload: Vec<u8>,
}

#[derive(Debug)]
pub(crate) enum ChannelPacket {
    Frame(FrameKind, Vec<u8>),
}

#[derive(Debug)]
pub(crate) struct RpcReply {
    pub(crate) value: Value,
    pub(crate) stream_rx: Option<mpsc::UnboundedReceiver<ChannelPacket>>,
}

#[derive(Debug)]
struct PendingRpc {
    register_stream: bool,
    tx: oneshot::Sender<Result<RpcReply, HcError>>,
}

#[derive(Debug)]
struct PendingState {
    closed: bool,
    rpcs: HashMap<u64, PendingRpc>,
    channels: HashMap<u32, mpsc::UnboundedSender<ChannelPacket>>,
}

#[derive(Debug)]
pub(crate) struct Connection {
    pub(crate) handshake: HelloResult,
    writer_tx: mpsc::Sender<OutgoingFrame>,
    next_id: AtomicU64,
    state: Mutex<PendingState>,
    _child_guard: Mutex<Option<Child>>,
}

impl Connection {
    pub(crate) async fn spawn(config: &HcClientConfig) -> Result<Arc<Self>, HcError> {
        let (mut child, stdin, stdout, handshake) = spawn_hc_connect(config).await?;
        if let Some(stderr) = child.stderr.take() {
            tokio::spawn(drain_stderr(stderr));
        }

        let (writer_tx, writer_rx) = mpsc::channel(WRITER_QUEUE_CAPACITY);
        let conn = Arc::new(Self {
            handshake,
            writer_tx,
            next_id: AtomicU64::new(2),
            state: Mutex::new(PendingState {
                closed: false,
                rpcs: HashMap::new(),
                channels: HashMap::new(),
            }),
            _child_guard: Mutex::new(Some(child)),
        });

        tokio::spawn(run_writer(Arc::clone(&conn), stdin, writer_rx));
        tokio::spawn(run_reader(Arc::clone(&conn), stdout));
        Ok(conn)
    }

    pub(crate) async fn rpc_call(&self, method: &str, params: Value) -> Result<Value, HcError> {
        Ok(self.send_rpc(method, params, false).await?.value)
    }

    pub(crate) async fn rpc_open_stream(
        &self,
        method: &str,
        params: Value,
    ) -> Result<(Value, Option<mpsc::UnboundedReceiver<ChannelPacket>>), HcError> {
        let reply = self.send_rpc(method, params, true).await?;
        Ok((reply.value, reply.stream_rx))
    }

    pub(crate) async fn send_frame(
        &self,
        channel: u32,
        kind: FrameKind,
        payload: Vec<u8>,
    ) -> Result<(), HcError> {
        self.writer_tx
            .send(OutgoingFrame {
                channel,
                kind,
                payload,
            })
            .await
            .map_err(|_| HcError::Disconnected)
    }

    pub(crate) fn try_send_close(&self, channel: u32) {
        self.remove_channel(channel);
        if let Err(err) = self.writer_tx.try_send(OutgoingFrame {
            channel,
            kind: FrameKind::Close,
            payload: Vec::new(),
        }) {
            tracing::debug!(channel, %err, "best-effort CLOSE frame not queued");
        }
    }

    pub(crate) fn remove_channel(&self, channel: u32) {
        self.lock_state().channels.remove(&channel);
    }

    async fn send_rpc(
        &self,
        method: &str,
        params: Value,
        register_stream: bool,
    ) -> Result<RpcReply, HcError> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let body = serde_json::to_vec(&json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        }))
        .map_err(|err| HcError::Protocol(format!("serialize {method}: {err}")))?;

        let (tx, rx) = oneshot::channel();
        {
            let mut guard = self.lock_state();
            if guard.closed {
                return Err(HcError::Disconnected);
            }
            guard.rpcs.insert(id, PendingRpc { register_stream, tx });
        }

        if let Err(err) = self.send_frame(RPC_CHANNEL, FrameKind::Data, body).await {
            self.lock_state().rpcs.remove(&id);
            return Err(err);
        }

        rx.await.map_err(|_| HcError::Disconnected)?
    }

    pub(crate) fn handle_rpc_frame(&self, payload: &[u8]) -> Result<(), HcError> {
        let text = std::str::from_utf8(payload)
            .map_err(|err| HcError::Protocol(format!("rpc frame utf8: {err}")))?;
        for line in text.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let msg: Value = serde_json::from_str(trimmed)
                .map_err(|err| HcError::Protocol(format!("rpc json: {err}")))?;
            self.dispatch_rpc_message(msg);
        }
        Ok(())
    }

    fn dispatch_rpc_message(&self, msg: Value) {
        let Some(id) = msg.get("id").and_then(Value::as_u64) else {
            return;
        };
        let reply = parse_rpc_result(&msg);

        let pending = {
            let mut guard = self.lock_state();
            let Some(entry) = guard.rpcs.remove(&id) else {
                return;
            };
            let result = reply.map(|value| {
                let stream_rx = if entry.register_stream && !guard.closed {
                    value
                        .get("channel")
                        .and_then(Value::as_u64)
                        .and_then(|raw| u32::try_from(raw).ok())
                        .filter(|ch| *ch > RPC_CHANNEL)
                        .map(|ch| {
                            let (tx, rx) = mpsc::unbounded_channel();
                            guard.channels.insert(ch, tx);
                            rx
                        })
                } else {
                    None
                };
                RpcReply { value, stream_rx }
            });
            (entry.tx, result)
        };
        if pending.0.send(pending.1).is_err() {
            tracing::debug!(id, "rpc waiter dropped before reply arrived");
        }
    }

    pub(crate) fn handle_stream_frame(&self, frame: RawFrame) {
        let close_channel = frame.kind == FrameKind::Close;
        let sender = {
            let mut guard = self.lock_state();
            if close_channel {
                guard.channels.remove(&frame.channel)
            } else {
                guard.channels.get(&frame.channel).cloned()
            }
        };
        if let Some(tx) = sender {
            if tx
                .send(ChannelPacket::Frame(frame.kind, frame.payload))
                .is_err()
            {
                self.remove_channel(frame.channel);
            }
        }
    }

    pub(crate) fn shutdown(&self) {
        let rpcs = {
            let mut guard = self.lock_state();
            guard.closed = true;
            guard.channels.clear();
            std::mem::take(&mut guard.rpcs)
        };
        for (_, entry) in rpcs {
            if entry.tx.send(Err(HcError::Disconnected)).is_err() {
                tracing::debug!("rpc waiter already gone during shutdown");
            }
        }
    }

    fn lock_state(&self) -> std::sync::MutexGuard<'_, PendingState> {
        match self.state.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        }
    }
}
