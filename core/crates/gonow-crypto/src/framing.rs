//! Stateful `gonow-e2ee-v2` session cipher enforcing monotonic `seq` and anti-replay.

use crate::aead::{
    build_base_aad, build_media_aad, open_detached, seal_detached, AadContext, Envelope,
    ReplayWindow,
};
use crate::compact::{decode_compact_pty, encode_compact_pty};
use crate::handshake::SessionKeys;
use crate::media::{extract_media_meta, validate_media_meta};
use crate::registry::SessionRegistry;
use crate::{
    CryptoError, Direction, FrameKind, KEY_BYTES, MAX_MEDIA_CHUNK_BYTES, MAX_MEDIA_TOTAL_BYTES,
};

/// Stateful per-session AEAD cipher enforcing monotonic `seq` and 64-entry anti-replay.
#[derive(Debug)]
pub struct SessionCipher {
    host_core_id: String,
    device_id: String,
    keys: SessionKeys,
    sent_c2h: u64,
    sent_h2c: u64,
    recv_c2h: ReplayWindow,
    recv_h2c: ReplayWindow,
}

impl SessionCipher {
    #[must_use]
    pub fn new(host_core_id: String, device_id: String, keys: SessionKeys) -> Self {
        Self {
            host_core_id,
            device_id,
            keys,
            sent_c2h: 0,
            sent_h2c: 0,
            recv_c2h: ReplayWindow::default(),
            recv_h2c: ReplayWindow::default(),
        }
    }

    pub fn seal_envelope(
        &mut self,
        dir: Direction,
        seq: u64,
        kind: FrameKind,
        stream_id: &str,
        plaintext: &[u8],
    ) -> Result<Envelope, CryptoError> {
        if matches!(kind, FrameKind::MediaChunk) {
            return Err(CryptoError::InvalidMediaChunk(
                "use seal_media_chunks for media_chunk frames".to_owned(),
            ));
        }
        if !kind.allows_direction(dir) {
            return Err(CryptoError::InvalidFrame(format!(
                "kind {} not allowed for direction",
                kind.as_str()
            )));
        }
        self.check_send_seq(dir, seq)?;
        let ctx = self.aad_ctx(dir, seq, kind, stream_id);
        let aad = build_base_aad(&ctx)?;
        let (ct, tag) = seal_detached(self.key_for(dir), dir, seq, &aad, plaintext)?;
        let envelope = Envelope::from_sealed(&ctx, ct, tag, None);
        self.commit_send_seq(dir, seq);
        Ok(envelope)
    }

    pub fn open_envelope(
        &mut self,
        expected_dir: Direction,
        envelope: &Envelope,
        registry: &SessionRegistry,
    ) -> Result<Vec<u8>, CryptoError> {
        if matches!(envelope.kind, FrameKind::MediaChunk) {
            return self.open_media_chunk(expected_dir, envelope, registry);
        }
        if registry.is_revoked(&self.device_id) {
            return Err(CryptoError::DeviceRevoked);
        }
        self.validate_header(expected_dir, envelope)?;
        let ctx = self.aad_ctx(
            expected_dir,
            envelope.seq,
            envelope.kind,
            &envelope.stream_id,
        );
        let aad = build_base_aad(&ctx)?;
        let plaintext = open_detached(
            self.key_for(expected_dir),
            expected_dir,
            envelope.seq,
            &aad,
            &envelope.ct,
            &envelope.tag,
        )?;
        if !envelope.kind.allows_direction(expected_dir) {
            return Err(CryptoError::AuthFailed);
        }
        self.replay_window_mut(expected_dir).record(envelope.seq);
        Ok(plaintext)
    }

    pub fn seal_media_chunks(
        &mut self,
        dir: Direction,
        start_seq: u64,
        stream_id: &str,
        data: &[u8],
    ) -> Result<Vec<Envelope>, CryptoError> {
        if data.len() > MAX_MEDIA_TOTAL_BYTES {
            return Err(CryptoError::MediaLimitExceeded);
        }
        self.check_send_seq(dir, start_seq)?;
        let total_usize = if data.is_empty() {
            1
        } else {
            data.len().div_ceil(MAX_MEDIA_CHUNK_BYTES)
        };
        let total_chunks =
            u32::try_from(total_usize).map_err(|_| CryptoError::MediaLimitExceeded)?;
        let last_seq = start_seq
            .checked_add(u64::from(total_chunks - 1))
            .ok_or(CryptoError::InvalidSeq)?;

        let mut envelopes = Vec::with_capacity(total_usize);
        for index in 0..total_chunks {
            let start = usize::try_from(index)
                .ok()
                .and_then(|i| i.checked_mul(MAX_MEDIA_CHUNK_BYTES))
                .ok_or(CryptoError::MediaLimitExceeded)?;
            let end = start.saturating_add(MAX_MEDIA_CHUNK_BYTES).min(data.len());
            let slice = if data.is_empty() {
                &[][..]
            } else {
                &data[start..end]
            };
            let seq = start_seq
                .checked_add(u64::from(index))
                .ok_or(CryptoError::InvalidSeq)?;
            let is_final = index == total_chunks - 1;
            let ctx = self.aad_ctx(dir, seq, FrameKind::MediaChunk, stream_id);
            let aad = build_media_aad(&ctx, index, total_chunks, is_final)?;
            let (ct, tag) = seal_detached(self.key_for(dir), dir, seq, &aad, slice)?;
            envelopes.push(Envelope::from_sealed(
                &ctx,
                ct,
                tag,
                Some((index, total_chunks, is_final)),
            ));
        }
        self.commit_send_seq(dir, last_seq);
        Ok(envelopes)
    }

    pub fn open_media_chunk(
        &mut self,
        expected_dir: Direction,
        envelope: &Envelope,
        registry: &SessionRegistry,
    ) -> Result<Vec<u8>, CryptoError> {
        if registry.is_revoked(&self.device_id) {
            return Err(CryptoError::DeviceRevoked);
        }
        let (chunk_index, total_chunks, is_final) = extract_media_meta(envelope)?;
        self.validate_header(expected_dir, envelope)?;
        let ctx = self.aad_ctx(
            expected_dir,
            envelope.seq,
            FrameKind::MediaChunk,
            &envelope.stream_id,
        );
        let aad = build_media_aad(&ctx, chunk_index, total_chunks, is_final)?;
        let plaintext = open_detached(
            self.key_for(expected_dir),
            expected_dir,
            envelope.seq,
            &aad,
            &envelope.ct,
            &envelope.tag,
        )?;
        validate_media_meta(chunk_index, total_chunks, is_final)?;
        if plaintext.len() > MAX_MEDIA_CHUNK_BYTES {
            return Err(CryptoError::MediaLimitExceeded);
        }
        self.replay_window_mut(expected_dir).record(envelope.seq);
        Ok(plaintext)
    }

    pub fn encode_compact_pty_frame(envelope: &Envelope) -> Result<Vec<u8>, CryptoError> {
        encode_compact_pty(envelope)
    }

    pub fn decode_compact_pty_frame(bytes: &[u8]) -> Result<Envelope, CryptoError> {
        decode_compact_pty(bytes)
    }

    fn aad_ctx<'a>(
        &'a self,
        dir: Direction,
        seq: u64,
        kind: FrameKind,
        stream_id: &'a str,
    ) -> AadContext<'a> {
        AadContext {
            session_id: &self.keys.session_id,
            host_core_id: &self.host_core_id,
            device_id: &self.device_id,
            dir,
            seq,
            kind,
            stream_id,
        }
    }

    fn key_for(&self, dir: Direction) -> &[u8; KEY_BYTES] {
        match dir {
            Direction::C2h => &self.keys.c2h_key,
            Direction::H2c => &self.keys.h2c_key,
        }
    }

    fn check_send_seq(&self, dir: Direction, seq: u64) -> Result<(), CryptoError> {
        let last = match dir {
            Direction::C2h => self.sent_c2h,
            Direction::H2c => self.sent_h2c,
        };
        if seq == 0 || seq <= last {
            return Err(CryptoError::InvalidSeq);
        }
        Ok(())
    }

    fn commit_send_seq(&mut self, dir: Direction, seq: u64) {
        match dir {
            Direction::C2h => self.sent_c2h = seq,
            Direction::H2c => self.sent_h2c = seq,
        }
    }

    fn replay_window(&self, dir: Direction) -> &ReplayWindow {
        match dir {
            Direction::C2h => &self.recv_c2h,
            Direction::H2c => &self.recv_h2c,
        }
    }

    fn replay_window_mut(&mut self, dir: Direction) -> &mut ReplayWindow {
        match dir {
            Direction::C2h => &mut self.recv_c2h,
            Direction::H2c => &mut self.recv_h2c,
        }
    }

    fn validate_header(
        &self,
        expected_dir: Direction,
        envelope: &Envelope,
    ) -> Result<(), CryptoError> {
        envelope.verify_suite_and_sid(&self.keys.session_id)?;
        self.replay_window(expected_dir).check(envelope.seq)?;
        if envelope.dir != expected_dir {
            return Err(CryptoError::AuthFailed);
        }
        Ok(())
    }
}
