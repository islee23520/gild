//! Diagnostics report for `gonowd doctor --json` and startup health probing.

use std::ffi::OsStr;
use std::path::Path;
use std::process::Command;

use gonow_crypto::SUITE_V2;
use gonow_dori::{detect_dori, EnvOverride};
use gonow_hc::parse_server_status_json;
use serde::{Deserialize, Serialize};

use crate::transport::probe_doriface_status;

/// Output schema for `gonowd doctor --json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DoctorReport {
    pub core_id: Option<String>,
    pub hc_connected: bool,
    pub e2ee_version: String,
    pub doriface_status: String,
    pub dori_detected: bool,
}

/// Runs diagnostics for `gonowd doctor --json`.
#[must_use]
pub fn run_doctor(hc_bin: Option<&Path>, home_dir: &Path) -> DoctorReport {
    let path_env = std::env::var_os("PATH");
    run_doctor_with_path(hc_bin, home_dir, path_env.as_deref())
}

/// Runs diagnostics using an explicit `PATH` value (useful for isolated Zero-Doriterm tests).
#[must_use]
pub fn run_doctor_with_path(
    hc_bin: Option<&Path>,
    home_dir: &Path,
    path_env: Option<&OsStr>,
) -> DoctorReport {
    let candidate_hc = hc_bin
        .map(Path::to_path_buf)
        .or_else(|| resolve_bin_on_path("hc", path_env));
    let (hc_connected, core_id) = match candidate_hc {
        Some(bin) => probe_hc_status(&bin),
        None => (false, None),
    };
    let doriface_status = probe_doriface_status(home_dir, path_env).as_str().to_owned();
    let dori_detected = detect_dori(home_dir, &EnvOverride::default())
        .ok()
        .flatten()
        .is_some();

    DoctorReport {
        core_id,
        hc_connected,
        e2ee_version: SUITE_V2.to_owned(),
        doriface_status,
        dori_detected,
    }
}

/// Queries `<hc_bin> --version` for concise hello metadata without throwing on absence.
#[must_use]
pub fn probe_hc_version(hc_bin: &Path) -> Option<String> {
    let out = Command::new(hc_bin).arg("--version").output().ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let line = text.lines().next()?.trim();
    if line.is_empty() {
        None
    } else {
        Some(line.chars().take(64).collect())
    }
}

fn probe_hc_status(hc_bin: &Path) -> (bool, Option<String>) {
    let output = match Command::new(hc_bin)
        .args(["server", "status", "--json"])
        .output()
    {
        Ok(out) => out,
        Err(err) => {
            tracing::debug!(%err, bin = %hc_bin.display(), "hc status probe unavailable");
            return (false, None);
        }
    };
    if !output.status.success() {
        return (false, None);
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    match parse_server_status_json(&stdout) {
        Ok(status) => (true, Some(status.core_id)),
        Err(err) => {
            tracing::debug!(%err, "failed to parse hc server status --json");
            (false, None)
        }
    }
}

fn resolve_bin_on_path(bin: &str, path_env: Option<&OsStr>) -> Option<std::path::PathBuf> {
    let raw = path_env?;
    for dir in std::env::split_paths(raw) {
        if dir.as_os_str().is_empty() {
            continue;
        }
        let candidate = dir.join(bin);
        if candidate.is_file() {
            return Some(candidate);
        }
        #[cfg(windows)]
        {
            let exe = dir.join(format!("{bin}.exe"));
            if exe.is_file() {
                return Some(exe);
            }
        }
    }
    None
}
