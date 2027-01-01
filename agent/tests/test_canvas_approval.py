"""Comprehensive tests for HotL approval crypto verifier, pause-and-exit/resume, and probe parity."""
from __future__ import annotations

import asyncio, datetime, importlib.util, json, os, shutil, subprocess, sys, tarfile  # noqa: E401
from pathlib import Path
from typing import Awaitable, Callable, Dict, List, Optional, Tuple

import pytest

import canvas_approval as approval
import canvas_compiler
import canvas_eval
from canvas_schema import SCHEMA_VERSION, JsonMap
from canvas_store import CanvasStore
from dag_store import DagCache

_REPO = Path(__file__).resolve().parents[2]
_SCRIPTS = _REPO / "agent" / "plugins" / "omo-native" / "scripts"
_VECTORS = Path(__file__).resolve().parent / "fixtures" / "canvas-approval-vectors.json"
_RELAY_CRYPTO = _REPO / "services" / "relay" / "server" / "canvas-approval-crypto.mjs"
_AGENT_CRYPTO = _SCRIPTS / "crypto" / "canvas-approval-crypto.mjs"
_RELAY_PROBE = _REPO / "services" / "relay" / "probes" / "dag_probe.py"
_DESKTOP_PROBE = _REPO / "apps" / "desktop" / "mods" / "chat-layout" / "providers" / "dag_probe.py"
_CANVAS_CLI = _SCRIPTS / "canvas_cli.py"


def _gen_keypair(kind: str = "ec") -> Tuple[str, str]:
    script = (
        "import crypto from 'node:crypto';"
        f"const kp = {kind!r} === 'ec' ? crypto.generateKeyPairSync('ec', {{ namedCurve: 'prime256v1' }}) : crypto.generateKeyPairSync('ed25519');"
        "console.log(JSON.stringify({"
        "pub: kp.publicKey.export({ type: 'spki', format: 'pem' }),"
        "priv: kp.privateKey.export({ type: 'pkcs8', format: 'pem' })"
        "}));"
    )
    proc = subprocess.run(["node", "--input-type=module", "-e", script], capture_output=True, text=True, check=True)
    pair = json.loads(proc.stdout)
    return str(pair["pub"]), str(pair["priv"])


def _sign_challenge(ch: JsonMap, decision: str, priv_pem: str, kind: str = "ec", *, encoding: str = "der", webauthn: Optional[JsonMap] = None) -> Tuple[str, Optional[JsonMap]]:
    fields = approval._canonical_fields(ch, decision)
    canon = approval._run_verifier({"op": "canonicalize", "payload": fields})
    assert canon["ok"] is True
    payload = {
        "canonical": canon["canonical"],
        "challengeB64u": canon["challengeB64u"],
        "privPem": priv_pem,
        "kind": kind,
        "encoding": encoding,
        "webauthn": webauthn,
    }
    script = (
        "import crypto from 'node:crypto'; import fs from 'node:fs';"
        "const req = JSON.parse(fs.readFileSync(0, 'utf8'));"
        "const key = crypto.createPrivateKey({ key: req.privPem, format: 'pem', type: 'pkcs8' });"
        "let msg = Buffer.from(req.canonical, 'utf8'); let wm = null;"
        "if (req.webauthn) {"
        "  const sha = (b) => crypto.createHash('sha256').update(b).digest();"
        "  const b64u = (b) => Buffer.from(b).toString('base64').replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'');"
        "  const cnt = Buffer.alloc(4); cnt.writeUInt32BE(req.webauthn.signCount ?? 1, 0);"
        "  const auth = Buffer.concat([sha(Buffer.from(req.webauthn.rpId, 'utf8')), Buffer.from([req.webauthn.flags ?? 0x05]), cnt]);"
        "  const client = Buffer.from(JSON.stringify({ type: req.webauthn.type ?? 'webauthn.get', challenge: req.webauthn.challenge ?? req.challengeB64u, origin: req.webauthn.origin }), 'utf8');"
        "  msg = Buffer.concat([auth, sha(client)]);"
        "  wm = { authenticatorDataB64: b64u(auth), clientDataJSONB64: b64u(client) };"
        "}"
        "const sig = req.kind === 'ed25519' ? crypto.sign(null, msg, key) : crypto.sign('sha256', msg, { key, dsaEncoding: req.encoding });"
        "console.log(JSON.stringify({ signatureB64: sig.toString('base64'), webauthnMaterial: wm }));"
    )
    proc = subprocess.run(["node", "--input-type=module", "-e", script], input=json.dumps(payload), capture_output=True, text=True, check=True)
    res = json.loads(proc.stdout)
    return str(res["signatureB64"]), res["webauthnMaterial"]


def _make_gated_canvas(canvas_id: str, *, require_bio: bool = False, extra_nodes: Optional[JsonMap] = None, extra_edges: Optional[JsonMap] = None) -> JsonMap:
    port_in = [{"id": "in", "name": "In", "dataType": "any"}]
    port_out = [{"id": "out", "name": "Out", "dataType": "json"}]
    nodes: JsonMap = {
        "prep": {"id": "prep", "kind": "agent", "label": "Prep", "position": {"x": 80, "y": 120}, "inputs": [], "outputs": port_out, "config": {"prompt": "prepare plan"}},
        "gate": {"id": "gate", "kind": "approval_gate", "label": "Prod Gate", "position": {"x": 320, "y": 120}, "inputs": port_in, "outputs": port_out, "approvalPolicy": {"required": True, "requireBiometricOnly": require_bio}, "config": {"prompt": "Approve production deploy"}},
        "side": {"id": "side", "kind": "agent", "label": "Side", "position": {"x": 320, "y": 280}, "inputs": port_in, "outputs": port_out, "config": {"prompt": "gather side diagnostics"}},
        "deploy": {"id": "deploy", "kind": "agent", "label": "Deploy", "position": {"x": 580, "y": 120}, "inputs": port_in, "outputs": port_out, "config": {"prompt": "execute deploy"}},
    }
    edges: JsonMap = {
        "e_prep_gate": {"id": "e_prep_gate", "semantic": "flow", "from": {"nodeId": "prep", "portId": "out"}, "to": {"nodeId": "gate", "portId": "in"}},
        "e_prep_side": {"id": "e_prep_side", "semantic": "flow", "from": {"nodeId": "prep", "portId": "out"}, "to": {"nodeId": "side", "portId": "in"}},
        "e_gate_deploy": {"id": "e_gate_deploy", "semantic": "flow", "from": {"nodeId": "gate", "portId": "out"}, "to": {"nodeId": "deploy", "portId": "in"}},
    }
    if extra_nodes:
        nodes.update(extra_nodes)
    if extra_edges:
        edges.update(extra_edges)
    return {"schemaVersion": SCHEMA_VERSION, "id": canvas_id, "title": canvas_id, "rev": 0, "nodes": nodes, "edges": edges}


async def _mock_parallel(items: List[JsonMap], fn: Callable[[JsonMap], Awaitable[None]]) -> List[None]:
    return list(await asyncio.gather(*(fn(item) for item in items)))


class _FakeChild:
    def __init__(self, result: str, cid: str = "c-1", tokens: int = 10) -> None:
        self._result, self.conversation_id, self.tokens_used = result, cid, tokens

    def __await__(self):
        async def _go() -> str:
            return self._result
        return _go().__await__()


def test_crypto_vectors_and_mirrors_match() -> None:
    assert _AGENT_CRYPTO.read_bytes() == _RELAY_CRYPTO.read_bytes()
    assert _RELAY_PROBE.read_bytes() == _DESKTOP_PROBE.read_bytes()
    vectors = json.loads(_VECTORS.read_text(encoding="utf-8"))
    canon = approval._run_verifier({"op": "canonicalize", "payload": vectors["fields"]})
    assert canon["ok"] is True and canon["canonical"] == vectors["canonical"]
    assert canon["sha256"] == vectors["canonicalSha256"] and canon["challengeB64u"] == vectors["challengeB64u"]
    for case in vectors["cases"]:
        req: JsonMap = {
            "op": "verify",
            "publicKeySpkiPem": case["publicKeySpkiPem"],
            "signatureB64": case["signatureB64"],
            "payloadCanonical": vectors["canonical"],
            "platform": case["platform"],
            "webauthnMaterial": case.get("webauthnMaterial"),
            "expectedRpId": case.get("expectedRpId"),
            "expectedOrigins": case.get("expectedOrigins"),
            "expectedChallengeB64u": vectors["challengeB64u"],
            "requireBiometricOnly": case.get("requireBiometricOnly", False),
        }
        if "biometryOnly" in case:
            req["biometryOnly"] = case["biometryOnly"]
        res = approval._run_verifier(req)
        assert res["ok"] is case["expectOk"], case["name"]
        if case["expectOk"]:
            assert res["assuranceLevel"] == case["expectAssurance"], case["name"]
        else:
            assert res["code"] == case["expectCode"], case["name"]
    # Direct fail-closed default check (omitted & non-boolean biometryOnly -> device_passcode)
    ec_case = vectors["cases"][0]
    for extra in ({}, {"biometryOnly": "true"}):
        raw = approval._run_verifier({"op": "verify", "evaluatePolicy": False, "publicKeySpkiPem": ec_case["publicKeySpkiPem"], "signatureB64": ec_case["signatureB64"], "payloadCanonical": vectors["canonical"], "platform": "apple_secure_enclave", **extra})
        assert raw["ok"] is True and raw["assuranceLevel"] == "device_passcode"


def test_extract_webauthn_spki_from_auth_data() -> None:
    script = (
        "import crypto from 'node:crypto';\n"
        f"const {{ extractWebAuthnSpkiFromAuthData }} = await import({_AGENT_CRYPTO.as_uri()!r});\n"
        "const b64u = (b) => Buffer.from(b).toString('base64').replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'');\n"
        "const sha = (s) => crypto.createHash('sha256').update(s).digest();\n"
        "const mkAuth = (rpId, flags, credId, cose, ext = Buffer.alloc(0)) => {\n"
        "  const cnt = Buffer.alloc(4); cnt.writeUInt32BE(7, 0);\n"
        "  const len = Buffer.alloc(2); len.writeUInt16BE(credId.length, 0);\n"
        "  return b64u(Buffer.concat([sha(rpId), Buffer.from([flags]), cnt, Buffer.alloc(16, 0x11), len, credId, cose, ext]));\n"
        "};\n"
        "const ec = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });\n"
        "const ecJwk = ec.publicKey.export({ format: 'jwk' });\n"
        "const ecX = Buffer.from(ecJwk.x, 'base64url'), ecY = Buffer.from(ecJwk.y, 'base64url');\n"
        "const ecCose = Buffer.concat([Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]), ecX, Buffer.from([0x22, 0x58, 0x20]), ecY]);\n"
        "const ecRes = extractWebAuthnSpkiFromAuthData(mkAuth('gild.example', 0x45, Buffer.from('cred-ec'), ecCose));\n"
        "const ecExt = extractWebAuthnSpkiFromAuthData(mkAuth('gild.example', 0xc5, Buffer.from('cred-ec'), ecCose, Buffer.from([0xa0])));\n"
        "const ed = crypto.generateKeyPairSync('ed25519');\n"
        "const edX = Buffer.from(ed.publicKey.export({ format: 'jwk' }).x, 'base64url');\n"
        "const edCose = Buffer.concat([Buffer.from([0xa4, 0x01, 0x01, 0x03, 0x27, 0x20, 0x06, 0x21, 0x58, 0x20]), edX]);\n"
        "const edRes = extractWebAuthnSpkiFromAuthData(mkAuth('gild.example', 0x45, Buffer.from('cred-ed'), edCose));\n"
        "const noAt = extractWebAuthnSpkiFromAuthData(mkAuth('gild.example', 0x05, Buffer.from('c'), ecCose));\n"
        "const trailing = extractWebAuthnSpkiFromAuthData(mkAuth('gild.example', 0x45, Buffer.from('c'), ecCose, Buffer.from([0x00])));\n"
        "const badAlg = extractWebAuthnSpkiFromAuthData(mkAuth('gild.example', 0x45, Buffer.from('c'), Buffer.from([0xa3, 0x01, 0x03, 0x03, 0x39, 0x01, 0x00, 0x20, 0x01])));\n"
        "const offCurve = extractWebAuthnSpkiFromAuthData(mkAuth('gild.example', 0x45, Buffer.from('c'), Buffer.concat([Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]), Buffer.alloc(32, 1), Buffer.from([0x22, 0x58, 0x20]), Buffer.alloc(32, 2)])));\n"
        "const dupKey = extractWebAuthnSpkiFromAuthData(mkAuth('gild.example', 0x45, Buffer.from('c'), Buffer.from([0xa2, 0x01, 0x02, 0x01, 0x02])));\n"
        "const shortBuf = extractWebAuthnSpkiFromAuthData(b64u(Buffer.alloc(37, 0x45)));\n"
        "console.log(JSON.stringify({ ecRes, ecPem: ec.publicKey.export({ type: 'spki', format: 'pem' }), ecExt, edRes, edPem: ed.publicKey.export({ type: 'spki', format: 'pem' }), rpHex: sha('gild.example').toString('hex'), noAt, trailing, badAlg, offCurve, dupKey, shortBuf }));\n"
    )
    res = json.loads(subprocess.run(["node", "--input-type=module", "-e", script], capture_output=True, text=True, check=True).stdout)
    assert res["ecRes"]["ok"] is True and res["ecRes"]["spkiPem"] == res["ecPem"] and res["ecRes"]["flags"] == 0x45 and res["ecRes"]["rpIdHashHex"] == res["rpHex"]
    assert res["ecExt"]["ok"] is True and res["ecExt"]["spkiPem"] == res["ecPem"]
    assert res["edRes"]["ok"] is True and res["edRes"]["spkiPem"] == res["edPem"]
    for bad in ("noAt", "trailing", "shortBuf"):
        assert res[bad]["ok"] is False and res[bad]["code"] == "INVALID_AUTHENTICATOR_DATA", bad
    for bad in ("badAlg", "offCurve", "dupKey"):
        assert res[bad]["ok"] is False and res[bad]["code"] == "INVALID_KEY", bad


def test_approver_store_isolation_and_fail_closed_verifier(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    ec_pub, _ = _gen_keypair("ec")
    store = CanvasStore(str(tmp_path))
    store.create_canvas("c1", "Canvas One")
    rec = approval.enroll_approver(str(tmp_path), credential_id="cred-1", principal_id="owner-1", public_key_spki_pem=ec_pub, platform="apple_secure_enclave", label="MacBook Touch ID", biometry_only=True)
    assert rec["status"] == "active" and rec["biometryOnly"] is True
    assert [x["id"] for x in store.list_canvases()] == ["c1"]
    assert (tmp_path / ".omo" / "canvas-approvers.json").is_file()
    with pytest.raises(approval.ApprovalError) as exc_dup:
        approval.enroll_approver(str(tmp_path), credential_id="cred-1", principal_id="owner-1", public_key_spki_pem=ec_pub, platform="apple_secure_enclave")
    assert exc_dup.value.code == "CREDENTIAL_EXISTS"
    rev = approval.revoke_approver(str(tmp_path), "cred-1")
    assert rev["status"] == "revoked" and approval.list_approvers(str(tmp_path))[0]["status"] == "revoked"

    monkeypatch.setattr(approval.shutil, "which", lambda _name: None)
    assert approval._run_verifier({"op": "canonicalize", "payload": {}})["code"] == "NODE_UNAVAILABLE"
    monkeypatch.setattr(approval, "_VERIFY_CLI", tmp_path / "missing.mjs")
    assert approval._run_verifier({"op": "canonicalize", "payload": {}})["code"] == "VERIFIER_MISSING"


def test_compiler_and_resolve_challenge_security_checks(tmp_path: Path) -> None:
    doc = _make_gated_canvas("gated-sec", require_bio=False)
    compiled = canvas_compiler.compile_canvas(doc)
    assert compiled["ok"] is True and [n["id"] for n in compiled["nodes"]] == ["prep", "gate", "side", "deploy"]
    with pytest.raises(canvas_compiler.CanvasCompileError) as exc_old:
        canvas_compiler.compile_canvas(doc, allow_approval_gates=False)
    assert exc_old.value.code == "UNSUPPORTED_IN_PHASE"
    with pytest.raises(canvas_compiler.CanvasCompileError) as exc_pure:
        canvas_compiler.to_pure_dag_spec(doc)
    assert exc_pure.value.code == "UNSUPPORTED_IN_PURE_DAG"

    ec_pub, ec_priv = _gen_keypair("ec")
    ed_pub, ed_priv = _gen_keypair("ed25519")
    approval.enroll_approver(str(tmp_path), credential_id="cred-ec", principal_id="alice", public_key_spki_pem=ec_pub, platform="apple_secure_enclave", biometry_only=True)
    approval.enroll_approver(str(tmp_path), credential_id="cred-wa", principal_id="alice", public_key_spki_pem=ec_pub, platform="webauthn", rp_id="gild.example")
    approval.enroll_approver(str(tmp_path), credential_id="cred-pass", principal_id="alice", public_key_spki_pem=ed_pub, platform="android_keystore", biometry_only=False)

    cache = DagCache("gated-sec", cwd=str(tmp_path), kind="dag")
    cache.declare_nodes([{"id": "gate", "deps": [], "mode": "approval_gate"}, {"id": "deploy", "deps": ["gate"], "mode": "agent"}])
    digest = approval.compute_action_digest(doc["nodes"]["gate"], {"prep": "ok"})
    ch = approval.create_challenge(cache, doc["nodes"]["gate"], digest, "Deploy v1", 1, ttl_sec=600, initiator_principal="bob")

    # Agent source (exact + agent:* prefix) and self-review blocked
    sig_raw, _ = _sign_challenge(ch, "approve", ec_priv, "ec", encoding="ieee-p1363")
    for bad_src in ("mcp", "agent:worker", "AGENT:sub"):
        with pytest.raises(approval.ApprovalError) as exc_src:
            approval.resolve_challenge(cache, str(tmp_path), ch["challengeId"], decision="approve", credential_id="cred-ec", signature_b64=sig_raw, principal_id="alice", source=bad_src)
        assert exc_src.value.code == "SELF_REVIEW_FORBIDDEN", bad_src

    self_cache = DagCache("gated-self", cwd=str(tmp_path), kind="dag")
    self_cache.declare_nodes([{"id": "gate", "deps": [], "mode": "approval_gate"}])
    ch_self = approval.create_challenge(self_cache, doc["nodes"]["gate"], digest, "Self", 2, initiator_principal="alice")
    sig_self, _ = _sign_challenge(ch_self, "approve", ec_priv, "ec")
    with pytest.raises(approval.ApprovalError) as exc_self:
        approval.resolve_challenge(self_cache, str(tmp_path), ch_self["challengeId"], decision="approve", credential_id="cred-ec", signature_b64=sig_self, principal_id="alice")
    assert exc_self.value.code == "SELF_REVIEW_FORBIDDEN"

    # Owner mismatch and device_passcode rejected
    with pytest.raises(approval.ApprovalError) as exc_own:
        approval.resolve_challenge(cache, str(tmp_path), ch["challengeId"], decision="approve", credential_id="cred-ec", signature_b64=sig_raw, principal_id="mallory")
    assert exc_own.value.code == "CREDENTIAL_OWNER_MISMATCH"
    sig_pass, _ = _sign_challenge(ch, "approve", ed_priv, "ed25519")
    with pytest.raises(approval.ApprovalError) as exc_pass:
        approval.resolve_challenge(cache, str(tmp_path), ch["challengeId"], decision="approve", credential_id="cred-pass", signature_b64=sig_pass, principal_id="alice")
    assert exc_pass.value.code == "ASSURANCE_INSUFFICIENT"

    # WebAuthn UV valid approval works for non-biometric-only gate, fails biometric-only policy check
    sig_wa, wm_wa = _sign_challenge(ch, "approve", ec_priv, "ec", webauthn={"rpId": "gild.example", "origin": "https://gild.example", "flags": 0x05})
    res = approval.resolve_challenge(cache, str(tmp_path), ch["challengeId"], decision="approve", credential_id="cred-wa", signature_b64=sig_wa, principal_id="alice", webauthn_material=wm_wa, expected_rp_id="gild.example", expected_origins=["https://gild.example"])
    assert res["ok"] is True and res["receipt"]["assuranceLevel"] == "webauthn_uv_hardware"
    assert approval.find_verified_approval(cache.summary(), "gate", digest, 1, require_biometric_only=False) is not None
    assert approval.find_verified_approval(cache.summary(), "gate", digest, 1, require_biometric_only=True) is None

    # Replay rejected
    with pytest.raises(approval.ApprovalError) as exc_rep:
        approval.resolve_challenge(cache, str(tmp_path), ch["challengeId"], decision="approve", credential_id="cred-wa", signature_b64=sig_wa, principal_id="alice", webauthn_material=wm_wa, expected_rp_id="gild.example", expected_origins=["https://gild.example"])
    assert exc_rep.value.code == "ALREADY_RESOLVED"

    # Tampered receipt fails closed
    tampered = json.loads(json.dumps(cache.summary()))
    tampered["approvals"][0]["nodeId"] = "other_node"
    assert approval.find_verified_approval(tampered, "other_node", digest, 1) is None


def test_deny_and_expiry_mark_gate_failed_and_downstream_skipped(tmp_path: Path) -> None:
    ec_pub, ec_priv = _gen_keypair("ec")
    approval.enroll_approver(str(tmp_path), credential_id="cred-1", principal_id="owner", public_key_spki_pem=ec_pub, platform="apple_secure_enclave", biometry_only=True)
    doc = _make_gated_canvas("deny-wf")
    cache = DagCache("deny-wf", cwd=str(tmp_path), kind="dag")
    cache.declare_nodes([{"id": "gate", "deps": [], "mode": "approval_gate"}, {"id": "deploy", "deps": ["gate"], "mode": "agent"}])
    digest = approval.compute_action_digest(doc["nodes"]["gate"], {})
    ch = approval.create_challenge(cache, doc["nodes"]["gate"], digest, "Deny me", 1)
    sig_deny, _ = _sign_challenge(ch, "deny", ec_priv, "ec")
    approval.resolve_challenge(cache, str(tmp_path), ch["challengeId"], decision="deny", credential_id="cred-1", signature_b64=sig_deny, principal_id="owner", reason="no")
    s = cache.summary()
    assert s["status"] == "failed" and s["nodes"]["gate"]["error"] == "approval_denied" and s["nodes"]["deploy"]["status"] == "skipped"

    exp_cache = DagCache("exp-wf", cwd=str(tmp_path), kind="dag")
    exp_cache.declare_nodes([{"id": "gate", "deps": [], "mode": "approval_gate"}, {"id": "deploy", "deps": ["gate"], "mode": "agent"}])
    ch_exp = approval.create_challenge(exp_cache, doc["nodes"]["gate"], digest, "Expire me", 1, ttl_sec=60)
    past = (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(seconds=120)).timestamp()
    expired_ids = approval.expire_stale_challenges(exp_cache, now_ts=past)
    assert expired_ids == [ch_exp["challengeId"]]
    es = exp_cache.summary()
    assert es["status"] == "failed" and es["nodes"]["gate"]["error"] == "approval_expired" and es["nodes"]["deploy"]["status"] == "skipped"

    exp_res_cache = DagCache("exp-res", cwd=str(tmp_path), kind="dag")
    exp_res_cache.declare_nodes([{"id": "gate", "deps": [], "mode": "approval_gate"}, {"id": "deploy", "deps": ["gate"], "mode": "agent"}])
    ch_old = approval.create_challenge(exp_res_cache, doc["nodes"]["gate"], digest, "Old", 1, ttl_sec=1)
    doc_raw = json.loads(Path(exp_res_cache.path).read_text(encoding="utf-8"))
    doc_raw["pending_approvals"][ch_old["challengeId"]]["expiresAt"] = "2000-01-01T00:00:00+00:00"
    Path(exp_res_cache.path).write_text(json.dumps(doc_raw), encoding="utf-8")
    sig_old, _ = _sign_challenge(ch_old, "approve", ec_priv, "ec")
    with pytest.raises(approval.ApprovalError) as exc_e:
        approval.resolve_challenge(exp_res_cache, str(tmp_path), ch_old["challengeId"], decision="approve", credential_id="cred-1", signature_b64=sig_old, principal_id="owner")
    assert exc_e.value.code == "CHALLENGE_EXPIRED"
    assert exp_res_cache.summary()["status"] == "failed"


def test_full_pause_and_exit_then_isolated_resume_and_digest_invalidation(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import agent_routing, harness_probe  # noqa: E401

    monkeypatch.setenv("AGY_OMO_CONFIG_PATH", str(tmp_path / "agy.jsonc"))
    monkeypatch.setenv("OMO_CONFIG_PATH", str(tmp_path / "omo.jsonc"))
    (tmp_path / "agy.jsonc").write_text('{"routing_strategy":"agy-native-first"}', encoding="utf-8")
    monkeypatch.setattr(harness_probe, "find_binary", lambda n: n)
    monkeypatch.setattr(agent_routing, "find_binary", lambda n: n)
    monkeypatch.setattr(agent_routing, "probe_harnesses", lambda **_kw: {"agy": {"installed": True, "usable": True}})
    monkeypatch.setattr(canvas_eval.dag_run, "transport", lambda cmd, _cwd, _timeout: cmd)

    ec_pub, ec_priv = _gen_keypair("ec")
    approval.enroll_approver(str(tmp_path), credential_id="cred-hw", principal_id="owner", public_key_spki_pem=ec_pub, platform="apple_secure_enclave", biometry_only=True)
    doc = _make_gated_canvas("pause-flow", require_bio=True)
    CanvasStore(str(tmp_path)).create_canvas("pause-flow", "Pause Flow", nodes=doc["nodes"], edges=doc["edges"])

    real_run = subprocess.run

    def _run_isolated_coord(cmd: List[str], **_kw: object) -> subprocess.CompletedProcess[str]:  # noqa: OBJECT_OK
        prompt = cmd[-1]
        marker = 'ScriptPath="'
        idx = prompt.index(marker) + len(marker)
        script_path = Path(prompt[idx : prompt.index('"', idx)])
        folder = script_path.parent
        assert (folder / "crypto" / "canvas-approval-verify-cli.mjs").is_file()
        runner = (
            "import asyncio, sys\n"
            f"sys.path.insert(0, {str(folder)!r})\n"
            "from canvas_eval import canvas_workflow\n"
            "class C:\n"
            "  def __init__(self, r, cid): self.r, self.conversation_id, self.tokens_used = r, cid, 12\n"
            "  def __await__(self):\n"
            "    async def _f(): return self.r\n"
            "    return _f().__await__()\n"
            "def ag(p, **kw): return C(f'out:{kw[\"role\"]}', f'cid-{kw[\"role\"]}')\n"
            "async def par(items, fn): return list(await asyncio.gather(*(fn(i) for i in items)))\n"
            f"asyncio.run(canvas_workflow({str(folder)!r}, ag, par, 'conv-pause-test'))\n"
        )
        env = dict(os.environ, PYTHONDONTWRITEBYTECODE="1")
        return real_run([sys.executable, "-I", "-B", "-c", runner], cwd=str(tmp_path), capture_output=True, text=True, env=env, timeout=30)

    import types
    monkeypatch.setattr(
        canvas_eval,
        "subprocess",
        types.SimpleNamespace(run=_run_isolated_coord, TimeoutExpired=subprocess.TimeoutExpired, DEVNULL=subprocess.DEVNULL),
    )

    paused_res = canvas_eval.launch_canvas("pause-flow", str(tmp_path), timeout=60)
    assert paused_res["ok"] is True and paused_res["status"] == "paused" and paused_res["pauseReason"] == "awaiting_approval"
    assert not list((tmp_path / ".omo" / "dags" / "runs").glob("*.lock"))
    cont_fp = tmp_path / ".omo" / "dags" / "runs" / "pause-flow.continuation.json"
    assert cont_fp.is_file()
    nodes_after_pause = paused_res["summary"]["nodes"]
    assert nodes_after_pause["prep"]["status"] == "completed"
    assert nodes_after_pause["side"]["status"] == "completed"
    assert nodes_after_pause["gate"]["status"] == "paused" and nodes_after_pause["gate"]["pauseReason"] == "awaiting_approval"
    assert nodes_after_pause["deploy"]["status"] == "pending"

    # Probe skips *.continuation.json and projects pauseReason + pendingApprovalId
    spec = importlib.util.spec_from_file_location("dag_probe_mod", str(_RELAY_PROBE))
    assert spec and spec.loader
    probe_mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(probe_mod)
    probed_runs = probe_mod.collect_runs(str(tmp_path), "")
    assert [r["key"] for r in probed_runs] == ["pause-flow"]
    pr = probed_runs[0]
    assert pr["status"] == "paused" and pr["pauseReason"] == "awaiting_approval" and pr["pendingApprovalId"] == paused_res["pendingApprovalId"]
    gate_probe = {n["id"]: n for n in pr["nodes"]}["gate"]
    assert gate_probe["pauseReason"] == "awaiting_approval" and gate_probe["pendingApprovalId"] == paused_res["pendingApprovalId"]

    # Resume before approval fails cleanly and releases lock
    with pytest.raises(approval.ApprovalError) as exc_pend:
        canvas_eval.resume_canvas("pause-flow", str(tmp_path), timeout=60)
    assert exc_pend.value.code == "APPROVAL_PENDING"
    assert not list((tmp_path / ".omo" / "dags" / "runs").glob("*.lock"))

    # CLI approvals is read-only; no approve/sign subcommand exists
    rc_help = subprocess.run([sys.executable, "-I", "-B", str(_CANVAS_CLI), "--help"], capture_output=True, text=True)
    assert rc_help.returncode == 0 and "resume" in rc_help.stdout and "approvals" in rc_help.stdout and "approve," not in rc_help.stdout
    rc_ap = subprocess.run([sys.executable, "-I", "-B", str(_CANVAS_CLI), "approvals", "pause-flow", "--cwd", str(tmp_path), "--json"], capture_output=True, text=True)
    ap_data = json.loads(rc_ap.stdout)
    assert rc_ap.returncode == 0 and ap_data["pauseReason"] == "awaiting_approval" and len(ap_data["pendingApprovals"]) == 1

    # Sign and approve via hardware ECDSA key, then resume cleanly to completion
    cache = DagCache("pause-flow", cwd=str(tmp_path), kind="dag")
    ch = paused_res["pendingChallenges"][0]
    sig_ok, _ = _sign_challenge(ch, "approve", ec_priv, "ec")
    approval.resolve_challenge(cache, str(tmp_path), ch["challengeId"], decision="approve", credential_id="cred-hw", signature_b64=sig_ok, principal_id="owner")
    done_res = canvas_eval.resume_canvas("pause-flow", str(tmp_path), timeout=60)
    assert done_res["ok"] is True and done_res["status"] == "completed" and not cont_fp.exists()
    assert done_res["summary"]["nodes"]["deploy"]["status"] == "completed"
    assert done_res["summary"]["nodes"]["prep"]["cached"] is True

    # Mutating gate prompt changes actionDigestSha256 and forces a brand-new pause (no reuse of old receipt)
    mut_doc = _make_gated_canvas("pause-flow", require_bio=True)
    mut_doc["nodes"]["gate"]["config"]["prompt"] = "Approve DIFFERENT deploy"
    mut_compiled = canvas_compiler.compile_canvas(mut_doc)
    mut_waves = canvas_eval.canvas_waves(mut_compiled["nodes"])
    pause2: JsonMap = {}
    asyncio.run(canvas_eval.execute_canvas(mut_waves, cache, lambda *_a, **_kw: _FakeChild("fresh"), _mock_parallel, pause_out=pause2))
    assert pause2.get("paused") is True and pause2["pendingChallengeIds"][0] != ch["challengeId"]


def test_gated_llm_node_executes_after_approval_and_parallel_gates_advance(tmp_path: Path) -> None:
    ec_pub, ec_priv = _gen_keypair("ec")
    approval.enroll_approver(str(tmp_path), credential_id="cred-1", principal_id="owner", public_key_spki_pem=ec_pub, platform="apple_secure_enclave", biometry_only=True)
    nodes = [
        {"id": "llm_a", "mode": "agent", "prompt": "run A", "dependsOn": [], "approvalPolicy": {"required": True, "requireBiometricOnly": True}},
        {"id": "gate_b", "mode": "approval_gate", "prompt": "gate B", "dependsOn": []},
    ]
    waves = canvas_eval.canvas_waves(nodes)
    cache = DagCache("multi-gate", cwd=str(tmp_path), kind="dag")
    called: List[str] = []

    def ag(_p: str, **kw: object) -> _FakeChild:  # noqa: OBJECT_OK
        called.append(str(kw["role"])); return _FakeChild("llm-ran")

    p1: JsonMap = {}
    asyncio.run(canvas_eval.execute_canvas(waves, cache, ag, _mock_parallel, pause_out=p1))
    assert p1.get("paused") is True and len(p1["pendingChallengeIds"]) == 2 and called == []
    by_node = {c["nodeId"]: c for c in p1["pendingChallenges"]}
    sig_a, _ = _sign_challenge(by_node["llm_a"], "approve", ec_priv, "ec")
    approval.resolve_challenge(cache, str(tmp_path), by_node["llm_a"]["challengeId"], decision="approve", credential_id="cred-1", signature_b64=sig_a, principal_id="owner")
    assert cache.summary()["status"] == "paused" and cache.summary()["pendingApprovalId"] == by_node["gate_b"]["challengeId"]
    assert cache.summary()["nodes"]["llm_a"]["status"] == "pending"

    sig_b, _ = _sign_challenge(by_node["gate_b"], "approve", ec_priv, "ec")
    approval.resolve_challenge(cache, str(tmp_path), by_node["gate_b"]["challengeId"], decision="approve", credential_id="cred-1", signature_b64=sig_b, principal_id="owner")
    p2: JsonMap = {}
    asyncio.run(canvas_eval.execute_canvas(waves, cache, ag, _mock_parallel, pause_out=p2))
    assert not p2.get("paused") and called == ["llm_a"] and cache.summary()["nodes"]["llm_a"]["status"] == "completed"


def test_remote_target_host_and_initiator_preserved_across_pause_resume(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import agent_routing, harness_probe, types  # noqa: E401

    monkeypatch.setenv("AGY_OMO_CONFIG_PATH", str(tmp_path / "agy.jsonc"))
    monkeypatch.setenv("OMO_CONFIG_PATH", str(tmp_path / "omo.jsonc"))
    (tmp_path / "agy.jsonc").write_text('{"routing_strategy":"agy-native-first"}', encoding="utf-8")
    monkeypatch.setattr(harness_probe, "find_binary", lambda n: n)
    monkeypatch.setattr(agent_routing, "find_binary", lambda n: n)
    monkeypatch.setattr(agent_routing, "probe_harnesses", lambda **_kw: {"agy": {"installed": True, "usable": True}})
    monkeypatch.setattr(canvas_eval.dag_run, "transport", lambda cmd, _cwd, _timeout: cmd)

    ec_pub, ec_priv = _gen_keypair("ec")
    approval.enroll_approver(str(tmp_path), credential_id="cred-owner", principal_id="owner", public_key_spki_pem=ec_pub, platform="apple_secure_enclave", biometry_only=True)
    approval.enroll_approver(str(tmp_path), credential_id="cred-bob", principal_id="bob", public_key_spki_pem=ec_pub, platform="apple_secure_enclave", biometry_only=True)
    doc = _make_gated_canvas("remote-flow", require_bio=True)
    CanvasStore(str(tmp_path)).create_canvas("remote-flow", "Remote Flow", nodes=doc["nodes"], edges=doc["edges"])

    seen_inputs: List[JsonMap] = []
    real_run = subprocess.run

    def _run_coord(cmd: List[str], **_kw: object) -> subprocess.CompletedProcess[str]:  # noqa: OBJECT_OK
        prompt = cmd[-1]; marker = 'ScriptPath="'; idx = prompt.index(marker) + len(marker)
        folder = Path(prompt[idx : prompt.index('"', idx)]).parent
        seen_inputs.append(json.loads((folder / "input.json").read_text(encoding="utf-8")))
        runner = (
            "import asyncio, sys\n"
            f"sys.path.insert(0, {str(folder)!r})\n"
            "from canvas_eval import canvas_workflow\n"
            "class C:\n"
            "  def __init__(self, r, cid): self.r, self.conversation_id, self.tokens_used = r, cid, 5\n"
            "  def __await__(self):\n"
            "    async def _f(): return self.r\n"
            "    return _f().__await__()\n"
            "def ag(p, **kw): return C(f'out:{kw[\"role\"]}', f'cid-{kw[\"role\"]}')\n"
            "async def par(items, fn): return list(await asyncio.gather(*(fn(i) for i in items)))\n"
            f"asyncio.run(canvas_workflow({str(folder)!r}, ag, par, 'conv-remote'))\n"
        )
        return real_run([sys.executable, "-I", "-B", "-c", runner], cwd=str(tmp_path), capture_output=True, text=True, env=dict(os.environ, PYTHONDONTWRITEBYTECODE="1"), timeout=30)

    monkeypatch.setattr(canvas_eval, "subprocess", types.SimpleNamespace(run=_run_coord, TimeoutExpired=subprocess.TimeoutExpired, DEVNULL=subprocess.DEVNULL))
    # CLI run --initiator parses cleanly in dry-run mode
    rc_dry = subprocess.run([sys.executable, "-I", "-B", str(_CANVAS_CLI), "run", "remote-flow", "--cwd", str(tmp_path), "--initiator", "bob", "--dry-run", "--json"], capture_output=True, text=True)
    assert rc_dry.returncode == 0 and json.loads(rc_dry.stdout)["dryRun"] is True

    paused = canvas_eval.launch_canvas("remote-flow", str(tmp_path), timeout=60, initiator_principal="bob", target_host="remote-node-1")
    assert paused["status"] == "paused" and seen_inputs[0]["targetHost"] == "remote-node-1" and seen_inputs[0]["initiatorPrincipal"] == "bob"
    ch = paused["pendingChallenges"][0]
    assert ch["targetHost"] == "remote-node-1" and ch["initiatorPrincipalId"] == "bob"
    cont = approval.load_continuation(str(tmp_path / ".omo" / "dags" / "runs"), "remote-flow")
    assert cont["targetHost"] == "remote-node-1" and cont["initiatorPrincipal"] == "bob"

    cache = DagCache("remote-flow", cwd=str(tmp_path), kind="dag")
    sig_self, _ = _sign_challenge(ch, "approve", ec_priv, "ec")
    with pytest.raises(approval.ApprovalError) as exc_self:
        approval.resolve_challenge(cache, str(tmp_path), ch["challengeId"], decision="approve", credential_id="cred-bob", signature_b64=sig_self, principal_id="bob")
    assert exc_self.value.code == "SELF_REVIEW_FORBIDDEN"

    approval.resolve_challenge(cache, str(tmp_path), ch["challengeId"], decision="approve", credential_id="cred-owner", signature_b64=sig_self, principal_id="owner")
    done = canvas_eval.resume_canvas("remote-flow", str(tmp_path), timeout=60)
    assert done["status"] == "completed" and seen_inputs[1]["targetHost"] == "remote-node-1" and seen_inputs[1]["initiatorPrincipal"] == "bob"
    assert done["summary"]["nodes"]["gate"]["cached"] is True and done["summary"]["nodes"]["prep"]["cached"] is True


def test_parallel_gate_denial_and_expiry_cancel_sibling_and_stay_failed(tmp_path: Path) -> None:
    ec_pub, ec_priv = _gen_keypair("ec")
    approval.enroll_approver(str(tmp_path), credential_id="cred-1", principal_id="owner", public_key_spki_pem=ec_pub, platform="apple_secure_enclave", biometry_only=True)
    waves = [
        [{"id": "gate_a", "mode": "approval_gate", "prompt": "gate A", "dependsOn": []}, {"id": "gate_b", "mode": "approval_gate", "prompt": "gate B", "dependsOn": []}],
        [{"id": "down_a", "mode": "agent", "prompt": "after A", "dependsOn": ["gate_a"]}, {"id": "down_b", "mode": "agent", "prompt": "after B", "dependsOn": ["gate_b"]}],
    ]
    cache = DagCache("par-deny", cwd=str(tmp_path), kind="dag")
    p1: JsonMap = {}
    asyncio.run(canvas_eval.execute_canvas(waves, cache, lambda *_a, **_kw: _FakeChild("x"), _mock_parallel, pause_out=p1))
    by_node = {c["nodeId"]: c for c in p1["pendingChallenges"]}
    sig_deny, _ = _sign_challenge(by_node["gate_a"], "deny", ec_priv, "ec")
    approval.resolve_challenge(cache, str(tmp_path), by_node["gate_a"]["challengeId"], decision="deny", credential_id="cred-1", signature_b64=sig_deny, principal_id="owner")
    s = cache.summary()
    raw_s = json.loads(Path(cache.path).read_text(encoding="utf-8"))
    assert s["status"] == "failed" and not s.get("pauseReason") and not s.get("pendingApprovalId")
    assert "pauseReason" not in raw_s and "pendingApprovalId" not in raw_s
    assert s["pending_approvals"][by_node["gate_a"]["challengeId"]]["status"] == "denied" and s["pending_approvals"][by_node["gate_a"]["challengeId"]]["nonceConsumed"] is True
    assert s["pending_approvals"][by_node["gate_b"]["challengeId"]]["status"] == "cancelled" and s["pending_approvals"][by_node["gate_b"]["challengeId"]]["nonceConsumed"] is True
    assert s["nodes"]["gate_a"]["status"] == "failed" and s["nodes"]["down_a"]["status"] == "skipped"
    assert s["nodes"]["gate_b"]["status"] == "skipped" and s["nodes"]["down_b"]["status"] == "skipped"

    sig_b, _ = _sign_challenge(by_node["gate_b"], "approve", ec_priv, "ec")
    with pytest.raises(approval.ApprovalError) as exc_b:
        approval.resolve_challenge(cache, str(tmp_path), by_node["gate_b"]["challengeId"], decision="approve", credential_id="cred-1", signature_b64=sig_b, principal_id="owner")
    assert exc_b.value.code in ("APPROVAL_DENIED", "ALREADY_RESOLVED")
    assert cache.summary()["status"] == "failed"

    # Expiry of one parallel gate also cancels sibling and fails run terminally
    ecache = DagCache("par-exp", cwd=str(tmp_path), kind="dag")
    ep: JsonMap = {}
    asyncio.run(canvas_eval.execute_canvas(waves, ecache, lambda *_a, **_kw: _FakeChild("x"), _mock_parallel, pause_out=ep))
    eby = {c["nodeId"]: c for c in ep["pendingChallenges"]}
    raw = json.loads(Path(ecache.path).read_text(encoding="utf-8"))
    raw["pending_approvals"][eby["gate_a"]["challengeId"]]["expiresAt"] = "2000-01-01T00:00:00+00:00"
    Path(ecache.path).write_text(json.dumps(raw), encoding="utf-8")
    assert approval.expire_stale_challenges(ecache) == [eby["gate_a"]["challengeId"]]
    es = ecache.summary()
    assert es["status"] == "failed" and es["pending_approvals"][eby["gate_b"]["challengeId"]]["status"] == "cancelled"
    with pytest.raises(approval.ApprovalError) as exc_eb:
        approval.resolve_challenge(ecache, str(tmp_path), eby["gate_b"]["challengeId"], decision="approve", credential_id="cred-1", signature_b64=sig_b, principal_id="owner")
    assert exc_eb.value.code == "APPROVAL_DENIED" and ecache.summary()["status"] == "failed"


def test_release_script_packages_crypto_bundle(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    spec = importlib.util.spec_from_file_location("release_mod", str(_REPO / "scripts" / "release.py"))
    assert spec and spec.loader
    rel_mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(rel_mod)
    monkeypatch.setattr(rel_mod, "DIST_DIR", tmp_path / "dist")
    assets = rel_mod.build_release_assets("agent", rel_mod.read_versions())
    tgz = next(p for p in assets if p.name.endswith(".tgz"))
    with tarfile.open(tgz, "r:gz") as tf:
        names = set(tf.getnames())
        assert "agent/plugins/omo-native/scripts/crypto/canvas-approval-crypto.mjs" in names
        assert "agent/plugins/omo-native/scripts/crypto/canvas-approval-verify-cli.mjs" in names
        assert "agent/plugins/omo-native/scripts/canvas_approval.py" in names
        ext_dir = tmp_path / "extracted"; ext_dir.mkdir()
        if hasattr(tarfile, "data_filter"): tf.extractall(ext_dir, filter="data")
        else: tf.extractall(ext_dir)

    ext_scripts = ext_dir / "agent" / "plugins" / "omo-native" / "scripts"
    ext_cli = ext_scripts / "canvas_cli.py"
    work, home = tmp_path / "work", tmp_path / "home"
    work.mkdir(); home.mkdir()
    clean_env = {"PATH": os.environ.get("PATH", ""), "HOME": str(home), "PYTHONDONTWRITEBYTECODE": "1"}
    nodes_json = json.dumps({"g1": {"id": "g1", "kind": "approval_gate", "label": "G1", "position": {"x": 0, "y": 0}, "inputs": [], "outputs": [], "config": {"prompt": "approve release"}}})
    rc_cr = subprocess.run([sys.executable, "-I", "-B", str(ext_cli), "--cwd", str(work), "create", "tgz-flow", "--nodes-json", nodes_json, "--edges-json", "{}", "--json"], env=clean_env, capture_output=True, text=True)
    assert rc_cr.returncode == 0 and json.loads(rc_cr.stdout)["ok"] is True
    rc_co = subprocess.run([sys.executable, "-I", "-B", str(ext_cli), "--cwd", str(work), "compile", "tgz-flow", "--json"], env=clean_env, capture_output=True, text=True)
    assert rc_co.returncode == 0 and json.loads(rc_co.stdout)["ok"] is True

    runner = (
        "import json, pathlib, subprocess, sys\n"
        f"ext = pathlib.Path({str(ext_scripts)!r}).resolve()\n"
        "sys.path.insert(0, str(ext))\n"
        "import canvas_approval as ap\n"
        "from dag_store import DagCache\n"
        "assert pathlib.Path(ap.__file__).resolve().parent == ext\n"
        "assert ap._VERIFY_CLI.resolve() == ext / 'crypto' / 'canvas-approval-verify-cli.mjs'\n"
        f"ws = {str(work)!r}\n"
        "kp = json.loads(subprocess.run(['node', '--input-type=module', '-e', \"import crypto from 'node:crypto'; const kp=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'}); console.log(JSON.stringify({pub:kp.publicKey.export({type:'spki',format:'pem'}),priv:kp.privateKey.export({type:'pkcs8',format:'pem'})}));\"], capture_output=True, text=True, check=True).stdout)\n"
        "ap.enroll_approver(ws, credential_id='cred-tgz', principal_id='owner', public_key_spki_pem=kp['pub'], platform='apple_secure_enclave', biometry_only=True)\n"
        "cache = DagCache('tgz-flow', cwd=ws, kind='dag')\n"
        "digest = 'a' * 64\n"
        "ch = ap.create_challenge(cache, {'id': 'g1', 'mode': 'approval_gate'}, digest, 'approve release', 1, initiator_principal='bob')\n"
        "canon = ap._run_verifier({'op': 'canonicalize', 'payload': ap._canonical_fields(ch, 'approve')})\n"
        "assert canon['ok'] is True\n"
        "sig = subprocess.run(['node', '--input-type=module', '-e', \"import crypto from 'node:crypto'; import fs from 'node:fs'; const r=JSON.parse(fs.readFileSync(0,'utf8')); const k=crypto.createPrivateKey({key:r.priv,format:'pem',type:'pkcs8'}); process.stdout.write(crypto.sign('sha256',Buffer.from(r.canon,'utf8'),{key:k,dsaEncoding:'der'}).toString('base64'));\"], input=json.dumps({'priv':kp['priv'],'canon':canon['canonical']}), capture_output=True, text=True, check=True).stdout\n"
        "res = ap.resolve_challenge(cache, ws, ch['challengeId'], decision='approve', credential_id='cred-tgz', signature_b64=sig, principal_id='owner')\n"
        "assert res['ok'] is True and res['receipt']['assuranceLevel'] == 'biometric_hardware'\n"
        "found = ap.find_verified_approval(cache.summary(), 'g1', digest, checkpoint_seq=1, require_biometric_only=True, cwd=ws)\n"
        "assert found is not None and found['receiptId'] == res['receipt']['receiptId']\n"
        "cli_vr = json.loads(subprocess.run(['node', str(ext / 'crypto' / 'canvas-approval-verify-cli.mjs')], input=json.dumps({'op': 'verify_receipt', 'receipt': found, 'requireBiometricOnly': True}), capture_output=True, text=True, check=True).stdout)\n"
        "assert cli_vr['ok'] is True and cli_vr['assuranceLevel'] == 'biometric_hardware'\n"
        "print(json.dumps({'ok': True, 'receiptId': found['receiptId']}))\n"
    )
    iso = subprocess.run([sys.executable, "-I", "-B", "-c", runner], cwd=str(ext_dir), env=clean_env, capture_output=True, text=True)
    assert iso.returncode == 0, f"extracted tarball execution failed:\n{iso.stderr}"
    assert json.loads(iso.stdout)["ok"] is True


def test_gate_step_pending_challenge_reuse_requires_full_context(tmp_path: Path) -> None:
    cache = DagCache("reuse-ctx", cwd=str(tmp_path), kind="dag")
    node: JsonMap = {"id": "gate", "mode": "approval_gate", "prompt": "Approve prod", "dependsOn": []}
    cache.declare_nodes([{"id": "gate", "deps": [], "mode": "approval_gate"}])

    def _call(wave: int, initiator: str, target_host: str = "local") -> JsonMap:
        paused: List[JsonMap] = []
        statuses: Dict[str, str] = {}
        assert canvas_eval._gate_step(cache, node, wave, [], {}, target_host, initiator, {}, statuses, {}, paused) is True
        assert statuses["gate"] == "paused" and len(paused) == 1
        return paused[0]

    ch1 = _call(1, "first", "local")
    assert ch1["checkpointSeq"] == 1 and ch1["initiatorPrincipalId"] == "first" and ch1["targetHost"] == "local"

    # Identical execution context reuses existing pending challenge
    assert _call(1, "first", "local")["challengeId"] == ch1["challengeId"]

    # R2-H05: different checkpointSeq + initiator must NOT reuse older pending challenge
    ch2 = _call(2, "second", "local")
    assert ch2["challengeId"] != ch1["challengeId"]
    assert ch2["checkpointSeq"] == 2 and ch2["initiatorPrincipalId"] == "second" and ch2["targetHost"] == "local"

    # Single-field mismatches (checkpointSeq only, initiator only, targetHost only) each mint fresh challenges
    ch_wave = _call(3, "first", "local")
    assert ch_wave["challengeId"] not in {ch1["challengeId"], ch2["challengeId"]}
    assert ch_wave["checkpointSeq"] == 3 and ch_wave["initiatorPrincipalId"] == "first"

    ch_init = _call(1, "third", "local")
    assert ch_init["challengeId"] not in {ch1["challengeId"], ch2["challengeId"], ch_wave["challengeId"]}
    assert ch_init["checkpointSeq"] == 1 and ch_init["initiatorPrincipalId"] == "third"

    # Even if a pending record shares digest/wave/initiator, mismatched targetHost must not be reused
    digest_rc = approval.compute_action_digest(node, {}, target_host="remote-c")
    stale_host_ch = approval.create_challenge(cache, node, digest_rc, "stale", 4, target_host="stale-host", initiator_principal="first")
    ch_host = _call(4, "first", "remote-c")
    assert ch_host["challengeId"] != stale_host_ch["challengeId"]
    assert ch_host["checkpointSeq"] == 4 and ch_host["initiatorPrincipalId"] == "first" and ch_host["targetHost"] == "remote-c"


def test_replacement_challenge_supersedes_prior_pending_for_same_node(tmp_path: Path) -> None:
    """R3-H02: minting a replacement challenge for the same node supersedes prior pending challenges."""
    ec_pub, ec_priv = _gen_keypair("ec")
    approval.enroll_approver(str(tmp_path), credential_id="cred-1", principal_id="owner", public_key_spki_pem=ec_pub, platform="apple_secure_enclave", biometry_only=True)

    cache = DagCache("supersede-flow", cwd=str(tmp_path), kind="dag")
    waves_v1 = [
        [{"id": "gate", "mode": "approval_gate", "prompt": "Approve deploy v1", "dependsOn": [], "approvalPolicy": {"required": True, "ttlSec": 30}}],
        [{"id": "deploy", "mode": "agent", "prompt": "run deploy", "dependsOn": ["gate"]}],
    ]
    p1: JsonMap = {}
    asyncio.run(canvas_eval.execute_canvas(waves_v1, cache, lambda *_a, **_kw: _FakeChild("deployed"), _mock_parallel, pause_out=p1, initiator_principal="bob"))
    assert p1.get("paused") is True and len(p1["pendingChallenges"]) == 1
    ch1 = p1["pendingChallenges"][0]
    ch1_exp = approval._parse_iso(ch1["expiresAt"])
    assert ch1_exp is not None and ch1["status"] == "pending"

    waves_v2 = [
        [{"id": "gate", "mode": "approval_gate", "prompt": "Approve deploy v2", "dependsOn": [], "approvalPolicy": {"required": True, "ttlSec": 600}}],
        [{"id": "deploy", "mode": "agent", "prompt": "run deploy", "dependsOn": ["gate"]}],
    ]
    p2: JsonMap = {}
    asyncio.run(canvas_eval.execute_canvas(waves_v2, cache, lambda *_a, **_kw: _FakeChild("deployed"), _mock_parallel, pause_out=p2, initiator_principal="bob"))
    assert p2.get("paused") is True and len(p2["pendingChallenges"]) == 1
    ch2 = p2["pendingChallenges"][0]
    assert ch2["challengeId"] != ch1["challengeId"]

    doc = cache.summary()
    pa = doc["pending_approvals"]
    assert pa[ch1["challengeId"]]["status"] == "superseded"
    assert pa[ch1["challengeId"]]["nonceConsumed"] is True
    assert pa[ch1["challengeId"]]["resolvedAt"]
    assert pa[ch1["challengeId"]]["supersededBy"] == ch2["challengeId"]
    assert [cid for cid, rec in pa.items() if rec.get("status") == "pending"] == [ch2["challengeId"]]
    assert doc["pendingApprovalId"] == ch2["challengeId"]
    assert doc["nodes"]["gate"]["pendingApprovalId"] == ch2["challengeId"]

    # Superseded challenge cannot be resolved
    sig1, _ = _sign_challenge(ch1, "approve", ec_priv, "ec")
    with pytest.raises(approval.ApprovalError) as exc_sup:
        approval.resolve_challenge(cache, str(tmp_path), ch1["challengeId"], decision="approve", credential_id="cred-1", signature_b64=sig1, principal_id="owner")
    assert exc_sup.value.code == "ALREADY_RESOLVED"

    # Past ch1's original TTL (while ch2 is still valid): 0 expired, run stays paused, ch2 stays pending
    assert approval.expire_stale_challenges(cache, now_ts=ch1_exp + 10) == []
    after_exp = cache.summary()
    assert after_exp["status"] == "paused"
    assert after_exp["pending_approvals"][ch2["challengeId"]]["status"] == "pending"
    assert after_exp["pendingApprovalId"] == ch2["challengeId"]

    # Resolve ch2 -> remaining pending is 0, continuation is ready, resumed execution completes
    sig2, _ = _sign_challenge(ch2, "approve", ec_priv, "ec")
    res = approval.resolve_challenge(cache, str(tmp_path), ch2["challengeId"], decision="approve", credential_id="cred-1", signature_b64=sig2, principal_id="owner")
    assert res["ok"] is True and res["remainingPending"] == []
    after_ok = cache.summary()
    assert after_ok["status"] == "pending" and not after_ok.get("pendingApprovalId")

    cont = approval.load_continuation(cache.runs_dir, "supersede-flow")
    assert cont["pendingChallengeIds"] == [ch2["challengeId"]]
    approval.verify_continuation_ready(cache, str(tmp_path), cont)

    p3: JsonMap = {}
    asyncio.run(canvas_eval.execute_canvas(waves_v2, cache, lambda *_a, **_kw: _FakeChild("deployed"), _mock_parallel, pause_out=p3, initiator_principal="bob"))
    assert not p3.get("paused")
    done = cache.summary()
    assert done["nodes"]["gate"]["status"] == "completed" and done["nodes"]["deploy"]["status"] == "completed"
