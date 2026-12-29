//! CLI handler for `gildd remote-view <status|enable|disable|control|permissions>`.

use std::path::Path;
use std::process::Command;

use serde_json::json;

use crate::events::now_epoch_ms;
use crate::remote_view_consent::{
    build_remote_view_status, current_platform, load_consent, save_consent,
};
use crate::DaemonError;

pub fn cmd_remote_view(args: &[String], home_dir: &Path) -> Result<(), DaemonError> {
    let sub = args.first().map(String::as_str).unwrap_or("status");
    match sub {
        "status" => {
            let status = build_remote_view_status(home_dir);
            let txt = serde_json::to_string_pretty(&status)
                .map_err(|err| DaemonError::Transport(err.to_string()))?;
            println!("{txt}");
            Ok(())
        }
        "enable" => {
            let mut consent = load_consent(home_dir);
            consent.screen_share_enabled = true;
            if args.iter().any(|a| a == "--control") {
                consent.remote_control_enabled = true;
            }
            let saved = save_consent(home_dir, &consent)?;
            println!("{}", json!({ "ok": true, "consent": saved }));
            Ok(())
        }
        "disable" => {
            let mut consent = load_consent(home_dir);
            consent.screen_share_enabled = false;
            consent.remote_control_enabled = false;
            let saved = save_consent(home_dir, &consent)?;
            println!("{}", json!({ "ok": true, "consent": saved }));
            Ok(())
        }
        "control" => {
            let mode = args.get(1).map(String::as_str).unwrap_or("");
            let on = match mode {
                "on" | "enable" | "true" | "1" => true,
                "off" | "disable" | "false" | "0" => false,
                _ => {
                    return Err(DaemonError::Transport(
                        "usage: gildd remote-view control <on|off>".to_owned(),
                    ));
                }
            };
            let mut consent = load_consent(home_dir);
            consent.remote_control_enabled = on;
            if on {
                consent.screen_share_enabled = true;
            }
            let saved = save_consent(home_dir, &consent)?;
            println!("{}", json!({ "ok": true, "consent": saved }));
            Ok(())
        }
        "pause" => {
            let secs = args.get(1).and_then(|s| s.parse::<u64>().ok()).unwrap_or(30).min(3600);
            let mut consent = load_consent(home_dir);
            consent.paused_until_ms = now_epoch_ms().saturating_add(secs.saturating_mul(1000));
            consent.pause_reason = "human_takeover".to_owned();
            let saved = save_consent(home_dir, &consent)?;
            println!("{}", json!({ "ok": true, "consent": saved }));
            Ok(())
        }
        "resume" => {
            let mut consent = load_consent(home_dir);
            consent.paused_until_ms = 0;
            consent.pause_reason.clear();
            let saved = save_consent(home_dir, &consent)?;
            println!("{}", json!({ "ok": true, "consent": saved }));
            Ok(())
        }
        "permissions" => {
            let plat = current_platform();
            if plat == "darwin" {
                let _ = Command::new("open")
                    .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
                    .spawn();
            }
            let status = build_remote_view_status(home_dir);
            let txt = serde_json::to_string_pretty(&status)
                .map_err(|err| DaemonError::Transport(err.to_string()))?;
            println!("{txt}");
            Ok(())
        }
        _ => Err(DaemonError::Transport(
            "usage: gildd remote-view <status|enable [--control]|disable|control <on|off>|permissions>"
                .to_owned(),
        )),
    }
}
