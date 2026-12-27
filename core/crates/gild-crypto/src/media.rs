//! Chunked AEAD media reassembly enforcing order, completeness, and 8 MiB raw cap.

use std::collections::BTreeMap;

use crate::{CryptoError, Envelope, FrameKind, MAX_MEDIA_CHUNK_BYTES, MAX_MEDIA_TOTAL_BYTES};

/// Reassembles authenticated `media_chunk` payloads for a single `stream_id`.
#[derive(Debug)]
pub struct MediaReassembler {
    stream_id: String,
    expected_total_chunks: Option<u32>,
    seen_final: bool,
    total_bytes: usize,
    chunks: BTreeMap<u32, Vec<u8>>,
}

impl MediaReassembler {
    #[must_use]
    pub fn new(stream_id: impl Into<String>) -> Self {
        Self {
            stream_id: stream_id.into(),
            expected_total_chunks: None,
            seen_final: false,
            total_bytes: 0,
            chunks: BTreeMap::new(),
        }
    }

    /// Inserts an already-authenticated media chunk, rejecting duplicates and bounds violations.
    pub fn push_chunk(
        &mut self,
        envelope: &Envelope,
        plaintext: Vec<u8>,
    ) -> Result<(), CryptoError> {
        if envelope.kind != FrameKind::MediaChunk {
            return Err(CryptoError::InvalidMediaChunk(
                "envelope kind must be media_chunk".to_owned(),
            ));
        }
        if envelope.stream_id != self.stream_id {
            return Err(CryptoError::InvalidMediaChunk(
                "media chunk streamId mismatch".to_owned(),
            ));
        }
        let (chunk_index, total_chunks, is_final) = extract_media_meta(envelope)?;
        validate_media_meta(chunk_index, total_chunks, is_final)?;
        if let Some(expected) = self.expected_total_chunks {
            if expected != total_chunks {
                return Err(CryptoError::InvalidMediaChunk(
                    "inconsistent totalChunks across stream".to_owned(),
                ));
            }
        } else {
            self.expected_total_chunks = Some(total_chunks);
        }
        if self.chunks.contains_key(&chunk_index) {
            return Err(CryptoError::InvalidMediaChunk(format!(
                "duplicate chunkIndex {chunk_index}"
            )));
        }
        if plaintext.len() > MAX_MEDIA_CHUNK_BYTES {
            return Err(CryptoError::MediaLimitExceeded);
        }
        if plaintext.is_empty() && total_chunks > 1 {
            return Err(CryptoError::InvalidMediaChunk(
                "empty chunk in multi-chunk media stream".to_owned(),
            ));
        }
        let next_total = self
            .total_bytes
            .checked_add(plaintext.len())
            .ok_or(CryptoError::MediaLimitExceeded)?;
        if next_total > MAX_MEDIA_TOTAL_BYTES {
            return Err(CryptoError::MediaLimitExceeded);
        }
        self.total_bytes = next_total;
        if is_final {
            self.seen_final = true;
        }
        self.chunks.insert(chunk_index, plaintext);
        Ok(())
    }

    /// Returns the complete reassembled payload if all chunks and `isFinal` were received.
    pub fn finish(self) -> Result<Vec<u8>, CryptoError> {
        let total_chunks = self
            .expected_total_chunks
            .ok_or_else(|| CryptoError::InvalidMediaChunk("no media chunks received".to_owned()))?;
        if !self.seen_final {
            return Err(CryptoError::InvalidMediaChunk(
                "truncated media stream: final chunk missing".to_owned(),
            ));
        }
        let expected_len = usize::try_from(total_chunks)
            .map_err(|_| CryptoError::InvalidMediaChunk("totalChunks exceeds usize".to_owned()))?;
        if self.chunks.len() != expected_len {
            return Err(CryptoError::InvalidMediaChunk(
                "incomplete media stream: missing chunk".to_owned(),
            ));
        }
        let mut output = Vec::with_capacity(self.total_bytes);
        for index in 0..total_chunks {
            let part = self
                .chunks
                .get(&index)
                .ok_or_else(|| CryptoError::InvalidMediaChunk(format!("missing chunk {index}")))?;
            output.extend_from_slice(part);
        }
        Ok(output)
    }
}

pub(crate) fn extract_media_meta(envelope: &Envelope) -> Result<(u32, u32, bool), CryptoError> {
    if envelope.kind != FrameKind::MediaChunk {
        return Err(CryptoError::InvalidMediaChunk(
            "expected media_chunk kind".to_owned(),
        ));
    }
    let chunk_index = envelope
        .chunk_index
        .ok_or_else(|| CryptoError::InvalidMediaChunk("missing chunkIndex".to_owned()))?;
    let total_chunks = envelope
        .total_chunks
        .ok_or_else(|| CryptoError::InvalidMediaChunk("missing totalChunks".to_owned()))?;
    let is_final = envelope
        .is_final
        .ok_or_else(|| CryptoError::InvalidMediaChunk("missing isFinal".to_owned()))?;
    if total_chunks == 0 || chunk_index >= total_chunks {
        return Err(CryptoError::InvalidMediaChunk(
            "chunkIndex out of bounds for totalChunks".to_owned(),
        ));
    }
    Ok((chunk_index, total_chunks, is_final))
}

pub(crate) fn validate_media_meta(
    chunk_index: u32,
    total_chunks: u32,
    is_final: bool,
) -> Result<(), CryptoError> {
    if total_chunks == 0 || chunk_index >= total_chunks {
        return Err(CryptoError::InvalidMediaChunk(
            "chunkIndex out of bounds for totalChunks".to_owned(),
        ));
    }
    let expected_final = chunk_index == total_chunks - 1;
    if is_final != expected_final {
        return Err(CryptoError::InvalidMediaChunk(
            "isFinal does not match chunkIndex/totalChunks".to_owned(),
        ));
    }
    Ok(())
}
