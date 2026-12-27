use std::fs;
use std::path::PathBuf;

use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine as _;
use gonow_crypto::{
    derive_session_keys_client, derive_session_keys_host, CryptoError, Direction, Envelope,
    FrameKind, HandshakeParams, IdentityKeypair, SessionCipher, SessionKeys, SessionRegistry,
};
use serde_json::Value;
use sha2::{Digest, Sha256};

fn load_vectors() -> Value {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../spec/e2ee-v2-vectors.json");
    let raw = fs::read_to_string(&path).expect("read e2ee-v2-vectors.json");
    serde_json::from_str(&raw).expect("parse e2ee-v2-vectors.json")
}

fn decode_hex_32(v: &Value, key: &str) -> [u8; 32] {
    hex::decode(v[key].as_str().expect("hex")).expect("hex").try_into().expect("32B")
}

fn decode_b64url<const N: usize>(v: &Value, key: &str) -> [u8; N] {
    URL_SAFE_NO_PAD
        .decode(v[key].as_str().expect("b64url"))
        .expect("b64url")
        .try_into()
        .expect("fixed bytes")
}

fn handshake_fixture(vectors: &Value) -> ([u8; 32], [u8; 32], [u8; 32], [u8; 32], HandshakeParams) {
    let h = &vectors["handshake"];
    let params = HandshakeParams {
        host_core_id: h["hostCoreId"].as_str().expect("hostCoreId").to_owned(),
        device_id: h["deviceId"].as_str().expect("deviceId").to_owned(),
        host_id_pub: decode_hex_32(&h["hostIdentity"], "pubHex"),
        client_id_pub: decode_hex_32(&h["clientIdentity"], "pubHex"),
        host_eph_pub: decode_hex_32(&h["hostEphemeral"], "pubHex"),
        client_eph_pub: decode_hex_32(&h["clientEphemeral"], "pubHex"),
        client_nonce: decode_b64url::<16>(h, "clientNonceB64Url"),
        host_nonce: decode_b64url::<16>(h, "hostNonceB64Url"),
    };
    (
        decode_hex_32(&h["hostIdentity"], "privHex"),
        decode_hex_32(&h["clientIdentity"], "privHex"),
        decode_hex_32(&h["hostEphemeral"], "privHex"),
        decode_hex_32(&h["clientEphemeral"], "privHex"),
        params,
    )
}

fn golden_session_keys(vectors: &Value) -> SessionKeys {
    let h = &vectors["handshake"];
    SessionKeys {
        session_id: decode_hex_32(h, "sessionIdHex"),
        c2h_key: decode_hex_32(h, "c2hKeyHex"),
        h2c_key: decode_hex_32(h, "h2cKeyHex"),
        confirm_host: decode_b64url::<32>(h, "confirmHostB64Url"),
        confirm_client: decode_b64url::<32>(h, "confirmClientB64Url"),
    }
}

fn make_cipher(vectors: &Value) -> SessionCipher {
    let h = &vectors["handshake"];
    SessionCipher::new(
        h["hostCoreId"].as_str().expect("hostCoreId").to_owned(),
        h["deviceId"].as_str().expect("deviceId").to_owned(),
        golden_session_keys(vectors),
    )
}

#[test]
fn handshake_3dh_hkdf_and_confirm_match_golden_vectors() {
    let vectors = load_vectors();
    let h = &vectors["handshake"];
    let (host_id_priv, client_id_priv, host_eph_priv, client_eph_priv, params) =
        handshake_fixture(&vectors);

    assert_eq!(
        IdentityKeypair::safety_code(&params.host_id_pub),
        h["hostIdentity"]["safetyCode"].as_str().expect("safetyCode")
    );
    assert_eq!(
        IdentityKeypair::safety_code(&params.client_id_pub),
        h["clientIdentity"]["safetyCode"].as_str().expect("safetyCode")
    );

    let client_keys =
        derive_session_keys_client(&client_id_priv, &client_eph_priv, &params).expect("client 3-DH");
    let host_keys =
        derive_session_keys_host(&host_id_priv, &host_eph_priv, &params).expect("host 3-DH");

    let expected = golden_session_keys(&vectors);
    assert_eq!(client_keys.session_id, expected.session_id);
    assert_eq!(client_keys.c2h_key, expected.c2h_key);
    assert_eq!(client_keys.h2c_key, expected.h2c_key);
    assert_eq!(client_keys.confirm_host, expected.confirm_host);
    assert_eq!(client_keys.confirm_client, expected.confirm_client);
    assert_eq!(host_keys.c2h_key, expected.c2h_key);
    assert_eq!(host_keys.h2c_key, expected.h2c_key);
}

#[test]
fn positive_rpc_sse_and_pty_vectors_match_and_encode_compact_binary() {
    let vectors = load_vectors();
    let mut cipher = make_cipher(&vectors);
    let registry = SessionRegistry::new();

    for (field, dir, kind) in [
        ("rpcRequest", Direction::C2h, FrameKind::RpcReq),
        ("rpcResponse", Direction::H2c, FrameKind::RpcRes),
        ("sseEvent", Direction::H2c, FrameKind::SseEvent),
        ("ptyFrame", Direction::H2c, FrameKind::PtyData),
    ] {
        let vec_item = &vectors["positive"][field];
        let expected_env: Envelope =
            serde_json::from_value(vec_item["envelope"].clone()).expect("envelope");
        let plaintext = STANDARD
            .decode(vec_item["plaintextB64"].as_str().expect("plaintextB64"))
            .expect("base64");

        let sealed = cipher
            .seal_envelope(dir, expected_env.seq, kind, &expected_env.stream_id, &plaintext)
            .expect("seal golden vector");
        assert_eq!(sealed, expected_env);

        let opened = cipher
            .open_envelope(dir, &expected_env, &registry)
            .expect("open golden vector");
        assert_eq!(opened, plaintext);
    }

    let pty = &vectors["positive"]["ptyFrame"];
    let pty_env: Envelope = serde_json::from_value(pty["envelope"].clone()).expect("pty env");
    let expected_bin = STANDARD
        .decode(pty["compactBinaryFrameB64"].as_str().expect("compact b64"))
        .expect("base64");
    let encoded = SessionCipher::encode_compact_pty_frame(&pty_env).expect("encode compact");
    assert_eq!(encoded, expected_bin);
    let decoded = SessionCipher::decode_compact_pty_frame(&expected_bin).expect("decode compact");
    assert_eq!(decoded, pty_env);
}

#[test]
fn positive_media_chunks_64kib_roundtrip_and_sha256() {
    let vectors = load_vectors();
    let media = &vectors["positive"]["mediaChunks"];
    let chunks = media["chunks"].as_array().expect("chunks array");
    assert_eq!(chunks.len(), 2);

    let mut full_plain = Vec::new();
    for c in chunks {
        let part = STANDARD
            .decode(c["plaintextB64"].as_str().expect("plaintextB64"))
            .expect("base64");
        full_plain.extend_from_slice(&part);
    }
    assert_eq!(full_plain.len(), media["totalBytes"].as_u64().expect("totalBytes") as usize);

    let mut cipher = make_cipher(&vectors);
    let registry = SessionRegistry::new();

    let sealed = cipher
        .seal_media_chunks(
            Direction::H2c,
            4,
            media["streamId"].as_str().expect("streamId"),
            &full_plain,
        )
        .expect("seal 2-chunk 64KiB media");
    assert_eq!(sealed.len(), 2);

    let mut reassembled = Vec::new();
    for (idx, c) in chunks.iter().enumerate() {
        let expected_env: Envelope =
            serde_json::from_value(c["envelope"].clone()).expect("chunk env");
        assert_eq!(sealed[idx], expected_env);
        let opened = cipher
            .open_media_chunk(Direction::H2c, &expected_env, &registry)
            .expect("open media chunk");
        reassembled.extend_from_slice(&opened);
    }

    let digest = hex::encode(Sha256::digest(&reassembled));
    assert_eq!(digest, media["fullSha256Hex"].as_str().expect("sha256"));
}

#[test]
fn negative_vectors_reject_all_six_attack_classes() {
    let vectors = load_vectors();
    let h = &vectors["handshake"];
    let negs = vectors["negative"].as_array().expect("negative array");
    assert_eq!(negs.len(), 6);

    for item in negs {
        let name = item["name"].as_str().expect("name");
        let expected_code = item["expectedError"].as_str().expect("expectedError");
        let mut cipher = make_cipher(&vectors);
        let mut registry = SessionRegistry::new();

        let err = match name {
            "flipped_aad_bit" => {
                let mut env: Envelope =
                    serde_json::from_value(item["envelope"].clone()).expect("env");
                env.stream_id = "req_00".to_owned();
                cipher
                    .open_envelope(Direction::C2h, &env, &registry)
                    .expect_err("flipped AAD bit must fail")
            }
            "replayed_seq" => {
                let env: Envelope =
                    serde_json::from_value(item["envelope"].clone()).expect("env");
                cipher
                    .open_envelope(Direction::C2h, &env, &registry)
                    .expect("first seq=1 succeeds");
                cipher
                    .open_envelope(Direction::C2h, &env, &registry)
                    .expect_err("replayed seq=1 must fail")
            }
            "out_of_window_seq" => {
                let priming: Envelope =
                    serde_json::from_value(item["primingEnvelope"].clone()).expect("priming");
                let stale: Envelope =
                    serde_json::from_value(item["envelope"].clone()).expect("stale");
                cipher
                    .open_envelope(Direction::C2h, &priming, &registry)
                    .expect("priming seq=65 succeeds");
                cipher
                    .open_envelope(Direction::C2h, &stale, &registry)
                    .expect_err("seq=1 after seq=65 must fail")
            }
            "reused_session_id" => {
                let sid = decode_hex_32(h, "sessionIdHex");
                registry.register_session(sid).expect("first registration succeeds");
                registry
                    .register_session(sid)
                    .expect_err("reused sessionId must fail")
            }
            "wrong_direction_key" => {
                let env: Envelope =
                    serde_json::from_value(item["envelope"].clone()).expect("env");
                cipher
                    .open_envelope(Direction::H2c, &env, &registry)
                    .expect_err("wrong direction key must fail")
            }
            "tampered_media_chunk_is_final" => {
                let env: Envelope =
                    serde_json::from_value(item["envelope"].clone()).expect("env");
                cipher
                    .open_media_chunk(Direction::H2c, &env, &registry)
                    .expect_err("tampered media isFinal must fail")
            }
            other => panic!("unexpected negative vector: {other}"),
        };

        assert_eq!(err.code(), expected_code, "vector {name} error code mismatch");
    }
}

#[test]
fn single_device_revocation_rejects_frame_before_decrypt() {
    let vectors = load_vectors();
    let device_id = vectors["handshake"]["deviceId"].as_str().expect("deviceId");
    let mut cipher = make_cipher(&vectors);
    let mut registry = SessionRegistry::new();
    registry.revoke_device(device_id);
    assert!(registry.is_revoked(device_id));

    let env: Envelope = serde_json::from_value(vectors["positive"]["rpcRequest"]["envelope"].clone())
        .expect("rpcRequest envelope");
    let err = cipher
        .open_envelope(Direction::C2h, &env, &registry)
        .expect_err("revoked device must be rejected before decrypt");
    assert_eq!(err, CryptoError::DeviceRevoked);
}
