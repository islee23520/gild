use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use gonow_crypto::{
    derive_session_keys_client, derive_session_keys_host, generate_nonce, verify_confirm_client,
    verify_confirm_host, CryptoError, Direction, FrameKind, HandshakeParams, IdentityKeypair,
    MediaReassembler, SessionCipher, SessionRegistry, MAX_MEDIA_TOTAL_BYTES, SUITE_V2,
};

static TEST_DIR_COUNTER: AtomicU64 = AtomicU64::new(0);

struct TempDir(PathBuf);

impl TempDir {
    fn new(prefix: &str) -> Self {
        let seq = TEST_DIR_COUNTER.fetch_add(1, Ordering::Relaxed);
        let suffix = hex::encode(generate_nonce());
        let path = std::env::temp_dir().join(format!(
            "gonow-crypto-{prefix}-{}-{seq}-{suffix}",
            std::process::id()
        ));
        fs::create_dir_all(&path).expect("create temp dir");
        Self(path)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn fresh_session() -> (
    IdentityKeypair,
    IdentityKeypair,
    HandshakeParams,
    SessionCipher,
) {
    let host_id = IdentityKeypair::generate();
    let client_id = IdentityKeypair::generate();
    let host_eph = IdentityKeypair::generate();
    let client_eph = IdentityKeypair::generate();
    let params = HandshakeParams {
        host_core_id: "host-core-01".to_owned(),
        device_id: "dev-01".to_owned(),
        host_id_pub: host_id.public_bytes(),
        client_id_pub: client_id.public_bytes(),
        host_eph_pub: host_eph.public_bytes(),
        client_eph_pub: client_eph.public_bytes(),
        client_nonce: generate_nonce(),
        host_nonce: generate_nonce(),
    };
    let client_keys = client_id
        .derive_client_session(&client_eph, &params)
        .expect("client session keys");
    let host_keys = host_id
        .derive_host_session(&host_eph, &params)
        .expect("host session keys");
    assert_eq!(client_keys.session_id, host_keys.session_id);
    assert_eq!(client_keys.c2h_key, host_keys.c2h_key);
    assert_eq!(client_keys.h2c_key, host_keys.h2c_key);
    verify_confirm_host(&client_keys, &host_keys.confirm_host).expect("verify host confirm");
    verify_confirm_client(&host_keys, &client_keys.confirm_client).expect("verify client confirm");

    let mut bad_confirm = host_keys.confirm_host;
    bad_confirm[0] ^= 0x01;
    assert_eq!(
        verify_confirm_host(&client_keys, &bad_confirm),
        Err(CryptoError::AuthFailed)
    );

    let cipher = SessionCipher::new("host-core-01".to_owned(), "dev-01".to_owned(), client_keys);
    (host_id, client_id, params, cipher)
}

#[test]
fn identity_keypair_persists_with_0600_perms_and_rejects_loose_mode() {
    let dir = TempDir::new("identity");
    let key_path = dir.path().join("nested").join("host.key");

    let created = IdentityKeypair::load_or_create(&key_path).expect("create identity");
    let reloaded = IdentityKeypair::load_or_create(&key_path).expect("reload identity");
    assert_eq!(created.public_bytes(), reloaded.public_bytes());
    assert_eq!(
        IdentityKeypair::safety_code(&created.public_bytes()),
        IdentityKeypair::safety_code(&reloaded.public_bytes())
    );

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::metadata(&key_path).expect("stat").permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);

        fs::set_permissions(&key_path, fs::Permissions::from_mode(0o644)).expect("loosen mode");
        let err = IdentityKeypair::load_from_path(&key_path).expect_err("must reject 0644");
        assert_eq!(err.code(), "storage_error");
    }
}

#[test]
fn registry_binds_keys_persists_across_restart_and_bounds_seen_sessions() {
    let dir = TempDir::new("registry");
    let reg_path = dir.path().join("registry.json");
    let client_a = IdentityKeypair::generate();
    let client_b = IdentityKeypair::generate();
    let sid_1 = [0x11u8; 32];
    let sid_2 = [0x22u8; 32];
    let sid_3 = [0x33u8; 32];
    let nonce = [0x44u8; 16];

    let mut reg = SessionRegistry::with_capacity_limits(2, 2).expect("bounded registry");
    reg.approve_device("dev-a", client_a.public_bytes())
        .expect("approve dev-a");
    assert_eq!(
        reg.verify_device_key("dev-a", &client_b.public_bytes()),
        Err(CryptoError::AuthFailed)
    );
    assert_eq!(
        reg.approve_device("dev-a", client_b.public_bytes()),
        Err(CryptoError::AuthFailed)
    );
    reg.verify_device_key("dev-a", &client_a.public_bytes())
        .expect("verify pinned dev-a");

    reg.register_client_nonce("dev-a", nonce)
        .expect("first nonce");
    assert_eq!(
        reg.register_client_nonce("dev-a", nonce),
        Err(CryptoError::SessionIdReused)
    );
    reg.register_session(sid_1).expect("sid_1");
    reg.register_session(sid_2).expect("sid_2");
    reg.register_session(sid_3).expect("sid_3 evicts sid_1");
    assert_eq!(
        reg.register_session(sid_2),
        Err(CryptoError::SessionIdReused)
    );
    reg.revoke_device("dev-b");
    reg.save_to_path(&reg_path).expect("save registry");

    let mut restored = SessionRegistry::load_from_path(&reg_path).expect("load registry");
    assert!(restored.is_revoked("dev-b"));
    assert_eq!(
        restored.register_session(sid_3),
        Err(CryptoError::SessionIdReused)
    );
    assert_eq!(
        restored.register_client_nonce("dev-a", nonce),
        Err(CryptoError::SessionIdReused)
    );
    restored
        .verify_device_key("dev-a", &client_a.public_bytes())
        .expect("pinned key survives reload");
    restored
        .register_session(sid_1)
        .expect("evicted sid_1 allowed once capacity dropped");
}

#[test]
fn corrupted_tag_does_not_burn_replay_window_and_out_of_order_works() {
    let (_h, _c, _p, mut cipher) = fresh_session();
    let registry = SessionRegistry::new();

    let env1 = cipher
        .seal_envelope(Direction::C2h, 1, FrameKind::RpcReq, "r1", b"one")
        .expect("seal 1");
    let env64 = cipher
        .seal_envelope(Direction::C2h, 64, FrameKind::RpcReq, "r64", b"sixty-four")
        .expect("seal 64");

    assert_eq!(
        cipher.seal_envelope(Direction::C2h, 64, FrameKind::RpcReq, "r64", b"dup"),
        Err(CryptoError::InvalidSeq)
    );
    assert_eq!(
        cipher.seal_envelope(Direction::H2c, 0, FrameKind::RpcRes, "r0", b"zero"),
        Err(CryptoError::InvalidSeq)
    );

    let mut tampered = env1.clone();
    tampered.tag = URL_SAFE_NO_PAD.encode([0u8; 16]);
    assert_eq!(
        cipher.open_envelope(Direction::C2h, &tampered, &registry),
        Err(CryptoError::AuthFailed)
    );

    assert_eq!(
        cipher
            .open_envelope(Direction::C2h, &env64, &registry)
            .expect("open 64"),
        b"sixty-four"
    );
    assert_eq!(
        cipher
            .open_envelope(Direction::C2h, &env1, &registry)
            .expect("open 1 after 64"),
        b"one"
    );
    assert_eq!(
        cipher.open_envelope(Direction::C2h, &env1, &registry),
        Err(CryptoError::SeqReplayed)
    );

    let mut v1_env = env1;
    v1_env.v = "v1".to_owned();
    assert_eq!(
        cipher
            .open_envelope(Direction::C2h, &v1_env, &registry)
            .expect_err("legacy v1 rejected")
            .code(),
        "invalid_frame"
    );
}

#[test]
fn low_order_x25519_key_and_key_mismatch_are_rejected() {
    let host_id = IdentityKeypair::generate();
    let client_id = IdentityKeypair::generate();
    let host_eph = IdentityKeypair::generate();
    let client_eph = IdentityKeypair::generate();
    let bad_params = HandshakeParams {
        host_core_id: "host-core-01".to_owned(),
        device_id: "dev-01".to_owned(),
        host_id_pub: [0u8; 32],
        client_id_pub: client_id.public_bytes(),
        host_eph_pub: host_eph.public_bytes(),
        client_eph_pub: client_eph.public_bytes(),
        client_nonce: generate_nonce(),
        host_nonce: generate_nonce(),
    };
    assert_eq!(
        client_id
            .derive_client_session(&client_eph, &bad_params)
            .expect_err("low-order point must fail"),
        CryptoError::LowOrderPoint
    );

    let wrong_priv = [0x55u8; 32];
    let mut host_params = bad_params;
    host_params.host_id_pub = host_id.public_bytes();
    assert_eq!(
        derive_session_keys_host(&wrong_priv, &wrong_priv, &host_params)
            .expect_err("host key mismatch must fail"),
        CryptoError::AuthFailed
    );
    assert_eq!(
        derive_session_keys_client(&wrong_priv, &wrong_priv, &host_params)
            .expect_err("client key mismatch must fail"),
        CryptoError::AuthFailed
    );
}

#[test]
fn media_reassembler_handles_empty_out_of_order_limit_and_truncation() {
    let (_h, _c, _p, mut cipher) = fresh_session();
    let registry = SessionRegistry::new();

    let empty_chunks = cipher
        .seal_media_chunks(Direction::H2c, 1, "empty", &[])
        .expect("empty media");
    assert_eq!(empty_chunks.len(), 1);
    let mut empty_asm = MediaReassembler::new("empty");
    let plain = cipher
        .open_media_chunk(Direction::H2c, &empty_chunks[0], &registry)
        .expect("open empty chunk");
    empty_asm
        .push_chunk(&empty_chunks[0], plain)
        .expect("push empty");
    assert!(empty_asm.finish().expect("finish empty").is_empty());

    let oversize = vec![0xABu8; MAX_MEDIA_TOTAL_BYTES + 1];
    assert_eq!(
        cipher.seal_media_chunks(Direction::H2c, 2, "too-big", &oversize),
        Err(CryptoError::MediaLimitExceeded)
    );

    let payload = vec![0xCDu8; 200_000];
    let chunks = cipher
        .seal_media_chunks(Direction::H2c, 10, "img_01", &payload)
        .expect("seal 200KB media");
    assert_eq!(chunks.len(), 4);

    let mut truncated = MediaReassembler::new("img_01");
    for env in &chunks[..3] {
        let p = cipher
            .open_media_chunk(Direction::H2c, env, &registry)
            .expect("open part");
        truncated.push_chunk(env, p).expect("push part");
    }
    assert_eq!(
        truncated
            .finish()
            .expect_err("missing final must fail")
            .code(),
        "invalid_media_chunk"
    );

    let mut dup_cipher = fresh_session().3;
    let reordered = dup_cipher
        .seal_media_chunks(Direction::H2c, 1, "img_02", &payload)
        .expect("seal img_02");
    let mut asm = MediaReassembler::new("img_02");
    for idx in [3usize, 1, 0, 2] {
        let p = dup_cipher
            .open_media_chunk(Direction::H2c, &reordered[idx], &registry)
            .expect("open out-of-order chunk");
        asm.push_chunk(&reordered[idx], p.clone())
            .expect("push chunk");
        if idx == 1 {
            assert_eq!(
                asm.push_chunk(&reordered[idx], p)
                    .expect_err("dup chunk must fail")
                    .code(),
                "invalid_media_chunk"
            );
        }
    }
    assert_eq!(asm.finish().expect("reassemble img_02"), payload);
}

#[test]
fn compact_pty_frame_rejects_malformed_inputs() {
    let (_h, _c, _p, mut cipher) = fresh_session();
    let rpc = cipher
        .seal_envelope(Direction::C2h, 1, FrameKind::RpcReq, "r1", b"hi")
        .expect("seal rpc");
    assert_eq!(
        SessionCipher::encode_compact_pty_frame(&rpc)
            .expect_err("non-PTY must fail")
            .code(),
        "invalid_frame"
    );

    let pty = cipher
        .seal_envelope(Direction::H2c, 1, FrameKind::PtyCtrl, "pty0", b"{}")
        .expect("seal pty");
    assert_eq!(pty.v, SUITE_V2);
    let mut bin = SessionCipher::encode_compact_pty_frame(&pty).expect("encode compact");
    assert_eq!(
        SessionCipher::decode_compact_pty_frame(&bin).expect("roundtrip"),
        pty
    );

    let mut bad_ver = bin.clone();
    bad_ver[0] = 0x01;
    assert_eq!(
        SessionCipher::decode_compact_pty_frame(&bad_ver)
            .expect_err("bad ver")
            .code(),
        "invalid_frame"
    );

    let mut bad_kind = bin.clone();
    bad_kind[2] = 0x99;
    assert_eq!(
        SessionCipher::decode_compact_pty_frame(&bad_kind)
            .expect_err("bad kind")
            .code(),
        "invalid_frame"
    );

    let mut zero_seq = bin.clone();
    zero_seq[3..11].fill(0);
    assert_eq!(
        SessionCipher::decode_compact_pty_frame(&zero_seq),
        Err(CryptoError::InvalidSeq)
    );

    bin.push(0x00);
    assert_eq!(
        SessionCipher::decode_compact_pty_frame(&bin)
            .expect_err("trailing byte")
            .code(),
        "invalid_frame"
    );
}
