//! `terminal.attach` framed channel handle with `CREDIT` flow control.

use std::sync::Arc;

use tokio::sync::mpsc;

use crate::frame::{
    decode_credit, decode_focus, decode_resize, encode_credit, encode_focus, encode_resize,
    FrameKind,
};
use crate::transport::{ChannelPacket, Connection};
use crate::types::{AttachFrame, HcError};

/// Live `terminal.attach` framed channel with `CREDIT` flow control.
#[derive(Debug)]
pub struct AttachSession {
    conn: Arc<Connection>,
    channel: u32,
    observe: bool,
    resize_notifications: bool,
    automatic_input: bool,
    remaining_credit: u32,
    rx: mpsc::UnboundedReceiver<ChannelPacket>,
    closed: bool,
}

impl AttachSession {
    pub(crate) fn new(
        conn: Arc<Connection>,
        channel: u32,
        observe: bool,
        resize_notifications: bool,
        automatic_input: bool,
        initial_credit: u32,
        rx: mpsc::UnboundedReceiver<ChannelPacket>,
    ) -> Self {
        Self {
            conn,
            channel,
            observe,
            resize_notifications,
            automatic_input,
            remaining_credit: initial_credit,
            rx,
            closed: false,
        }
    }

    #[must_use]
    pub fn channel(&self) -> u32 {
        self.channel
    }

    #[must_use]
    pub fn observe(&self) -> bool {
        self.observe
    }

    #[must_use]
    pub fn resize_notifications(&self) -> bool {
        self.resize_notifications
    }

    #[must_use]
    pub fn automatic_input(&self) -> bool {
        self.automatic_input
    }

    #[must_use]
    pub fn remaining_credit(&self) -> u32 {
        self.remaining_credit
    }

    pub async fn send_credit(&mut self, bytes: u32) -> Result<(), HcError> {
        if bytes == 0 {
            return Ok(());
        }
        self.conn
            .send_frame(self.channel, FrameKind::Credit, encode_credit(bytes).to_vec())
            .await?;
        self.remaining_credit = self.remaining_credit.saturating_add(bytes);
        Ok(())
    }

    /// Sends raw terminal input bytes when `observe == false`.
    pub async fn send_data(&mut self, data: &[u8]) -> Result<(), HcError> {
        if self.observe {
            return Err(HcError::Protocol(
                "cannot send input on an observe-only attach session".to_owned(),
            ));
        }
        self.conn
            .send_frame(self.channel, FrameKind::Data, data.to_vec())
            .await
    }

    /// Sends terminal-generated replies via `AUTOMATIC_INPUT` when supported, else `DATA`.
    pub async fn send_automatic_input(&mut self, data: &[u8]) -> Result<(), HcError> {
        if self.observe {
            return Err(HcError::Protocol(
                "cannot send automatic input on an observe-only attach session".to_owned(),
            ));
        }
        let kind = if self.automatic_input {
            FrameKind::AutomaticInput
        } else {
            FrameKind::Data
        };
        self.conn
            .send_frame(self.channel, kind, data.to_vec())
            .await
    }

    /// Reports viewer focus state upstream.
    pub async fn send_focus(&mut self, focused: bool) -> Result<(), HcError> {
        self.conn
            .send_frame(self.channel, FrameKind::Focus, encode_focus(focused).to_vec())
            .await
    }

    /// Sends `RESIZE` upstream only when `observe == false`.
    /// Returns `Ok(false)` without mutating desktop geometry when `observe == true`.
    pub async fn request_resize(&mut self, cols: u16, rows: u16) -> Result<bool, HcError> {
        if self.observe {
            return Ok(false);
        }
        self.conn
            .send_frame(
                self.channel,
                FrameKind::Resize,
                encode_resize(cols, rows).to_vec(),
            )
            .await?;
        Ok(true)
    }

    pub async fn next_frame(&mut self) -> Result<Option<AttachFrame>, HcError> {
        if self.closed {
            return Ok(None);
        }
        loop {
            let Some(ChannelPacket::Frame(kind, payload)) = self.rx.recv().await else {
                self.closed = true;
                return Err(HcError::Disconnected);
            };
            match kind {
                FrameKind::Data => {
                    let consumed = u32::try_from(payload.len()).unwrap_or(u32::MAX);
                    self.remaining_credit = self.remaining_credit.saturating_sub(consumed);
                    return Ok(Some(AttachFrame::Data(payload)));
                }
                FrameKind::Resize => {
                    let (cols, rows) = decode_resize(&payload)?;
                    return Ok(Some(AttachFrame::Resize { cols, rows }));
                }
                FrameKind::Focus => {
                    return Ok(Some(AttachFrame::Focus(decode_focus(&payload)?)));
                }
                FrameKind::Credit => {
                    return Ok(Some(AttachFrame::Credit(decode_credit(&payload)?)));
                }
                FrameKind::Close => {
                    self.closed = true;
                    self.conn.remove_channel(self.channel);
                    return Ok(Some(AttachFrame::Close));
                }
                FrameKind::Facts | FrameKind::AutomaticInput | FrameKind::SizeControl => {
                    tracing::trace!(channel = self.channel, ?kind, "skipping auxiliary attach frame");
                }
            }
        }
    }

    pub async fn close(mut self) -> Result<(), HcError> {
        if self.closed {
            return Ok(());
        }
        self.closed = true;
        self.conn.remove_channel(self.channel);
        self.conn
            .send_frame(self.channel, FrameKind::Close, Vec::new())
            .await
    }
}

impl Drop for AttachSession {
    fn drop(&mut self) {
        if !self.closed {
            self.closed = true;
            self.conn.try_send_close(self.channel);
        }
    }
}
