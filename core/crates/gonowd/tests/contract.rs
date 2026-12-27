use gonowd::{
    evaluate_e2ee_gate, run_doctor, DorifaceCompatTransport, E2eePolicyDecision, EventRingBuffer,
    GonowRelayTransport, MachineEndpoint, ResumeBatch, RouteKind, TransportKind, TransportRouter,
    RING_MAX_BYTES, RING_MAX_EVENTS,
};
use serde_json::Value;
use tempfile::tempdir;

#[test]
fn transport_router_isolates_per_route_and_deduplicates_by_hc_core_id() {
    let shared_core = "0123456789abcdef0123456789abcdef".to_owned();
    let relay_only_core = "fedcba9876543210fedcba9876543210".to_owned();

    let doriface = DorifaceCompatTransport::new(
        true,
        vec![MachineEndpoint {
            host_core_id: shared_core.clone(),
            label: "node-a".to_owned(),
            transport: TransportKind::Doriface,
            healthy: true,
            latency_ms: 12,
        }],
    );
    let relay = GonowRelayTransport::new(
        true,
        vec![
            MachineEndpoint {
                host_core_id: shared_core.clone(),
                label: "node-a".to_owned(),
                transport: TransportKind::Relay,
                healthy: true,
                latency_ms: 48,
            },
            MachineEndpoint {
                host_core_id: relay_only_core.clone(),
                label: "node-b".to_owned(),
                transport: TransportKind::Relay,
                healthy: true,
                latency_ms: 30,
            },
        ],
    );

    let router = TransportRouter::new(Some(doriface), relay);
    assert_eq!(router.select_route(RouteKind::OwnerHcOnMachine), TransportKind::Doriface);
    assert_eq!(router.select_route(RouteKind::RemoteMobileClient), TransportKind::Relay);
    assert_eq!(router.select_route(RouteKind::LocalLoopback), TransportKind::Local);

    let machines = router.deduplicated_machines();
    assert_eq!(machines.len(), 2);
    let shared = machines
        .iter()
        .find(|m| m.host_core_id == shared_core)
        .expect("shared machine present");
    assert_eq!(shared.transport, TransportKind::Doriface);
}

#[test]
fn event_ring_buffer_enforces_64_event_and_1mb_caps_and_emits_resync() {
    let core_id = "0123456789abcdef0123456789abcdef";
    let mut ring = EventRingBuffer::new(core_id.to_owned());

    for i in 1..=70u64 {
        let seq = ring.push("state", format!("{{\"i\":{i}}}").into_bytes());
        assert_eq!(seq, i);
    }
    assert!(ring.len() <= RING_MAX_EVENTS);

    let overflow = ring.resume_from(Some(&format!("{core_id}:1")));
    assert_eq!(
        overflow,
        ResumeBatch::Resync {
            reason: "buffer_overflow".to_owned(),
            latest_seq: 70,
        }
    );

    let recent = ring.resume_from(Some(&format!("{core_id}:68")));
    match recent {
        ResumeBatch::Events(ev) => {
            assert_eq!(ev.len(), 2);
            assert_eq!(ev[0].seq, 69);
            assert_eq!(ev[1].seq, 70);
        }
        other => panic!("expected Events, got {other:?}"),
    }

    let mut byte_ring = EventRingBuffer::new(core_id.to_owned());
    let chunk = vec![b'x'; 262_144];
    for _ in 0..6 {
        byte_ring.push("transcript", chunk.clone());
    }
    assert!(byte_ring.total_bytes() <= RING_MAX_BYTES);
}

#[test]
fn require_e2ee_gate_enforces_fail_closed_allowlist_403_and_426() {
    for allowed in [
        "/api/health",
        "/api/auth/info",
        "/api/access/request",
        "/api/admin/audit",
        "/api/hosts",
        "/api/hosts/trusted",
        "/api/e2ee/rpc",
        "/api/host/ws",
    ] {
        assert_eq!(
            evaluate_e2ee_gate(true, allowed, None),
            E2eePolicyDecision::Allow,
            "control-plane path {allowed} must stay allowed"
        );
    }

    for protected in [
        "/api/state",
        "/api/events",
        "/api/chat",
        "/api/send",
        "/api/pty/ws",
        "/api/image",
    ] {
        assert_eq!(
            evaluate_e2ee_gate(true, protected, None),
            E2eePolicyDecision::RejectE2eeRequired {
                status: 403,
                code: "e2ee_required",
            }
        );
        assert_eq!(
            evaluate_e2ee_gate(true, protected, Some("gonow-e2ee-v1")),
            E2eePolicyDecision::RejectUpgradeRequired {
                status: 426,
                code: "upgrade_required",
            }
        );
        assert_eq!(
            evaluate_e2ee_gate(true, protected, Some("gonow-e2ee-v2")),
            E2eePolicyDecision::Allow
        );
    }
}

#[test]
fn doctor_json_matches_expected_schema_on_zero_doriterm_home() {
    let home = tempdir().expect("temp home");
    let report = run_doctor(None, home.path());
    let json: Value = serde_json::to_value(&report).expect("serialize doctor report");

    for key in [
        "coreId",
        "hcConnected",
        "e2eeVersion",
        "dorifaceStatus",
        "doriDetected",
    ] {
        assert!(json.get(key).is_some(), "missing doctor key: {key}");
    }
    assert_eq!(report.e2ee_version, "gonow-e2ee-v2");
    assert!(!report.dori_detected);
}
