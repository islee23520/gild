#!/usr/bin/env python3
"""HotL approval store, challenge/receipt lifecycle, and Node crypto verifier bridge."""
from __future__ import annotations

import datetime, hashlib, json, os, secrets, shutil, subprocess, sys  # noqa: E401
from pathlib import Path
from typing import Dict, Final, List, Mapping, Optional, Sequence, Set, Tuple

_SCRIPTS_DIR = os.path.dirname(os.path.abspath(__file__))
if _SCRIPTS_DIR not in sys.path: sys.path.insert(0, _SCRIPTS_DIR)

import dag_locks  # noqa: E402
from canvas_schema import CanvasValidationError, JsonMap, JsonVal, validate_id  # noqa: E402
from dag_orchestration import utc_now  # noqa: E402
from dag_store import DagCache, _safe_name  # noqa: E402

APPROVAL_SCHEMA: Final[str] = "gild-approval-v1"
DEFAULT_TTL_SEC: Final[int] = 900
VALID_PLATFORMS: Final[Tuple[str, ...]] = ("webauthn", "apple_secure_enclave", "android_keystore")
CRYPTO_FILES: Final[Tuple[str, ...]] = ("canvas-approval-crypto.mjs", "canvas-approval-verify-cli.mjs")
_AGENT_SOURCES: Final[Set[str]] = {"agent", "mcp", "bot", "llm", "system", "auto", "voice"}
_VERIFY_CLI: Final[Path] = Path(__file__).resolve().parent / "crypto" / "canvas-approval-verify-cli.mjs"


class ApprovalError(CanvasValidationError):
    """Structured fail-closed error raised by HotL approval operations."""


def _sha256_text(text: str) -> str: return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _parse_iso(raw: JsonVal) -> Optional[float]:
    if not isinstance(raw, str) or not raw.strip(): return None
    try: dt = datetime.datetime.fromisoformat(raw.strip().replace("Z", "+00:00")); return (dt if dt.tzinfo is not None else dt.replace(tzinfo=datetime.timezone.utc)).timestamp()
    except ValueError: return None


def _run_verifier(request: JsonMap) -> JsonMap:
    if not _VERIFY_CLI.is_file(): return {"ok": False, "code": "VERIFIER_MISSING", "error": "approval verifier script missing"}
    if not (node := shutil.which("node")): return {"ok": False, "code": "NODE_UNAVAILABLE", "error": "node >= 22 is required for approval verification"}
    try: proc = subprocess.run([node, str(_VERIFY_CLI)], input=json.dumps(request, ensure_ascii=False), capture_output=True, text=True, encoding="utf-8", timeout=3.0)
    except subprocess.TimeoutExpired: return {"ok": False, "code": "VERIFIER_TIMEOUT", "error": "approval verifier timed out"}
    except OSError as exc: return {"ok": False, "code": "VERIFIER_ERROR", "error": str(exc)}
    if proc.returncode != 0 and not (proc.stdout or "").strip(): return {"ok": False, "code": "VERIFIER_ERROR", "error": (proc.stderr or "verifier failed").strip()[:200]}
    try: data = json.loads((proc.stdout or "").strip())
    except ValueError as exc: return {"ok": False, "code": "VERIFIER_ERROR", "error": f"invalid verifier output: {exc}"}
    return data if isinstance(data, dict) else {"ok": False, "code": "VERIFIER_ERROR", "error": "verifier output must be an object"}


def _approvers_path(cwd: str) -> Tuple[str, str]:
    root = os.path.abspath(cwd or os.getcwd()); root_real, omo_dir = os.path.realpath(root), os.path.join(root, ".omo"); store = os.path.join(omo_dir, "canvas-approvers.json")
    if any(os.path.islink(c) for c in (omo_dir, store)): raise ApprovalError("symlink rejected for approver store", code="INVALID_ID")
    if os.path.commonpath([root_real, os.path.realpath(omo_dir)]) != root_real or os.path.dirname(os.path.realpath(store)) != os.path.realpath(omo_dir): raise ApprovalError("path escape rejected for approver store", code="INVALID_ID")
    return store, store + ".rwlock"


def _read_approvers_doc(path: str) -> JsonMap:
    try: data = json.loads(Path(path).read_text(encoding="utf-8"))
    except FileNotFoundError: return {"schemaVersion": 1, "credentials": {}}
    except (OSError, ValueError) as exc: raise ApprovalError(f"corrupt approver store: {exc}", code="INVALID_SCHEMA") from exc
    if not isinstance(data, dict) or not isinstance(data.get("credentials"), dict): raise ApprovalError("invalid approver store shape", code="INVALID_SCHEMA")
    return data


def enroll_approver(cwd: str, *, credential_id: str, principal_id: str, public_key_spki_pem: str, platform: str, label: str = "", rp_id: str = "localhost", biometry_only: bool = False) -> JsonMap:
    """Enroll a hardware-backed public key in `<cwd>/.omo/canvas-approvers.json`."""
    cid = validate_id(credential_id, "credentialId")
    pid, pem, plat = str(principal_id or "").strip(), str(public_key_spki_pem or "").strip(), str(platform or "").strip()
    if not pid or pid.lower().startswith("agent:"): raise ApprovalError("principalId must be a non-agent human principal", code="SELF_REVIEW_FORBIDDEN" if pid.lower().startswith("agent:") else "INVALID_PRINCIPAL")
    if "BEGIN PUBLIC KEY" not in pem: raise ApprovalError("publicKeySpkiPem must be SPKI PEM", code="INVALID_KEY")
    if plat not in VALID_PLATFORMS: raise ApprovalError(f"unsupported platform: {plat}", code="INVALID_PLATFORM")
    path, rwlock = _approvers_path(cwd)
    def _op() -> JsonMap:
        doc = _read_approvers_doc(path); creds = doc["credentials"]
        if isinstance(prev := creds.get(cid), dict) and prev.get("status") == "active":
            raise ApprovalError(f"credential already active: {cid}", code="CREDENTIAL_EXISTS")
        rec: JsonMap = {"credentialId": cid, "principalId": pid, "publicKeySpkiPem": pem, "platform": plat, "biometryOnly": bool(biometry_only), "rpId": str(rp_id or "localhost").strip() or "localhost", "label": str(label or "")[:80], "status": "active", "createdAt": utc_now(), "revokedAt": None}
        creds[cid] = rec; dag_locks._atomic_write_0600(path, doc); return dict(rec)
    return dag_locks.run_locked(rwlock, _op, lambda m: ApprovalError(m, code="LOCK_TIMEOUT"))


def revoke_approver(cwd: str, credential_id: str) -> JsonMap:
    """Mark an enrolled credential as revoked so it can no longer sign approvals."""
    cid = validate_id(credential_id, "credentialId"); path, rwlock = _approvers_path(cwd)
    def _op() -> JsonMap:
        doc = _read_approvers_doc(path); rec = doc["credentials"].get(cid)
        if not isinstance(rec, dict): raise ApprovalError(f"credential not found: {cid}", code="CREDENTIAL_NOT_FOUND")
        rec["status"], rec["revokedAt"] = "revoked", utc_now()
        dag_locks._atomic_write_0600(path, doc); return dict(rec)
    return dag_locks.run_locked(rwlock, _op, lambda m: ApprovalError(m, code="LOCK_TIMEOUT"))


def list_approvers(cwd: str) -> List[JsonMap]:
    path, _ = _approvers_path(cwd); creds = _read_approvers_doc(path)["credentials"]
    return [dict(v) for k, v in sorted(creds.items()) if isinstance(v, dict)]


def get_approver(cwd: str, credential_id: str) -> Optional[JsonMap]:
    path, _ = _approvers_path(cwd); rec = _read_approvers_doc(path)["credentials"].get(str(credential_id or ""))
    return dict(rec) if isinstance(rec, dict) else None


def node_approval_policy(node: Mapping[str, JsonVal]) -> JsonMap:
    cfg = node.get("config") if isinstance(node.get("config"), Mapping) else {}
    raw = node.get("approvalPolicy") if isinstance(node.get("approvalPolicy"), Mapping) else (cfg.get("approvalPolicy") if isinstance(cfg.get("approvalPolicy"), Mapping) else {})
    ttl = raw.get("ttlSec")
    ttl_i = int(ttl) if isinstance(ttl, int) and not isinstance(ttl, bool) and 1 <= ttl <= 86400 else DEFAULT_TTL_SEC
    return {"required": bool(raw.get("required") is True or node.get("mode") == "approval_gate" or node.get("kind") == "approval_gate"), "requireBiometricOnly": bool(raw.get("requireBiometricOnly") is True), "preventSelfReview": bool(raw.get("preventSelfReview", True) is not False), "ttlSec": ttl_i}


def compute_action_digest(node: Mapping[str, JsonVal], upstream_inputs: Mapping[str, JsonVal], target_host: str = "local") -> str:
    """Compute canonical SHA-256 hex digest binding node action, inputs, policy, and targetHost."""
    cfg = node.get("config") if isinstance(node.get("config"), Mapping) else {}
    payload: JsonMap = {"nodeId": str(node.get("id") or ""), "kind": str(node.get("kind") or ""), "mode": str(node.get("mode") or ""), "prompt": str(node.get("prompt") or ""), "category": str(node.get("category") or ""), "workspace": str(node.get("workspace") or ""), "channel": str(node.get("channel") or ""), "config": dict(cfg), "approvalPolicy": node_approval_policy(node), "upstreamInputs": {str(k): upstream_inputs[k] for k in sorted(upstream_inputs.keys())}, "targetHost": str(target_host or "local")}
    return _sha256_text(json.dumps(payload, sort_keys=True, ensure_ascii=False, separators=(",", ":")))


def _mark_downstream_skipped(nodes: JsonMap, root_id: str, reason: str) -> None:
    queue, seen = [root_id], {root_id}
    while queue:
        cur = queue.pop(0)
        for nid, entry in nodes.items():
            if not isinstance(entry, dict) or nid in seen or not isinstance(entry.get("deps"), list) or cur not in entry["deps"]: continue
            seen.add(nid); queue.append(nid)
            if str(entry.get("status") or "pending") in ("pending", "paused"):
                entry.pop("pauseReason", None); entry.pop("pendingApprovalId", None); entry.update(status="skipped", error=reason, updated_at=utc_now())


def _apply_terminal(doc: JsonMap, challenge: JsonMap, status: str, reason: str) -> None:
    nodes, nid, now_iso = doc.setdefault("nodes", {}), str(challenge.get("nodeId") or ""), utc_now()
    challenge["status"], challenge["nonceConsumed"], challenge["resolvedAt"] = status, True, now_iso
    if isinstance(ent := nodes.get(nid), dict): ent.pop("pauseReason", None); ent.pop("pendingApprovalId", None); ent.update(status="failed", error=reason, updated_at=now_iso)
    _mark_downstream_skipped(nodes, nid, reason)
    for other in (doc.get("pending_approvals") or {}).values():
        if isinstance(other, dict) and other is not challenge and other.get("status") == "pending":
            other["status"], other["nonceConsumed"], other["resolvedAt"], onid = "cancelled", True, now_iso, str(other.get("nodeId") or "")
            if isinstance(on := nodes.get(onid), dict) and on.get("status") == "paused": on.pop("pauseReason", None); on.pop("pendingApprovalId", None); on.update(status="skipped", error=reason, updated_at=now_iso)
            _mark_downstream_skipped(nodes, onid, reason)
    doc.pop("pauseReason", None); doc.pop("pendingApprovalId", None); doc["status"], doc["phase"] = "failed", f"Failed: {reason}"


def create_challenge(cache: DagCache, node: Mapping[str, JsonVal], action_digest: str, preview_text: str, checkpoint_seq: int, ttl_sec: int = DEFAULT_TTL_SEC, target_host: str = "local", initiator_principal: str = "") -> JsonMap:
    """Persist a pending HotL approval challenge in the run journal and mark the node paused."""
    pol = node_approval_policy(node); now_dt = datetime.datetime.now(datetime.timezone.utc)
    eff_ttl = int(ttl_sec if ttl_sec and ttl_sec > 0 else pol["ttlSec"])
    cid, nid, mode = f"ap-{secrets.token_hex(8)}", str(node.get("id") or ""), str(node.get("mode") or node.get("kind") or "approval_gate")
    rec: JsonMap = {"challengeId": cid, "schema": APPROVAL_SCHEMA, "workflowKey": cache.key, "nodeId": nid, "nodeMode": mode, "checkpointSeq": int(checkpoint_seq), "actionDigestSha256": action_digest.lower(), "previewSha256": _sha256_text(preview_text), "preview": preview_text[:1000], "targetHost": str(target_host or "local"), "nonce": secrets.token_hex(16), "nonceConsumed": False, "initiatorPrincipalId": str(initiator_principal or ""), "requireBiometricOnly": bool(pol["requireBiometricOnly"]), "preventSelfReview": bool(pol["preventSelfReview"]), "status": "pending", "createdAt": now_dt.isoformat(), "expiresAt": (now_dt + datetime.timedelta(seconds=eff_ttl)).isoformat(), "resolvedAt": None, "receiptId": None}
    def _op(doc: JsonMap) -> JsonMap:
        pa, now_iso = doc.setdefault("pending_approvals", {}), now_dt.isoformat()
        for old_ch in pa.values():
            if isinstance(old_ch, dict) and str(old_ch.get("nodeId") or "") == nid and old_ch.get("status") == "pending":
                old_ch["status"], old_ch["nonceConsumed"], old_ch["resolvedAt"], old_ch["supersededBy"] = "superseded", True, now_iso, cid
        pa[cid] = rec
        nodes = doc.setdefault("nodes", {}); prev = dict(nodes.get(nid)) if isinstance(nodes.get(nid), dict) else {}
        nodes[nid] = {**prev, "status": "paused", "pauseReason": "awaiting_approval", "pendingApprovalId": cid, "checkpointSeq": int(checkpoint_seq), "actionDigestSha256": action_digest.lower(), "mode": prev.get("mode") or mode, "updated_at": now_iso}
        doc["status"], doc["pauseReason"], doc["phase"] = "paused", "awaiting_approval", "Paused: awaiting_approval"
        cur_pa = pa.get(str(doc.get("pendingApprovalId") or ""))
        if not isinstance(cur_pa, dict) or cur_pa.get("status") != "pending": doc["pendingApprovalId"] = cid
        return dict(rec)
    return cache._mutate(_op)


def expire_stale_challenges(cache: DagCache, now_ts: Optional[float] = None) -> List[str]:
    """Expire pending approval challenges past `expiresAt` and fail dependent nodes."""
    cutoff = datetime.datetime.now(datetime.timezone.utc).timestamp() if now_ts is None else float(now_ts)
    def _op(doc: JsonMap) -> List[str]:
        pa, expired = doc.get("pending_approvals"), []
        if not isinstance(pa, dict): return []
        for cid, ch in list(pa.items()):
            exp = _parse_iso(ch.get("expiresAt")) if isinstance(ch, dict) and ch.get("status") == "pending" else None
            if exp is not None and exp <= cutoff: _apply_terminal(doc, ch, "expired", "approval_expired"); expired.append(str(cid))
        return expired
    return cache._mutate(_op)


def _canonical_fields(ch: Mapping[str, JsonVal], decision: str) -> JsonMap:
    return {"challengeId": str(ch["challengeId"]), "workflowKey": str(ch["workflowKey"]), "nodeId": str(ch["nodeId"]), "checkpointSeq": int(ch["checkpointSeq"]), "decision": decision, "actionDigestSha256": str(ch["actionDigestSha256"]), "previewSha256": str(ch["previewSha256"]), "targetHost": str(ch.get("targetHost") or "local"), "nonce": str(ch["nonce"]), "expiresAt": str(ch["expiresAt"])}


def resolve_challenge(cache: DagCache, cwd: str, challenge_id: str, *, decision: str, credential_id: str, signature_b64: str, principal_id: str, source: str = "human", webauthn_material: Optional[JsonMap] = None, expected_rp_id: str = "localhost", expected_origins: Optional[List[str]] = None, reason: str = "") -> JsonMap:
    """Verify a signed human approval/deny decision and atomically record an offline receipt."""
    dec, src, pid = str(decision or "").strip().lower(), str(source or "human").strip().lower(), str(principal_id or "").strip()
    if dec not in ("approve", "deny"): raise ApprovalError(f"invalid decision: {dec!r}", code="INVALID_DECISION")
    if src in _AGENT_SOURCES or src.startswith("agent:") or pid.lower().startswith("agent:"): raise ApprovalError("agent/automated source cannot resolve approval", code="SELF_REVIEW_FORBIDDEN")
    if not isinstance(signature_b64, str) or not signature_b64.strip(): raise ApprovalError("signature must be a non-empty string", code="INVALID_SIGNATURE")
    if not pid: raise ApprovalError("principalId is required", code="INVALID_PRINCIPAL")
    if (cred := get_approver(cwd, credential_id)) is None: raise ApprovalError(f"credential not found: {credential_id}", code="CREDENTIAL_NOT_FOUND")
    if cred.get("status") != "active": raise ApprovalError(f"credential revoked: {credential_id}", code="CREDENTIAL_REVOKED")
    if str(cred.get("principalId") or "") != pid: raise ApprovalError("credential owner mismatch", code="CREDENTIAL_OWNER_MISMATCH")

    def _op(doc: JsonMap) -> Tuple[Optional[Tuple[str, str]], Optional[JsonMap]]:
        pa = doc.get("pending_approvals")
        if doc.get("status") == "failed" or (isinstance(pa, dict) and any(isinstance(v, dict) and v.get("status") in ("denied", "expired") for v in pa.values())): return ("APPROVAL_DENIED", "run already terminally failed by denied/expired gate"), None
        ch = pa.get(challenge_id) if isinstance(pa, dict) else None
        if not isinstance(ch, dict): return ("CHALLENGE_NOT_FOUND", f"challenge not found: {challenge_id}"), None
        if ch.get("status") != "pending" or ch.get("nonceConsumed") is True: return ("ALREADY_RESOLVED", f"challenge already resolved: {challenge_id}"), None
        exp = _parse_iso(ch.get("expiresAt"))
        if exp is None or exp <= datetime.datetime.now(datetime.timezone.utc).timestamp():
            _apply_terminal(doc, ch, "expired", "approval_expired"); return ("CHALLENGE_EXPIRED", "approval challenge expired"), None
        if ch.get("preventSelfReview", True) is not False and str(ch.get("initiatorPrincipalId") or "") == pid and pid:
            return ("SELF_REVIEW_FORBIDDEN", "initiator cannot approve own challenge"), None
        canon = _run_verifier({"op": "canonicalize", "payload": _canonical_fields(ch, dec)})
        if canon.get("ok") is not True: return (str(canon.get("code") or "INVALID_PAYLOAD"), str(canon.get("error") or "canonicalization failed")), None
        vr = _run_verifier({"op": "verify", "publicKeySpkiPem": cred["publicKeySpkiPem"], "signatureB64": signature_b64, "payloadCanonical": canon["canonical"], "platform": cred["platform"], "webauthnMaterial": webauthn_material, "expectedRpId": expected_rp_id, "expectedOrigins": list(expected_origins or []), "expectedChallengeB64u": canon["challengeB64u"], "biometryOnly": bool(cred.get("biometryOnly") is True), "requireBiometricOnly": bool(ch.get("requireBiometricOnly") is True)})
        if vr.get("ok") is not True: return (str(vr.get("code") or "INVALID_SIGNATURE"), str(vr.get("error") or "signature rejected")), None
        now_iso, rcpt_id = utc_now(), f"rcpt-{secrets.token_hex(8)}"
        receipt: JsonMap = {"receiptId": rcpt_id, "challengeId": challenge_id, "workflowKey": str(ch["workflowKey"]), "nodeId": str(ch["nodeId"]), "checkpointSeq": int(ch["checkpointSeq"]), "decision": dec, "actionDigestSha256": str(ch["actionDigestSha256"]), "previewSha256": str(ch["previewSha256"]), "principalId": str(cred["principalId"]), "credentialId": str(cred["credentialId"]), "platform": str(cred["platform"]), "assuranceLevel": str(vr["assuranceLevel"]), "signedPayloadCanonical": str(canon["canonical"]), "signedPayloadSha256": str(canon["sha256"]), "publicKeySpkiPem": str(cred["publicKeySpkiPem"]), "signatureB64": signature_b64, "issuedAt": now_iso}
        if reason: receipt["reason"] = str(reason)[:280]
        if cred["platform"] == "webauthn" and isinstance(webauthn_material, Mapping):
            receipt["webauthnMaterial"] = {"authenticatorDataB64": str(webauthn_material["authenticatorDataB64"]), "clientDataJSONB64": str(webauthn_material["clientDataJSONB64"]), "rpId": str(vr["rpId"]), "origin": str(vr["origin"])}
        rh = _run_verifier({"op": "receipt_hash", "receipt": receipt})
        if rh.get("ok") is not True: return (str(rh.get("code") or "VERIFIER_ERROR"), str(rh.get("error") or "receipt hash failed")), None
        receipt["receiptSha256"] = str(rh["receiptSha256"])
        doc.setdefault("approvals", []).append(receipt)
        ch["status"], ch["nonceConsumed"], ch["resolvedAt"], ch["receiptId"] = ("approved" if dec == "approve" else "denied"), True, now_iso, rcpt_id
        if dec == "approve":
            nid, nodes = str(ch["nodeId"]), doc.setdefault("nodes", {})
            ent = nodes.get(nid) if isinstance(nodes.get(nid), dict) else {}
            ent.pop("pauseReason", None); ent.pop("pendingApprovalId", None); ent["receiptId"], ent["updated_at"] = rcpt_id, now_iso
            if str(ch.get("nodeMode") or "approval_gate") == "approval_gate":
                ent["status"], ent["completed_at"] = "completed", now_iso
                ent["result"] = json.dumps({"approved": True, "receiptId": rcpt_id, "principalId": receipt["principalId"], "assuranceLevel": receipt["assuranceLevel"]}, sort_keys=True)
            else: ent["status"] = "pending"
            nodes[nid] = ent
            rem_now = [str(k) for k, v in pa.items() if isinstance(v, dict) and v.get("status") == "pending"]
            if not rem_now: doc.pop("pauseReason", None); doc.pop("pendingApprovalId", None); doc["status"], doc["phase"] = "pending", "Approved: ready to resume"
            else: doc["pendingApprovalId"] = rem_now[0]
        else: _apply_terminal(doc, ch, "denied", "approval_denied")
        rem = [str(k) for k, v in pa.items() if isinstance(v, dict) and v.get("status") == "pending"]
        return None, {"ok": True, "decision": dec, "receipt": receipt, "remainingPending": rem}

    err, res = cache._mutate(_op)
    if err is not None: raise ApprovalError(err[1], code=err[0])
    assert res is not None; return res


def find_verified_approval(run_doc: Mapping[str, JsonVal], node_id: str, action_digest: str, checkpoint_seq: Optional[int] = None, *, require_biometric_only: bool = False, cwd: str = "") -> Optional[JsonMap]:
    """Return the latest cryptographically re-verified approved receipt matching node + digest."""
    approvals, want_digest = run_doc.get("approvals"), action_digest.lower()
    if not isinstance(approvals, list): return None
    for item in reversed(approvals):
        if not isinstance(item, Mapping): continue
        if str(item.get("nodeId") or "") != node_id or str(item.get("actionDigestSha256") or "").lower() != want_digest or item.get("decision") != "approve": continue
        if checkpoint_seq is not None and int(item.get("checkpointSeq", -1)) != int(checkpoint_seq): continue
        req: JsonMap = {"op": "verify_receipt", "receipt": dict(item), "requireBiometricOnly": bool(require_biometric_only)}
        if cwd and item.get("platform") != "webauthn":
            cred = get_approver(cwd, str(item.get("credentialId") or ""))
            if cred is not None: req["biometryOnly"] = bool(cred.get("biometryOnly") is True)
        if _run_verifier(req).get("ok") is True: return dict(item)
    return None


def find_terminal_outcome(run_doc: Mapping[str, JsonVal], node_id: str, action_digest: str) -> Optional[str]:
    want = action_digest.lower()
    pa = run_doc.get("pending_approvals")
    if isinstance(pa, Mapping):
        for ch in pa.values():
            if isinstance(ch, Mapping) and ch.get("nodeId") == node_id and str(ch.get("actionDigestSha256") or "").lower() == want:
                if ch.get("status") == "denied": return "approval_denied"
                if ch.get("status") == "expired": return "approval_expired"
    return None


def continuation_path(runs_dir: str, key: str) -> str: return os.path.join(runs_dir, f"{_safe_name(key)}.continuation.json")


def save_continuation(runs_dir: str, key: str, *, canvas_id: str, canvas_rev: int, kind: str, waves: Sequence[Sequence[JsonMap]], budget_baseline: Mapping[str, JsonVal], pending_challenge_ids: Sequence[str], target_host: str = "local", initiator_principal: str = "") -> str:
    path = continuation_path(runs_dir, key)
    dag_locks._atomic_write_0600(path, {"schemaVersion": 1, "key": key, "canvasId": canvas_id, "canvasRev": int(canvas_rev), "kind": kind, "waves": [list(g) for g in waves], "budgetBaseline": dict(budget_baseline), "pendingChallengeIds": [str(x) for x in pending_challenge_ids], "targetHost": str(target_host or "local"), "initiatorPrincipal": str(initiator_principal or ""), "createdAt": utc_now()})
    return path


def load_continuation(runs_dir: str, key: str) -> JsonMap:
    try: doc = json.loads(Path(continuation_path(runs_dir, key)).read_text(encoding="utf-8"))
    except FileNotFoundError as exc: raise ApprovalError(f"continuation not found for {key}", code="CONTINUATION_NOT_FOUND") from exc
    except (OSError, ValueError) as exc: raise ApprovalError(f"corrupt continuation: {exc}", code="INVALID_CONTINUATION") from exc
    if not isinstance(doc, dict) or not isinstance(doc.get("waves"), list) or not isinstance(doc.get("pendingChallengeIds"), list): raise ApprovalError("invalid continuation shape", code="INVALID_CONTINUATION")
    return doc


def verify_continuation_ready(cache: DagCache, cwd: str, cont: Mapping[str, JsonVal]) -> None:
    """Expire stale challenges and verify every required approval receipt before resume."""
    expire_stale_challenges(cache); summary = cache.summary(); pa = summary.get("pending_approvals") or {}
    if summary.get("status") == "failed": raise ApprovalError("run already terminally failed", code="APPROVAL_DENIED")
    cont_host, cont_init = (str(cont.get("targetHost") or "local") if cont.get("targetHost") is not None else None), str(cont.get("initiatorPrincipal") or "")
    nodes_by_id: Dict[str, JsonMap] = {str(n["id"]): n for grp in cont["waves"] for n in grp if isinstance(n, Mapping) and n.get("id")}
    for cid in cont["pendingChallengeIds"]:
        ch = pa.get(str(cid)) if isinstance(pa, Mapping) else None
        if not isinstance(ch, Mapping): raise ApprovalError(f"challenge not found: {cid}", code="CHALLENGE_NOT_FOUND")
        st = str(ch.get("status") or "")
        if st == "pending": raise ApprovalError(f"approval still pending: {cid}", code="APPROVAL_PENDING")
        if st in ("denied", "cancelled"): raise ApprovalError(f"approval {st}: {cid}", code="APPROVAL_DENIED")
        if st == "expired": raise ApprovalError(f"approval expired: {cid}", code="APPROVAL_EXPIRED")
        if cont_host is not None and str(ch.get("targetHost") or "local") != cont_host: raise ApprovalError(f"targetHost mismatch on challenge: {cid}", code="INVALID_PAYLOAD")
        nid = str(ch.get("nodeId") or ""); bio = bool(ch.get("requireBiometricOnly") is True or node_approval_policy(nodes_by_id.get(nid) or {}).get("requireBiometricOnly"))
        rcpt = find_verified_approval(summary, nid, str(ch.get("actionDigestSha256") or ""), int(ch.get("checkpointSeq", -1)), require_biometric_only=bio, cwd=cwd)
        if rcpt is None: raise ApprovalError(f"approval receipt verification failed: {cid}", code="INVALID_SIGNATURE")
        if ch.get("preventSelfReview", True) is not False and cont_init and rcpt.get("principalId") == cont_init: raise ApprovalError("initiator cannot approve own challenge", code="SELF_REVIEW_FORBIDDEN")


def copy_crypto_bundle(src_dir: Path, dst_root: Path) -> None:
    """Copy Node approval verifier scripts into an isolated workflow runtime directory."""
    cdir = dst_root / "crypto"; cdir.mkdir(parents=True, exist_ok=True)
    for name in CRYPTO_FILES: shutil.copyfile(src_dir / "crypto" / name, cdir / name)
