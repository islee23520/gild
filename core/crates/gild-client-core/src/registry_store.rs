//! Process-wide serialized persistence for durable `0600` `SessionRegistry` files.

use std::fs;
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use gild_crypto::{SessionRegistry, SESSION_ID_BYTES};

use crate::e2ee::crypto_err;
use crate::types::GildClientError;

static REGISTRY_COMMIT_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

pub(crate) fn validate_registry_path(registry_path: &str) -> Result<PathBuf, GildClientError> {
    if registry_path.trim().is_empty()
        || registry_path.contains('\0')
        || registry_path.ends_with('/')
        || registry_path.ends_with('\\')
    {
        return Err(GildClientError::InvalidInput {
            detail: "registry_path must be a non-empty file path".to_owned(),
        });
    }
    let path = PathBuf::from(registry_path);
    if path.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err(GildClientError::InvalidInput {
            detail: "registry_path must not contain parent directory traversal".to_owned(),
        });
    }
    Ok(path)
}

pub(crate) fn load_or_init_registry(path: &Path) -> Result<SessionRegistry, GildClientError> {
    match fs::symlink_metadata(path) {
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(SessionRegistry::new()),
        Err(err) => Err(crypto_err(&format!("stat session registry: {err}"))),
        Ok(meta) if meta.file_type().is_symlink() => {
            Err(crypto_err("session registry path must not be a symlink"))
        }
        Ok(meta) if !meta.is_file() => {
            Err(crypto_err("session registry path must be a regular file"))
        }
        Ok(_) => SessionRegistry::load_from_path(path)
            .map_err(|err| crypto_err(&format!("load session registry: {err}"))),
    }
}

/// Serializes read-modify-write commits across all overlapping `GildClient` instances
/// (including case-insensitive, missing-parent, and symlink path aliases).
pub(crate) fn commit_session_id(
    path: &Path,
    session_id: [u8; SESSION_ID_BYTES],
) -> Result<SessionRegistry, GildClientError> {
    let lock = REGISTRY_COMMIT_LOCK.get_or_init(|| Mutex::new(()));
    let _guard = lock
        .lock()
        .map_err(|_| crypto_err("session registry commit lock poisoned"))?;
    let mut registry = load_or_init_registry(path)?;
    registry
        .register_session(session_id)
        .map_err(|err| crypto_err(&err.to_string()))?;
    registry
        .save_to_path(path)
        .map_err(|err| crypto_err(&format!("persist session registry: {err}")))?;
    Ok(registry)
}
