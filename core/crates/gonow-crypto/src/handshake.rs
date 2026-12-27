//! 3-DH X25519 key schedule, HKDF-SHA256 derivation, and confirmation MACs.

use std::fmt;

use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use rand_core::{OsRng, RngCore};
use sha2::{Digest, Sha256};
use x25519_dalek::{PublicKey, StaticSecret};
use zeroize::{ZeroizeOnDrop, Zeroizing};

use crate::{ct_eq, CryptoError, KEY_BYTES, SESSION_ID_BYTES, SUITE_V2};

type HmacSha256 = Hmac<Sha256>;

/// Public handshake inputs exchanged between client and host.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HandshakeParams {
    pub host_core_id: String,
    pub device_id: String,
    pub host_id_pub: [u8; KEY_BYTES],
    pub client_id_pub: [u8; KEY_BYTES],
    pub host_eph_pub: [u8; KEY_BYTES],
    pub client_eph_pub: [u8; KEY_BYTES],
    pub client_nonce: [u8; 16],
    pub host_nonce: [u8; 16],
}

/// Derived directional AEAD keys and confirmation MACs, zeroized on drop.
#[derive(Clone, ZeroizeOnDrop)]
pub struct SessionKeys {
    pub session_id: [u8; SESSION_ID_BYTES],
    pub c2h_key: [u8; KEY_BYTES],
    pub h2c_key: [u8; KEY_BYTES],
    pub confirm_host: [u8; KEY_BYTES],
    pub confirm_client: [u8; KEY_BYTES],
}

impl fmt::Debug for SessionKeys {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SessionKeys")
            .field("session_id", &hex::encode(self.session_id))
            .field("c2h_key", &"[REDACTED]")
            .field("h2c_key", &"[REDACTED]")
            .field("confirm_host", &"[REDACTED]")
            .field("confirm_client", &"[REDACTED]")
            .finish()
    }
}

/// Generates a fresh 16-byte CSPRNG handshake nonce.
#[must_use]
pub fn generate_nonce() -> [u8; 16] {
    let mut nonce = [0u8; 16];
    OsRng.fill_bytes(&mut nonce);
    nonce
}

/// Derives `gonow-e2ee-v2` session keys on the client side via 3-DH + HKDF-SHA256.
pub fn derive_session_keys_client(
    client_id_priv: &[u8; KEY_BYTES],
    client_eph_priv: &[u8; KEY_BYTES],
    params: &HandshakeParams,
) -> Result<SessionKeys, CryptoError> {
    verify_matches_public(client_id_priv, &params.client_id_pub)?;
    verify_matches_public(client_eph_priv, &params.client_eph_pub)?;
    let dh1 = dh_checked(client_id_priv, &params.host_eph_pub)?;
    let dh2 = dh_checked(client_eph_priv, &params.host_id_pub)?;
    let dh3 = dh_checked(client_eph_priv, &params.host_eph_pub)?;
    finalize_session_keys(&dh1, &dh2, &dh3, params)
}

/// Derives `gonow-e2ee-v2` session keys on the host side via 3-DH + HKDF-SHA256.
pub fn derive_session_keys_host(
    host_id_priv: &[u8; KEY_BYTES],
    host_eph_priv: &[u8; KEY_BYTES],
    params: &HandshakeParams,
) -> Result<SessionKeys, CryptoError> {
    verify_matches_public(host_id_priv, &params.host_id_pub)?;
    verify_matches_public(host_eph_priv, &params.host_eph_pub)?;
    let dh1 = dh_checked(host_eph_priv, &params.client_id_pub)?;
    let dh2 = dh_checked(host_id_priv, &params.client_eph_pub)?;
    let dh3 = dh_checked(host_eph_priv, &params.client_eph_pub)?;
    finalize_session_keys(&dh1, &dh2, &dh3, params)
}

/// Verifies `confirmHost` in constant time.
pub fn verify_confirm_host(
    keys: &SessionKeys,
    received: &[u8; KEY_BYTES],
) -> Result<(), CryptoError> {
    verify_confirm_mac(&keys.h2c_key, b"confirm-host", &keys.session_id, received)
}

/// Verifies `confirmClient` in constant time.
pub fn verify_confirm_client(
    keys: &SessionKeys,
    received: &[u8; KEY_BYTES],
) -> Result<(), CryptoError> {
    verify_confirm_mac(&keys.c2h_key, b"confirm-client", &keys.session_id, received)
}

fn verify_matches_public(
    secret: &[u8; KEY_BYTES],
    expected_pub: &[u8; KEY_BYTES],
) -> Result<(), CryptoError> {
    let derived = PublicKey::from(&StaticSecret::from(*secret)).to_bytes();
    if !ct_eq(&derived, expected_pub) {
        return Err(CryptoError::AuthFailed);
    }
    Ok(())
}

fn dh_checked(
    local_priv: &[u8; KEY_BYTES],
    peer_pub: &[u8; KEY_BYTES],
) -> Result<Zeroizing<[u8; KEY_BYTES]>, CryptoError> {
    let secret = StaticSecret::from(*local_priv);
    let peer = PublicKey::from(*peer_pub);
    let shared = secret.diffie_hellman(&peer);
    if !shared.was_contributory() {
        return Err(CryptoError::LowOrderPoint);
    }
    Ok(Zeroizing::new(shared.to_bytes()))
}

fn finalize_session_keys(
    dh1: &[u8; KEY_BYTES],
    dh2: &[u8; KEY_BYTES],
    dh3: &[u8; KEY_BYTES],
    params: &HandshakeParams,
) -> Result<SessionKeys, CryptoError> {
    let mut ikm = Zeroizing::new([0u8; KEY_BYTES * 3]);
    ikm[0..32].copy_from_slice(dh1);
    ikm[32..64].copy_from_slice(dh2);
    ikm[64..96].copy_from_slice(dh3);

    let mut session_id = [0u8; SESSION_ID_BYTES];
    session_id[0..16].copy_from_slice(&params.client_nonce);
    session_id[16..32].copy_from_slice(&params.host_nonce);

    let mut salt_input = Vec::with_capacity(
        SESSION_ID_BYTES + 16 + params.host_core_id.len() + params.device_id.len() + KEY_BYTES * 4,
    );
    salt_input.extend_from_slice(&session_id);
    push_lp(&mut salt_input, params.host_core_id.as_bytes())?;
    push_lp(&mut salt_input, params.device_id.as_bytes())?;
    salt_input.extend_from_slice(&params.client_id_pub);
    salt_input.extend_from_slice(&params.host_id_pub);
    salt_input.extend_from_slice(&params.client_eph_pub);
    salt_input.extend_from_slice(&params.host_eph_pub);
    let salt = Sha256::digest(&salt_input);

    let info_c2h = build_hkdf_info("c2h", &params.host_core_id, &params.device_id, &session_id);
    let info_h2c = build_hkdf_info("h2c", &params.host_core_id, &params.device_id, &session_id);

    let hk = Hkdf::<Sha256>::new(Some(&salt), &*ikm);
    let mut c2h_key = [0u8; KEY_BYTES];
    let mut h2c_key = [0u8; KEY_BYTES];
    hk.expand(&info_c2h, &mut c2h_key)
        .map_err(|_| CryptoError::InvalidKeyLength)?;
    hk.expand(&info_h2c, &mut h2c_key)
        .map_err(|_| CryptoError::InvalidKeyLength)?;

    let confirm_host = compute_confirm_mac(&h2c_key, b"confirm-host", &session_id)?;
    let confirm_client = compute_confirm_mac(&c2h_key, b"confirm-client", &session_id)?;

    Ok(SessionKeys {
        session_id,
        c2h_key,
        h2c_key,
        confirm_host,
        confirm_client,
    })
}

fn build_hkdf_info(
    dir: &str,
    host_core_id: &str,
    device_id: &str,
    session_id: &[u8; 32],
) -> Vec<u8> {
    let prefix = format!("{SUITE_V2}|{dir}|{host_core_id}|{device_id}|");
    let mut info = Vec::with_capacity(prefix.len() + SESSION_ID_BYTES);
    info.extend_from_slice(prefix.as_bytes());
    info.extend_from_slice(session_id);
    info
}

fn compute_confirm_mac(
    key: &[u8; KEY_BYTES],
    label: &[u8],
    session_id: &[u8; SESSION_ID_BYTES],
) -> Result<[u8; KEY_BYTES], CryptoError> {
    let mut mac = HmacSha256::new_from_slice(key).map_err(|_| CryptoError::InvalidKeyLength)?;
    mac.update(label);
    mac.update(session_id);
    let out = mac.finalize().into_bytes();
    out.as_slice()
        .try_into()
        .map_err(|_| CryptoError::InvalidKeyLength)
}

fn verify_confirm_mac(
    key: &[u8; KEY_BYTES],
    label: &[u8],
    session_id: &[u8; SESSION_ID_BYTES],
    received: &[u8; KEY_BYTES],
) -> Result<(), CryptoError> {
    let mut mac = HmacSha256::new_from_slice(key).map_err(|_| CryptoError::InvalidKeyLength)?;
    mac.update(label);
    mac.update(session_id);
    mac.verify_slice(received)
        .map_err(|_| CryptoError::AuthFailed)
}

pub(crate) fn push_lp(buf: &mut Vec<u8>, bytes: &[u8]) -> Result<(), CryptoError> {
    let len = u32::try_from(bytes.len())
        .map_err(|_| CryptoError::InvalidFrame("length-prefixed field exceeds u32".to_owned()))?;
    buf.extend_from_slice(&len.to_be_bytes());
    buf.extend_from_slice(bytes);
    Ok(())
}

impl crate::IdentityKeypair {
    /// Derives client-side `SessionKeys` using this identity keypair and an ephemeral keypair.
    pub fn derive_client_session(
        &self,
        client_eph: &Self,
        params: &HandshakeParams,
    ) -> Result<SessionKeys, CryptoError> {
        derive_session_keys_client(self.secret_bytes(), client_eph.secret_bytes(), params)
    }

    /// Derives host-side `SessionKeys` using this identity keypair and an ephemeral keypair.
    pub fn derive_host_session(
        &self,
        host_eph: &Self,
        params: &HandshakeParams,
    ) -> Result<SessionKeys, CryptoError> {
        derive_session_keys_host(self.secret_bytes(), host_eph.secret_bytes(), params)
    }
}
