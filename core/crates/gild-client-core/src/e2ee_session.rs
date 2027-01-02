//! Authenticated `gild-e2ee-v2` session state and encrypted `/api/e2ee/rpc` framing.

use std::path::PathBuf;
use std::sync::Mutex;

use gild_crypto::{Direction, Envelope, FrameKind, SessionCipher, SessionRegistry, SESSION_ID_BYTES};
use serde_json::{json, Value};

use crate::e2ee::{crypto_err, decode_rpc_inner_response, perform_handshake};
use crate::http_client::HttpClient;
use crate::registry_store;
use crate::types::GildClientError;

#[derive(Debug)]
struct E2eeSession {
    session_id: [u8; SESSION_ID_BYTES],
    cipher: SessionCipher,
    next_c2h_seq: u64,
}

#[derive(Debug)]
struct E2eeState {
    registry: SessionRegistry,
    active: Option<E2eeSession>,
}

#[derive(Debug)]
pub(crate) struct E2eeSessionState {
    registry_path: Option<PathBuf>,
    inner: Mutex<E2eeState>,
}

pub(crate) struct PreparedRpc {
    pub(crate) session_id: [u8; SESSION_ID_BYTES],
    pub(crate) stream_id: String,
    pub(crate) envelope: Envelope,
}

impl E2eeSessionState {
    pub(crate) fn new() -> Self {
        Self {
            registry_path: None,
            inner: Mutex::new(E2eeState {
                registry: SessionRegistry::new(),
                active: None,
            }),
        }
    }

    pub(crate) fn with_registry_path(registry_path: &str) -> Result<Self, GildClientError> {
        let path = registry_store::validate_registry_path(registry_path)?;
        let registry = registry_store::load_or_init_registry(&path)?;
        Ok(Self {
            registry_path: Some(path),
            inner: Mutex::new(E2eeState {
                registry,
                active: None,
            }),
        })
    }

    pub(crate) fn establish(
        &self,
        http: &HttpClient,
        client_secret_b64url: &str,
        device_id: &str,
        host_core_id: &str,
        pinned_host_pub_b64url: &str,
    ) -> Result<String, GildClientError> {
        let established = perform_handshake(
            http,
            client_secret_b64url,
            device_id,
            host_core_id,
            pinned_host_pub_b64url,
        )?;
        let mut guard = self.lock_state()?;
        // Register after key confirmation so rejected handshakes cannot perturb state or replay table.
        guard
            .registry
            .register_session(established.session_id)
            .map_err(|err| crypto_err(&err.to_string()))?;
        if let Some(path) = self.registry_path.as_deref() {
            // Keep session_id burned in memory (already seen on the wire) and never activate until persisted.
            let latest_registry = registry_store::commit_session_id(path, established.session_id)?;
            guard.registry = latest_registry;
        }
        guard.active = Some(E2eeSession {
            session_id: established.session_id,
            cipher: established.cipher,
            next_c2h_seq: 1,
        });
        Ok(established.safety_code)
    }

    pub(crate) fn clear(&self) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.active = None;
        }
    }

    pub(crate) fn is_active(&self) -> bool {
        self.inner.lock().map(|guard| guard.active.is_some()).unwrap_or(false)
    }

    pub(crate) fn encrypt_envelope(&self, plaintext_json: &str, aad: &str) -> Result<String, GildClientError> {
        let mut guard = self.lock_state()?;
        let session = guard.active.as_mut().ok_or_else(|| E2eeSessionState::missing_session())?;
        let envelope = seal_next_rpc(session, aad, plaintext_json.as_bytes())?;
        serde_json::to_string(&envelope).map_err(|err| GildClientError::Decode {
            detail: format!("serialize E2EE envelope: {err}"),
        })
    }

    pub(crate) fn decrypt_envelope(&self, envelope_json: &str, aad: &str) -> Result<String, GildClientError> {
        let envelope: Envelope = serde_json::from_str(envelope_json)
            .map_err(|err| crypto_err(&format!("invalid E2EE v2 envelope: {err}")))?;
        let mut guard = self.lock_state()?;
        let plaintext = open_rpc_from_state(&mut guard, None, aad, &envelope)?;
        String::from_utf8(plaintext).map_err(|err| GildClientError::Decode {
            detail: format!("decrypted RPC payload is not valid UTF-8: {err}"),
        })
    }

    pub(crate) fn prepare_rpc(
        &self,
        method: &str,
        path: &str,
        body: Option<&str>,
        e2ee_required: bool,
    ) -> Result<Option<PreparedRpc>, GildClientError> {
        let mut guard = self.lock_state()?;
        let Some(session) = guard.active.as_mut() else {
            if e2ee_required {
                return Err(GildClientError::E2eeRequired {
                    detail: "active E2EE v2 session required before sending RPC".to_owned(),
                });
            }
            return Ok(None);
        };
        let inner = match body {
            Some(body_str) => json!({ "method": method, "path": path, "body": body_str }),
            None => json!({ "method": method, "path": path }),
        };
        let plaintext = serde_json::to_vec(&inner).map_err(|err| GildClientError::Decode {
            detail: format!("serialize inner RPC request: {err}"),
        })?;
        let stream_id = format!("rpc_{}", session.next_c2h_seq);
        let session_id = session.session_id;
        let envelope = seal_next_rpc(session, &stream_id, &plaintext)?;
        Ok(Some(PreparedRpc {
            session_id,
            stream_id,
            envelope,
        }))
    }

    pub(crate) fn open_rpc_http_response(
        &self,
        prepared: &PreparedRpc,
        outer: &Value,
    ) -> Result<Value, GildClientError> {
        let Some(env_val) = outer.get("e2ee") else {
            return Err(GildClientError::E2eeRequired {
                detail: "server returned unencrypted RPC response".to_owned(),
            });
        };
        if outer.get("ok").and_then(Value::as_bool) != Some(true) || !env_val.is_object() {
            return Err(GildClientError::E2eeRequired {
                detail: "missing authenticated E2EE v2 response envelope".to_owned(),
            });
        }
        let envelope: Envelope = serde_json::from_value(env_val.clone())
            .map_err(|err| crypto_err(&format!("invalid E2EE v2 response envelope: {err}")))?;
        let mut guard = self.lock_state()?;
        let plaintext = open_rpc_from_state(
            &mut guard,
            Some(&prepared.session_id),
            &prepared.stream_id,
            &envelope,
        )?;
        decode_rpc_inner_response(&plaintext)
    }

    fn lock_state(&self) -> Result<std::sync::MutexGuard<'_, E2eeState>, GildClientError> {
        self.inner
            .lock()
            .map_err(|_| crypto_err("E2EE session lock poisoned"))
    }

    fn missing_session() -> GildClientError {
        GildClientError::E2eeRequired {
            detail: "no active E2EE v2 session".to_owned(),
        }
    }
}

fn seal_next_rpc(
    session: &mut E2eeSession,
    stream_id: &str,
    plaintext: &[u8],
) -> Result<Envelope, GildClientError> {
    let seq = session.next_c2h_seq;
    let envelope = session
        .cipher
        .seal_envelope(Direction::C2h, seq, FrameKind::RpcReq, stream_id, plaintext)
        .map_err(|err| crypto_err(&err.to_string()))?;
    session.next_c2h_seq = seq
        .checked_add(1)
        .ok_or_else(|| crypto_err("E2EE sequence number exhausted"))?;
    Ok(envelope)
}

fn open_rpc_from_state(
    state: &mut E2eeState,
    expected_sid: Option<&[u8; SESSION_ID_BYTES]>,
    expected_stream_id: &str,
    envelope: &Envelope,
) -> Result<Vec<u8>, GildClientError> {
    let E2eeState { active, registry } = state;
    let session = active.as_mut().ok_or_else(E2eeSessionState::missing_session)?;
    if let Some(sid) = expected_sid {
        if session.session_id != *sid {
            return Err(crypto_err("E2EE session changed while RPC was in flight"));
        }
    }
    if envelope.kind != FrameKind::RpcRes {
        return Err(crypto_err("expected rpc_res envelope kind"));
    }
    if envelope.stream_id != expected_stream_id {
        return Err(crypto_err("E2EE envelope stream_id mismatch"));
    }
    session
        .cipher
        .open_envelope(Direction::H2c, envelope, registry)
        .map_err(|err| crypto_err(&err.to_string()))
}
