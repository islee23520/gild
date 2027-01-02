//! Fail-closed `HERDR_REQUIRE_E2EE=1` policy gate matching `wire-v2.md` §3.1.

use gild_crypto::SUITE_V2;

/// Explicit control-plane exact paths reachable without an outer E2EE envelope.
pub const CONTROL_PLANE_EXACT: &[&str] = &["/api/health", "/api/hosts", "/api/host/ws"];

/// Explicit control-plane path prefixes reachable without an outer E2EE envelope.
pub const CONTROL_PLANE_PREFIXES: &[&str] = &[
    "/api/auth/",
    "/api/access/",
    "/api/admin/",
    "/api/hosts/",
    "/api/e2ee/",
];

/// Explicit control-plane exact paths excluded from unauthenticated prefix allowlist.
pub const CONTROL_PLANE_DENY_EXACT: &[&str] = &[
    "/api/auth/devices/revoke",
    "/api/scheduler/status",
    "/api/scheduler/tick",
];

/// Decision returned by the fail-closed `HERDR_REQUIRE_E2EE=1` policy gate.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum E2eePolicyDecision {
    Allow,
    RejectE2eeRequired { status: u16, code: &'static str },
    RejectUpgradeRequired { status: u16, code: &'static str },
}

/// Returns `true` when `path` is on the explicit control-plane allowlist.
#[must_use]
pub fn is_control_plane_path(path: &str) -> bool {
    let base = path.split('?').next().unwrap_or(path);
    if !base.starts_with('/') || base.starts_with("//") || has_parent_segment(base) {
        return false;
    }
    if CONTROL_PLANE_DENY_EXACT.contains(&base) {
        return false;
    }
    if CONTROL_PLANE_EXACT.contains(&base) {
        return true;
    }
    CONTROL_PLANE_PREFIXES
        .iter()
        .any(|prefix| base.starts_with(prefix))
}

/// Returns `true` for non-`/api/` public routes that are not tenant API endpoints.
#[must_use]
pub fn is_api_path(path: &str) -> bool {
    let base = path.split('?').next().unwrap_or(path);
    base == "/api" || base.starts_with("/api/")
}

/// Evaluates whether a request path and optional envelope version satisfy `HERDR_REQUIRE_E2EE=1`.
#[must_use]
pub fn evaluate_e2ee_gate(
    require_e2ee: bool,
    path: &str,
    envelope_version: Option<&str>,
) -> E2eePolicyDecision {
    if !require_e2ee || !is_api_path(path) || is_control_plane_path(path) {
        return E2eePolicyDecision::Allow;
    }
    match envelope_version.map(str::trim) {
        Some(SUITE_V2) => E2eePolicyDecision::Allow,
        Some("gild-e2ee-v1" | "v1") => E2eePolicyDecision::RejectUpgradeRequired {
            status: 426,
            code: "upgrade_required",
        },
        Some(_) | None => E2eePolicyDecision::RejectE2eeRequired {
            status: 403,
            code: "e2ee_required",
        },
    }
}

fn has_parent_segment(path: &str) -> bool {
    path.split('/').any(|seg| seg == "..")
}
