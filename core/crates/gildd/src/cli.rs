//! CLI commands for `gildd` (`doctor`, `status`, `login`, `start`, `update --verify-sha256`).

use std::{env, fs, net::SocketAddr, path::{Path, PathBuf}};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};

use crate::{cli_remote_view::cmd_remote_view, doctor::run_doctor, live_sync::spawn_live_sync_tasks, relay_client::run_relay_tunnel, routes::build_router, runtime::{DaemonConfig, DaemonState}, DaemonError};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HostConfigFile { hub_url: String, token: String, host_id: String, host_label: String }

pub async fn run_cli(args: &[String]) -> Result<(), DaemonError> {
    match args.first().map(String::as_str) {
        Some("doctor") => cmd_doctor(&args[1..]),
        Some("status") => cmd_status(&args[1..]),
        Some("login") => cmd_login(&args[1..]),
        Some("start") => cmd_start(&args[1..]).await,
        Some("update") => cmd_update(&args[1..]),
        Some("remote-view") => cmd_remote_view(&args[1..], &home_dir()),
        _ => Err(DaemonError::Transport("usage: gildd <doctor|status|login|start|update|remote-view>".to_owned())),
    }
}

fn cmd_doctor(args: &[String]) -> Result<(), DaemonError> {
    let (_json_flag, home) = (has_flag(args, "--json"), home_dir());
    let hc_bin = env::var_os("HERDR_HC_BIN").filter(|v| !v.is_empty()).map(PathBuf::from);
    let report = run_doctor(hc_bin.as_deref(), &home);
    println!("{}", serde_json::to_string_pretty(&report).map_err(|err| DaemonError::Transport(err.to_string()))?);
    Ok(())
}

fn cmd_status(args: &[String]) -> Result<(), DaemonError> {
    let (config_dir, home) = (resolve_config_dir(args), home_dir());
    let hc_bin = env::var_os("HERDR_HC_BIN").filter(|v| !v.is_empty()).map(PathBuf::from);
    let (saved, report) = (load_host_config(&config_dir), run_doctor(hc_bin.as_deref(), &home));
    let out = json!({
        "loggedIn": saved.is_some(),
        "hubUrl": saved.as_ref().map(|c| c.hub_url.as_str()).unwrap_or(""),
        "hostId": saved.as_ref().map(|c| c.host_id.as_str()).unwrap_or(""),
        "hostLabel": saved.as_ref().map(|c| c.host_label.as_str()).unwrap_or(""),
        "coreId": report.core_id, "hcConnected": report.hc_connected, "e2eeVersion": report.e2ee_version,
        "dorifaceStatus": report.doriface_status, "doriDetected": report.dori_detected, "configDir": config_dir.display().to_string(),
    });
    println!("{}", serde_json::to_string_pretty(&out).map_err(|err| DaemonError::Transport(err.to_string()))?);
    Ok(())
}

fn cmd_login(args: &[String]) -> Result<(), DaemonError> {
    let relay = flag_value(args, "--relay")
        .or_else(|| flag_value(args, "--hub"))
        .ok_or_else(|| {
            DaemonError::Transport("usage: gildd login --relay <url> --token <token> [--name <label>]".to_owned())
        })?;
    let token = flag_value(args, "--token").ok_or_else(|| {
        DaemonError::Transport("missing --token (complete device authorization in relay console first)".to_owned())
    })?;
    let label = flag_value(args, "--name").unwrap_or_else(|| "gild-host".to_owned());
    let host_id = flag_value(args, "--host-id").unwrap_or_else(|| label.clone());
    let config_dir = resolve_config_dir(args);
    let cfg = HostConfigFile {
        hub_url: relay.trim_end_matches('/').to_owned(),
        token,
        host_id,
        host_label: label,
    };
    save_host_config(&config_dir, &cfg)?;
    println!("saved host credentials to {}", config_dir.join("config.json").display());
    Ok(())
}

async fn cmd_start(args: &[String]) -> Result<(), DaemonError> {
    let home = home_dir();
    let config_dir = resolve_config_dir(args);
    let bind_raw = flag_value(args, "--bind").unwrap_or_else(|| "127.0.0.1:8787".to_owned());
    let bind_addr: SocketAddr = bind_raw
        .parse()
        .map_err(|err| DaemonError::Transport(format!("invalid --bind address: {err}")))?;
    let saved = load_host_config(&config_dir);
    let mut cfg = DaemonConfig::with_defaults(home, config_dir, bind_addr);
    if has_flag(args, "--require-e2ee") {
        cfg.require_e2ee = true;
    }
    if has_flag(args, "--auto-approve-pairing") {
        cfg.auto_approve_pairing = true;
    }
    if has_flag(args, "--scheduler") { cfg.scheduler_enabled = true; }
    if let Some(raw) = flag_value(args, "--scheduler-interval-sec") {
        let secs: u64 = raw.trim().parse().map_err(|err| DaemonError::Transport(format!("invalid --scheduler-interval-sec: {err}")))?;
        cfg.scheduler_interval_sec = secs.max(crate::scheduler::MIN_SCHEDULER_INTERVAL_SEC);
    }
    for ws_raw in flag_values(args, "--scheduler-workspace") {
        if ws_raw.starts_with('-') { return Err(DaemonError::Transport(format!("invalid --scheduler-workspace: {ws_raw}"))); }
        let ws = PathBuf::from(ws_raw);
        if !ws.as_os_str().is_empty() && !cfg.scheduler_workspaces.contains(&ws) { cfg.scheduler_workspaces.push(ws); }
    }
    if let Some(relay) = flag_value(args, "--relay").or_else(|| saved.as_ref().map(|s| s.hub_url.clone())) {
        cfg.relay_url = Some(relay);
    }
    if let Some(tok) = flag_value(args, "--token").or_else(|| saved.as_ref().map(|s| s.token.clone())) {
        cfg.relay_token = Some(tok);
    }
    if let Some(name) = flag_value(args, "--name").or_else(|| saved.as_ref().map(|s| s.host_label.clone())) {
        cfg.host_label = name;
    }
    if let Some(host_id) = flag_value(args, "--host-id").or_else(|| saved.as_ref().map(|s| s.host_id.clone())) {
        cfg.host_id = host_id;
    }

    let state = DaemonState::new(cfg)?;
    let _hc_ok = state.connect_hc().await;
    let shutdown_rx = state.shutdown_tx.subscribe();
    spawn_live_sync_tasks(state.clone(), shutdown_rx.clone());
    if state.config.scheduler_enabled {
        state.scheduler.clone().spawn(state.events.clone(), shutdown_rx.clone());
    }

    if let Some(relay_url) = state.config.relay_url.clone() {
        let tunnel_state = state.clone();
        let token = state.config.relay_token.clone();
        let tunnel_shutdown = shutdown_rx.clone();
        tokio::spawn(async move {
            run_relay_tunnel(tunnel_state, relay_url, token, tunnel_shutdown).await;
        });
    }

    let listener = tokio::net::TcpListener::bind(state.config.bind_addr).await?;
    let app = build_router(state.clone());
    tracing::info!(
        addr = %state.config.bind_addr,
        core_id = %state.core_id,
        require_e2ee = state.config.require_e2ee,
        "gildd listening"
    );
    let shutdown_tx = state.shutdown_tx.clone();
    axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>())
        .with_graceful_shutdown(async move {
            if let Err(err) = tokio::signal::ctrl_c().await {
                tracing::debug!(%err, "ctrl_c listener failed");
            }
            if shutdown_tx.send(true).is_err() {
                tracing::trace!("shutdown receivers already dropped");
            }
        })
        .await?;
    Ok(())
}

/// Verifies SHA-256 of a staged binary before atomic install (manual/verified updates only).
pub fn verify_and_install_update(
    staged_file: &Path,
    expected_sha256_hex: &str,
    dest_file: Option<&Path>,
) -> Result<String, DaemonError> {
    let expected = expected_sha256_hex.trim().to_ascii_lowercase();
    if expected.len() != 64 || !expected.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(DaemonError::Transport("expected a 64-character SHA-256 hex digest".to_owned()));
    }
    let bytes = fs::read(staged_file)?;
    let actual = hex::encode(Sha256::digest(&bytes));
    if !ct_eq_str(&actual, &expected) {
        return Err(DaemonError::Transport(format!(
            "SHA-256 verification failed: expected {expected}, got {actual}"
        )));
    }
    if let Some(dest) = dest_file {
        let parent = dest.parent().unwrap_or_else(|| Path::new("."));
        fs::create_dir_all(parent)?;
        let tmp = parent.join(".gildd-update.tmp");
        fs::write(&tmp, &bytes)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&tmp, fs::Permissions::from_mode(0o755))?;
        }
        fs::rename(&tmp, dest)?;
    }
    Ok(actual)
}

fn cmd_update(args: &[String]) -> Result<(), DaemonError> {
    let expected = flag_value(args, "--verify-sha256").ok_or_else(|| DaemonError::Transport("manual update requires --verify-sha256 <64-hex> --file <path> [--dest <path>]".to_owned()))?;
    let file = flag_value(args, "--file").ok_or_else(|| DaemonError::Transport("missing --file <path> for verified update".to_owned()))?;
    let dest = flag_value(args, "--dest").map(PathBuf::from);
    let actual = verify_and_install_update(Path::new(&file), &expected, dest.as_deref())?;
    println!("{}", json!({ "ok": true, "sha256": actual, "installed": dest.is_some() }));
    Ok(())
}

fn load_host_config(config_dir: &Path) -> Option<HostConfigFile> {
    let raw = fs::read_to_string(config_dir.join("config.json")).ok()?;
    serde_json::from_str(&raw).ok()
}

fn save_host_config(config_dir: &Path, cfg: &HostConfigFile) -> Result<(), DaemonError> {
    fs::create_dir_all(config_dir)?;
    let path = config_dir.join("config.json");
    let tmp = config_dir.join("config.json.tmp");
    let bytes = serde_json::to_vec_pretty(cfg)
        .map_err(|err| DaemonError::Transport(err.to_string()))?;
    fs::write(&tmp, bytes)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600))?;
    }
    fs::rename(&tmp, &path)?;
    Ok(())
}

fn resolve_config_dir(args: &[String]) -> PathBuf {
    flag_value(args, "--config-dir").map(PathBuf::from).unwrap_or_else(|| home_dir().join(".config").join("gild-host"))
}

fn home_dir() -> PathBuf {
    env::var_os("HOME").or_else(|| env::var_os("USERPROFILE")).map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."))
}

fn has_flag(args: &[String], flag: &str) -> bool {
    const VAL_FLAGS: &[&str] = &["--config-dir", "--bind", "--relay", "--hub", "--token", "--name", "--host-id", "--verify-sha256", "--file", "--dest", "--scheduler-interval-sec", "--scheduler-workspace"];
    let mut i = 0;
    while i < args.len() {
        if args[i] == flag { return true; }
        i += if VAL_FLAGS.contains(&args[i].as_str()) { 2 } else { 1 };
    }
    false
}

fn flag_value(args: &[String], flag: &str) -> Option<String> {
    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        if arg == flag { return iter.next().cloned(); }
        if let Some(rest) = arg.strip_prefix(&format!("{flag}=")) { return Some(rest.to_owned()); }
    }
    None
}

fn flag_values(args: &[String], flag: &str) -> Vec<String> {
    let (mut out, mut iter, pref) = (Vec::new(), args.iter(), format!("{flag}="));
    while let Some(arg) = iter.next() {
        if arg == flag { if let Some(v) = iter.next() { out.push(v.clone()); } }
        else if let Some(rest) = arg.strip_prefix(&pref) { out.push(rest.to_owned()); }
    }
    out
}

fn ct_eq_str(left: &str, right: &str) -> bool {
    left.len() == right.len() && left.bytes().zip(right.bytes()).fold(0u8, |acc, (a, b)| acc | (a ^ b)) == 0
}
