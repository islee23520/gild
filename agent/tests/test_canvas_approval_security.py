"""Adversarial 8-vector security, pause/exit/resume, isolated-closure, and parity tests for Canvas HotL approvals."""
from __future__ import annotations

import asyncio, base64, concurrent.futures, importlib.util, json, os, shutil, subprocess, sys, threading, types  # noqa: E401
from pathlib import Path
from typing import Awaitable, Callable, Dict, List, Optional, Tuple

import pytest

import canvas_approval as approval
import canvas_compiler
import canvas_eval
import canvas_mcp
from canvas_schema import SCHEMA_VERSION, JsonMap
from canvas_store import CanvasStore
from dag_store import DagCache

_REPO = Path(__file__).resolve().parents[2]
_SCRIPTS = _REPO / "agent" / "plugins" / "omo-native" / "scripts"
_RELAY_APPROVAL_MJS = _REPO / "services" / "relay" / "server" / "canvas-approval.mjs"
_RELAY_CRYPTO = _REPO / "services" / "relay" / "server" / "canvas-approval-crypto.mjs"
_AGENT_CRYPTO = _SCRIPTS / "crypto" / "canvas-approval-crypto.mjs"
_RELAY_PROBE = _REPO / "services" / "relay" / "probes" / "dag_probe.py"
_DESKTOP_PROBE = _REPO / "apps" / "desktop" / "mods" / "chat-layout" / "providers" / "dag_probe.py"


def _gen_keypair(kind: str = "ec") -> Tuple[str, str]:
    script = (
        "import crypto from 'node:crypto';"
        f"const kp = {kind!r} === 'ec' ? crypto.generateKeyPairSync('ec', {{ namedCurve: 'prime256v1' }}) : crypto.generateKeyPairSync('ed25519');"
        "console.log(JSON.stringify({pub: kp.publicKey.export({type:'spki',format:'pem'}), priv: kp.privateKey.export({type:'pkcs8',format:'pem'})}));"
    )
    proc = subprocess.run(["node", "--input-type=module", "-e", script], capture_output=True, text=True, check=True)
    pair = json.loads(proc.stdout)
    return str(pair["pub"]), str(pair["priv"])


def _sign_payload(canonical: str, challenge_b64u: str, priv_pem: str, kind: str = "ec", *, webauthn: Optional[JsonMap] = None) -> Tuple[str, Optional[JsonMap]]:
    req = {"canonical": canonical, "challengeB64u": challenge_b64u, "privPem": priv_pem, "kind": kind, "webauthn": webauthn}
    script = (
        "import crypto from 'node:crypto'; import fs from 'node:fs';"
        "const r = JSON.parse(fs.readFileSync(0, 'utf8'));"
        "const k = crypto.createPrivateKey({ key: r.privPem, format: 'pem', type: 'pkcs8' });"
        "let msg = Buffer.from(r.canonical, 'utf8'); let wm = null;"
        "if (r.webauthn) {"
        "  const sha = (b) => crypto.createHash('sha256').update(b).digest();"
        "  const b64u = (b) => Buffer.from(b).toString('base64').replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'');"
        "  const cnt = Buffer.alloc(4); cnt.writeUInt32BE(r.webauthn.signCount ?? 1, 0);"
        "  const auth = Buffer.concat([sha(Buffer.from(r.webauthn.rpId, 'utf8')), Buffer.from([r.webauthn.flags ?? 0x05]), cnt]);"
        "  const client = Buffer.from(JSON.stringify({ type: r.webauthn.type ?? 'webauthn.get', challenge: r.webauthn.challenge ?? r.challengeB64u, origin: r.webauthn.origin }), 'utf8');"
        "  msg = Buffer.concat([auth, sha(client)]);"
        "  wm = { authenticatorDataB64: b64u(auth), clientDataJSONB64: b64u(client) };"
        "}"
        "const sig = r.kind === 'ed25519' ? crypto.sign(null, msg, k) : crypto.sign('sha256', msg, { key: k, dsaEncoding: 'der' });"
        "console.log(JSON.stringify({ signatureB64: sig.toString('base64'), webauthnMaterial: wm }));"
    )
    proc = subprocess.run(["node", "--input-type=module", "-e", script], input=json.dumps(req), capture_output=True, text=True, check=True)
    res = json.loads(proc.stdout)
    return str(res["signatureB64"]), res["webauthnMaterial"]


def _sign_challenge(ch: JsonMap, decision: str, priv_pem: str, kind: str = "ec", *, webauthn: Optional[JsonMap] = None) -> Tuple[str, Optional[JsonMap], str, str]:
    canon = approval._run_verifier({"op": "canonicalize", "payload": approval._canonical_fields(ch, decision)})
    assert canon["ok"] is True
    sig, wm = _sign_payload(str(canon["canonical"]), str(canon["challengeB64u"]), priv_pem, kind, webauthn=webauthn)
    return sig, wm, str(canon["canonical"]), str(canon["challengeB64u"])


def _flip_sig_byte(sig_b64: str, index: int = -1) -> str:
    raw = bytearray(base64.b64decode(sig_b64))
    raw[index] ^= 0x01
    return base64.b64encode(bytes(raw)).decode("ascii")


def _gated_canvas(canvas_id: str, *, require_bio: bool = False) -> JsonMap:
    p_in = [{"id": "in", "name": "In", "dataType": "any"}]
    p_out = [{"id": "out", "name": "Out", "dataType": "json"}]
    return {
        "schemaVersion": SCHEMA_VERSION, "id": canvas_id, "title": canvas_id, "rev": 0,
        "nodes": {
            "prep": {"id": "prep", "kind": "agent", "label": "Prep", "position": {"x": 80, "y": 120}, "inputs": [], "outputs": p_out, "config": {"prompt": "prepare"}},
            "gate": {"id": "gate", "kind": "approval_gate", "label": "Gate", "position": {"x": 300, "y": 120}, "inputs": p_in, "outputs": p_out, "approvalPolicy": {"required": True, "requireBiometricOnly": require_bio}, "config": {"prompt": "Approve deploy"}},
            "side": {"id": "side", "kind": "agent", "label": "Side", "position": {"x": 300, "y": 260}, "inputs": p_in, "outputs": p_out, "config": {"prompt": "collect diagnostics"}},
            "deploy": {"id": "deploy", "kind": "agent", "label": "Deploy", "position": {"x": 540, "y": 120}, "inputs": p_in, "outputs": p_out, "config": {"prompt": "deploy prod"}},
        },
        "edges": {
            "e1": {"id": "e1", "semantic": "flow", "from": {"nodeId": "prep", "portId": "out"}, "to": {"nodeId": "gate", "portId": "in"}},
            "e2": {"id": "e2", "semantic": "flow", "from": {"nodeId": "prep", "portId": "out"}, "to": {"nodeId": "side", "portId": "in"}},
            "e3": {"id": "e3", "semantic": "flow", "from": {"nodeId": "gate", "portId": "out"}, "to": {"nodeId": "deploy", "portId": "in"}},
        },
    }


def _setup_gate_cache(tmp_path: Path, key: str, *, require_bio: bool = False, initiator: str = "bob") -> Tuple[DagCache, JsonMap, str]:
    doc = _gated_canvas(key, require_bio=require_bio)
    cache = DagCache(key, cwd=str(tmp_path), kind="dag")
    cache.declare_nodes([{"id": "gate", "deps": [], "mode": "approval_gate"}, {"id": "deploy", "deps": ["gate"], "mode": "agent"}])
    digest = approval.compute_action_digest(doc["nodes"]["gate"], {"prep": "ok"})
    ch = approval.create_challenge(cache, doc["nodes"]["gate"], digest, "Approve deploy", 1, ttl_sec=600, initiator_principal=initiator)
    return cache, ch, digest


async def _mock_parallel(items: List[JsonMap], fn: Callable[[JsonMap], Awaitable[None]]) -> List[None]:
    return list(await asyncio.gather(*(fn(item) for item in items)))


class _FakeChild:
    def __init__(self, result: str, cid: str = "c-1", tokens: int = 10) -> None:
        self._result, self.conversation_id, self.tokens_used = result, cid, tokens

    def __await__(self):
        async def _go() -> str:
            return self._result
        return _go().__await__()


def test_vector1_boolean_and_unsigned_approval_rejected(tmp_path: Path) -> None:
    ec_pub, _ = _gen_keypair("ec")
    approval.enroll_approver(str(tmp_path), credential_id="cred-1", principal_id="alice", public_key_spki_pem=ec_pub, platform="apple_secure_enclave", biometry_only=True)
    cache, ch, _ = _setup_gate_cache(tmp_path, "v1-bool")
    canon = approval._run_verifier({"op": "canonicalize", "payload": approval._canonical_fields(ch, "approve")})
    assert canon["ok"] is True

    for bad_sig in ("", None, "true", True):
        with pytest.raises(approval.ApprovalError) as exc:
            approval.resolve_challenge(cache, str(tmp_path), ch["challengeId"], decision="approve", credential_id="cred-1", signature_b64=bad_sig, principal_id="alice")  # type: ignore[arg-type]
        assert exc.value.code == "INVALID_SIGNATURE"

        vr = approval._run_verifier({"op": "verify", "publicKeySpkiPem": ec_pub, "signatureB64": bad_sig, "payloadCanonical": canon["canonical"], "platform": "apple_secure_enclave", "biometryOnly": True})
        assert vr["ok"] is False and vr["code"] == "INVALID_SIGNATURE"


def test_vector2_tampered_signature_and_signed_fields_rejected(tmp_path: Path) -> None:
    ec_pub, ec_priv = _gen_keypair("ec")
    ed_pub, ed_priv = _gen_keypair("ed25519")
    approval.enroll_approver(str(tmp_path), credential_id="cred-ec", principal_id="alice", public_key_spki_pem=ec_pub, platform="apple_secure_enclave", biometry_only=True)
    approval.enroll_approver(str(tmp_path), credential_id="cred-ed", principal_id="alice", public_key_spki_pem=ed_pub, platform="android_keystore", biometry_only=True)
    approval.enroll_approver(str(tmp_path), credential_id="cred-wa", principal_id="alice", public_key_spki_pem=ec_pub, platform="webauthn", rp_id="gild.example")

    cache, ch, _ = _setup_gate_cache(tmp_path, "v2-tamper")
    sig_ec, _, canon_str, ch_b64u = _sign_challenge(ch, "approve", ec_priv, "ec")
    sig_ed, _, _, _ = _sign_challenge(ch, "approve", ed_priv, "ed25519")
    sig_wa, wm_wa, _, _ = _sign_challenge(ch, "approve", ec_priv, "ec", webauthn={"rpId": "gild.example", "origin": "https://gild.example", "flags": 0x05})

    for cid, plat, sig, wm, kw in (
        ("cred-ec", "apple_secure_enclave", _flip_sig_byte(sig_ec, -2), None, {}),
        ("cred-ed", "android_keystore", _flip_sig_byte(sig_ed, 10), None, {}),
        ("cred-wa", "webauthn", _flip_sig_byte(sig_wa, -2), wm_wa, {"expected_rp_id": "gild.example", "expected_origins": ["https://gild.example"]}),
    ):
        with pytest.raises(approval.ApprovalError) as exc:
            approval.resolve_challenge(cache, str(tmp_path), ch["challengeId"], decision="approve", credential_id=cid, signature_b64=sig, principal_id="alice", webauthn_material=wm, **kw)
        assert exc.value.code == "INVALID_SIGNATURE", plat

    # Decision mutation rejected
    with pytest.raises(approval.ApprovalError) as exc_dec:
        approval.resolve_challenge(cache, str(tmp_path), ch["challengeId"], decision="deny", credential_id="cred-ec", signature_b64=sig_ec, principal_id="alice")
    assert exc_dec.value.code == "INVALID_SIGNATURE"

    # Mutating any signed field on disk invalidates original signature
    mutations: List[Tuple[str, object]] = [
        ("actionDigestSha256", "f" * 64),
        ("nonce", "0" * 32),
        ("checkpointSeq", 99),
        ("targetHost", "rogue-host"),
    ]
    for idx, (field, bad_val) in enumerate(mutations, 1):
        m_cache, m_ch, _ = _setup_gate_cache(tmp_path, f"v2-mut-{idx}")
        m_sig, _, _, _ = _sign_challenge(m_ch, "approve", ed_priv, "ed25519")
        raw = json.loads(Path(m_cache.path).read_text(encoding="utf-8"))
        raw["pending_approvals"][m_ch["challengeId"]][field] = bad_val
        Path(m_cache.path).write_text(json.dumps(raw), encoding="utf-8")
        with pytest.raises(approval.ApprovalError) as exc_mut:
            approval.resolve_challenge(m_cache, str(tmp_path), m_ch["challengeId"], decision="approve", credential_id="cred-ed", signature_b64=m_sig, principal_id="alice")
        assert exc_mut.value.code == "INVALID_SIGNATURE", field

    # Node verifier rejects mutated canonical payload for each signed field
    base_fields = approval._canonical_fields(ch, "approve")
    for field, bad_val in [("decision", "deny"), *mutations]:
        mut_fields = {**base_fields, field: bad_val}
        mut_canon = approval._run_verifier({"op": "canonicalize", "payload": mut_fields})
        assert mut_canon["ok"] is True and mut_canon["canonical"] != canon_str
        vr = approval._run_verifier({"op": "verify", "publicKeySpkiPem": ed_pub, "signatureB64": sig_ed, "payloadCanonical": mut_canon["canonical"], "platform": "android_keystore", "expectedChallengeB64u": ch_b64u, "biometryOnly": True})
        assert vr["ok"] is False and vr["code"] == "INVALID_SIGNATURE", field


def test_vector3_expired_challenge_persists_terminal_state(tmp_path: Path) -> None:
    ec_pub, ec_priv = _gen_keypair("ec")
    approval.enroll_approver(str(tmp_path), credential_id="cred-1", principal_id="alice", public_key_spki_pem=ec_pub, platform="apple_secure_enclave", biometry_only=True)
    cache, ch, _ = _setup_gate_cache(tmp_path, "v3-exp")
    sig, _, _, _ = _sign_challenge(ch, "approve", ec_priv, "ec")

    raw = json.loads(Path(cache.path).read_text(encoding="utf-8"))
    raw["pending_approvals"][ch["challengeId"]]["expiresAt"] = "2000-01-01T00:00:00+00:00"
    Path(cache.path).write_text(json.dumps(raw), encoding="utf-8")

    with pytest.raises(approval.ApprovalError) as exc:
        approval.resolve_challenge(cache, str(tmp_path), ch["challengeId"], decision="approve", credential_id="cred-1", signature_b64=sig, principal_id="alice")
    assert exc.value.code == "CHALLENGE_EXPIRED"

    s = cache.summary()
    assert s["status"] == "failed"
    assert s["pending_approvals"][ch["challengeId"]]["status"] == "expired"
    assert s["nodes"]["gate"]["status"] == "failed" and s["nodes"]["gate"]["error"] == "approval_expired"
    assert s["nodes"]["deploy"]["status"] == "skipped"


def test_vector4_concurrent_and_cross_challenge_nonce_replay_rejected(tmp_path: Path) -> None:
    ec_pub, ec_priv = _gen_keypair("ec")
    approval.enroll_approver(str(tmp_path), credential_id="cred-1", principal_id="alice", public_key_spki_pem=ec_pub, platform="apple_secure_enclave", biometry_only=True)

    # Sequential + concurrent replay on .rwlock
    cache, ch, _ = _setup_gate_cache(tmp_path, "v4-conc")
    sig, _, _, _ = _sign_challenge(ch, "approve", ec_priv, "ec")
    barrier = threading.Barrier(6)

    def _attempt() -> str:
        barrier.wait(timeout=5.0)
        try:
            approval.resolve_challenge(DagCache("v4-conc", cwd=str(tmp_path), kind="dag"), str(tmp_path), ch["challengeId"], decision="approve", credential_id="cred-1", signature_b64=sig, principal_id="alice")
            return "OK"
        except approval.ApprovalError as exc:
            return exc.code

    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        outcomes = list(pool.map(lambda _: _attempt(), range(6)))

    assert outcomes.count("OK") == 1
    assert outcomes.count("ALREADY_RESOLVED") == 5

    # Sequential duplicate still rejected
    with pytest.raises(approval.ApprovalError) as exc_seq:
        approval.resolve_challenge(cache, str(tmp_path), ch["challengeId"], decision="approve", credential_id="cred-1", signature_b64=sig, principal_id="alice")
    assert exc_seq.value.code == "ALREADY_RESOLVED"

    # Reusing valid signature across a different challenge/nonce fails
    cache2, ch2, _ = _setup_gate_cache(tmp_path, "v4-cross")
    with pytest.raises(approval.ApprovalError) as exc_cross:
        approval.resolve_challenge(cache2, str(tmp_path), ch2["challengeId"], decision="approve", credential_id="cred-1", signature_b64=sig, principal_id="alice")
    assert exc_cross.value.code == "INVALID_SIGNATURE"


def test_vector5_self_review_agent_origin_and_mcp_boundary(tmp_path: Path) -> None:
    ec_pub, ec_priv = _gen_keypair("ec")
    approval.enroll_approver(str(tmp_path), credential_id="cred-human", principal_id="alice", public_key_spki_pem=ec_pub, platform="apple_secure_enclave", biometry_only=True)
    with pytest.raises(approval.ApprovalError) as exc_enroll:
        approval.enroll_approver(str(tmp_path), credential_id="cred-agent", principal_id="agent:codex-worker", public_key_spki_pem=ec_pub, platform="apple_secure_enclave", biometry_only=True)
    assert exc_enroll.value.code == "SELF_REVIEW_FORBIDDEN"
    # Even if an agent credential were injected directly on disk, resolve_challenge must still reject it.
    ap_path = tmp_path / ".omo" / "canvas-approvers.json"
    ap_doc = json.loads(ap_path.read_text(encoding="utf-8"))
    ap_doc["credentials"]["cred-agent"] = {"credentialId": "cred-agent", "principalId": "agent:codex-worker", "publicKeySpkiPem": ec_pub, "platform": "apple_secure_enclave", "biometryOnly": True, "rpId": "localhost", "label": "", "status": "active", "createdAt": "2027-01-01T00:00:00+00:00", "revokedAt": None}
    ap_path.write_text(json.dumps(ap_doc), encoding="utf-8")

    cache, ch, _ = _setup_gate_cache(tmp_path, "v5-src", initiator="bob")
    sig, _, _, _ = _sign_challenge(ch, "approve", ec_priv, "ec")

    for src in ("agent", "mcp", "bot", "agent:sub-worker", "AGENT:bot"):
        with pytest.raises(approval.ApprovalError) as exc_src:
            approval.resolve_challenge(cache, str(tmp_path), ch["challengeId"], decision="approve", credential_id="cred-human", signature_b64=sig, principal_id="alice", source=src)
        assert exc_src.value.code == "SELF_REVIEW_FORBIDDEN", src

    with pytest.raises(approval.ApprovalError) as exc_pid:
        approval.resolve_challenge(cache, str(tmp_path), ch["challengeId"], decision="approve", credential_id="cred-agent", signature_b64=sig, principal_id="agent:codex-worker")
    assert exc_pid.value.code == "SELF_REVIEW_FORBIDDEN"

    cache_self, ch_self, _ = _setup_gate_cache(tmp_path, "v5-self", initiator="alice")
    sig_self, _, _, _ = _sign_challenge(ch_self, "approve", ec_priv, "ec")
    with pytest.raises(approval.ApprovalError) as exc_self:
        approval.resolve_challenge(cache_self, str(tmp_path), ch_self["challengeId"], decision="approve", credential_id="cred-human", signature_b64=sig_self, principal_id="alice")
    assert exc_self.value.code == "SELF_REVIEW_FORBIDDEN"

    tool_names = [str(t["name"]) for t in canvas_mcp.TOOLS]
    assert set(tool_names) == {"canvas_list", "canvas_get", "canvas_create", "canvas_patch", "canvas_compile_dag", "canvas_pending_approvals"}
    for forbidden in ("approve", "sign", "enroll", "revoke", "resolve"):
        assert not any(forbidden in name.lower() for name in tool_names)


def test_vector6_open_auth_and_webauthn_uv_rp_origin_enforced(tmp_path: Path) -> None:
    ec_pub, ec_priv = _gen_keypair("ec")
    approval.enroll_approver(str(tmp_path), credential_id="cred-wa", principal_id="alice", public_key_spki_pem=ec_pub, platform="webauthn", rp_id="gild.example")
    cache, ch, _ = _setup_gate_cache(tmp_path, "v6-wa", require_bio=True)

    # 1. Node Relay service rejects open auth context (403 APPROVAL_AUTH_REQUIRED) on enroll/verify/resolve/revoke
    #    and enforces WebAuthn UV / RP / Origin / biometric-only hardware policy.
    sig_nouv, wm_nouv, _, _ = _sign_challenge(ch, "approve", ec_priv, "ec", webauthn={"rpId": "gild.example", "origin": "https://gild.example", "flags": 0x01})
    sig_badrp, wm_badrp, _, _ = _sign_challenge(ch, "approve", ec_priv, "ec", webauthn={"rpId": "evil.example", "origin": "https://gild.example", "flags": 0x05})
    sig_badorig, wm_badorig, _, _ = _sign_challenge(ch, "approve", ec_priv, "ec", webauthn={"rpId": "gild.example", "origin": "https://evil.example", "flags": 0x05})
    sig_okwa, wm_okwa, _, _ = _sign_challenge(ch, "approve", ec_priv, "ec", webauthn={"rpId": "gild.example", "origin": "https://gild.example", "flags": 0x05})

    node_payload = {
        "moduleUrl": _RELAY_APPROVAL_MJS.as_uri(),
        "cwd": str(tmp_path),
        "challengeId": ch["challengeId"],
        "pubPem": ec_pub,
        "sigOk": sig_okwa,
        "wmOk": wm_okwa,
        "sigNoUv": sig_nouv,
        "wmNoUv": wm_nouv,
        "sigBadRp": sig_badrp,
        "wmBadRp": wm_badrp,
        "sigBadOrig": sig_badorig,
        "wmBadOrig": wm_badorig,
    }
    node_script = (
        "import fs from 'node:fs';"
        "const d = JSON.parse(fs.readFileSync(0, 'utf8'));"
        "const { createCanvasApprovalService } = await import(d.moduleUrl);"
        "const svc = createCanvasApprovalService({ validateCwd: () => d.cwd, rpId: 'gild.example', trustedOrigins: ['https://gild.example'], autoResume: false });"
        "const openAuth = { id: 'open', login: '__local__', isLocalOwner: true };"
        "const aliceAuth = { id: 'u-alice', login: 'alice', isLocalOwner: true };"
        "const req = { headers: { host: 'gild.example', origin: 'https://gild.example' } };"
        "const catchErr = async (fn) => { try { await fn(); return { ok: true }; } catch (e) { return { ok: false, status: e.status, code: e.code }; } };"
        "const out = {"
        "  openEnrollOpts: await catchErr(() => svc.createEnrollOptions({ req, authUser: openAuth })),"
        "  openEnrollVerify: await catchErr(() => svc.verifyEnrollment({ req, authUser: openAuth, cwd: d.cwd, body: { platform: 'apple_secure_enclave', credentialId: 'x1', publicKeySpkiPem: d.pubPem } })),"
        "  openResolve: await catchErr(() => svc.resolveApproval({ req, authUser: openAuth, cwd: d.cwd, challengeId: d.challengeId, body: { decision: 'approve', credentialId: 'cred-wa', signature: d.sigOk, webauthnMaterial: d.wmOk } })),"
        "  openRevoke: await catchErr(() => svc.revokeApprover({ authUser: openAuth, cwd: d.cwd, credentialId: 'cred-wa' })),"
        "  noUv: await catchErr(() => svc.resolveApproval({ req, authUser: aliceAuth, cwd: d.cwd, challengeId: d.challengeId, body: { decision: 'approve', credentialId: 'cred-wa', signature: d.sigNoUv, webauthnMaterial: d.wmNoUv } })),"
        "  badRp: await catchErr(() => svc.resolveApproval({ req, authUser: aliceAuth, cwd: d.cwd, challengeId: d.challengeId, body: { decision: 'approve', credentialId: 'cred-wa', signature: d.sigBadRp, webauthnMaterial: d.wmBadRp } })),"
        "  badOrig: await catchErr(() => svc.resolveApproval({ req, authUser: aliceAuth, cwd: d.cwd, challengeId: d.challengeId, body: { decision: 'approve', credentialId: 'cred-wa', signature: d.sigBadOrig, webauthnMaterial: d.wmBadOrig } })),"
        "  bioOnly: await catchErr(() => svc.resolveApproval({ req, authUser: aliceAuth, cwd: d.cwd, challengeId: d.challengeId, body: { decision: 'approve', credentialId: 'cred-wa', signature: d.sigOk, webauthnMaterial: d.wmOk } })),"
        "};"
        "console.log(JSON.stringify(out));"
    )
    proc = subprocess.run(["node", "--input-type=module", "-e", node_script], input=json.dumps(node_payload), capture_output=True, text=True, check=True)
    res = json.loads(proc.stdout)
    for key in ("openEnrollOpts", "openEnrollVerify", "openResolve", "openRevoke"):
        assert res[key]["status"] == 403 and res[key]["code"] == "APPROVAL_AUTH_REQUIRED", key
    assert res["noUv"]["status"] == 403 and res["noUv"]["code"] == "ASSURANCE_INSUFFICIENT"
    assert res["badRp"]["status"] == 403 and res["badRp"]["code"] == "INVALID_RP_ID"
    assert res["badOrig"]["status"] == 403 and res["badOrig"]["code"] == "INVALID_ORIGIN"
    assert res["bioOnly"]["status"] == 403 and res["bioOnly"]["code"] == "BIOMETRIC_HARDWARE_REQUIRED"

    # 2. Python resolve_challenge enforces the same WebAuthn UV / RP / Origin / biometric-only rules
    for sig, wm, code in (
        (sig_nouv, wm_nouv, "ASSURANCE_INSUFFICIENT"),
        (sig_badrp, wm_badrp, "INVALID_RP_ID"),
        (sig_badorig, wm_badorig, "INVALID_ORIGIN"),
        (sig_okwa, wm_okwa, "BIOMETRIC_HARDWARE_REQUIRED"),
    ):
        with pytest.raises(approval.ApprovalError) as exc:
            approval.resolve_challenge(cache, str(tmp_path), ch["challengeId"], decision="approve", credential_id="cred-wa", signature_b64=sig, principal_id="alice", webauthn_material=wm, expected_rp_id="gild.example", expected_origins=["https://gild.example"])
        assert exc.value.code == code


def test_vector7_input_and_prompt_mutation_invalidates_approval_cache(tmp_path: Path) -> None:
    ec_pub, ec_priv = _gen_keypair("ec")
    approval.enroll_approver(str(tmp_path), credential_id="cred-1", principal_id="alice", public_key_spki_pem=ec_pub, platform="apple_secure_enclave", biometry_only=True)

    # 1. Gated LLM node: prompt mutation & upstream input mutation force re-approval
    waves_a = [
        [{"id": "prep", "mode": "agent", "prompt": "emit input A", "dependsOn": []}],
        [{"id": "llm_gate", "mode": "agent", "prompt": "run action A", "dependsOn": ["prep"], "approvalPolicy": {"required": True, "requireBiometricOnly": True}}],
    ]
    cache = DagCache("v7-llm", cwd=str(tmp_path), kind="dag")
    p1: JsonMap = {}
    asyncio.run(canvas_eval.execute_canvas(waves_a, cache, lambda *_a, **_k: _FakeChild("input-A"), _mock_parallel, pause_out=p1))
    assert p1.get("paused") is True
    ch1 = p1["pendingChallenges"][0]
    sig1, _, _, _ = _sign_challenge(ch1, "approve", ec_priv, "ec")
    approval.resolve_challenge(cache, str(tmp_path), ch1["challengeId"], decision="approve", credential_id="cred-1", signature_b64=sig1, principal_id="alice")

    # Mutate prompt -> different actionDigestSha256 -> find_verified_approval is None -> pauses again
    mut_prompt_node = {"id": "llm_gate", "mode": "agent", "prompt": "run action B", "dependsOn": ["prep"], "approvalPolicy": {"required": True, "requireBiometricOnly": True}}
    digest_prompt_b = approval.compute_action_digest(mut_prompt_node, {"prep": "input-A"})
    assert digest_prompt_b != ch1["actionDigestSha256"]
    assert approval.find_verified_approval(cache.summary(), "llm_gate", digest_prompt_b, require_biometric_only=True, cwd=str(tmp_path)) is None

    p2: JsonMap = {}
    asyncio.run(canvas_eval.execute_canvas([waves_a[0], [mut_prompt_node]], cache, lambda *_a, **_k: _FakeChild("input-A"), _mock_parallel, pause_out=p2))
    assert p2.get("paused") is True and p2["pendingChallenges"][0]["challengeId"] != ch1["challengeId"]

    # Mutate upstream input -> different actionDigestSha256 -> find_verified_approval is None -> pauses again
    digest_input_b = approval.compute_action_digest(waves_a[1][0], {"prep": "input-B"})
    assert digest_input_b != ch1["actionDigestSha256"]
    assert approval.find_verified_approval(cache.summary(), "llm_gate", digest_input_b, require_biometric_only=True, cwd=str(tmp_path)) is None

    cache_in = DagCache("v7-upstream", cwd=str(tmp_path), kind="dag")
    waves_gate = [
        [{"id": "prep", "mode": "agent", "prompt": "prep", "dependsOn": []}],
        [{"id": "gate", "mode": "approval_gate", "prompt": "Approve", "dependsOn": ["prep"]}],
    ]
    pg1: JsonMap = {}
    asyncio.run(canvas_eval.execute_canvas(waves_gate, cache_in, lambda *_a, **_k: _FakeChild("val-A"), _mock_parallel, pause_out=pg1))
    chg = pg1["pendingChallenges"][0]
    sigg, _, _, _ = _sign_challenge(chg, "approve", ec_priv, "ec")
    approval.resolve_challenge(cache_in, str(tmp_path), chg["challengeId"], decision="approve", credential_id="cred-1", signature_b64=sigg, principal_id="alice")
    cache_in.invalidate(["prep"])
    pg2: JsonMap = {}
    asyncio.run(canvas_eval.execute_canvas(waves_gate, cache_in, lambda *_a, **_k: _FakeChild("val-B"), _mock_parallel, pause_out=pg2))
    assert pg2.get("paused") is True and pg2["pendingChallenges"][0]["challengeId"] != chg["challengeId"]


def test_vector8_pause_exit_resume_isolated_closure_and_byte_identity(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import agent_routing, harness_probe  # noqa: E401

    # 1. Byte-identity assertions for both mirrored artifacts
    assert _RELAY_PROBE.read_bytes() == _DESKTOP_PROBE.read_bytes()
    assert _AGENT_CRYPTO.read_bytes() == _RELAY_CRYPTO.read_bytes()

    # 2. Isolated tempdir closure test: ONLY WORKFLOW_RUNTIME_MODULES + crypto/ under python3 -I -B
    iso_dir = tmp_path / "isolated_runtime"
    iso_dir.mkdir()
    for mod in canvas_eval.WORKFLOW_RUNTIME_MODULES:
        shutil.copyfile(_SCRIPTS / mod, iso_dir / mod)
    approval.copy_crypto_bundle(_SCRIPTS, iso_dir)

    ec_pub, ec_priv = _gen_keypair("ec")
    iso_ws = tmp_path / "iso_ws"
    iso_ws.mkdir()
    approval.enroll_approver(str(iso_ws), credential_id="cred-iso", principal_id="owner", public_key_spki_pem=ec_pub, platform="apple_secure_enclave", biometry_only=True)
    iso_cache = DagCache("iso-key", cwd=str(iso_ws), kind="dag")
    iso_ch = approval.create_challenge(iso_cache, {"id": "g", "mode": "approval_gate"}, "a" * 64, "iso", 1)
    iso_sig, _, _, _ = _sign_challenge(iso_ch, "approve", ec_priv, "ec")

    iso_check = (
        "import json, pathlib, sys\n"
        f"sys.path.insert(0, {str(iso_dir)!r})\n"
        "import canvas_approval as ap, canvas_eval\n"
        "from dag_store import DagCache\n"
        f"assert pathlib.Path(ap.__file__).resolve().parent == pathlib.Path({str(iso_dir)!r}).resolve()\n"
        f"assert pathlib.Path(canvas_eval.__file__).resolve().parent == pathlib.Path({str(iso_dir)!r}).resolve()\n"
        f"c = DagCache('iso-key', cwd={str(iso_ws)!r}, kind='dag')\n"
        f"res = ap.resolve_challenge(c, {str(iso_ws)!r}, {iso_ch['challengeId']!r}, decision='approve', credential_id='cred-iso', signature_b64={iso_sig!r}, principal_id='owner')\n"
        "assert res['ok'] is True and res['receipt']['assuranceLevel'] == 'biometric_hardware'\n"
        "print(json.dumps({'ok': True, 'modules': len(canvas_eval.WORKFLOW_RUNTIME_MODULES)}))\n"
    )
    iso_proc = subprocess.run([sys.executable, "-I", "-B", "-c", iso_check], cwd=str(iso_dir), capture_output=True, text=True, env={"PATH": os.environ.get("PATH", ""), "PYTHONDONTWRITEBYTECODE": "1"}, check=True)
    assert json.loads(iso_proc.stdout)["ok"] is True

    # 3. Full launch_canvas() -> pause (exit 0, .lock released) -> dag_probe -> resume_canvas()
    ws = tmp_path / "workspace"
    ws.mkdir()
    monkeypatch.setenv("AGY_OMO_CONFIG_PATH", str(tmp_path / "agy.jsonc"))
    monkeypatch.setenv("OMO_CONFIG_PATH", str(tmp_path / "omo.jsonc"))
    (tmp_path / "agy.jsonc").write_text('{"routing_strategy":"agy-native-first"}', encoding="utf-8")
    monkeypatch.setattr(harness_probe, "find_binary", lambda n: n)
    monkeypatch.setattr(agent_routing, "find_binary", lambda n: n)
    monkeypatch.setattr(agent_routing, "probe_harnesses", lambda **_kw: {"agy": {"installed": True, "usable": True}})
    monkeypatch.setattr(canvas_eval.dag_run, "transport", lambda cmd, _cwd, _timeout: cmd)

    approval.enroll_approver(str(ws), credential_id="cred-hw", principal_id="owner", public_key_spki_pem=ec_pub, platform="apple_secure_enclave", biometry_only=True)
    doc = _gated_canvas("sec-pause-flow", require_bio=True)
    CanvasStore(str(ws)).create_canvas("sec-pause-flow", "Sec Pause Flow", nodes=doc["nodes"], edges=doc["edges"])

    real_run = subprocess.run
    observed_paused_files: List[bool] = []

    def _mock_coord(cmd: List[str], **_kw: object) -> subprocess.CompletedProcess[str]:  # noqa: OBJECT_OK
        prompt = cmd[-1]
        marker = 'ScriptPath="'
        idx = prompt.index(marker) + len(marker)
        folder = Path(prompt[idx : prompt.index('"', idx)]).parent
        runner = (
            "import asyncio, sys\n"
            f"sys.path.insert(0, {str(folder)!r})\n"
            "from canvas_eval import canvas_workflow\n"
            "class C:\n"
            "  def __init__(self, r, cid): self.r, self.conversation_id, self.tokens_used = r, cid, 8\n"
            "  def __await__(self):\n"
            "    async def _f(): return self.r\n"
            "    return _f().__await__()\n"
            "def ag(p, **kw): return C(f'ok:{kw[\"role\"]}', f'cid-{kw[\"role\"]}')\n"
            "async def par(items, fn): return list(await asyncio.gather(*(fn(i) for i in items)))\n"
            f"asyncio.run(canvas_workflow({str(folder)!r}, ag, par, 'conv-sec-pause'))\n"
        )
        proc = real_run([sys.executable, "-I", "-B", "-c", runner], cwd=str(ws), capture_output=True, text=True, env=dict(os.environ, PYTHONDONTWRITEBYTECODE="1"), timeout=30)
        observed_paused_files.append((folder / "paused.json").is_file())
        return proc

    monkeypatch.setattr(canvas_eval, "subprocess", types.SimpleNamespace(run=_mock_coord, TimeoutExpired=subprocess.TimeoutExpired, DEVNULL=subprocess.DEVNULL))

    paused = canvas_eval.launch_canvas("sec-pause-flow", str(ws), timeout=60)
    assert paused["ok"] is True and paused["status"] == "paused" and paused["pauseReason"] == "awaiting_approval"
    assert observed_paused_files == [True]
    runs_dir = ws / ".omo" / "dags" / "runs"
    cont_fp = runs_dir / "sec-pause-flow.continuation.json"
    assert cont_fp.is_file() and not list(runs_dir.glob("*.lock"))
    snodes = paused["summary"]["nodes"]
    assert snodes["prep"]["status"] == "completed" and snodes["side"]["status"] == "completed"
    assert snodes["gate"]["status"] == "paused" and snodes["deploy"]["status"] == "pending"

    spec = importlib.util.spec_from_file_location("dag_probe_sec", str(_RELAY_PROBE))
    assert spec and spec.loader
    probe_mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(probe_mod)
    probed = probe_mod.collect_runs(str(ws), "")
    assert len(probed) == 1 and probed[0]["status"] == "paused"
    assert probed[0]["pauseReason"] == "awaiting_approval" and probed[0]["pendingApprovalId"] == paused["pendingApprovalId"]

    with pytest.raises(approval.ApprovalError) as exc_pend:
        canvas_eval.resume_canvas("sec-pause-flow", str(ws), timeout=60)
    assert exc_pend.value.code == "APPROVAL_PENDING" and not list(runs_dir.glob("*.lock"))

    ch = paused["pendingChallenges"][0]
    sig_ok, _, _, _ = _sign_challenge(ch, "approve", ec_priv, "ec")
    approval.resolve_challenge(DagCache("sec-pause-flow", cwd=str(ws), kind="dag"), str(ws), ch["challengeId"], decision="approve", credential_id="cred-hw", signature_b64=sig_ok, principal_id="owner")

    resumed = canvas_eval.resume_canvas("sec-pause-flow", str(ws), timeout=60)
    assert resumed["ok"] is True and resumed["status"] == "completed"
    assert resumed["summary"]["nodes"]["deploy"]["status"] == "completed"
    assert not cont_fp.exists() and not list(runs_dir.glob("*.lock"))
