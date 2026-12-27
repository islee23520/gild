//! Host-side `gonow-e2ee-v2` handshake, session cipher store, revocation, and media sealing.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use gonow_crypto::{
    generate_nonce, CryptoError, Direction, Envelope, FrameKind, HandshakeParams, IdentityKeypair,
    MediaReassembler, SessionCipher, SessionRegistry, KEY_BYTES, SESSION_ID_BYTES, SUITE_V2,
};

pub use crate::e2ee_types::{E2eeHello, E2eeHelloAck};
use crate::e2ee_types::decode_fixed;

struct LiveSession {
    device_id: String,
    cipher: SessionCipher,
    next_h2c_seq: u64,
}

struct SessionStore {
    registry: SessionRegistry,
    sessions: HashMap<[u8; SESSION_ID_BYTES], LiveSession>,
    media_uploads: HashMap<([u8; SESSION_ID_BYTES], String), MediaReassembler>,
}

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

    pub fn approve_device(
        &self,
        device_id: &str,
        client_id_pub: [u8; KEY_BYTES],
    ) -> Result<(), CryptoError> {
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
            guard.sessions.remove(&sid);
            guard.media_uploads.retain(|(msid, _), _| *msid != sid);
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
        let client_id_pub = decode_fixed::<KEY_BYTES>(&hello.client_id_pub, "clientIdPub")?;
        let client_eph_pub = decode_fixed::<KEY_BYTES>(&hello.client_eph_pub, "clientEphPub")?;
        let client_nonce = decode_fixed::<16>(&hello.client_nonce, "clientNonce")?;
        let host_eph = IdentityKeypair::generate();
        let host_nonce = generate_nonce();

        let mut guard = lock_store(&self.store);
        if guard.registry.is_revoked(&hello.device_id) {
            return Err(CryptoError::DeviceRevoked);
        }
        if self.auto_approve_pairing
            && guard.registry.approved_device_key(&hello.device_id).is_none()
        {
            guard.registry.approve_device(&hello.device_id, client_id_pub)?;
        } else {
            guard.registry.verify_device_key(&hello.device_id, &client_id_pub)?;
        }
        guard.registry.register_client_nonce(&hello.device_id, client_nonce)?;

        let params = HandshakeParams {
            host_core_id: self.host_core_id.clone(),
            device_id: hello.device_id.clone(),
            host_id_pub: self.identity.public_bytes(),
            client_id_pub,
            host_eph_pub: host_eph.public_bytes(),
            client_eph_pub,
            client_nonce,
            host_nonce,
        };
        let keys = self.identity.derive_host_session(&host_eph, &params)?;
        let session_id = keys.session_id;
        guard.registry.register_session(session_id)?;
        let confirm_host = URL_SAFE_NO_PAD.encode(keys.confirm_host);
        let cipher = SessionCipher::new(self.host_core_id.clone(), hello.device_id.clone(), keys);
        guard.sessions.insert(
            session_id,
            LiveSession { device_id: hello.device_id.clone(), cipher, next_h2c_seq: 1 },
        );
        persist_registry(&guard.registry, &self.registry_path);

        Ok(E2eeHelloAck {
            msg_type: "e2ee_hello_ack".to_owned(),
            v: SUITE_V2.to_owned(),
            host_core_id: self.host_core_id.clone(),
            device_id: hello.device_id.clone(),
            host_id_pub: self.identity.public_b64url(),
            host_eph_pub: host_eph.public_b64url(),
            host_nonce: URL_SAFE_NO_PAD.encode(host_nonce),
            session_id: URL_SAFE_NO_PAD.encode(session_id),
            confirm_host,
        })
    }

    pub fn has_active_session(&self, sid_b64url: &str) -> Option<String> {
        let sid = decode_fixed::<SESSION_ID_BYTES>(sid_b64url, "sid").ok()?;
        let guard = lock_store(&self.store);
        let sess = guard.sessions.get(&sid)?;
        (!guard.registry.is_revoked(&sess.device_id)).then(|| sess.device_id.clone())
    }

    pub fn open_c2h(&self, envelope: &Envelope) -> Result<(String, String, Vec<u8>), CryptoError> {
        let sid = decode_fixed::<SESSION_ID_BYTES>(&envelope.sid, "sid")?;
        let mut guard = lock_store(&self.store);
        let SessionStore { registry, sessions, .. } = &mut *guard;
        let sess = sessions.get_mut(&sid).ok_or(CryptoError::AuthFailed)?;
        let pt = sess.cipher.open_envelope(Direction::C2h, envelope, registry)?;
        Ok((envelope.sid.clone(), sess.device_id.clone(), pt))
    }

    pub fn seal_h2c(
        &self,
        sid_b64url: &str,
        kind: FrameKind,
        stream_id: &str,
        plaintext: &[u8],
    ) -> Result<Envelope, CryptoError> {
        let sid = decode_fixed::<SESSION_ID_BYTES>(sid_b64url, "sid")?;
        let mut guard = lock_store(&self.store);
        let SessionStore { registry, sessions, .. } = &mut *guard;
        let sess = sessions.get_mut(&sid).ok_or(CryptoError::AuthFailed)?;
        if registry.is_revoked(&sess.device_id) {
            return Err(CryptoError::DeviceRevoked);
        }
        let seq = sess.next_h2c_seq;
        let env = sess.cipher.seal_envelope(Direction::H2c, seq, kind, stream_id, plaintext)?;
        sess.next_h2c_seq = seq.checked_add(1).ok_or(CryptoError::InvalidSeq)?;
        Ok(env)
    }

    pub fn seal_media_h2c(
        &self,
        sid_b64url: &str,
        stream_id: &str,
        bytes: &[u8],
    ) -> Result<Vec<Envelope>, CryptoError> {
        let sid = decode_fixed::<SESSION_ID_BYTES>(sid_b64url, "sid")?;
        let mut guard = lock_store(&self.store);
        let SessionStore { registry, sessions, .. } = &mut *guard;
        let sess = sessions.get_mut(&sid).ok_or(CryptoError::AuthFailed)?;
        if registry.is_revoked(&sess.device_id) {
            return Err(CryptoError::DeviceRevoked);
        }
        let start_seq = sess.next_h2c_seq;
        let envs = sess.cipher.seal_media_chunks(Direction::H2c, start_seq, stream_id, bytes)?;
        let count = u64::try_from(envs.len()).map_err(|_| CryptoError::InvalidSeq)?;
        sess.next_h2c_seq = start_seq.checked_add(count).ok_or(CryptoError::InvalidSeq)?;
        Ok(envs)
    }

    pub fn push_media_chunk_c2h(
        &self,
        envelope: &Envelope,
    ) -> Result<Option<(String, Vec<u8>)>, CryptoError> {
        let sid = decode_fixed::<SESSION_ID_BYTES>(&envelope.sid, "sid")?;
        let mut guard = lock_store(&self.store);
        let SessionStore { registry, sessions, media_uploads } = &mut *guard;
        let sess = sessions.get_mut(&sid).ok_or(CryptoError::AuthFailed)?;
        let chunk = sess.cipher.open_media_chunk(Direction::C2h, envelope, registry)?;
        let key = (sid, envelope.stream_id.clone());
        let reasm = media_uploads
            .entry(key.clone())
            .or_insert_with(|| MediaReassembler::new(envelope.stream_id.clone()));
        reasm.push_chunk(envelope, chunk)?;
        if envelope.is_final == Some(true) {
            let done = media_uploads
                .remove(&key)
                .ok_or_else(|| CryptoError::InvalidMediaChunk("missing media stream".to_owned()))?;
            return Ok(Some((sess.device_id.clone(), done.finish()?)));
        }
        Ok(None)
    }
}

fn lock_store(store: &Mutex<SessionStore>) -> MutexGuard<'_, SessionStore> {
    match store.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    }
}

fn persist_registry(registry: &SessionRegistry, path: &Path) {
    if let Err(err) = registry.save_to_path(path) {
        tracing::warn!(%err, "failed to persist e2ee-v2 session registry");
    }
}
