//! Wire-v2 AEAD helpers, canonical AAD encoding, directional nonces, and replay window.

use aes_gcm::aead::KeyInit;
use aes_gcm::{AeadInPlace, Aes256Gcm, Nonce, Tag};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::handshake::push_lp;
use crate::{
    ct_eq, CryptoError, Direction, FrameKind, KEY_BYTES, NONCE_BYTES, REPLAY_WINDOW_SIZE,
    SESSION_ID_BYTES, SUITE_V2, TAG_BYTES,
};

/// JSON wire envelope for `gonow-e2ee-v2`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Envelope {
    pub v: String,
    pub sid: String,
    pub dir: Direction,
    pub seq: u64,
    pub kind: FrameKind,
    pub stream_id: String,
    pub ct: String,
    pub tag: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chunk_index: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_chunks: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_final: Option<bool>,
}

impl Envelope {
    pub(crate) fn from_sealed(
        ctx: &AadContext<'_>,
        ct: String,
        tag: String,
        media_meta: Option<(u32, u32, bool)>,
    ) -> Self {
        let (chunk_index, total_chunks, is_final) = match media_meta {
            Some((idx, total, final_flag)) => (Some(idx), Some(total), Some(final_flag)),
            None => (None, None, None),
        };
        Self {
            v: SUITE_V2.to_owned(),
            sid: URL_SAFE_NO_PAD.encode(ctx.session_id),
            dir: ctx.dir,
            seq: ctx.seq,
            kind: ctx.kind,
            stream_id: ctx.stream_id.to_owned(),
            ct,
            tag,
            chunk_index,
            total_chunks,
            is_final,
        }
    }

    pub(crate) fn verify_suite_and_sid(
        &self,
        expected_sid: &[u8; SESSION_ID_BYTES],
    ) -> Result<(), CryptoError> {
        if self.v != SUITE_V2 {
            return Err(CryptoError::InvalidFrame(format!(
                "unsupported suite: {}",
                self.v
            )));
        }
        let sid_raw = URL_SAFE_NO_PAD
            .decode(self.sid.as_bytes())
            .map_err(|_| CryptoError::InvalidFrame("invalid base64url sid".to_owned()))?;
        let sid_arr: [u8; SESSION_ID_BYTES] = sid_raw
            .as_slice()
            .try_into()
            .map_err(|_| CryptoError::InvalidFrame("invalid sid length".to_owned()))?;
        if !ct_eq(&sid_arr, expected_sid) {
            return Err(CryptoError::AuthFailed);
        }
        Ok(())
    }
}

#[derive(Debug, Default)]
pub(crate) struct ReplayWindow {
    max_seq: u64,
    window_bits: u64,
}

impl ReplayWindow {
    pub(crate) fn check(&self, seq: u64) -> Result<(), CryptoError> {
        if seq == 0 {
            return Err(CryptoError::InvalidSeq);
        }
        if seq <= self.max_seq {
            let diff = self.max_seq - seq;
            if diff >= REPLAY_WINDOW_SIZE {
                return Err(CryptoError::SeqOutOfWindow);
            }
            if ((self.window_bits >> diff) & 1) == 1 {
                return Err(CryptoError::SeqReplayed);
            }
        }
        Ok(())
    }

    pub(crate) fn record(&mut self, seq: u64) {
        if seq > self.max_seq {
            let delta = seq - self.max_seq;
            self.window_bits = if delta >= REPLAY_WINDOW_SIZE {
                1
            } else {
                (self.window_bits << delta) | 1
            };
            self.max_seq = seq;
        } else {
            let diff = self.max_seq - seq;
            if diff < REPLAY_WINDOW_SIZE {
                self.window_bits |= 1u64 << diff;
            }
        }
    }
}

pub(crate) struct AadContext<'a> {
    pub(crate) session_id: &'a [u8; SESSION_ID_BYTES],
    pub(crate) host_core_id: &'a str,
    pub(crate) device_id: &'a str,
    pub(crate) dir: Direction,
    pub(crate) seq: u64,
    pub(crate) kind: FrameKind,
    pub(crate) stream_id: &'a str,
}

pub(crate) fn build_base_aad(ctx: &AadContext<'_>) -> Result<Vec<u8>, CryptoError> {
    let mut aad = Vec::with_capacity(
        SUITE_V2.len()
            + SESSION_ID_BYTES
            + ctx.host_core_id.len()
            + ctx.device_id.len()
            + ctx.kind.as_str().len()
            + ctx.stream_id.len()
            + 32,
    );
    push_lp(&mut aad, SUITE_V2.as_bytes())?;
    aad.extend_from_slice(ctx.session_id);
    push_lp(&mut aad, ctx.host_core_id.as_bytes())?;
    push_lp(&mut aad, ctx.device_id.as_bytes())?;
    aad.push(ctx.dir.byte());
    aad.extend_from_slice(&ctx.seq.to_be_bytes());
    push_lp(&mut aad, ctx.kind.as_str().as_bytes())?;
    push_lp(&mut aad, ctx.stream_id.as_bytes())?;
    Ok(aad)
}

pub(crate) fn build_media_aad(
    ctx: &AadContext<'_>,
    chunk_index: u32,
    total_chunks: u32,
    is_final: bool,
) -> Result<Vec<u8>, CryptoError> {
    let mut aad = build_base_aad(ctx)?;
    aad.extend_from_slice(&chunk_index.to_be_bytes());
    aad.extend_from_slice(&total_chunks.to_be_bytes());
    aad.push(u8::from(is_final));
    Ok(aad)
}

pub(crate) fn seal_detached(
    key: &[u8; KEY_BYTES],
    dir: Direction,
    seq: u64,
    aad: &[u8],
    plaintext: &[u8],
) -> Result<(String, String), CryptoError> {
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| CryptoError::InvalidKeyLength)?;
    let nonce_bytes = build_nonce(dir, seq);
    let nonce = Nonce::from_slice(&nonce_bytes);
    let mut buf = Zeroizing::new(plaintext.to_vec());
    let tag = cipher
        .encrypt_in_place_detached(nonce, aad, &mut buf)
        .map_err(|_| CryptoError::AuthFailed)?;
    Ok((
        URL_SAFE_NO_PAD.encode(buf.as_slice()),
        URL_SAFE_NO_PAD.encode(tag.as_slice()),
    ))
}

pub(crate) fn open_detached(
    key: &[u8; KEY_BYTES],
    dir: Direction,
    seq: u64,
    aad: &[u8],
    ct_b64url: &str,
    tag_b64url: &str,
) -> Result<Vec<u8>, CryptoError> {
    let ct = URL_SAFE_NO_PAD
        .decode(ct_b64url.as_bytes())
        .map_err(|_| CryptoError::InvalidFrame("invalid base64url ct".to_owned()))?;
    let tag_vec = URL_SAFE_NO_PAD
        .decode(tag_b64url.as_bytes())
        .map_err(|_| CryptoError::InvalidFrame("invalid base64url tag".to_owned()))?;
    let tag_arr: [u8; TAG_BYTES] = tag_vec
        .as_slice()
        .try_into()
        .map_err(|_| CryptoError::InvalidFrame("invalid tag length".to_owned()))?;
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| CryptoError::InvalidKeyLength)?;
    let nonce_bytes = build_nonce(dir, seq);
    let nonce = Nonce::from_slice(&nonce_bytes);
    let tag = Tag::from_slice(&tag_arr);
    let mut buf = Zeroizing::new(ct);
    cipher
        .decrypt_in_place_detached(nonce, aad, &mut buf, tag)
        .map_err(|_| CryptoError::AuthFailed)?;
    Ok(std::mem::take(&mut *buf))
}

fn build_nonce(dir: Direction, seq: u64) -> [u8; NONCE_BYTES] {
    let mut nonce = [0u8; NONCE_BYTES];
    nonce[0] = dir.byte();
    nonce[4..12].copy_from_slice(&seq.to_be_bytes());
    nonce
}
