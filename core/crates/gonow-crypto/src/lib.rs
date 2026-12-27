//! `gonow-e2ee-v2` cryptographic framing, 3-DH key schedule, anti-replay, and chunked AEAD media.

mod aead;
mod compact;
mod framing;
mod handshake;
mod identity;
mod media;
mod registry;
mod storage;

pub use aead::Envelope;
pub use framing::SessionCipher;
pub use handshake::{
    derive_session_keys_client, derive_session_keys_host, generate_nonce, verify_confirm_client,
    verify_confirm_host, HandshakeParams, SessionKeys,
};
pub use identity::IdentityKeypair;
pub use media::MediaReassembler;
pub use registry::{SessionRegistry, DEFAULT_MAX_SEEN_NONCES, DEFAULT_MAX_SEEN_SESSIONS};

use serde::{Deserialize, Serialize};
use thiserror::Error;

pub const SUITE_V2: &str = "gonow-e2ee-v2";
pub const KEY_BYTES: usize = 32;
pub const NONCE_BYTES: usize = 12;
pub const TAG_BYTES: usize = 16;
pub const SESSION_ID_BYTES: usize = 32;
pub const REPLAY_WINDOW_SIZE: u64 = 64;
pub const MAX_MEDIA_CHUNK_BYTES: usize = 65_536;
pub const MAX_MEDIA_TOTAL_BYTES: usize = 8_388_608;
pub const BINARY_FRAME_VERSION: u8 = 0x02;
pub const BINARY_KIND_PTY_DATA: u8 = 0x10;
pub const BINARY_KIND_PTY_CTRL: u8 = 0x11;

/// Typed cryptographic and protocol errors for `gonow-e2ee-v2`.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum CryptoError {
    #[error("invalid key length")]
    InvalidKeyLength,
    #[error("low-order X25519 point rejected")]
    LowOrderPoint,
    #[error("invalid sequence number (seq == 0)")]
    InvalidSeq,
    #[error("sequence number already accepted (replay)")]
    SeqReplayed,
    #[error("sequence number outside 64-entry replay window")]
    SeqOutOfWindow,
    #[error("session id was already used")]
    SessionIdReused,
    #[error("AEAD authentication failed")]
    AuthFailed,
    #[error("device has been revoked")]
    DeviceRevoked,
    #[error("invalid frame encoding: {0}")]
    InvalidFrame(String),
    #[error("media size exceeds 8 MiB limit")]
    MediaLimitExceeded,
    #[error("invalid media chunk metadata: {0}")]
    InvalidMediaChunk(String),
    #[error("key or registry storage error: {0}")]
    Storage(String),
}

impl CryptoError {
    /// Returns the canonical wire-v2 error code string.
    #[must_use]
    pub const fn code(&self) -> &'static str {
        match self {
            Self::InvalidKeyLength => "invalid_key_length",
            Self::LowOrderPoint => "low_order_point",
            Self::InvalidSeq => "invalid_seq",
            Self::SeqReplayed => "seq_replayed",
            Self::SeqOutOfWindow => "seq_out_of_window",
            Self::SessionIdReused => "session_id_reused",
            Self::AuthFailed => "auth_failed",
            Self::DeviceRevoked => "device_revoked",
            Self::InvalidFrame(_) => "invalid_frame",
            Self::MediaLimitExceeded => "media_limit_exceeded",
            Self::InvalidMediaChunk(_) => "invalid_media_chunk",
            Self::Storage(_) => "storage_error",
        }
    }
}

/// Frame traffic direction.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Direction {
    C2h,
    H2c,
}

impl Direction {
    #[must_use]
    pub const fn byte(self) -> u8 {
        match self {
            Self::C2h => 0x01,
            Self::H2c => 0x02,
        }
    }

    pub(crate) const fn from_byte(byte: u8) -> Option<Self> {
        match byte {
            0x01 => Some(Self::C2h),
            0x02 => Some(Self::H2c),
            _ => None,
        }
    }
}

/// Wire-v2 encrypted payload classification.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FrameKind {
    RpcReq,
    RpcRes,
    SseEvent,
    PtyData,
    PtyCtrl,
    MediaChunk,
}

impl FrameKind {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::RpcReq => "rpc_req",
            Self::RpcRes => "rpc_res",
            Self::SseEvent => "sse_event",
            Self::PtyData => "pty_data",
            Self::PtyCtrl => "pty_ctrl",
            Self::MediaChunk => "media_chunk",
        }
    }

    #[must_use]
    pub const fn allows_direction(self, dir: Direction) -> bool {
        match self {
            Self::RpcReq => matches!(dir, Direction::C2h),
            Self::RpcRes | Self::SseEvent => matches!(dir, Direction::H2c),
            Self::PtyData | Self::PtyCtrl | Self::MediaChunk => true,
        }
    }
}

pub(crate) fn ct_eq(left: &[u8], right: &[u8]) -> bool {
    if left.len() != right.len() {
        return false;
    }
    let diff = left
        .iter()
        .zip(right.iter())
        .fold(0u8, |acc, (&a, &b)| acc | (a ^ b));
    diff == 0
}

pub(crate) fn is_all_zero(bytes: &[u8]) -> bool {
    bytes.iter().fold(0u8, |acc, &b| acc | b) == 0
}
