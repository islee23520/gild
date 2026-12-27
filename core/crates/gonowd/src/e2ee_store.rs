use std::collections::HashMap;
use std::path::Path;
use std::sync::{Mutex, MutexGuard};

use gonow_crypto::{SessionCipher, SessionRegistry, SESSION_ID_BYTES};

use crate::e2ee_media::{MediaDownloadEntry, MediaUploadEntry};

pub const MAX_LIVE_SESSIONS: usize = 128;

pub(crate) struct LiveSession {
    pub(crate) device_id: String,
    pub(crate) cipher: SessionCipher,
    pub(crate) next_h2c_seq: u64,
    pub(crate) created_order: u64,
    pub(crate) last_used: u64,
}

pub(crate) struct SessionStore {
    pub(crate) registry: SessionRegistry,
    pub(crate) sessions: HashMap<[u8; SESSION_ID_BYTES], LiveSession>,
    pub(crate) media_uploads: HashMap<([u8; SESSION_ID_BYTES], String), MediaUploadEntry>,
    pub(crate) media_downloads: HashMap<([u8; SESSION_ID_BYTES], String), MediaDownloadEntry>,
    pub(crate) order_seq: u64,
}

pub(crate) fn next_order(seq: &mut u64) -> u64 {
    *seq = seq.saturating_add(1);
    *seq
}

pub(crate) fn remove_session_entries(guard: &mut SessionStore, sid: [u8; SESSION_ID_BYTES]) {
    guard.sessions.remove(&sid);
    guard.media_uploads.retain(|(msid, _), _| *msid != sid);
    guard.media_downloads.retain(|(msid, _), _| *msid != sid);
}

pub(crate) fn evict_sessions_if_full(guard: &mut SessionStore) {
    let revoked: Vec<[u8; SESSION_ID_BYTES]> = guard
        .sessions
        .iter()
        .filter(|(_, s)| guard.registry.is_revoked(&s.device_id))
        .map(|(sid, _)| *sid)
        .collect();
    for sid in revoked {
        remove_session_entries(guard, sid);
    }
    while guard.sessions.len() >= MAX_LIVE_SESSIONS {
        let Some(oldest_sid) = guard
            .sessions
            .iter()
            .min_by_key(|(_, s)| s.last_used)
            .map(|(sid, _)| *sid)
        else {
            break;
        };
        remove_session_entries(guard, oldest_sid);
    }
}

pub(crate) fn lock_store(store: &Mutex<SessionStore>) -> MutexGuard<'_, SessionStore> {
    match store.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    }
}

pub(crate) fn persist_registry(registry: &SessionRegistry, path: &Path) {
    if let Err(err) = registry.save_to_path(path) {
        tracing::warn!(%err, "failed to persist e2ee-v2 session registry");
    }
}
