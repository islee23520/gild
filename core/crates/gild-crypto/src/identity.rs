//! Persistent X25519 identity keypair storage and safety code formatting.

use std::fmt;
use std::io::ErrorKind;
use std::path::Path;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use x25519_dalek::{PublicKey, StaticSecret};
use zeroize::{ZeroizeOnDrop, Zeroizing};

use crate::storage::{read_private_file, write_private_file_atomic};
use crate::{ct_eq, CryptoError, KEY_BYTES, SUITE_V2};

#[derive(Serialize, Deserialize, ZeroizeOnDrop)]
struct PersistedIdentity {
    #[zeroize(skip)]
    suite: String,
    #[serde(rename = "priv")]
    priv_b64url: String,
    #[zeroize(skip)]
    #[serde(rename = "pub")]
    pub_b64url: String,
}

/// Persistent X25519 identity keypair, zeroized on drop.
#[derive(ZeroizeOnDrop)]
pub struct IdentityKeypair {
    secret: [u8; KEY_BYTES],
    #[zeroize(skip)]
    public: [u8; KEY_BYTES],
}

impl fmt::Debug for IdentityKeypair {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("IdentityKeypair")
            .field("secret", &"[REDACTED]")
            .field("safety_code", &Self::safety_code(&self.public))
            .finish()
    }
}

impl IdentityKeypair {
    /// Generates a fresh X25519 keypair from OS CSPRNG entropy.
    #[must_use]
    pub fn generate() -> Self {
        let mut secret = Zeroizing::new([0u8; KEY_BYTES]);
        OsRng.fill_bytes(&mut *secret);
        Self::from_secret_bytes(*secret)
    }

    #[must_use]
    pub fn from_secret_bytes(secret: [u8; KEY_BYTES]) -> Self {
        let static_secret = StaticSecret::from(secret);
        let public = PublicKey::from(&static_secret).to_bytes();
        Self { secret, public }
    }

    #[must_use]
    pub fn public_bytes(&self) -> [u8; KEY_BYTES] {
        self.public
    }

    #[must_use]
    pub fn public_b64url(&self) -> String {
        URL_SAFE_NO_PAD.encode(self.public)
    }

    /// Formats uppercase `XXXX-XXXX-XXXX` safety code from `SHA-256(pub_key)[..6]`.
    #[must_use]
    pub fn safety_code(pub_key: &[u8; KEY_BYTES]) -> String {
        let digest = Sha256::digest(pub_key);
        format!(
            "{:02X}{:02X}-{:02X}{:02X}-{:02X}{:02X}",
            digest[0], digest[1], digest[2], digest[3], digest[4], digest[5]
        )
    }

    /// Saves the keypair atomically with `0600` permissions on Unix.
    pub fn save_to_path(&self, path: &Path) -> Result<(), CryptoError> {
        let priv_b64 = Zeroizing::new(URL_SAFE_NO_PAD.encode(self.secret));
        let record = PersistedIdentity {
            suite: SUITE_V2.to_owned(),
            priv_b64url: (*priv_b64).clone(),
            pub_b64url: self.public_b64url(),
        };
        let mut json = Zeroizing::new(
            serde_json::to_vec(&record)
                .map_err(|err| CryptoError::Storage(format!("serialize identity: {err}")))?,
        );
        json.push(b'\n');
        write_private_file_atomic(path, &json)
    }

    /// Loads a keypair from disk, enforcing `0600` permissions on Unix.
    pub fn load_from_path(path: &Path) -> Result<Self, CryptoError> {
        let raw = read_private_file(path)?;
        let record: PersistedIdentity = serde_json::from_slice(&raw)
            .map_err(|err| CryptoError::Storage(format!("parse identity: {err}")))?;
        if record.suite != SUITE_V2 {
            return Err(CryptoError::InvalidFrame(format!(
                "unsupported identity suite: {}",
                record.suite
            )));
        }
        let secret_vec = Zeroizing::new(
            URL_SAFE_NO_PAD
                .decode(record.priv_b64url.as_bytes())
                .map_err(|_| CryptoError::InvalidKeyLength)?,
        );
        let secret_arr: [u8; KEY_BYTES] = secret_vec
            .as_slice()
            .try_into()
            .map_err(|_| CryptoError::InvalidKeyLength)?;
        let secret = Zeroizing::new(secret_arr);
        let keypair = Self::from_secret_bytes(*secret);

        let pub_vec = URL_SAFE_NO_PAD
            .decode(record.pub_b64url.as_bytes())
            .map_err(|_| CryptoError::InvalidKeyLength)?;
        let expected_pub: [u8; KEY_BYTES] = pub_vec
            .as_slice()
            .try_into()
            .map_err(|_| CryptoError::InvalidKeyLength)?;
        if !ct_eq(&keypair.public, &expected_pub) {
            return Err(CryptoError::AuthFailed);
        }
        Ok(keypair)
    }

    /// Loads an existing identity keypair or creates and persists one with `0600` permissions.
    pub fn load_or_create(path: &Path) -> Result<Self, CryptoError> {
        match std::fs::symlink_metadata(path) {
            Ok(_) => Self::load_from_path(path),
            Err(err) if err.kind() == ErrorKind::NotFound => {
                let keypair = Self::generate();
                keypair.save_to_path(path)?;
                Ok(keypair)
            }
            Err(err) => Err(CryptoError::Storage(format!("stat identity path: {err}"))),
        }
    }

    pub(crate) fn secret_bytes(&self) -> &[u8; KEY_BYTES] {
        &self.secret
    }
}
