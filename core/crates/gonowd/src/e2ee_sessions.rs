use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use gonow_crypto::{
    generate_nonce, CryptoError, Direction, Envelope, FrameKind, HandshakeParams, IdentityKeypair,
    MediaReassembler, SessionCipher, SessionRegistry, KEY_BYTES, SESSION_ID_BYTES, SUITE_V2,
};

use crate::e2ee_media::{
    evict_media_downloads, evict_media_uploads, fetch_or_seal_media_chunk, MediaChunkRequest,
    MediaUploadEntry,
};
use crate::e2ee_store::{
    evict_sessions_if_full, lock_store, next_order, persist_registry, remove_session_entries,
    LiveSession, SessionStore,
};
pub use crate::e2ee_store::MAX_LIVE_SESSIONS;
use crate::e2ee_types::{decode_fixed, parse_hello_keys, HelloKeys};
pub use crate::e2ee_types::{E2eeHello, E2eeHelloAck};

#[derive(Clone)]
pub struct E2eeSessionManager {
    host_core_id: String,
    identity: Arc<IdentityKeypair>,
    registry_path: PathBuf,
    auto_approve_pairing: bool,
    store: Arc<Mutex<SessionStore>>,
}

impl std::fmt::Debug for E2eeSessionManager {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("E2eeSessionManager")
            .field("host_core_id", &self.host_core_id)
            .field("safety_code", &self.safety_code())
            .finish()
    }
}

impl E2eeSessionManager {
    pub fn load_or_create(
        config_dir: &Path,
        host_core_id: String,
        auto_approve_pairing: bool,
    ) -> Result<Self, CryptoError> {
        let identity = IdentityKeypair::load_or_create(&config_dir.join("e2ee-v2-identity.json"))?;
        let registry_path = config_dir.join("e2ee-v2-registry.json");
        let registry = if registry_path.exists() {
            SessionRegistry::load_from_path(&registry_path)?
        } else {
            SessionRegistry::new()
        };
        Ok(Self {
            host_core_id,
            identity: Arc::new(identity),
            registry_path,
            auto_approve_pairing,
            store: Arc::new(Mutex::new(SessionStore {
                registry,
                sessions: HashMap::new(),
                media_uploads: HashMap::new(),
                media_downloads: HashMap::new(),
                order_seq: 0,
            })),
        })
    }

    #[must_use]
    pub fn public_b64url(&self) -> String {
        self.identity.public_b64url()
    }

    #[must_use]
    pub fn safety_code(&self) -> String {
        IdentityKeypair::safety_code(&self.identity.public_bytes())
    }

    pub fn approve_device(&self, device_id: &str, client_id_pub: [u8; KEY_BYTES]) -> Result<(), CryptoError> {
        let mut guard = lock_store(&self.store);
        guard.registry.approve_device(device_id, client_id_pub)?;
        persist_registry(&guard.registry, &self.registry_path);
        Ok(())
    }

    pub fn revoke_device(&self, device_id: &str) {
        let mut guard = lock_store(&self.store);
        guard.registry.revoke_device(device_id);
        let dropped: Vec<[u8; SESSION_ID_BYTES]> = guard
            .sessions
            .iter()
            .filter(|(_, s)| s.device_id == device_id)
            .map(|(sid, _)| *sid)
            .collect();
        for sid in dropped {
            remove_session_entries(&mut guard, sid);
        }
        persist_registry(&guard.registry, &self.registry_path);
    }

    #[must_use]
    pub fn is_revoked(&self, device_id: &str) -> bool {
        lock_store(&self.store).registry.is_revoked(device_id)
    }

    pub fn handle_hello(&self, hello: &E2eeHello) -> Result<E2eeHelloAck, CryptoError> {
        if hello.msg_type != "e2ee_hello" || hello.v != SUITE_V2 {
            return Err(CryptoError::InvalidFrame("expected gonow-e2ee-v2 e2ee_hello".to_owned()));
        }
        if hello.host_core_id != self.host_core_id {
            return Err(CryptoError::AuthFailed);
        }
        let HelloKeys { client_id_pub, client_eph_pub, client_nonce } = parse_hello_keys(hello)?;
        let host_eph = IdentityKeypair::generate();
        let host_nonce = generate_nonce();

        let mut guard = lock_store(&self.store);
        if guard.registry.is_revoked(&hello.device_id) {
            return Err(CryptoError::DeviceRevoked);
        }
        if self.auto_approve_pairing && guard.registry.approved_device_key(&hello.device_id).is_none() {
            guard.registry.approve_device(&hello.device_id, client_id_pub)?;
        } else {
            guard.registry.verify_device_key(&hello.device_id, &client_id_pub)?;
        }
        guard.registry.register_client_nonce(&hello.device_id, client_nonce)?;

        let params = HandshakeParams {
            host_core_id: self.host_core_id.clone(), device_id: hello.device_id.clone(),
            host_id_pub: self.identity.public_bytes(), client_id_pub,
            host_eph_pub: host_eph.public_bytes(), client_eph_pub, client_nonce, host_nonce,
        };
        let keys = self.identity.derive_host_session(&host_eph, &params)?;
        let session_id = keys.session_id;
        guard.registry.register_session(session_id)?;
        let confirm_host = URL_SAFE_NO_PAD.encode(keys.confirm_host);
        let cipher = SessionCipher::new(self.host_core_id.clone(), hello.device_id.clone(), keys);

        evict_sessions_if_full(&mut guard);
        let tick = next_order(&mut guard.order_seq);
        guard.sessions.insert(
            session_id,
            LiveSession { device_id: hello.device_id.clone(), cipher, next_h2c_seq: 1, created_order: tick, last_used: tick },
        );
        persist_registry(&guard.registry, &self.registry_path);

        Ok(E2eeHelloAck {
            msg_type: "e2ee_hello_ack".to_owned(), v: SUITE_V2.to_owned(),
            host_core_id: self.host_core_id.clone(), device_id: hello.device_id.clone(),
            host_id_pub: self.identity.public_b64url(), host_eph_pub: host_eph.public_b64url(),
            host_nonce: URL_SAFE_NO_PAD.encode(host_nonce), session_id: URL_SAFE_NO_PAD.encode(session_id),
            confirm_host,
        })
    }

    pub fn has_active_session(&self, sid_b64url: &str) -> Option<String> {
        let sid = decode_fixed::<SESSION_ID_BYTES>(sid_b64url, "sid").ok()?;
        let guard = lock_store(&self.store);
        let sess = guard.sessions.get(&sid)?;
        (!guard.registry.is_revoked(&sess.device_id)).then(|| sess.device_id.clone())
    }

    #[must_use]
    pub fn latest_session_for_device(&self, device_id: &str) -> Option<String> {
        if device_id.is_empty() {
            return None;
        }
        let guard = lock_store(&self.store);
        if guard.registry.is_revoked(device_id) {
            return None;
        }
        guard
            .sessions
            .iter()
            .filter(|(_, s)| s.device_id == device_id)
            .max_by_key(|(_, s)| s.created_order)
            .map(|(sid, _)| URL_SAFE_NO_PAD.encode(sid))
    }

    #[must_use]
    pub fn session_count(&self) -> usize {
        lock_store(&self.store).sessions.len()
    }

    #[must_use]
    pub fn media_upload_count(&self) -> usize {
        lock_store(&self.store).media_uploads.len()
    }

    pub fn open_c2h(&self, envelope: &Envelope) -> Result<(String, String, Vec<u8>), CryptoError> {
        let sid = decode_fixed::<SESSION_ID_BYTES>(&envelope.sid, "sid")?;
        let mut guard = lock_store(&self.store);
        let tick = next_order(&mut guard.order_seq);
        let SessionStore { registry, sessions, .. } = &mut *guard;
        let sess = sessions.get_mut(&sid).ok_or(CryptoError::AuthFailed)?;
        let pt = sess.cipher.open_envelope(Direction::C2h, envelope, registry)?;
        sess.last_used = tick;
        Ok((envelope.sid.clone(), sess.device_id.clone(), pt))
    }

    pub fn seal_h2c(&self, sid_b64url: &str, kind: FrameKind, stream_id: &str, plaintext: &[u8]) -> Result<Envelope, CryptoError> {
        let sid = decode_fixed::<SESSION_ID_BYTES>(sid_b64url, "sid")?;
        let mut guard = lock_store(&self.store);
        let tick = next_order(&mut guard.order_seq);
        let SessionStore { registry, sessions, .. } = &mut *guard;
        let sess = sessions.get_mut(&sid).ok_or(CryptoError::AuthFailed)?;
        if registry.is_revoked(&sess.device_id) {
            return Err(CryptoError::DeviceRevoked);
        }
        let seq = sess.next_h2c_seq;
        let env = sess.cipher.seal_envelope(Direction::H2c, seq, kind, stream_id, plaintext)?;
        sess.next_h2c_seq = seq.checked_add(1).ok_or(CryptoError::InvalidSeq)?;
        sess.last_used = tick;
        Ok(env)
    }

    pub fn seal_media_chunk_h2c(&self, sid_b64url: &str, stream_id: &str, bytes: &[u8], chunk_index: u32) -> Result<Envelope, CryptoError> {
        let sid = decode_fixed::<SESSION_ID_BYTES>(sid_b64url, "sid")?;
        let mut guard = lock_store(&self.store);
        let tick = next_order(&mut guard.order_seq);
        let SessionStore { registry, sessions, media_downloads, .. } = &mut *guard;
        if !sessions.contains_key(&sid) {
            return Err(CryptoError::AuthFailed);
        }
        evict_media_downloads(media_downloads, sessions, 0);
        let sess = sessions.get_mut(&sid).ok_or(CryptoError::AuthFailed)?;
        if registry.is_revoked(&sess.device_id) {
            return Err(CryptoError::DeviceRevoked);
        }
        let env = fetch_or_seal_media_chunk(
            media_downloads,
            &mut sess.cipher,
            &mut sess.next_h2c_seq,
            MediaChunkRequest { sid, access_seq: tick, stream_id, bytes, chunk_index },
        )?;
        sess.last_used = tick;
        Ok(env)
    }

    pub fn push_media_chunk_c2h(&self, envelope: &Envelope) -> Result<Option<(String, Vec<u8>)>, CryptoError> {
        let sid = decode_fixed::<SESSION_ID_BYTES>(&envelope.sid, "sid")?;
        let mut guard = lock_store(&self.store);
        let tick = next_order(&mut guard.order_seq);
        let SessionStore { registry, sessions, media_uploads, .. } = &mut *guard;
        let sess = sessions.get_mut(&sid).ok_or(CryptoError::AuthFailed)?;
        let chunk = sess.cipher.open_media_chunk(Direction::C2h, envelope, registry)?;
        sess.last_used = tick;
        let device_id = sess.device_id.clone();
        let key = (sid, envelope.stream_id.clone());
        if !media_uploads.contains_key(&key) {
            evict_media_uploads(media_uploads, sessions);
        }
        let entry = media_uploads
            .entry(key.clone())
            .or_insert_with(|| MediaUploadEntry { last_used: tick, reasm: MediaReassembler::new(envelope.stream_id.clone()) });
        entry.last_used = tick;
        entry.reasm.push_chunk(envelope, chunk)?;
        if envelope.is_final == Some(true) {
            let done = media_uploads
                .remove(&key)
                .ok_or_else(|| CryptoError::InvalidMediaChunk("missing media stream".to_owned()))?;
            return Ok(Some((device_id, done.reasm.finish()?)));
        }
        Ok(None)
    }
}
