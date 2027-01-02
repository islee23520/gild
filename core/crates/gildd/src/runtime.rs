//! Shared daemon runtime state coordinating `hc`, E2EE v2, theme, Direct Bot, and routing.

use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::fs;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock};

use gild_dori::{DoriDirectModule, EnvOverride};
use gild_hc::{HcClient, HcClientConfig};
use gild_omarchy::{static_fallback_tokens, ThemeTokens};
use serde_json::{json, Value};
use tokio::sync::watch;

use crate::doctor::run_doctor_with_path;
use crate::e2ee_sessions::E2eeSessionManager;
use crate::events::EventHub;
use crate::runtime_config::{
    load_initial_theme, load_or_create_fallback_core_id, load_prefs_file, save_prefs_file,
};
pub use crate::runtime_config::{DaemonConfig, APP_VERSION, LEGACY_STATE_VERSION};
use crate::scheduler::SchedulerHandle;
use crate::transport::{
    probe_doriface_status, DorifaceCompatTransport, DorifaceStatus, GildRelayTransport,
    MachineEndpoint, TransportKind, TransportRouter,
};
use crate::DaemonError;

#[derive(Clone)]
pub struct DaemonState {
    pub config: Arc<DaemonConfig>,
    pub core_id: String,
    pub hc_client: Arc<RwLock<Option<Arc<HcClient>>>>,
    hc_connected: Arc<AtomicBool>,
    doriface_status: Arc<RwLock<DorifaceStatus>>,
    transport_router: Arc<RwLock<TransportRouter>>,
    pub e2ee: E2eeSessionManager,
    pub events: EventHub,
    theme: Arc<RwLock<ThemeTokens>>,
    pub dori: DoriDirectModule,
    pub device_presence: Arc<Mutex<BTreeMap<String, Value>>>,
    pub device_commands: Arc<Mutex<Vec<Value>>>,
    pub device_acks: Arc<Mutex<BTreeMap<String, Value>>>,
    pub scheduler: SchedulerHandle,
    pub shutdown_tx: watch::Sender<bool>,
}

impl DaemonState {
    pub fn new(config: DaemonConfig) -> Result<Self, DaemonError> {
        let path_env = std::env::var_os("PATH");
        Self::new_with_path_env(config, path_env.as_deref())
    }

    pub fn new_with_path_env(
        config: DaemonConfig,
        path_env: Option<&OsStr>,
    ) -> Result<Self, DaemonError> {
        fs::create_dir_all(&config.config_dir)?;
        fs::create_dir_all(&config.data_dir)?;

        let doctor = run_doctor_with_path(config.hc_bin.as_deref(), &config.home_dir, path_env);
        let core_id = match doctor.core_id {
            Some(id) if !id.is_empty() => id,
            _ => load_or_create_fallback_core_id(&config.config_dir)?,
        };
        let doriface_status = probe_doriface_status(&config.home_dir, path_env);
        let router = build_router(&core_id, &config.host_label, doriface_status, config.relay_url.is_some());
        let e2ee = E2eeSessionManager::load_or_create(
            &config.config_dir,
            core_id.clone(),
            config.auto_approve_pairing,
        )
        .map_err(|err| DaemonError::Transport(err.to_string()))?;

        let theme = load_initial_theme(&config.home_dir);
        let events = EventHub::new(core_id.clone());
        let dori = DoriDirectModule::new(config.home_dir.clone(), EnvOverride::default());
        let scheduler = SchedulerHandle::new_with_workspaces(
            config.data_dir.clone(),
            config.gild_bin.clone(),
            config.scheduler_enabled,
            config.scheduler_interval_sec,
            &config.scheduler_workspaces,
        );
        let (shutdown_tx, _) = watch::channel(false);

        Ok(Self {
            config: Arc::new(config),
            core_id,
            hc_client: Arc::new(RwLock::new(None)),
            hc_connected: Arc::new(AtomicBool::new(doctor.hc_connected)),
            doriface_status: Arc::new(RwLock::new(doriface_status)),
            transport_router: Arc::new(RwLock::new(router)),
            e2ee,
            events,
            theme: Arc::new(RwLock::new(theme)),
            dori,
            device_presence: Arc::new(Mutex::new(BTreeMap::new())),
            device_commands: Arc::new(Mutex::new(Vec::new())),
            device_acks: Arc::new(Mutex::new(BTreeMap::new())),
            scheduler,
            shutdown_tx,
        })
    }

    pub async fn connect_hc(&self) -> bool {
        let cfg = HcClientConfig {
            bin_override: self.config.hc_bin.clone(),
        };
        match HcClient::connect(cfg).await {
            Ok(client) => {
                if let Ok(mut guard) = self.hc_client.write() {
                    *guard = Some(Arc::new(client));
                }
                self.hc_connected.store(true, Ordering::Release);
                true
            }
            Err(err) => {
                tracing::debug!(code = err.wire_code(), %err, "hc unavailable at startup");
                self.hc_connected.store(false, Ordering::Release);
                false
            }
        }
    }

    #[must_use]
    pub fn hc(&self) -> Option<Arc<HcClient>> {
        self.hc_client.read().ok().and_then(|g| g.clone())
    }

    #[must_use]
    pub fn is_hc_connected(&self) -> bool {
        self.hc_connected.load(Ordering::Acquire)
    }

    pub fn set_hc_connected(&self, connected: bool) {
        self.hc_connected.store(connected, Ordering::Release);
    }

    #[must_use]
    pub fn doriface_status(&self) -> DorifaceStatus {
        self.doriface_status
            .read()
            .map(|g| *g)
            .unwrap_or(DorifaceStatus::Absent)
    }

    #[must_use]
    pub fn transport_router(&self) -> TransportRouter {
        self.transport_router
            .read()
            .map(|g| g.clone())
            .unwrap_or_else(|_| TransportRouter::new(None, GildRelayTransport::new(false, Vec::new())))
    }

    pub fn set_relay_healthy(&self, healthy: bool) {
        let router = build_router(&self.core_id, &self.config.host_label, self.doriface_status(), healthy);
        if let Ok(mut guard) = self.transport_router.write() {
            *guard = router;
        }
    }

    #[must_use]
    pub fn current_theme(&self) -> ThemeTokens {
        self.theme
            .read()
            .map(|g| g.clone())
            .unwrap_or_else(|_| static_fallback_tokens())
    }

    pub fn set_theme(&self, tokens: ThemeTokens) {
        if let Ok(mut guard) = self.theme.write() {
            *guard = tokens;
        }
    }

    #[must_use]
    pub fn load_prefs(&self) -> Value {
        load_prefs_file(&self.config.data_dir)
    }

    pub fn save_prefs(&self, patch: &Value) -> Result<Value, DaemonError> {
        save_prefs_file(&self.config.data_dir, patch)
    }

    #[must_use]
    pub fn hc_required_payload() -> Value {
        json!({
            "ok": false,
            "code": "hc_required",
            "compatCode": "dori_host_required",
            "error": "hc daemon is unavailable or unverified"
        })
    }
}

fn build_router(
    core_id: &str,
    label: &str,
    doriface_status: DorifaceStatus,
    relay_healthy: bool,
) -> TransportRouter {
    let doriface_machines = if doriface_status.is_healthy() {
        vec![MachineEndpoint {
            host_core_id: core_id.to_owned(),
            label: label.to_owned(),
            transport: TransportKind::Doriface,
            healthy: true,
            latency_ms: 5,
        }]
    } else {
        Vec::new()
    };
    let doriface = DorifaceCompatTransport::new(doriface_status.is_healthy(), doriface_machines);
    let relay = GildRelayTransport::new(
        relay_healthy,
        vec![MachineEndpoint {
            host_core_id: core_id.to_owned(),
            label: label.to_owned(),
            transport: TransportKind::Relay,
            healthy: relay_healthy,
            latency_ms: 40,
        }],
    );
    TransportRouter::new(Some(doriface), relay)
}
