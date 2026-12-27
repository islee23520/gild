//! Private-mode (`0600`) atomic file helpers for identity keys and session registries.

use std::fs::{self, DirBuilder, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use rand_core::{OsRng, RngCore};
use zeroize::Zeroizing;

use crate::CryptoError;

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

struct TempFileGuard {
    path: Option<PathBuf>,
}

impl TempFileGuard {
    fn new(path: PathBuf) -> Self {
        Self { path: Some(path) }
    }

    fn disarm(&mut self) {
        self.path = None;
    }
}

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        if let Some(path) = self.path.take() {
            let _ = fs::remove_file(&path);
        }
    }
}

pub(crate) fn write_private_file_atomic(path: &Path, contents: &[u8]) -> Result<(), CryptoError> {
    let parent = match path.parent() {
        Some(dir) if !dir.as_os_str().is_empty() => dir,
        _ => Path::new("."),
    };
    create_private_dir(parent)?;

    let tmp_path = unique_temp_path(parent, path)?;
    let mut guard = TempFileGuard::new(tmp_path.clone());

    let mut file = open_private_new(&tmp_path)?;
    file.write_all(contents)
        .map_err(|err| CryptoError::Storage(format!("write temp file: {err}")))?;
    file.sync_all()
        .map_err(|err| CryptoError::Storage(format!("sync temp file: {err}")))?;
    enforce_mode_0600(&tmp_path)?;
    drop(file);

    fs::rename(&tmp_path, path)
        .map_err(|err| CryptoError::Storage(format!("rename temp file: {err}")))?;
    guard.disarm();
    Ok(())
}

pub(crate) fn read_private_file(path: &Path) -> Result<Zeroizing<Vec<u8>>, CryptoError> {
    verify_mode_0600(path)?;
    let data =
        fs::read(path).map_err(|err| CryptoError::Storage(format!("read private file: {err}")))?;
    Ok(Zeroizing::new(data))
}

fn create_private_dir(dir: &Path) -> Result<(), CryptoError> {
    let mut builder = DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder
        .create(dir)
        .map_err(|err| CryptoError::Storage(format!("create directory: {err}")))
}

fn unique_temp_path(parent: &Path, target: &Path) -> Result<PathBuf, CryptoError> {
    let file_name = target
        .file_name()
        .ok_or_else(|| CryptoError::Storage("target path has no file name".to_owned()))?
        .to_string_lossy();
    let seq = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let mut rand_bytes = [0u8; 8];
    OsRng.fill_bytes(&mut rand_bytes);
    let tmp_name = format!(
        ".{file_name}.tmp.{}.{}.{}",
        std::process::id(),
        seq,
        hex::encode(rand_bytes)
    );
    Ok(parent.join(tmp_name))
}

fn open_private_new(path: &Path) -> Result<fs::File, CryptoError> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options
        .open(path)
        .map_err(|err| CryptoError::Storage(format!("create temp file: {err}")))
}

#[cfg(unix)]
fn enforce_mode_0600(path: &Path) -> Result<(), CryptoError> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o600))
        .map_err(|err| CryptoError::Storage(format!("set 0600 permissions: {err}")))
}

#[cfg(not(unix))]
fn enforce_mode_0600(_path: &Path) -> Result<(), CryptoError> {
    Ok(())
}

#[cfg(unix)]
fn verify_mode_0600(path: &Path) -> Result<(), CryptoError> {
    use std::os::unix::fs::PermissionsExt;
    let metadata = fs::metadata(path)
        .map_err(|err| CryptoError::Storage(format!("stat private file: {err}")))?;
    let mode = metadata.permissions().mode() & 0o777;
    if mode & 0o077 != 0 {
        return Err(CryptoError::Storage(format!(
            "insecure permissions {mode:o}; expected 0600"
        )));
    }
    Ok(())
}

#[cfg(not(unix))]
fn verify_mode_0600(_path: &Path) -> Result<(), CryptoError> {
    Ok(())
}
