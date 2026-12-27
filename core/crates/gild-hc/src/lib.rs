//! Official `hc connect` stdio OpenRPC 1.3.2 client contract.

mod events;
mod frame;
mod handshake;
mod ops;
mod rpc_types;
mod session;
mod transport;
mod transport_io;
mod types;

use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

pub use events::EventSubscription;
pub use frame::{
    decode_credit, decode_focus, decode_resize, encode_credit, encode_focus, encode_frame,
    encode_resize, FrameKind, RawFrame, FRAME_HEADER_LEN, MAX_FRAME_PAYLOAD_LEN, RPC_CHANNEL,
};
use handshake::reconnect_with_backoff;
pub use rpc_types::{
    FileReadRequest, FileWriteRequest, ReadResult, SubscribeFilter, TerminalRunRequest,
};
pub use session::AttachSession;
use transport::Connection;
pub use types::{
    parse_server_status_json, AttachFrame, AttachOptions, CoreInfo, HcClientConfig, HcError,
    HcEvent, HelloHandshake, HelloResult, ReconnectPolicy, ServerStatus,
    DEFAULT_ATTACH_CREDIT_BYTES, DEFAULT_RECONNECT_INITIAL_MS, DEFAULT_RECONNECT_MAX_ATTEMPTS,
    DEFAULT_RECONNECT_MAX_MS,
};

/// Client connected to `hc connect` over framed stdio OpenRPC.
#[derive(Debug)]
pub struct HcClient {
    config: HcClientConfig,
    policy: ReconnectPolicy,
    handshake: HelloResult,
    conn: Mutex<Arc<Connection>>,
    reconnect_lock: tokio::sync::Mutex<()>,
}

impl HcClient {
    /// Spawns `hc connect` and immediately negotiates `HelloHandshake { framed: true }`.
    pub async fn connect(config: HcClientConfig) -> Result<Self, HcError> {
        Self::connect_with_reconnect(config, ReconnectPolicy::default()).await
    }

    /// Spawns `hc connect` with an explicit bounded exponential backoff policy.
    pub async fn connect_with_reconnect(
        config: HcClientConfig,
        policy: ReconnectPolicy,
    ) -> Result<Self, HcError> {
        let conn = Connection::spawn(&config).await?;
        let handshake = conn.handshake.clone();
        Ok(Self {
            config,
            policy,
            handshake,
            conn: Mutex::new(conn),
            reconnect_lock: tokio::sync::Mutex::new(()),
        })
    }

    /// Returns the negotiated `hello` response from initial connection.
    #[must_use]
    pub fn handshake(&self) -> &HelloResult {
        &self.handshake
    }

    /// Explicitly re-establishes `hc connect` using bounded exponential backoff.
    pub async fn reconnect(&self) -> Result<HelloResult, HcError> {
        let failed = self.current_conn();
        let fresh = self.reconnect_if_stale(&failed).await?;
        Ok(fresh.handshake.clone())
    }

    /// Queries `server.status` for canonical `core_id` and daemon counters.
    pub async fn server_status(&self) -> Result<ServerStatus, HcError> {
        let value = self.rpc_idempotent("server.status", json!({})).await?;
        types::parse_server_status_value(value)
    }

    /// Parses raw JSON output from `hc server status --json`.
    pub fn parse_server_status_json(raw: &str) -> Result<ServerStatus, HcError> {
        types::parse_server_status_json(raw)
    }

    /// Attaches to a terminal with `CREDIT` flow control and `observe` policy.
    pub async fn terminal_attach(&self, opts: AttachOptions) -> Result<AttachSession, HcError> {
        let params = json!({
            "terminal": opts.address,
            "cols": opts.cols,
            "rows": opts.rows,
            "observe": opts.observe,
            "resize_notifications": true,
        });
        let (conn, value, rx) = self.open_stream_with_retry("terminal.attach", params).await?;
        let channel = value
            .get("channel")
            .and_then(Value::as_u64)
            .and_then(|raw| u32::try_from(raw).ok())
            .filter(|ch| *ch > RPC_CHANNEL)
            .ok_or_else(|| {
                HcError::Protocol("terminal.attach missing stream channel".to_owned())
            })?;
        let rx = rx.ok_or_else(|| {
            HcError::Protocol("terminal.attach stream channel was not registered".to_owned())
        })?;
        let resize_notifications = value
            .get("resize_notifications")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let automatic_input = value
            .get("automatic_input")
            .and_then(Value::as_bool)
            .unwrap_or(false);

        if opts.initial_credit > 0 {
            conn.send_frame(
                channel,
                FrameKind::Credit,
                encode_credit(opts.initial_credit).to_vec(),
            )
            .await?;
        }
        Ok(AttachSession::new(
            conn,
            channel,
            opts.observe,
            resize_notifications,
            automatic_input,
            opts.initial_credit,
            rx,
        ))
    }

    /// Subscribes to live terminal facts, heartbeats, and `missed` resync notifications.
    pub async fn events_subscribe(&self) -> Result<EventSubscription, HcError> {
        self.events_subscribe_filtered(SubscribeFilter::default())
            .await
    }

    /// Subscribes to filtered live terminal facts, heartbeats, and `missed` notifications.
    pub async fn events_subscribe_filtered(
        &self,
        filter: SubscribeFilter,
    ) -> Result<EventSubscription, HcError> {
        let params = serde_json::to_value(filter)
            .map_err(|err| HcError::Protocol(format!("serialize subscribe filter: {err}")))?;
        let (conn, value, rx) = self
            .open_stream_with_retry("events.subscribe", params)
            .await?;
        let seq = value.get("seq").and_then(Value::as_u64).unwrap_or(0);
        let terminals = value
            .get("terminals")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let channel = value
            .get("channel")
            .and_then(Value::as_u64)
            .and_then(|raw| u32::try_from(raw).ok())
            .filter(|ch| *ch > RPC_CHANNEL);

        if let Some(ch) = channel {
            conn.send_frame(
                ch,
                FrameKind::Credit,
                encode_credit(DEFAULT_ATTACH_CREDIT_BYTES).to_vec(),
            )
            .await?;
        }
        Ok(EventSubscription::new(conn, channel, seq, terminals, rx))
    }

    pub(crate) async fn rpc_idempotent(
        &self,
        method: &str,
        params: Value,
    ) -> Result<Value, HcError> {
        let conn = self.current_conn();
        match conn.rpc_call(method, params.clone()).await {
            Ok(value) => Ok(value),
            Err(err) if err.is_disconnect() => {
                let fresh = self.reconnect_if_stale(&conn).await?;
                fresh.rpc_call(method, params).await
            }
            Err(err) => Err(err),
        }
    }

    async fn open_stream_with_retry(
        &self,
        method: &str,
        params: Value,
    ) -> Result<
        (
            Arc<Connection>,
            Value,
            Option<tokio::sync::mpsc::UnboundedReceiver<transport::ChannelPacket>>,
        ),
        HcError,
    > {
        let conn = self.current_conn();
        match conn.rpc_open_stream(method, params.clone()).await {
            Ok((value, rx)) => Ok((conn, value, rx)),
            Err(err) if err.is_disconnect() => {
                let fresh = self.reconnect_if_stale(&conn).await?;
                let (value, rx) = fresh.rpc_open_stream(method, params).await?;
                Ok((fresh, value, rx))
            }
            Err(err) => Err(err),
        }
    }

    pub(crate) fn current_conn(&self) -> Arc<Connection> {
        let guard = match self.conn.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        Arc::clone(&guard)
    }

    async fn reconnect_if_stale(&self, failed: &Arc<Connection>) -> Result<Arc<Connection>, HcError> {
        let _guard = self.reconnect_lock.lock().await;
        let current = self.current_conn();
        if !Arc::ptr_eq(&current, failed) {
            return Ok(current);
        }
        let fresh = reconnect_with_backoff(&self.config, self.policy).await?;
        if fresh.handshake.core.id != self.handshake.core.id {
            tracing::warn!(
                old_core_id = %self.handshake.core.id,
                new_core_id = %fresh.handshake.core.id,
                "hc core.id changed across reconnect"
            );
        }
        let mut slot = match self.conn.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        *slot = Arc::clone(&fresh);
        Ok(fresh)
    }
}
