//! E2EE v2 keypair generation (`gild-crypto`) and wire-compatible `dori://` URI parsing.

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use gild_crypto::{
    derive_session_keys_client, generate_nonce, verify_confirm_host, HandshakeParams,
    IdentityKeypair, SessionCipher, KEY_BYTES, SESSION_ID_BYTES, SUITE_V2,
};
use rand_core::{OsRng, RngCore};
use serde::Deserialize;
use serde_json::{json, Value};
use zeroize::Zeroizing;

use crate::http_client::{classify_http_error, HttpClient};
use crate::types::{GildClientError, GildKeypair};

const DIRECT_BOT_SCHEME: &str = "dori://";

/// Generates a fresh `gild-e2ee-v2` X25519 keypair and safety code via `gild-crypto`.
pub(crate) fn generate_e2ee_keypair() -> Result<GildKeypair, GildClientError> {
    let secret = generate_secret_key()?;
    let keypair = IdentityKeypair::from_secret_bytes(*secret);
    let public_bytes = keypair.public_bytes();
    if is_all_zero(&public_bytes) {
        return Err(crypto_err("generated public key is all zero"));
    }
    let secret_key_b64url = Zeroizing::new(URL_SAFE_NO_PAD.encode(*secret));
    Ok(GildKeypair {
        suite: SUITE_V2.to_owned(),
        public_key_b64url: keypair.public_b64url(),
        secret_key_b64url: (*secret_key_b64url).clone(),
        safety_code: IdentityKeypair::safety_code(&public_bytes),
    })
}

pub(crate) fn generate_secret_key() -> Result<Zeroizing<[u8; KEY_BYTES]>, GildClientError> {
    let mut secret = Zeroizing::new([0u8; KEY_BYTES]);
    OsRng
        .try_fill_bytes(&mut *secret)
        .map_err(|err| crypto_err(&format!("CSPRNG failed: {err}")))?;
    if is_all_zero(&*secret) {
        return Err(crypto_err("generated secret key is all zero"));
    }
    Ok(secret)
}

pub(crate) fn decode_fixed_secret(
    raw: &str,
    label: &str,
) -> Result<Zeroizing<[u8; KEY_BYTES]>, GildClientError> {
    let decoded = Zeroizing::new(
        URL_SAFE_NO_PAD
            .decode(raw.trim().as_bytes())
            .map_err(|_| crypto_err(&format!("invalid base64url {label}")))?,
    );
    let arr: [u8; KEY_BYTES] = decoded
        .as_slice()
        .try_into()
        .map_err(|_| crypto_err(&format!("{label} must decode to {KEY_BYTES} bytes")))?;
    Ok(Zeroizing::new(arr))
}

pub(crate) fn decode_fixed_bytes<const N: usize>(
    raw: &str,
    label: &str,
) -> Result<[u8; N], GildClientError> {
    let decoded = URL_SAFE_NO_PAD
        .decode(raw.trim().as_bytes())
        .map_err(|_| crypto_err(&format!("invalid base64url {label}")))?;
    decoded
        .as_slice()
        .try_into()
        .map_err(|_| crypto_err(&format!("{label} must decode to {N} bytes")))
}

pub(crate) fn is_all_zero(bytes: &[u8]) -> bool {
    bytes.iter().fold(0u8, |acc, &b| acc | b) == 0
}

pub(crate) fn ct_eq(left: &[u8], right: &[u8]) -> bool {
    if left.len() != right.len() {
        return false;
    }
    left.iter()
        .zip(right.iter())
        .fold(0u8, |acc, (&a, &b)| acc | (a ^ b))
        == 0
}

pub(crate) fn crypto_err(detail: &str) -> GildClientError {
    GildClientError::Crypto {
        detail: detail.to_owned(),
    }
}

pub(crate) fn decode_rpc_inner_response(plaintext: &[u8]) -> Result<Value, GildClientError> {
    let inner: Value = serde_json::from_slice(plaintext).map_err(|err| GildClientError::Decode {
        detail: format!("invalid decrypted RPC JSON: {err}"),
    })?;
    let status_u64 = inner
        .get("status")
        .and_then(Value::as_u64)
        .ok_or_else(|| GildClientError::Decode {
            detail: "decrypted RPC response missing numeric status".to_owned(),
        })?;
    let status = u16::try_from(status_u64)
        .ok()
        .filter(|s| (100..=599).contains(s))
        .ok_or_else(|| GildClientError::Decode {
            detail: "decrypted RPC response status out of HTTP range".to_owned(),
        })?;
    let body_text = inner
        .get("body")
        .and_then(Value::as_str)
        .ok_or_else(|| GildClientError::Decode {
            detail: "decrypted RPC response missing string body".to_owned(),
        })?;
    if status >= 400 {
        return Err(classify_http_error(status, body_text));
    }
    serde_json::from_str::<Value>(body_text).map_err(|err| GildClientError::Decode {
        detail: format!("invalid JSON inside decrypted RPC body: {err}"),
    })
}

pub(crate) struct EstablishedSession {
    pub(crate) session_id: [u8; SESSION_ID_BYTES],
    pub(crate) cipher: SessionCipher,
    pub(crate) safety_code: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct E2eeHelloAck {
    #[serde(rename = "type")]
    msg_type: String,
    v: String,
    host_core_id: String,
    device_id: String,
    host_id_pub: String,
    host_eph_pub: String,
    host_nonce: String,
    session_id: String,
    confirm_host: String,
}

pub(crate) fn perform_handshake(
    http: &HttpClient,
    client_secret_b64url: &str,
    device_id: &str,
    host_core_id: &str,
    pinned_host_pub_b64url: &str,
) -> Result<EstablishedSession, GildClientError> {
    let device_id = require_non_empty(device_id, "device_id")?;
    let host_core_id = require_non_empty(host_core_id, "host_core_id")?;
    let client_secret = decode_fixed_secret(client_secret_b64url, "client_secret_b64url")?;
    if is_all_zero(&*client_secret) {
        return Err(crypto_err("client secret must not be all zero"));
    }
    let pinned_host_pub =
        decode_fixed_bytes::<KEY_BYTES>(pinned_host_pub_b64url, "pinned_host_pub_b64url")?;
    if is_all_zero(&pinned_host_pub) {
        return Err(crypto_err("pinned host public key must not be all zero"));
    }

    let client_id = IdentityKeypair::from_secret_bytes(*client_secret);
    let client_eph_secret = generate_secret_key()?;
    let client_eph = IdentityKeypair::from_secret_bytes(*client_eph_secret);
    let client_id_pub = client_id.public_bytes();
    let client_eph_pub = client_eph.public_bytes();
    if is_all_zero(&client_id_pub) || is_all_zero(&client_eph_pub) {
        return Err(crypto_err("client public key must not be all zero"));
    }
    let client_nonce = generate_nonce();
    let hello = json!({
        "type": "e2ee_hello",
        "v": SUITE_V2,
        "hostCoreId": host_core_id,
        "deviceId": device_id,
        "clientIdPub": client_id.public_b64url(),
        "clientEphPub": client_eph.public_b64url(),
        "clientNonce": URL_SAFE_NO_PAD.encode(client_nonce),
    });
    let ack_val = http.post_json("/api/e2ee/handshake", &hello)?;
    let ack: E2eeHelloAck = serde_json::from_value(ack_val)
        .map_err(|err| crypto_err(&format!("invalid e2ee_hello_ack: {err}")))?;
    if ack.msg_type != "e2ee_hello_ack" || ack.v != SUITE_V2 {
        return Err(crypto_err("expected gild-e2ee-v2 e2ee_hello_ack"));
    }
    if ack.host_core_id != host_core_id || ack.device_id != device_id {
        return Err(crypto_err("e2ee_hello_ack identity mismatch"));
    }
    let host_id_pub = decode_fixed_bytes::<KEY_BYTES>(&ack.host_id_pub, "hostIdPub")?;
    if !ct_eq(&host_id_pub, &pinned_host_pub) {
        return Err(crypto_err("hostIdPub does not match pinned host key"));
    }
    let host_eph_pub = decode_fixed_bytes::<KEY_BYTES>(&ack.host_eph_pub, "hostEphPub")?;
    if is_all_zero(&host_eph_pub) {
        return Err(crypto_err("hostEphPub must not be all zero"));
    }
    let host_nonce = decode_fixed_bytes::<16>(&ack.host_nonce, "hostNonce")?;
    let ack_session_id = decode_fixed_bytes::<SESSION_ID_BYTES>(&ack.session_id, "sessionId")?;
    let ack_confirm_host = decode_fixed_bytes::<KEY_BYTES>(&ack.confirm_host, "confirmHost")?;

    let params = HandshakeParams {
        host_core_id: host_core_id.to_owned(),
        device_id: device_id.to_owned(),
        host_id_pub,
        client_id_pub,
        host_eph_pub,
        client_eph_pub,
        client_nonce,
        host_nonce,
    };
    let keys = derive_session_keys_client(&client_secret, &client_eph_secret, &params)
        .map_err(|err| crypto_err(&err.to_string()))?;
    if !ct_eq(&keys.session_id, &ack_session_id) {
        return Err(crypto_err("e2ee_hello_ack sessionId mismatch"));
    }
    verify_confirm_host(&keys, &ack_confirm_host)
        .map_err(|err| crypto_err(&format!("confirmHost verification failed: {err}")))?;

    let session_id = keys.session_id;
    let cipher = SessionCipher::new(host_core_id.to_owned(), device_id.to_owned(), keys);
    Ok(EstablishedSession {
        session_id,
        cipher,
        safety_code: IdentityKeypair::safety_code(&host_id_pub),
    })
}

fn require_non_empty<'a>(raw: &'a str, label: &str) -> Result<&'a str, GildClientError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(GildClientError::InvalidInput {
            detail: format!("{label} must not be empty"),
        });
    }
    Ok(trimmed)
}

/// Parses a `dori://<target>[/...]` DirectBot wire URI and returns the validated target host.
pub(crate) fn parse_direct_bot_uri(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let prefix = trimmed.get(..DIRECT_BOT_SCHEME.len())?;
    if !prefix.eq_ignore_ascii_case(DIRECT_BOT_SCHEME) {
        return None;
    }
    let remainder = &trimmed[DIRECT_BOT_SCHEME.len()..];
    let target = remainder.split(['/', '?', '#']).next().unwrap_or("").trim();
    if target.is_empty()
        || target.starts_with('.')
        || target.ends_with('.')
        || target.contains("..")
        || !target
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
    {
        return None;
    }
    Some(target.to_owned())
}
