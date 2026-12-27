//! Seqlock-consistent Omarchy state reader and content fingerprinting.

use std::fs;
use std::io::ErrorKind;
use std::path::Path;

use crate::OmarchyError;

const FNV_OFFSET_BASIS: u64 = 0xcbf2_9ce4_8422_2325;
const FNV_PRIME: u64 = 0x0000_0100_0000_01b3;
const JS_SAFE_INT_MASK: u64 = (1u64 << 53) - 1;
const SEQLOCK_MAX_ATTEMPTS: usize = 3;

#[derive(Debug, Clone)]
pub(crate) struct OmarchySnapshot {
    pub(crate) colors_toml: String,
    pub(crate) theme_shell_opt: Option<String>,
    pub(crate) gen_opt: Option<String>,
    pub(crate) name_opt: Option<String>,
}

pub(crate) fn read_consistent_snapshot(
    state_current_dir: &Path,
) -> Result<Option<OmarchySnapshot>, OmarchyError> {
    let gen_path = state_current_dir.join("theme.generation");
    let colors_path = state_current_dir.join("theme").join("colors.toml");
    let theme_shell_path = state_current_dir.join("theme").join("shell.toml");
    let name_path = state_current_dir.join("theme.name");

    for attempt in 0..SEQLOCK_MAX_ATTEMPTS {
        let gen_before = read_optional_file(&gen_path)?;
        let colors_opt = read_optional_file(&colors_path)?;
        let theme_shell_opt = read_optional_file(&theme_shell_path)?;
        let name_opt = read_optional_file(&name_path)?;
        let gen_after = read_optional_file(&gen_path)?;

        if gen_before == gen_after || attempt + 1 == SEQLOCK_MAX_ATTEMPTS {
            return Ok(colors_opt.map(|colors_toml| OmarchySnapshot {
                colors_toml,
                theme_shell_opt,
                gen_opt: gen_after,
                name_opt,
            }));
        }
        std::thread::yield_now();
    }
    Ok(None)
}

pub(crate) fn read_optional_file(path: &Path) -> Result<Option<String>, OmarchyError> {
    match fs::read_to_string(path) {
        Ok(content) => Ok(Some(content)),
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(None),
        Err(err) => Err(OmarchyError::Io(err)),
    }
}

pub(crate) fn parse_generation_u64(raw: &str) -> u64 {
    if let Ok(exact) = raw.parse::<u64>() {
        return exact;
    }
    if let Some(tail) = raw.rsplit('-').next() {
        if let Ok(ts) = tail.parse::<u64>() {
            return ts;
        }
    }
    fnv1a_64(raw.as_bytes()) & JS_SAFE_INT_MASK
}

pub(crate) fn hash_str(value: &str) -> u64 {
    fnv1a_64(value.as_bytes())
}

pub(crate) fn hash_opt_str(value: Option<&str>) -> u64 {
    value.map_or(0, hash_str)
}

fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut hash = FNV_OFFSET_BASIS;
    for &b in bytes {
        hash ^= u64::from(b);
        hash = hash.wrapping_mul(FNV_PRIME);
    }
    hash
}
