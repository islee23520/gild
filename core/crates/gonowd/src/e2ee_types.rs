//! Wire-v2 E2EE handshake DTOs and base64url helpers.

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use gonow_crypto::CryptoError;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct E2eeHello {
    #[serde(rename = "type")]
    pub msg_type: String,
    pub v: String,
    pub host_core_id: String,
    pub device_id: String,
    pub client_id_pub: String,
    pub client_eph_pub: String,
    pub client_nonce: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct E2eeHelloAck {
    #[serde(rename = "type")]
    pub msg_type: String,
    pub v: String,
    pub host_core_id: String,
    pub device_id: String,
    pub host_id_pub: String,
    pub host_eph_pub: String,
    pub host_nonce: String,
    pub session_id: String,
    pub confirm_host: String,
}

pub(crate) struct HelloKeys {
    pub(crate) client_id_pub: [u8; 32],
    pub(crate) client_eph_pub: [u8; 32],
    pub(crate) client_nonce: [u8; 16],
}

pub(crate) fn parse_hello_keys(hello: &E2eeHello) -> Result<HelloKeys, CryptoError> {
    Ok(HelloKeys {
        client_id_pub: decode_fixed::<32>(&hello.client_id_pub, "clientIdPub")?,
        client_eph_pub: decode_fixed::<32>(&hello.client_eph_pub, "clientEphPub")?,
        client_nonce: decode_fixed::<16>(&hello.client_nonce, "clientNonce")?,
    })
}

pub(crate) fn decode_fixed<const N: usize>(
    encoded: &str,
    label: &str,
) -> Result<[u8; N], CryptoError> {
    let raw = URL_SAFE_NO_PAD
        .decode(encoded.trim().as_bytes())
        .map_err(|_| CryptoError::InvalidFrame(format!("invalid base64url {label}")))?;
    raw.as_slice()
        .try_into()
        .map_err(|_| CryptoError::InvalidFrame(format!("invalid {label} length")))
}
