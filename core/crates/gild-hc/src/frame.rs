//! Binary wire codec for framed `hc connect` connections.
//!
//! Frame layout (all integers little-endian):
//! `[channel: u32 LE][kind: u8][len: u32 LE][payload: len bytes]`

use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

use crate::types::HcError;

/// Reserved channel carrying JSON-RPC 2.0 requests and replies.
pub const RPC_CHANNEL: u32 = 0;

/// Fixed frame header size in bytes (`channel` + `kind` + `len`).
pub const FRAME_HEADER_LEN: usize = 9;

/// Hard maximum payload length accepted or emitted per frame (16 MiB).
pub const MAX_FRAME_PAYLOAD_LEN: usize = 16 * 1024 * 1024;

/// Discriminant for framed `hc connect` packets.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum FrameKind {
    Data = 0,
    Credit = 1,
    Close = 2,
    Resize = 3,
    Focus = 4,
    Facts = 5,
    AutomaticInput = 6,
    SizeControl = 7,
}

impl FrameKind {
    pub fn from_wire(byte: u8) -> Result<Self, HcError> {
        match byte {
            0 => Ok(Self::Data),
            1 => Ok(Self::Credit),
            2 => Ok(Self::Close),
            3 => Ok(Self::Resize),
            4 => Ok(Self::Focus),
            5 => Ok(Self::Facts),
            6 => Ok(Self::AutomaticInput),
            7 => Ok(Self::SizeControl),
            other => Err(HcError::Protocol(format!("unknown frame kind: {other}"))),
        }
    }

    pub const fn as_wire(self) -> u8 {
        self as u8
    }
}

/// Decoded framed packet.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawFrame {
    pub channel: u32,
    pub kind: FrameKind,
    pub payload: Vec<u8>,
}

/// Encodes a single frame into a contiguous buffer.
pub fn encode_frame(channel: u32, kind: FrameKind, payload: &[u8]) -> Result<Vec<u8>, HcError> {
    if payload.len() > MAX_FRAME_PAYLOAD_LEN {
        return Err(HcError::Protocol(format!(
            "outgoing frame payload too large: {} bytes",
            payload.len()
        )));
    }
    let len = u32::try_from(payload.len())
        .map_err(|_| HcError::Protocol("frame payload length overflows u32".to_owned()))?;
    let mut out = Vec::with_capacity(FRAME_HEADER_LEN.saturating_add(payload.len()));
    out.extend_from_slice(&channel.to_le_bytes());
    out.push(kind.as_wire());
    out.extend_from_slice(&len.to_le_bytes());
    out.extend_from_slice(payload);
    Ok(out)
}

/// Writes and flushes one framed packet to an async writer.
pub async fn write_frame<W: AsyncWrite + Unpin>(
    writer: &mut W,
    channel: u32,
    kind: FrameKind,
    payload: &[u8],
) -> Result<(), HcError> {
    let encoded = encode_frame(channel, kind, payload)?;
    writer.write_all(&encoded).await.map_err(|err| {
        if err.kind() == std::io::ErrorKind::BrokenPipe
            || err.kind() == std::io::ErrorKind::ConnectionReset
        {
            HcError::Disconnected
        } else {
            HcError::Io(err)
        }
    })?;
    writer.flush().await.map_err(|err| {
        if err.kind() == std::io::ErrorKind::BrokenPipe
            || err.kind() == std::io::ErrorKind::ConnectionReset
        {
            HcError::Disconnected
        } else {
            HcError::Io(err)
        }
    })
}

/// Reads one framed packet; returns `Ok(None)` on clean EOF at a frame boundary.
pub async fn read_frame<R: AsyncRead + Unpin>(reader: &mut R) -> Result<Option<RawFrame>, HcError> {
    let mut header = [0u8; FRAME_HEADER_LEN];
    let first = reader.read(&mut header[..1]).await?;
    if first == 0 {
        return Ok(None);
    }
    if let Err(err) = reader.read_exact(&mut header[1..]).await {
        return if err.kind() == std::io::ErrorKind::UnexpectedEof {
            Err(HcError::Disconnected)
        } else {
            Err(HcError::Io(err))
        };
    }

    let channel = u32::from_le_bytes([header[0], header[1], header[2], header[3]]);
    let kind = FrameKind::from_wire(header[4])?;
    let len_u32 = u32::from_le_bytes([header[5], header[6], header[7], header[8]]);
    let len = usize::try_from(len_u32)
        .map_err(|_| HcError::Protocol("frame length does not fit usize".to_owned()))?;
    if len > MAX_FRAME_PAYLOAD_LEN {
        return Err(HcError::Protocol(format!(
            "incoming frame payload exceeds limit: {len} bytes"
        )));
    }

    let mut payload = vec![0u8; len];
    if len > 0 {
        if let Err(err) = reader.read_exact(&mut payload).await {
            return if err.kind() == std::io::ErrorKind::UnexpectedEof {
                Err(HcError::Disconnected)
            } else {
                Err(HcError::Io(err))
            };
        }
    }
    Ok(Some(RawFrame {
        channel,
        kind,
        payload,
    }))
}

/// Encodes a `CREDIT` payload (`u32 LE` byte count).
#[must_use]
pub const fn encode_credit(bytes: u32) -> [u8; 4] {
    bytes.to_le_bytes()
}

/// Decodes a `CREDIT` payload.
pub fn decode_credit(payload: &[u8]) -> Result<u32, HcError> {
    let bytes: [u8; 4] = payload
        .try_into()
        .map_err(|_| HcError::Protocol(format!("invalid CREDIT length: {}", payload.len())))?;
    Ok(u32::from_le_bytes(bytes))
}

/// Encodes a `RESIZE` payload (`cols u16 LE`, `rows u16 LE`).
#[must_use]
pub fn encode_resize(cols: u16, rows: u16) -> [u8; 4] {
    let c = cols.to_le_bytes();
    let r = rows.to_le_bytes();
    [c[0], c[1], r[0], r[1]]
}

/// Decodes a `RESIZE` payload.
pub fn decode_resize(payload: &[u8]) -> Result<(u16, u16), HcError> {
    let bytes: [u8; 4] = payload
        .try_into()
        .map_err(|_| HcError::Protocol(format!("invalid RESIZE length: {}", payload.len())))?;
    Ok((
        u16::from_le_bytes([bytes[0], bytes[1]]),
        u16::from_le_bytes([bytes[2], bytes[3]]),
    ))
}

/// Encodes a `FOCUS` payload (`1` = focused, `0` = unfocused).
#[must_use]
pub const fn encode_focus(focused: bool) -> [u8; 1] {
    [if focused { 1 } else { 0 }]
}

/// Decodes a `FOCUS` payload.
pub fn decode_focus(payload: &[u8]) -> Result<bool, HcError> {
    match payload {
        [0] => Ok(false),
        [1] => Ok(true),
        other => Err(HcError::Protocol(format!("invalid FOCUS payload: {other:?}"))),
    }
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;

    use super::{
        decode_credit, decode_focus, decode_resize, encode_credit, encode_focus, encode_frame,
        encode_resize, read_frame, FrameKind,
    };
    use crate::types::HcError;

    #[tokio::test]
    async fn read_frame_roundtrips_and_rejects_unknown_kind_and_truncation() {
        let raw = encode_frame(7, FrameKind::Resize, &encode_resize(132, 43)).expect("encode");
        let parsed = read_frame(&mut Cursor::new(&raw))
            .await
            .expect("read ok")
            .expect("frame present");
        assert_eq!(parsed.channel, 7);
        assert_eq!(parsed.kind, FrameKind::Resize);
        assert_eq!(decode_resize(&parsed.payload).expect("resize"), (132, 43));

        let mut bad = raw.clone();
        bad[4] = 99;
        let err = read_frame(&mut Cursor::new(&bad))
            .await
            .expect_err("unknown kind");
        assert!(matches!(err, HcError::Protocol(msg) if msg.contains("unknown frame kind")));

        let err = read_frame(&mut Cursor::new(&raw[..4]))
            .await
            .expect_err("truncated header");
        assert!(matches!(err, HcError::Disconnected));

        let err = read_frame(&mut Cursor::new(&raw[..raw.len() - 1]))
            .await
            .expect_err("truncated payload");
        assert!(matches!(err, HcError::Disconnected));

        assert!(read_frame(&mut Cursor::new(Vec::<u8>::new()))
            .await
            .expect("clean eof")
            .is_none());
        assert_eq!(decode_credit(&encode_credit(65_536)).expect("credit"), 65_536);
        assert!(decode_focus(&encode_focus(true)).expect("focus true"));
        assert!(!decode_focus(&encode_focus(false)).expect("focus false"));
        assert!(decode_credit(&[1, 2]).is_err());
        assert!(decode_resize(&[1, 2, 3]).is_err());
        assert!(decode_focus(&[2]).is_err());
    }
}
