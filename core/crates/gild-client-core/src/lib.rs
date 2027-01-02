//! Shared cross-platform mobile core for Gild iOS and Android clients.

#![forbid(unsafe_code)]

mod e2ee;
mod e2ee_session;
mod grouping;
mod http_client;
mod parse;
mod registry_store;
mod types;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use e2ee_session::E2eeSessionState;
use http_client::{percent_encode_query, HttpClient};
use serde_json::{json, Value};
pub use types::{
    GildChatTurn, GildClientError, GildDagNode, GildDagRun, GildHealth, GildKeypair, GildSession,
    GildSpaceGroup, GildStateSnapshot,
};

uniffi::setup_scaffolding!();

/// Thread-safe UniFFI client exposing Gild RPC, grouping, E2EE v2 session transport, and URI helpers.
#[derive(Debug, uniffi::Object)]
pub struct GildClient {
    http: HttpClient,
    e2ee_required: AtomicBool,
    e2ee: E2eeSessionState,
}

#[uniffi::export]
impl GildClient {
    /// Creates a new client targeting `base_url` with an optional bearer token.
    #[uniffi::constructor]
    pub fn new(base_url: String, bearer_token: Option<String>) -> Result<Arc<Self>, GildClientError> {
        let http = HttpClient::new(&base_url, bearer_token.as_deref())?;
        Ok(Arc::new(Self {
            http,
            e2ee_required: AtomicBool::new(false),
            e2ee: E2eeSessionState::new(),
        }))
    }

    /// Creates a client backed by a durable `0600` `SessionRegistry` file at `registry_path`.
    #[uniffi::constructor]
    pub fn new_with_storage(
        base_url: String,
        bearer_token: Option<String>,
        registry_path: String,
    ) -> Result<Arc<Self>, GildClientError> {
        let http = HttpClient::new(&base_url, bearer_token.as_deref())?;
        let e2ee = E2eeSessionState::with_registry_path(&registry_path)?;
        Ok(Arc::new(Self {
            http,
            e2ee_required: AtomicBool::new(false),
            e2ee,
        }))
    }

    /// Calls `GET /api/health` and arms fail-closed `e2ee_required` if advertised by the server.
    pub fn health(&self) -> Result<GildHealth, GildClientError> {
        let value = self.http.get_json("/api/health")?;
        let health = parse::parse_health(&value)?;
        if health.require_e2ee {
            self.e2ee_required.store(true, Ordering::Release);
        }
        Ok(health)
    }

    /// Explicitly enables or disables fail-closed E2EE v2 enforcement for tenant RPCs.
    pub fn set_e2ee_required(&self, required: bool) {
        self.e2ee_required.store(required, Ordering::Release);
    }

    /// Negotiates a fresh ephemeral `gild-e2ee-v2` session via `POST /api/e2ee/handshake`,
    /// verifies the pinned host key and `confirmHost` MAC, and returns the host safety code.
    pub fn establish_e2ee_session(
        &self,
        client_secret_b64url: String,
        device_id: String,
        host_core_id: String,
        pinned_host_pub_b64url: String,
    ) -> Result<String, GildClientError> {
        self.e2ee.establish(
            &self.http,
            &client_secret_b64url,
            &device_id,
            &host_core_id,
            &pinned_host_pub_b64url,
        )
    }

    /// Clears the active E2EE v2 session keys without disarming `e2ee_required`.
    pub fn clear_e2ee_session(&self) {
        self.e2ee.clear();
    }

    /// Returns `true` when an authenticated E2EE v2 session is currently configured.
    pub fn is_e2ee_active(&self) -> bool {
        self.e2ee.is_active()
    }

    /// Seals `plaintext_json` as a `gild-e2ee-v2` `rpc_req` JSON envelope bound to `aad`.
    pub fn encrypt_rpc_envelope(
        &self,
        plaintext_json: String,
        aad: String,
    ) -> Result<String, GildClientError> {
        self.e2ee.encrypt_envelope(&plaintext_json, &aad)
    }

    /// Authenticates and decrypts a `gild-e2ee-v2` `rpc_res` JSON envelope bound to `aad`.
    pub fn decrypt_rpc_envelope(
        &self,
        envelope_json: String,
        aad: String,
    ) -> Result<String, GildClientError> {
        self.e2ee.decrypt_envelope(&envelope_json, &aad)
    }

    /// Calls `GET /api/state` and returns normalized sessions plus space groups.
    pub fn fetch_state(&self) -> Result<GildStateSnapshot, GildClientError> {
        let value = self.rpc_get("/api/state")?;
        parse::parse_state_snapshot(&value)
    }

    /// Calls `GET /api/chat` for a session ID and returns up to `limit` turns.
    pub fn fetch_chat(
        &self,
        session_id: String,
        limit: u32,
    ) -> Result<Vec<GildChatTurn>, GildClientError> {
        let trimmed = session_id.trim();
        if trimmed.is_empty() {
            return Err(GildClientError::InvalidInput {
                detail: "session_id must not be empty".to_owned(),
            });
        }
        let encoded = percent_encode_query(trimmed);
        let path = if limit > 0 {
            format!("/api/chat?address={encoded}&limit={limit}&maxTurns={limit}")
        } else {
            format!("/api/chat?address={encoded}")
        };
        let value = self.rpc_get(&path)?;
        Ok(parse::parse_chat_turns(&value))
    }

    /// Calls `POST /api/send` with `{ address, text }`.
    pub fn send_message(&self, session_id: String, text: String) -> Result<bool, GildClientError> {
        let trimmed = session_id.trim();
        if trimmed.is_empty() {
            return Err(GildClientError::InvalidInput {
                detail: "session_id must not be empty".to_owned(),
            });
        }
        let payload = json!({
            "address": trimmed,
            "text": text,
        });
        let value = self.rpc_post("/api/send", &payload)?;
        parse_ok_ack(&value)
    }

    /// Calls `POST /api/keys` with `{ address, keys: [keys] }`.
    pub fn send_keys(&self, session_id: String, keys: String) -> Result<bool, GildClientError> {
        let trimmed = session_id.trim();
        if trimmed.is_empty() || keys.is_empty() {
            return Err(GildClientError::InvalidInput {
                detail: "session_id and keys must not be empty".to_owned(),
            });
        }
        let payload = json!({
            "address": trimmed,
            "keys": [keys],
        });
        let value = self.rpc_post("/api/keys", &payload)?;
        parse_ok_ack(&value)
    }

    /// Calls `GET /api/dags` and returns normalized DAG runs.
    pub fn fetch_dags(&self) -> Result<Vec<GildDagRun>, GildClientError> {
        let value = self.rpc_get("/api/dags")?;
        Ok(parse::parse_dags(&value))
    }

    /// Groups sessions deterministically by normalized space/workspace name.
    pub fn group_sessions_by_space(&self, sessions: Vec<GildSession>) -> Vec<GildSpaceGroup> {
        grouping::group_sessions_by_space(&sessions)
    }

    /// Generates a fresh `gild-e2ee-v2` X25519 identity keypair via `gild-crypto`.
    pub fn generate_e2ee_keypair(&self) -> Result<GildKeypair, GildClientError> {
        e2ee::generate_e2ee_keypair()
    }

    /// Parses a wire-compatible `dori://` DirectBot URI and returns its target host token.
    pub fn parse_direct_bot_uri(&self, uri: String) -> Option<String> {
        e2ee::parse_direct_bot_uri(&uri)
    }
}

impl GildClient {
    fn rpc_get(&self, path_and_query: &str) -> Result<Value, GildClientError> {
        let required = self.e2ee_required.load(Ordering::Acquire);
        if let Some(prepared) = self.e2ee.prepare_rpc("GET", path_and_query, None, required)? {
            return self.send_prepared_rpc(&prepared);
        }
        self.http.get_json(path_and_query)
    }

    fn rpc_post(&self, path: &str, body: &Value) -> Result<Value, GildClientError> {
        let required = self.e2ee_required.load(Ordering::Acquire);
        let body_str = serde_json::to_string(body).map_err(|err| GildClientError::Decode {
            detail: format!("serialize request body: {err}"),
        })?;
        if let Some(prepared) = self
            .e2ee
            .prepare_rpc("POST", path, Some(&body_str), required)?
        {
            return self.send_prepared_rpc(&prepared);
        }
        self.http.post_json(path, body)
    }

    fn send_prepared_rpc(
        &self,
        prepared: &e2ee_session::PreparedRpc,
    ) -> Result<Value, GildClientError> {
        let env_val =
            serde_json::to_value(&prepared.envelope).map_err(|err| GildClientError::Decode {
                detail: format!("serialize E2EE envelope: {err}"),
            })?;
        let outer = self
            .http
            .post_json("/api/e2ee/rpc", &json!({ "e2ee": env_val }))?;
        self.e2ee.open_rpc_http_response(prepared, &outer)
    }
}

fn parse_ok_ack(resp: &Value) -> Result<bool, GildClientError> {
    resp.get("ok")
        .and_then(Value::as_bool)
        .ok_or_else(|| GildClientError::Decode {
            detail: "missing boolean ok acknowledgement".to_owned(),
        })
}
