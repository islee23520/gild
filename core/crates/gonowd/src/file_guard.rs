//! Guarded local file reads for `/api/artifact` and `/api/image` (blocks secrets, symlinks, FIFOs).

use std::fs::{self, File};
use std::io::Read;
use std::path::{Component, Path, PathBuf};

use gonow_crypto::MAX_MEDIA_TOTAL_BYTES;
use serde_json::json;

use crate::rpc_data::RpcResponse;
use crate::runtime::DaemonState;

pub const MAX_ARTIFACT_BYTES: u64 = 2 * 1024 * 1024;
pub const MAX_IMAGE_BYTES: u64 = MAX_MEDIA_TOTAL_BYTES as u64;

const ALLOWED_IMAGE_EXTS: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico"];
const SENSITIVE_DIRS: &[&str] = &[".ssh", ".gnupg", ".aws", ".kube"];
const SENSITIVE_FILES: &[&str] = &[
    ".env",
    "e2ee-v2-identity.json",
    "e2ee-v2-registry.json",
    "config.json",
    "local-control-secret",
    "id_rsa",
    "id_ed25519",
    "id_ecdsa",
    "id_dsa",
];

pub(crate) fn read_guarded_artifact(state: &DaemonState, raw_path: &str) -> RpcResponse {
    let canon = match validate_and_canonicalize(state, raw_path, false) {
        Ok(p) => p,
        Err(resp) => return resp,
    };
    let bytes = match read_regular_bounded(&canon, MAX_ARTIFACT_BYTES, "artifact_too_large") {
        Ok(b) => b,
        Err(resp) => return resp,
    };
    match String::from_utf8(bytes) {
        Ok(content) => RpcResponse::json(200, &json!({ "ok": true, "path": raw_path, "content": content })),
        Err(_) => RpcResponse::json(415, &json!({ "ok": false, "code": "invalid_utf8", "error": "artifact is not valid UTF-8" })),
    }
}

pub(crate) fn read_guarded_image(state: &DaemonState, raw_path: &str) -> RpcResponse {
    let canon = match validate_and_canonicalize(state, raw_path, true) {
        Ok(p) => p,
        Err(resp) => return resp,
    };
    match read_regular_bounded(&canon, MAX_IMAGE_BYTES, "media_limit_exceeded") {
        Ok(bytes) => RpcResponse::bytes(200, detect_image_mime(&canon), bytes),
        Err(resp) => resp,
    }
}

pub(crate) fn detect_image_mime(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        _ => "application/octet-stream",
    }
}

fn validate_and_canonicalize(
    state: &DaemonState,
    raw_path: &str,
    require_image_ext: bool,
) -> Result<PathBuf, RpcResponse> {
    if raw_path.is_empty() || raw_path.contains('\0') {
        return Err(RpcResponse::json(400, &json!({ "ok": false, "code": "invalid_path", "error": "invalid path" })));
    }
    let raw = Path::new(raw_path);
    if is_denied_prefix(raw, &state.config.config_dir)
        || is_denied_prefix(raw, &state.config.data_dir)
        || is_sensitive_component_path(raw)
    {
        return Err(forbidden_response());
    }
    let canon = match fs::canonicalize(raw) {
        Ok(p) => p,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Err(RpcResponse::json(404, &json!({ "ok": false, "error": "file not found" })));
        }
        Err(err) if err.kind() == std::io::ErrorKind::PermissionDenied => {
            return Err(forbidden_response());
        }
        Err(err) => {
            return Err(RpcResponse::json(404, &json!({ "ok": false, "error": err.to_string() })));
        }
    };
    let canon_cfg = fs::canonicalize(&state.config.config_dir).unwrap_or_else(|_| state.config.config_dir.clone());
    let canon_data = fs::canonicalize(&state.config.data_dir).unwrap_or_else(|_| state.config.data_dir.clone());
    if canon.starts_with(&canon_cfg) || canon.starts_with(&canon_data) || is_sensitive_component_path(&canon) {
        return Err(forbidden_response());
    }
    if require_image_ext && !has_allowed_image_ext(&canon) {
        return Err(RpcResponse::json(403, &json!({ "ok": false, "code": "forbidden", "error": "unsupported image extension" })));
    }
    Ok(canon)
}

fn read_regular_bounded(path: &Path, max_bytes: u64, limit_code: &str) -> Result<Vec<u8>, RpcResponse> {
    let meta = fs::symlink_metadata(path).map_err(|_| {
        RpcResponse::json(404, &json!({ "ok": false, "error": "file not found" }))
    })?;
    if !meta.file_type().is_file() {
        return Err(RpcResponse::json(403, &json!({ "ok": false, "code": "forbidden", "error": "only regular files are allowed" })));
    }
    if meta.len() > max_bytes {
        return Err(RpcResponse::json(413, &json!({ "ok": false, "code": limit_code, "error": "file exceeds size limit" })));
    }
    let file = File::open(path).map_err(|err| {
        if err.kind() == std::io::ErrorKind::PermissionDenied {
            forbidden_response()
        } else {
            RpcResponse::json(404, &json!({ "ok": false, "error": err.to_string() }))
        }
    })?;
    let mut buf = Vec::new();
    let take_cap = max_bytes.saturating_add(1);
    file.take(take_cap).read_to_end(&mut buf).map_err(|err| {
        RpcResponse::json(500, &json!({ "ok": false, "error": err.to_string() }))
    })?;
    if u64::try_from(buf.len()).unwrap_or(u64::MAX) > max_bytes {
        return Err(RpcResponse::json(413, &json!({ "ok": false, "code": limit_code, "error": "file exceeds size limit" })));
    }
    Ok(buf)
}

fn is_denied_prefix(path: &Path, base: &Path) -> bool {
    let clean_base = fs::canonicalize(base).unwrap_or_else(|_| base.to_path_buf());
    path.starts_with(base) || path.starts_with(&clean_base)
}

fn is_sensitive_component_path(path: &Path) -> bool {
    for comp in path.components() {
        if let Component::Normal(part) = comp {
            let lower = part.to_string_lossy().to_ascii_lowercase();
            if SENSITIVE_DIRS.contains(&lower.as_str()) {
                return true;
            }
        }
    }
    let Some(name) = path.file_name().map(|n| n.to_string_lossy().to_ascii_lowercase()) else {
        return false;
    };
    SENSITIVE_FILES.contains(&name.as_str()) || name.starts_with(".env.")
}

fn has_allowed_image_ext(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    ALLOWED_IMAGE_EXTS.contains(&ext.as_str())
}

fn forbidden_response() -> RpcResponse {
    RpcResponse::json(403, &json!({ "ok": false, "code": "forbidden", "error": "access to sensitive path denied" }))
}
