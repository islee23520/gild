//! Compact `0x02` binary WebSocket framing for 60fps `pty_data` / `pty_ctrl` streams.

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;

use crate::{
    CryptoError, Direction, Envelope, FrameKind, BINARY_FRAME_VERSION, BINARY_KIND_PTY_CTRL,
    BINARY_KIND_PTY_DATA, SESSION_ID_BYTES, SUITE_V2, TAG_BYTES,
};

const MIN_HEADER_LEN: usize = 1 + 1 + 1 + 8 + SESSION_ID_BYTES + 2;

pub(crate) fn encode_compact_pty(envelope: &Envelope) -> Result<Vec<u8>, CryptoError> {
    if envelope.v != SUITE_V2 {
        return Err(CryptoError::InvalidFrame(format!(
            "unsupported suite: {}",
            envelope.v
        )));
    }
    if envelope.seq == 0 {
        return Err(CryptoError::InvalidSeq);
    }
    if envelope.chunk_index.is_some()
        || envelope.total_chunks.is_some()
        || envelope.is_final.is_some()
    {
        return Err(CryptoError::InvalidFrame(
            "compact PTY frame cannot carry media chunk fields".to_owned(),
        ));
    }
    let kind_byte = match envelope.kind {
        FrameKind::PtyData => BINARY_KIND_PTY_DATA,
        FrameKind::PtyCtrl => BINARY_KIND_PTY_CTRL,
        FrameKind::RpcReq | FrameKind::RpcRes | FrameKind::SseEvent | FrameKind::MediaChunk => {
            return Err(CryptoError::InvalidFrame(
                "compact binary frame supports only pty_data and pty_ctrl".to_owned(),
            ));
        }
    };

    let sid = decode_fixed::<SESSION_ID_BYTES>(&envelope.sid, "sid")?;
    let tag = decode_fixed::<TAG_BYTES>(&envelope.tag, "tag")?;
    let ct = URL_SAFE_NO_PAD
        .decode(envelope.ct.as_bytes())
        .map_err(|_| CryptoError::InvalidFrame("invalid base64url ct".to_owned()))?;
    let stream_bytes = envelope.stream_id.as_bytes();
    let stream_len = u16::try_from(stream_bytes.len())
        .map_err(|_| CryptoError::InvalidFrame("streamId exceeds u16 length".to_owned()))?;
    let ct_len = u32::try_from(ct.len())
        .map_err(|_| CryptoError::InvalidFrame("ciphertext exceeds u32 length".to_owned()))?;

    let mut out =
        Vec::with_capacity(MIN_HEADER_LEN + stream_bytes.len() + 4 + ct.len() + TAG_BYTES);
    out.push(BINARY_FRAME_VERSION);
    out.push(envelope.dir.byte());
    out.push(kind_byte);
    out.extend_from_slice(&envelope.seq.to_be_bytes());
    out.extend_from_slice(&sid);
    out.extend_from_slice(&stream_len.to_be_bytes());
    out.extend_from_slice(stream_bytes);
    out.extend_from_slice(&ct_len.to_be_bytes());
    out.extend_from_slice(&ct);
    out.extend_from_slice(&tag);
    Ok(out)
}

pub(crate) fn decode_compact_pty(bytes: &[u8]) -> Result<Envelope, CryptoError> {
    if bytes.len() < MIN_HEADER_LEN + 4 + TAG_BYTES {
        return Err(CryptoError::InvalidFrame(
            "compact frame truncated".to_owned(),
        ));
    }
    if bytes[0] != BINARY_FRAME_VERSION {
        return Err(CryptoError::InvalidFrame(format!(
            "unsupported compact frame version: {}",
            bytes[0]
        )));
    }
    let dir = Direction::from_byte(bytes[1])
        .ok_or_else(|| CryptoError::InvalidFrame("invalid direction byte".to_owned()))?;
    let kind = match bytes[2] {
        BINARY_KIND_PTY_DATA => FrameKind::PtyData,
        BINARY_KIND_PTY_CTRL => FrameKind::PtyCtrl,
        other => {
            return Err(CryptoError::InvalidFrame(format!(
                "invalid compact PTY kind byte: {other}"
            )));
        }
    };
    let seq_bytes: [u8; 8] = bytes[3..11]
        .try_into()
        .map_err(|_| CryptoError::InvalidFrame("missing seq bytes".to_owned()))?;
    let seq = u64::from_be_bytes(seq_bytes);
    if seq == 0 {
        return Err(CryptoError::InvalidSeq);
    }
    let sid = &bytes[11..43];
    let stream_len_bytes: [u8; 2] = bytes[43..45]
        .try_into()
        .map_err(|_| CryptoError::InvalidFrame("missing streamId length".to_owned()))?;
    let stream_len = usize::from(u16::from_be_bytes(stream_len_bytes));
    let stream_end = MIN_HEADER_LEN
        .checked_add(stream_len)
        .ok_or_else(|| CryptoError::InvalidFrame("streamId offset overflow".to_owned()))?;
    let ct_len_end = stream_end
        .checked_add(4)
        .ok_or_else(|| CryptoError::InvalidFrame("ct length offset overflow".to_owned()))?;
    if bytes.len() < ct_len_end + TAG_BYTES {
        return Err(CryptoError::InvalidFrame(
            "compact frame truncated".to_owned(),
        ));
    }
    let stream_id = std::str::from_utf8(&bytes[MIN_HEADER_LEN..stream_end])
        .map_err(|_| CryptoError::InvalidFrame("streamId is not valid UTF-8".to_owned()))?
        .to_owned();
    let ct_len_bytes: [u8; 4] = bytes[stream_end..ct_len_end]
        .try_into()
        .map_err(|_| CryptoError::InvalidFrame("missing ct length".to_owned()))?;
    let ct_len = usize::try_from(u32::from_be_bytes(ct_len_bytes))
        .map_err(|_| CryptoError::InvalidFrame("ct length exceeds platform usize".to_owned()))?;
    let ct_end = ct_len_end
        .checked_add(ct_len)
        .ok_or_else(|| CryptoError::InvalidFrame("ct offset overflow".to_owned()))?;
    let expected_total = ct_end
        .checked_add(TAG_BYTES)
        .ok_or_else(|| CryptoError::InvalidFrame("tag offset overflow".to_owned()))?;
    if bytes.len() != expected_total {
        return Err(CryptoError::InvalidFrame(
            "compact frame length mismatch".to_owned(),
        ));
    }

    Ok(Envelope {
        v: SUITE_V2.to_owned(),
        sid: URL_SAFE_NO_PAD.encode(sid),
        dir,
        seq,
        kind,
        stream_id,
        ct: URL_SAFE_NO_PAD.encode(&bytes[ct_len_end..ct_end]),
        tag: URL_SAFE_NO_PAD.encode(&bytes[ct_end..expected_total]),
        chunk_index: None,
        total_chunks: None,
        is_final: None,
    })
}

fn decode_fixed<const N: usize>(encoded: &str, label: &str) -> Result<[u8; N], CryptoError> {
    let raw = URL_SAFE_NO_PAD
        .decode(encoded.as_bytes())
        .map_err(|_| CryptoError::InvalidFrame(format!("invalid base64url {label}")))?;
    raw.as_slice()
        .try_into()
        .map_err(|_| CryptoError::InvalidFrame(format!("invalid {label} length")))
}
