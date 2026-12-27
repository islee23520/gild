use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::detect::{file_mtime_ms, read_lossy_string};
use crate::DoriError;

/// Maximum accepted custom avatar file size (2 MiB, matching `dori-avatar.mjs`).
pub const MAX_CUSTOM_AVATAR_BYTES: usize = 2 * 1024 * 1024;
/// Minimum valid image header size for PNG/JPEG/WEBP detection.
pub const MIN_CUSTOM_AVATAR_BYTES: usize = 12;

const SUPPORTED_EXTS: &[&str] = &[".png", ".jpg", ".webp"];

/// Metadata describing whether a Direct Bot custom avatar is present under `~/.dori/assets`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomAvatarMeta {
    pub has_custom: bool,
    pub version: u64,
    pub mime: Option<String>,
    pub ext: Option<String>,
    pub sha256: Option<String>,
    pub path: Option<PathBuf>,
}

/// Loaded custom avatar payload and metadata.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CustomAvatar {
    pub version: u64,
    pub mime: String,
    pub ext: String,
    pub sha256: Option<String>,
    pub path: PathBuf,
    pub bytes: Vec<u8>,
}

/// Validates PNG, JPEG, or WEBP magic bytes and size bounds (`12..=2_097_152`).
#[must_use]
pub fn detect_avatar_format(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    if bytes.len() < MIN_CUSTOM_AVATAR_BYTES || bytes.len() > MAX_CUSTOM_AVATAR_BYTES {
        return None;
    }
    if bytes.starts_with(b"\x89PNG") {
        return Some((".png", "image/png"));
    }
    if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        return Some((".jpg", "image/jpeg"));
    }
    if bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        return Some((".webp", "image/webp"));
    }
    None
}

/// Reads metadata for `~/.dori/assets/custom-avatar.*` without loading full image bytes if avoidable.
pub fn read_custom_avatar_meta(home_dir: &Path) -> Result<CustomAvatarMeta, DoriError> {
    let Some(resolved) = resolve_avatar_file(home_dir) else {
        return Ok(CustomAvatarMeta::default());
    };
    Ok(CustomAvatarMeta {
        has_custom: true,
        version: resolved.version,
        mime: Some(resolved.mime),
        ext: Some(resolved.ext),
        sha256: resolved.sha256,
        path: Some(resolved.path),
    })
}

/// Reads `~/.dori/assets/custom-avatar.*` bytes and metadata, returning `Ok(None)` if absent or invalid.
pub fn read_custom_avatar(home_dir: &Path) -> Result<Option<CustomAvatar>, DoriError> {
    let Some(resolved) = resolve_avatar_file(home_dir) else {
        return Ok(None);
    };
    let meta = fs::metadata(&resolved.path)?;
    let size = usize::try_from(meta.len()).unwrap_or(usize::MAX);
    if size == 0 || size > MAX_CUSTOM_AVATAR_BYTES {
        tracing::warn!(
            path = %resolved.path.display(),
            size,
            "skipping custom avatar outside size bounds"
        );
        return Ok(None);
    }
    let bytes = fs::read(&resolved.path)?;
    if bytes.is_empty() || bytes.len() > MAX_CUSTOM_AVATAR_BYTES {
        return Ok(None);
    }
    let (ext, mime) = if let Some((det_ext, det_mime)) = detect_avatar_format(&bytes) {
        (det_ext.to_owned(), det_mime.to_owned())
    } else if resolved.from_manifest {
        (resolved.ext, resolved.mime)
    } else {
        tracing::warn!(
            path = %resolved.path.display(),
            "skipping custom avatar with unsupported image signature"
        );
        return Ok(None);
    };

    Ok(Some(CustomAvatar {
        version: resolved.version,
        mime,
        ext,
        sha256: resolved.sha256,
        path: resolved.path,
        bytes,
    }))
}

struct ResolvedAvatar {
    path: PathBuf,
    ext: String,
    mime: String,
    version: u64,
    sha256: Option<String>,
    from_manifest: bool,
}

fn mime_for_ext(ext: &str) -> &'static str {
    match ext {
        ".png" => "image/png",
        ".webp" => "image/webp",
        _ => "image/jpeg",
    }
}

fn resolve_avatar_file(home_dir: &Path) -> Option<ResolvedAvatar> {
    let assets_dir = home_dir.join(".dori").join("assets");
    if !assets_dir.is_dir() {
        return None;
    }

    let meta_path = assets_dir.join("custom-avatar.json");
    if meta_path.is_file() {
        if let Some(raw) = read_lossy_string(&meta_path) {
            match serde_json::from_str::<Value>(&raw) {
                Ok(Value::Object(obj)) => {
                    let ext = obj
                        .get("ext")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("");
                    if SUPPORTED_EXTS.contains(&ext) {
                        let candidate = assets_dir.join(format!("custom-avatar{ext}"));
                        if candidate.is_file() {
                            let version = obj
                                .get("version")
                                .and_then(Value::as_u64)
                                .unwrap_or_else(|| file_mtime_ms(&candidate));
                            let mime = obj
                                .get("mime")
                                .and_then(Value::as_str)
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .unwrap_or_else(|| mime_for_ext(ext))
                                .to_owned();
                            let sha256 = obj
                                .get("sha256")
                                .and_then(Value::as_str)
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .map(str::to_owned);
                            return Some(ResolvedAvatar {
                                path: candidate,
                                ext: ext.to_owned(),
                                mime,
                                version,
                                sha256,
                                from_manifest: true,
                            });
                        }
                    }
                }
                Ok(_) => {
                    tracing::warn!(
                        path = %meta_path.display(),
                        "ignoring non-object custom-avatar.json"
                    );
                }
                Err(err) => {
                    tracing::warn!(
                        path = %meta_path.display(),
                        error = %err,
                        "skipping corrupt custom-avatar.json; probing image files directly"
                    );
                }
            }
        }
    }

    for ext in SUPPORTED_EXTS {
        let candidate = assets_dir.join(format!("custom-avatar{ext}"));
        if candidate.is_file() {
            let version = file_mtime_ms(&candidate);
            return Some(ResolvedAvatar {
                path: candidate,
                ext: (*ext).to_owned(),
                mime: mime_for_ext(ext).to_owned(),
                version,
                sha256: None,
                from_manifest: false,
            });
        }
    }
    None
}
