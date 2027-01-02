//! `gildd` host daemon library: per-route `TransportAdapter`, SSE ring buffer, E2EE gate, and `doctor`.

pub mod artifact_review;
pub mod cli;
pub mod cli_remote_view;
pub mod doctor;
pub mod e2ee_media;
pub mod e2ee_sessions;
pub mod e2ee_store;
pub mod e2ee_types;
pub mod events;
pub mod file_guard;
pub mod live_sync;
pub mod policy;
pub mod pty_stream;
pub mod relay_client;
pub mod relay_pty;
pub mod relay_rpc;
pub mod relay_streams;
pub mod remote_view_consent;
pub mod remote_view_rpc;
pub mod routes;
pub mod routes_control;
pub mod rpc_data;
pub mod rpc_extra;
pub mod rpc_probes;
pub mod rpc_render;
pub mod rpc_state;
pub mod rpc_terminal;
pub mod runtime;
pub mod runtime_config;
pub mod scheduler;
pub mod streams;
pub mod transport;

use thiserror::Error;

pub use doctor::{probe_hc_version, run_doctor, run_doctor_with_path, DoctorReport};
pub use events::{EventHub, EventRingBuffer, ResumeBatch, RingEvent, RING_MAX_BYTES, RING_MAX_EVENTS};
pub use policy::{
    evaluate_e2ee_gate, is_control_plane_path, E2eePolicyDecision, CONTROL_PLANE_EXACT,
    CONTROL_PLANE_PREFIXES,
};
pub use routes::build_router;
pub use runtime::{DaemonConfig, DaemonState, APP_VERSION, LEGACY_STATE_VERSION};
pub use transport::{
    probe_doriface_status, DorifaceCompatTransport, DorifaceStatus, GildRelayTransport,
    MachineEndpoint, RouteKind, TransportAdapter, TransportKind, TransportRouter,
};

/// Typed errors emitted by `gildd`.
#[derive(Debug, Error)]
pub enum DaemonError {
    #[error("E2EE v2 envelope required")]
    E2eeRequired,
    #[error("gild-e2ee-v2 required")]
    UpgradeRequired,
    #[error("hc required (compat: {compat_code})")]
    HcRequired { compat_code: &'static str },
    #[error("transport error: {0}")]
    Transport(String),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
}
