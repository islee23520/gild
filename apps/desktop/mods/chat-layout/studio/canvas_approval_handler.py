import base64, datetime, hashlib, hmac, json, os, pathlib, re, secrets, shutil, subprocess, sys, threading, urllib.parse

LOCAL_PRINCIPAL = "local-studio-owner"
_ID_RE = re.compile(r"^[A-Za-z0-9._-]{1,128}$")
_AGENT_SOURCES = {"agent", "mcp", "bot", "llm", "system", "auto", "voice"}
_STATUS_MAP = {"INVALID_SIGNATURE": 401, "INVALID_CHALLENGE": 401, "INVALID_CLIENT_DATA": 401, "INVALID_AUTHENTICATOR_DATA": 401, "INVALID_ATTESTATION": 401, "BIOMETRY_FAILED": 401, "APPROVAL_AUTH_REQUIRED": 403, "APPROVAL_OWNER_REQUIRED": 403, "SELF_REVIEW_FORBIDDEN": 403, "CREDENTIAL_NOT_FOUND": 403, "CREDENTIAL_REVOKED": 403, "CREDENTIAL_OWNER_MISMATCH": 403, "INVALID_ORIGIN": 403, "INVALID_RP_ID": 403, "BIOMETRIC_HARDWARE_REQUIRED": 403, "ASSURANCE_INSUFFICIENT": 403, "FORBIDDEN": 403, "CHALLENGE_NOT_FOUND": 404, "CONTINUATION_NOT_FOUND": 404, "NOT_FOUND": 404, "ALREADY_RESOLVED": 409, "CREDENTIAL_EXISTS": 409, "APPROVAL_PENDING": 409, "APPROVAL_DENIED": 409, "APPROVAL_EXPIRED": 409, "LOCK_TIMEOUT": 409, "CHALLENGE_EXPIRED": 410, "TOUCHID_UNAVAILABLE": 503, "BIOMETRY_UNAVAILABLE": 503, "SECURE_ENCLAVE_UNAVAILABLE": 503, "NODE_UNAVAILABLE": 503}
_b64u = lambda b: base64.urlsafe_b64encode(b).rstrip(b"=").decode("ascii")
_norm = lambda v: str(v or "").strip().rstrip("/")
_err = lambda code, msg, status=None: (_STATUS_MAP.get(code, 422) if status is None else status, {"ok": False, "code": code, "error": str(msg)})
def _valid_id(raw): s = str(raw or "").strip(); return s if (s and s not in (".", "..") and _ID_RE.match(s)) else ""
_now_ts = lambda: datetime.datetime.now(datetime.timezone.utc).timestamp()


def find_touchid_bin():
    for cand in (os.environ.get("GILD_TOUCHID_SIGN_BIN", "").strip(), str(pathlib.Path.home() / "Applications/GildHost.app/Contents/MacOS/GildTouchIdSign")):
        if cand and os.path.isfile(cand) and os.access(cand, os.X_OK): return cand
    return shutil.which("GildTouchIdSign")


def touchid_status():
    off = {"ok": True, "available": False, "biometryType": "none", "secureEnclaveAvailable": False}
    if not (bp := find_touchid_bin()): return off
    try:
        proc = subprocess.run([bp, "status"], capture_output=True, text=True, timeout=5)
        data = json.loads((proc.stdout or "").strip())
    except (OSError, subprocess.TimeoutExpired, ValueError): return off
    if proc.returncode != 0 or not isinstance(data, dict) or data.get("ok") is not True: return off
    bio, se = bool(data.get("biometryAvailable")), bool(data.get("secureEnclaveAvailable"))
    return {"ok": True, "available": bio and se, "biometryType": str(data.get("biometryType") or "none"), "secureEnclaveAvailable": se}


def _load_mods(studio_dir):
    from canvas_server_handler import resolve_canvas_cli
    if not (cli := resolve_canvas_cli(studio_dir)): return None, None
    if (sdir := os.path.dirname(cli)) not in sys.path: sys.path.insert(0, sdir)
    import canvas_approval, dag_store
    return canvas_approval, dag_store


def _runs_dir(cwd):
    root = os.path.abspath(cwd or os.getcwd()); rr = os.path.realpath(root); cur = root
    for seg in (".omo", "dags", "runs"):
        cur = os.path.join(cur, seg)
        if os.path.islink(cur): raise ValueError("symlink rejected")
    if os.path.exists(cur) and os.path.commonpath([rr, os.path.realpath(cur)]) != rr: raise ValueError("path escape rejected")
    return cur


def _scan_runs(rdir, safe_fn, wk=""):
    if not os.path.isdir(rdir): return []
    names = [f"{safe_fn(wk)}.json"] if wk else sorted(f for f in os.listdir(rdir) if f.endswith(".json") and not f.endswith(".continuation.json"))
    return [p for fn in names if os.path.isfile(p := os.path.join(rdir, fn)) and not os.path.islink(p)]


def _fields(ch, fid, fkey):
    return {"challengeId": str(ch.get("challengeId") or fid), "workflowKey": str(ch.get("workflowKey") or fkey), "nodeId": str(ch.get("nodeId") or ""), "checkpointSeq": int(ch.get("checkpointSeq") or 0), "actionDigestSha256": str(ch.get("actionDigestSha256") or "").lower(), "previewSha256": str(ch.get("previewSha256") or "").lower(), "targetHost": str(ch.get("targetHost") or "local"), "nonce": str(ch.get("nonce") or ""), "expiresAt": str(ch.get("expiresAt") or "")}


def _canonical(fields, decision):
    canon = json.dumps({"schema": "gild-approval-v1", **fields, "decision": decision}, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return canon, _b64u(hashlib.sha256(canon.encode("utf-8")).digest())


def _rp_ctx(headers):
    rp = os.environ.get("GILD_CANVAS_RP_ID", "localhost").strip() or "localhost"
    explicit = [_norm(x) for x in os.environ.get("GILD_CANVAS_TRUSTED_ORIGINS", "").split(",") if _norm(x)]
    if explicit: return rp, list(dict.fromkeys(explicit))
    origins, host = {"http://localhost", "http://127.0.0.1"}, str((headers.get("Host") if headers else "") or "").strip()
    if host and not any(c in host for c in " /@\\"):
        p = urllib.parse.urlsplit(f"http://{host}"); hn = (p.hostname or "").lower()
        if hn == rp.lower() or (rp.lower() == "localhost" and hn == "127.0.0.1"): origins.update((f"http://{p.netloc}", f"https://{p.netloc}"))
    return rp, sorted(origins)


_ENROLL_JS = (
    "import c from'node:crypto';import{pathToFileURL as u}from'node:url';"
    "(async()=>{let d='';for await(const x of process.stdin)d+=x;const i=JSON.parse(d);"
    "const m=await import(u(i.mod).href),o=(v)=>console.log(JSON.stringify(v));"
    "const spki=(p)=>c.createPublicKey({key:p,format:'pem',type:'spki'});"
    "if(i.op==='webauthn'){const r=m.extractWebAuthnSpkiFromAuthData(i.authData);"
    "if(!r.ok)return o({ok:false,code:'INVALID_ATTESTATION',error:r.error});"
    "if((r.flags&0x45)!==0x45)return o({ok:false,code:'INVALID_ATTESTATION',error:'UP, UV, and AT flags required'});"
    "if(r.rpIdHashHex!==m.sha256Hex(Buffer.from(i.rpId,'utf8')))return o({ok:false,code:'INVALID_RP_ID',error:'WebAuthn rpIdHash mismatch'});"
    "try{const a=spki(r.spkiPem).export({type:'spki',format:'der'}),b=spki(i.pem).export({type:'spki',format:'der'});"
    "return o(a.length===b.length&&c.timingSafeEqual(a,b)?{ok:true}:{ok:false,code:'INVALID_ATTESTATION',error:'SPKI mismatch'});}"
    "catch(e){return o({ok:false,code:'INVALID_ATTESTATION',error:e.message});}}"
    "try{const s=m.decodeStrictBase64(i.sig,'enrollmentSignature'),k=spki(i.pem),t=k.asymmetricKeyType;"
    "if(!(t==='ed25519'||(t==='ec'&&k.asymmetricKeyDetails?.namedCurve==='prime256v1')))return o({ok:false,code:'INVALID_KEY',error:'Unsupported key type'});"
    "const msg=Buffer.from(m.canonicalizeJson({challenge:i.challenge,credentialId:i.credentialId,platform:i.platform,principalId:i.principalId,schema:'gild-enroll-v1'}),'utf8');"
    "const v=t==='ed25519'?s.length===64&&c.verify(null,msg,k,s):c.verify('sha256',msg,k,s.length===64?m.rawP1363ToDer(s):s);"
    "o(v?{ok:true}:{ok:false,code:'INVALID_SIGNATURE',error:'Enrollment PoP failed'});}"
    "catch(e){o({ok:false,code:'INVALID_SIGNATURE',error:e.message});}})();"
)


def _node_enroll_check(ca, payload):
    mod_p = pathlib.Path(ca.__file__).resolve().parent / "crypto" / "canvas-approval-crypto.mjs"
    if not mod_p.is_file(): return {"ok": False, "code": "INVALID_ATTESTATION", "error": "canvas-approval-crypto.mjs missing"}
    if not (node := shutil.which("node")): return {"ok": False, "code": "NODE_UNAVAILABLE", "error": "node >= 22 required"}
    try: proc = subprocess.run([node, "--input-type=module", "-e", _ENROLL_JS], input=json.dumps({**payload, "mod": str(mod_p)}), capture_output=True, text=True, encoding="utf-8", timeout=3.0)
    except (OSError, subprocess.TimeoutExpired) as exc: return {"ok": False, "code": "INVALID_ATTESTATION", "error": str(exc)}
    try: data = json.loads((proc.stdout or "").strip())
    except ValueError: return {"ok": False, "code": "INVALID_ATTESTATION", "error": (proc.stderr or "enrollment verifier failed").strip()[:200]}
    return data if isinstance(data, dict) else {"ok": False, "code": "INVALID_ATTESTATION", "error": "invalid verifier output"}


def _is_agent_source(raw):
    v = str(raw or "").strip().lower()
    return bool(v and (v in _AGENT_SOURCES or v.startswith("agent:")))


def _is_agent(headers, body):
    h = headers or {}
    if any(_is_agent_source(v) for v in ([h.get(k) for k in ("X-Gild-Source", "X-Canvas-Source", "X-Agent-Source")] + [body.get("source")])): return True
    return any(str(h.get(k) or "").strip().lower() not in ("", "0", "false") for k in ("X-Gild-Agent", "X-Mcp-Client"))


def _run_touchid(args, stdin_text=None, timeout=60):
    if not (bp := find_touchid_bin()): return None, _err("TOUCHID_UNAVAILABLE", "GildTouchIdSign not found")
    try: proc = subprocess.run([bp, *args], input=stdin_text, capture_output=True, text=True, timeout=timeout); data = json.loads((proc.stdout or "").strip())
    except subprocess.TimeoutExpired: return None, _err("BIOMETRY_FAILED", "Touch ID prompt timed out", 504)
    except OSError as exc: return None, _err("TOUCHID_UNAVAILABLE", exc)
    except ValueError: return None, _err("BIOMETRY_FAILED", "invalid Touch ID output", 500)
    return (data, None) if proc.returncode == 0 and isinstance(data, dict) and data.get("ok") is True else (None, _err(str((data or {}).get("code") or "BIOMETRY_FAILED"), str((data or {}).get("error") or "Touch ID failed")))


def _find_challenge(rdir, safe_fn, cid, wk=""):
    for fp in _scan_runs(rdir, safe_fn, wk):
        try: doc = json.loads(pathlib.Path(fp).read_text(encoding="utf-8"))
        except (OSError, ValueError): continue
        if isinstance(pa := doc.get("pending_approvals"), dict) and isinstance(pa.get(cid), dict): return fp, doc, pa[cid]
    return None, None, None


def _handle_resolve(ctx, studio_dir, ca, dag_store, cid, body, headers, touchid, run_cli, sse):
    if _is_agent(headers, body): return _err("SELF_REVIEW_FORBIDDEN", "Automated source cannot resolve approval")
    if (dec := str(body.get("decision") or "").strip().lower()) not in ("approve", "deny"): return _err("INVALID_DECISION", f"Invalid decision: {dec}")
    cwd, rdir = ctx["cwd"], _runs_dir(ctx["cwd"])
    fp, doc, ch = _find_challenge(rdir, dag_store._safe_name, cid, str(body.get("workflowKey") or "").strip())
    if not fp: return _err("CHALLENGE_NOT_FOUND", f"Challenge not found: {cid}")
    pa = doc.get("pending_approvals") if isinstance(doc.get("pending_approvals"), dict) else {}
    if doc.get("status") == "failed" or any(isinstance(v, dict) and v.get("status") in ("denied", "expired") for v in pa.values()): return _err("APPROVAL_DENIED", "Workflow run already failed due to denied or expired approval")
    if ch.get("status") != "pending" or ch.get("nonceConsumed") is True: return _err("ALREADY_RESOLVED", f"Challenge already resolved: {cid}")
    wf_key, (rp_id, origins) = str(ch.get("workflowKey") or doc.get("key") or ""), _rp_ctx(headers)
    if (exp := ca._parse_iso(ch.get("expiresAt"))) is None or exp <= _now_ts():
        ca.expire_stale_challenges(dag_store.DagCache(wf_key, cwd=cwd))
        return _err("CHALLENGE_EXPIRED", "Approval challenge expired")
    if touchid:
        se_list = [a for a in ca.list_approvers(cwd) if a.get("status") == "active" and a.get("platform") == "apple_secure_enclave" and a.get("principalId") == LOCAL_PRINCIPAL]
        cred_id = str(body.get("credentialId") or "").strip() or (se_list[0]["credentialId"] if se_list else "")
        cred = ca.get_approver(cwd, cred_id) if cred_id else None
        if not cred: return _err("CREDENTIAL_NOT_FOUND", f"No active Touch ID key: {cred_id}")
        if cred.get("status") != "active": return _err("CREDENTIAL_REVOKED", f"Credential revoked: {cred_id}")
        if cred.get("platform") != "apple_secure_enclave" or cred.get("principalId") != LOCAL_PRINCIPAL: return _err("CREDENTIAL_OWNER_MISMATCH", "Touch ID credential mismatch")
        canon, _ = _canonical(_fields(ch, cid, wf_key), dec); signed, err = _run_touchid(["sign", "--tag", cred_id, "--reason", str(body.get("reason") or f"{dec}: {ch.get('nodeId') or cid}")[:120]], stdin_text=canon)
        if err: return err
        sig, wm = str(signed.get("signatureB64") or ""), None
    else:
        cred_id, sig = str(body.get("credentialId") or "").strip(), str(body.get("signature") or "")
        rwm = body.get("webauthnMaterial") if isinstance(body.get("webauthnMaterial"), dict) else {}
        wm = {"authenticatorDataB64": str(body.get("authenticatorData") or rwm.get("authenticatorDataB64") or ""), "clientDataJSONB64": str(body.get("clientDataJSON") or rwm.get("clientDataJSONB64") or "")} if (body.get("authenticatorData") or body.get("clientDataJSON") or rwm) else None
        if (orig := _norm(headers.get("Origin") if headers else "")) and orig not in origins: return _err("INVALID_ORIGIN", "Untrusted Origin header")
    h = headers or {}
    src = str(body.get("source") or h.get("X-Gild-Source") or h.get("X-Canvas-Source") or h.get("X-Agent-Source") or "human").strip().lower() or "human"
    res = ca.resolve_challenge(dag_store.DagCache(wf_key, cwd=cwd), cwd, cid, decision=dec, credential_id=cred_id, signature_b64=sig, principal_id=LOCAL_PRINCIPAL, source=src, webauthn_material=wm, expected_rp_id=rp_id, expected_origins=origins, reason=str(body.get("reason") or ""))
    rcpt, rem = res["receipt"], res["remainingPending"]
    sse(ctx, "canvas.approval_resolved", {"canvasId": wf_key, "workflowKey": wf_key, "challengeId": cid, "nodeId": rcpt["nodeId"], "decision": dec, "receiptId": rcpt["receiptId"], "principalId": rcpt["principalId"], "assuranceLevel": rcpt["assuranceLevel"], "remainingPending": rem})
    resumed = dec == "approve" and not rem and os.path.isfile(ca.continuation_path(rdir, wf_key))
    if resumed:
        def _bg():
            try:
                c, d = run_cli(ctx, studio_dir, ["resume", wf_key], timeout=315)
                if c == 200: sse(ctx, "canvas.run_update", {"canvasId": wf_key, "resumed": True, "run": d, "overlay": d.get("overlay") or {}})
            except Exception: pass
        threading.Thread(target=_bg, daemon=True).start()
    return 200, {"ok": True, "receipt": rcpt, "resumed": resumed, "remainingPending": rem}


def _handle_enroll_verify(ctx, ca, body, headers):
    cwd, plat, cid = ctx["cwd"], str(body.get("platform") or "").strip(), _valid_id(body.get("credentialId"))
    pem = str(body.get("publicKeySpkiPem") or "").strip()
    if plat not in ca.VALID_PLATFORMS: return _err("INVALID_PLATFORM", f"Unsupported platform: {plat}")
    if not cid: return _err("INVALID_ID", "Invalid credentialId")
    if "BEGIN PUBLIC KEY" not in pem: return _err("INVALID_KEY", "publicKeySpkiPem must be SPKI PEM")
    rp_id, origins = _rp_ctx(headers); cd = None
    if body.get("clientDataJSON") is not None:
        raw_cd = str(body["clientDataJSON"])
        if raw_cd.strip() != raw_cd or not raw_cd: return _err("INVALID_CLIENT_DATA", "Invalid base64 clientDataJSON")
        try:
            padded = raw_cd.replace("-", "+").replace("_", "/"); padded += "=" * ((4 - len(padded) % 4) % 4)
            cd = json.loads(base64.b64decode(padded, validate=True).decode("utf-8"))
        except (ValueError, UnicodeDecodeError) as exc: return _err("INVALID_CLIENT_DATA", exc)
    raw_ch = str(body.get("challenge") or (cd.get("challenge") if isinstance(cd, dict) else "") or "").strip()
    if not (rec_ch := ctx.setdefault("enroll_challenges", {}).pop(raw_ch, None) if raw_ch else None): return _err("INVALID_CHALLENGE", "Missing or unknown enrollment challenge")
    if rec_ch["exp"] <= _now_ts(): return _err("CHALLENGE_EXPIRED", "Enrollment challenge expired")
    if rec_ch["rpId"] != rp_id: return _err("INVALID_RP_ID", "Enrollment rpId mismatch")
    if plat == "webauthn":
        if body.get("rpId") is not None and str(body["rpId"]).strip() != rp_id: return _err("INVALID_RP_ID", "WebAuthn rpId mismatch")
        if not isinstance(cd, dict) or cd.get("type") != "webauthn.create": return _err("INVALID_CLIENT_DATA", "WebAuthn clientData.type must be webauthn.create")
        if cd.get("challenge") != raw_ch: return _err("INVALID_CHALLENGE", "WebAuthn enrollment challenge mismatch")
        orig = _norm(cd.get("origin"))
        if not orig or orig not in origins or (headers and headers.get("Origin") and _norm(headers.get("Origin")) not in origins): return _err("INVALID_ORIGIN", "Untrusted WebAuthn origin")
        if not str(body.get("authenticatorData") or "").strip(): return _err("INVALID_ATTESTATION", "Missing WebAuthn authenticatorData")
        chk = _node_enroll_check(ca, {"op": "webauthn", "authData": str(body["authenticatorData"]), "rpId": rp_id, "pem": pem})
        if chk.get("ok") is not True: return _err(str(chk.get("code") or "INVALID_ATTESTATION"), chk.get("error") or "WebAuthn attestation failed")
    else:
        if not isinstance(body.get("enrollmentSignature"), str) or not body["enrollmentSignature"].strip(): return _err("INVALID_SIGNATURE", "enrollmentSignature is required")
        chk = _node_enroll_check(ca, {"op": "pop", "sig": body["enrollmentSignature"], "pem": pem, "challenge": raw_ch, "credentialId": cid, "platform": plat, "principalId": LOCAL_PRINCIPAL})
        if chk.get("ok") is not True: return _err(str(chk.get("code") or "INVALID_SIGNATURE"), chk.get("error") or "Enrollment PoP failed")
    return 201, {"ok": True, "approver": ca.enroll_approver(cwd, credential_id=cid, principal_id=LOCAL_PRINCIPAL, public_key_spki_pem=pem, platform=plat, label=str(body.get("label") or "")[:80], rp_id=rp_id, biometry_only=False)}


def _list_approvals(cwd, safe_fn, wk):
    out = []
    for fp in _scan_runs(_runs_dir(cwd), safe_fn, wk):
        try: doc = json.loads(pathlib.Path(fp).read_text(encoding="utf-8"))
        except (OSError, ValueError): continue
        for cid in sorted(pa) if isinstance(pa := doc.get("pending_approvals"), dict) else ():
            ch = pa[cid]
            if not isinstance(ch, dict) or ch.get("status") != "pending": continue
            f = _fields(ch, cid, doc.get("key") or ""); c_ok, b_ok = _canonical(f, "approve"); c_no, b_no = _canonical(f, "deny")
            out.append({**f, "preview": str(ch.get("preview") or ""), "requireBiometricOnly": ch.get("requireBiometricOnly") is True, "preventSelfReview": ch.get("preventSelfReview") is not False, "status": "pending", "createdAt": str(ch.get("createdAt") or ""), "canonicalPayload": c_ok, "challengeB64u": b_ok, "denyCanonicalPayload": c_no, "denyChallengeB64u": b_no})
    return 200, {"ok": True, "approvals": out}


def _enroll_options(ctx, headers):
    rp_id, _ = _rp_ctx(headers); now = _now_ts(); store = ctx.setdefault("enroll_challenges", {})
    for k in [k for k, v in store.items() if v["exp"] <= now]: store.pop(k, None)
    while len(store) >= 256: store.pop(next(iter(store)))
    ch = _b64u(secrets.token_bytes(32)); store[ch] = {"rpId": rp_id, "exp": now + 300}
    return 200, {"ok": True, "challenge": ch, "rp": {"id": rp_id, "name": "Gild Canvas"}, "user": {"id": _b64u(LOCAL_PRINCIPAL.encode()), "name": LOCAL_PRINCIPAL}, "pubKeyCredParams": [{"type": "public-key", "alg": -7}, {"type": "public-key", "alg": -8}], "authenticatorSelection": {"userVerification": "required"}, "expiresAt": datetime.datetime.fromtimestamp(now + 300, datetime.timezone.utc).isoformat()}


def dispatch_approval(method, ap, qs, body, headers, ctx, studio_dir, run_cli, sse):
    if method == "GET" and ap == "/api/canvas/approvers/touchid/status": return 200, touchid_status()
    if not (ap in ("/api/canvas/approvals", "/api/canvas/approvers", "/api/canvas/approvers/touchid/enroll", "/api/canvas/approvers/enroll/options", "/api/canvas/approvers/enroll/verify") or ap.startswith(("/api/canvas/approvals/", "/api/canvas/approvers/")) or (method == "POST" and ap.startswith("/api/canvas/") and ap.endswith("/resume"))): return None
    ca, dag_store = _load_mods(studio_dir)
    if not ca: return _err("CLI_MISSING", "canvas_approval.py not found", 500)
    cwd = ctx["cwd"]
    try:
        if method == "GET" and ap == "/api/canvas/approvers": return 200, {"ok": True, "approvers": ca.list_approvers(cwd)}
        if method == "GET" and ap == "/api/canvas/approvals": return _list_approvals(cwd, dag_store._safe_name, str((qs.get("workflowKey") or qs.get("id") or [""])[0]).strip())
        if method == "POST" and ap == "/api/canvas/approvers/touchid/enroll":
            if not (cid := _valid_id(body["credentialId"]) if str(body.get("credentialId") or "").strip() else f"touchid-{secrets.token_hex(8)}"): return _err("INVALID_ID", "Invalid credentialId")
            data, err = _run_touchid(["enroll", "--tag", cid]); err_ret = err
            if err_ret: return err_ret
            if data.get("biometryAttested") is not True or "BEGIN PUBLIC KEY" not in str(data.get("publicKeySpkiPem") or ""): _run_touchid(["revoke", "--tag", cid], timeout=10); return _err("BIOMETRIC_HARDWARE_REQUIRED", "Touch ID enrollment did not attest biometry")
            try: return 201, {"ok": True, "approver": ca.enroll_approver(cwd, credential_id=cid, principal_id=LOCAL_PRINCIPAL, public_key_spki_pem=str(data["publicKeySpkiPem"]), platform="apple_secure_enclave", label=str(body.get("label") or "Mac Touch ID")[:80], biometry_only=True)}
            except Exception: _run_touchid(["revoke", "--tag", cid], timeout=10); raise
        if method == "POST" and ap == "/api/canvas/approvers/enroll/options": return _enroll_options(ctx, headers)
        if method == "POST" and ap == "/api/canvas/approvers/enroll/verify": return _handle_enroll_verify(ctx, ca, body, headers)
        parts = ap[12:].split("/")
        if method == "DELETE" and len(parts) == 2 and parts[0] == "approvers":
            if not (cid := _valid_id(parts[1])): return _err("INVALID_ID", "Invalid credentialId")
            if not (cur := ca.get_approver(cwd, cid)): return _err("CREDENTIAL_NOT_FOUND", f"Credential not found: {cid}", 404)
            if cur.get("principalId") != LOCAL_PRINCIPAL: return _err("CREDENTIAL_OWNER_MISMATCH", "Credential owner mismatch")
            rec = ca.revoke_approver(cwd, cid); (cur.get("platform") == "apple_secure_enclave") and _run_touchid(["revoke", "--tag", cid], timeout=10)
            return 200, {"ok": True, "approver": rec}
        if method == "POST" and len(parts) == 3 and parts[0] == "approvals" and parts[2] in ("resolve", "touchid-resolve"):
            return _handle_resolve(ctx, studio_dir, ca, dag_store, cid, body, headers, parts[2] == "touchid-resolve", run_cli, sse) if (cid := _valid_id(parts[1])) else _err("INVALID_ID", "Invalid challengeId")
        if method == "POST" and len(parts) == 2 and parts[1] == "resume":
            if not (cid := _valid_id(parts[0])): return _err("INVALID_ID", "Invalid canvasId")
            if (raw_to := body.get("timeout")) is not None and (isinstance(raw_to, bool) or not isinstance(raw_to, (int, float))): return _err("INVALID_SCHEMA", "timeout must be integer")
            to_i = int(raw_to) if raw_to is not None else 300; code, data = run_cli(ctx, studio_dir, ["resume", cid] + (["--timeout", str(to_i)] if raw_to is not None else []), timeout=to_i + 15)
            if code == 200: sse(ctx, "canvas.run_update", {"canvasId": cid, "resumed": True, "run": data, "overlay": data.get("overlay") or {}})
            return code, data
    except ca.ApprovalError as exc: return _err(str(exc.code), exc)
    except ValueError as exc: return _err("FORBIDDEN", exc)
    return None
