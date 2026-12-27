//! Bounded anti-reuse `sessionId`/nonce tracking, peer key binding, and revocation registry.

use std::collections::{BTreeMap, BTreeSet, HashSet, VecDeque};
use std::path::Path;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use serde::{Deserialize, Serialize};

use crate::storage::{read_private_file, write_private_file_atomic};
use crate::{ct_eq, is_all_zero, CryptoError, KEY_BYTES, SESSION_ID_BYTES, SUITE_V2};

pub const DEFAULT_MAX_SEEN_SESSIONS: usize = 16_384;
pub const DEFAULT_MAX_SEEN_NONCES: usize = 16_384;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedRegistry {
    suite: String,
    max_seen_sessions: usize,
    max_seen_nonces: usize,
    seen_sessions: Vec<String>,
    seen_nonces: Vec<(String, String)>,
    approved_devices: BTreeMap<String, String>,
    revoked_devices: BTreeSet<String>,
}

/// Tracks seen `sessionId` values, client nonces, approved device keys, and revoked devices.
#[derive(Debug)]
pub struct SessionRegistry {
    max_seen_sessions: usize,
    seen_sessions_order: VecDeque<[u8; SESSION_ID_BYTES]>,
    seen_sessions: HashSet<[u8; SESSION_ID_BYTES]>,
    max_seen_nonces: usize,
    seen_nonces_order: VecDeque<(String, [u8; 16])>,
    seen_nonces: HashSet<(String, [u8; 16])>,
    approved_devices: BTreeMap<String, [u8; KEY_BYTES]>,
    revoked_devices: BTreeSet<String>,
}

impl Default for SessionRegistry {
    fn default() -> Self {
        Self::new()
    }
}

impl SessionRegistry {
    #[must_use]
    pub fn new() -> Self {
        Self {
            max_seen_sessions: DEFAULT_MAX_SEEN_SESSIONS,
            seen_sessions_order: VecDeque::new(),
            seen_sessions: HashSet::new(),
            max_seen_nonces: DEFAULT_MAX_SEEN_NONCES,
            seen_nonces_order: VecDeque::new(),
            seen_nonces: HashSet::new(),
            approved_devices: BTreeMap::new(),
            revoked_devices: BTreeSet::new(),
        }
    }

    pub fn with_capacity_limits(
        max_seen_sessions: usize,
        max_seen_nonces: usize,
    ) -> Result<Self, CryptoError> {
        if max_seen_sessions == 0 || max_seen_nonces == 0 {
            return Err(CryptoError::InvalidFrame(
                "registry capacity limits must be >= 1".to_owned(),
            ));
        }
        Ok(Self {
            max_seen_sessions,
            seen_sessions_order: VecDeque::new(),
            seen_sessions: HashSet::new(),
            max_seen_nonces,
            seen_nonces_order: VecDeque::new(),
            seen_nonces: HashSet::new(),
            approved_devices: BTreeMap::new(),
            revoked_devices: BTreeSet::new(),
        })
    }

    /// Records a newly negotiated `sessionId`, rejecting any reuse within the bounded store.
    pub fn register_session(
        &mut self,
        session_id: [u8; SESSION_ID_BYTES],
    ) -> Result<(), CryptoError> {
        if self.seen_sessions.contains(&session_id) {
            return Err(CryptoError::SessionIdReused);
        }
        if self.seen_sessions_order.len() >= self.max_seen_sessions {
            if let Some(evicted) = self.seen_sessions_order.pop_front() {
                self.seen_sessions.remove(&evicted);
            }
        }
        self.seen_sessions.insert(session_id);
        self.seen_sessions_order.push_back(session_id);
        Ok(())
    }

    /// Records a `(device_id, client_nonce)` pair, rejecting repeats.
    pub fn register_client_nonce(
        &mut self,
        device_id: &str,
        client_nonce: [u8; 16],
    ) -> Result<(), CryptoError> {
        if self.is_revoked(device_id) {
            return Err(CryptoError::DeviceRevoked);
        }
        let key = (device_id.to_owned(), client_nonce);
        if self.seen_nonces.contains(&key) {
            return Err(CryptoError::SessionIdReused);
        }
        if self.seen_nonces_order.len() >= self.max_seen_nonces {
            if let Some(evicted) = self.seen_nonces_order.pop_front() {
                self.seen_nonces.remove(&evicted);
            }
        }
        self.seen_nonces.insert(key.clone());
        self.seen_nonces_order.push_back(key);
        Ok(())
    }

    /// Binds a device ID to its approved X25519 identity public key.
    pub fn approve_device(
        &mut self,
        device_id: &str,
        client_id_pub: [u8; KEY_BYTES],
    ) -> Result<(), CryptoError> {
        if self.is_revoked(device_id) {
            return Err(CryptoError::DeviceRevoked);
        }
        if is_all_zero(&client_id_pub) {
            return Err(CryptoError::LowOrderPoint);
        }
        if let Some(existing) = self.approved_devices.get(device_id) {
            if !ct_eq(existing, &client_id_pub) {
                return Err(CryptoError::AuthFailed);
            }
            return Ok(());
        }
        self.approved_devices
            .insert(device_id.to_owned(), client_id_pub);
        Ok(())
    }

    #[must_use]
    pub fn approved_device_key(&self, device_id: &str) -> Option<[u8; KEY_BYTES]> {
        if self.is_revoked(device_id) {
            return None;
        }
        self.approved_devices.get(device_id).copied()
    }

    /// Verifies that `device_id` is not revoked and matches its pinned identity public key.
    pub fn verify_device_key(
        &self,
        device_id: &str,
        presented_pub: &[u8; KEY_BYTES],
    ) -> Result<(), CryptoError> {
        if self.is_revoked(device_id) {
            return Err(CryptoError::DeviceRevoked);
        }
        let pinned = self
            .approved_devices
            .get(device_id)
            .ok_or(CryptoError::AuthFailed)?;
        if !ct_eq(pinned, presented_pub) {
            return Err(CryptoError::AuthFailed);
        }
        Ok(())
    }

    pub fn revoke_device(&mut self, device_id: &str) {
        self.approved_devices.remove(device_id);
        self.revoked_devices.insert(device_id.to_owned());
    }

    #[must_use]
    pub fn is_revoked(&self, device_id: &str) -> bool {
        self.revoked_devices.contains(device_id)
    }

    /// Persists registry state atomically with `0600` permissions on Unix.
    pub fn save_to_path(&self, path: &Path) -> Result<(), CryptoError> {
        let record = PersistedRegistry {
            suite: SUITE_V2.to_owned(),
            max_seen_sessions: self.max_seen_sessions,
            max_seen_nonces: self.max_seen_nonces,
            seen_sessions: self
                .seen_sessions_order
                .iter()
                .map(|sid| URL_SAFE_NO_PAD.encode(sid))
                .collect(),
            seen_nonces: self
                .seen_nonces_order
                .iter()
                .map(|(dev, nonce)| (dev.clone(), URL_SAFE_NO_PAD.encode(nonce)))
                .collect(),
            approved_devices: self
                .approved_devices
                .iter()
                .map(|(dev, key)| (dev.clone(), URL_SAFE_NO_PAD.encode(key)))
                .collect(),
            revoked_devices: self.revoked_devices.clone(),
        };
        let mut json = serde_json::to_vec(&record)
            .map_err(|err| CryptoError::Storage(format!("serialize registry: {err}")))?;
        json.push(b'\n');
        write_private_file_atomic(path, &json)
    }

    /// Restores registry state from disk, enforcing `0600` permissions on Unix.
    pub fn load_from_path(path: &Path) -> Result<Self, CryptoError> {
        let raw = read_private_file(path)?;
        let record: PersistedRegistry = serde_json::from_slice(&raw)
            .map_err(|err| CryptoError::Storage(format!("parse registry: {err}")))?;
        if record.suite != SUITE_V2 {
            return Err(CryptoError::InvalidFrame(format!(
                "unsupported registry suite: {}",
                record.suite
            )));
        }
        let mut registry =
            Self::with_capacity_limits(record.max_seen_sessions, record.max_seen_nonces)?;
        for sid_b64 in record.seen_sessions {
            let sid = decode_fixed::<SESSION_ID_BYTES>(&sid_b64)?;
            registry.register_session(sid)?;
        }
        for (dev, nonce_b64) in record.seen_nonces {
            let nonce = decode_fixed::<16>(&nonce_b64)?;
            registry.register_client_nonce(&dev, nonce)?;
        }
        for (dev, key_b64) in record.approved_devices {
            let key = decode_fixed::<KEY_BYTES>(&key_b64)?;
            if !record.revoked_devices.contains(&dev) {
                registry.approve_device(&dev, key)?;
            }
        }
        for dev in record.revoked_devices {
            registry.revoke_device(&dev);
        }
        Ok(registry)
    }
}

fn decode_fixed<const N: usize>(encoded: &str) -> Result<[u8; N], CryptoError> {
    let bytes = URL_SAFE_NO_PAD
        .decode(encoded.as_bytes())
        .map_err(|_| CryptoError::InvalidFrame("invalid base64url in registry".to_owned()))?;
    bytes
        .as_slice()
        .try_into()
        .map_err(|_| CryptoError::InvalidKeyLength)
}
