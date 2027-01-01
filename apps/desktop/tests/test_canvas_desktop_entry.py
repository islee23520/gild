"""Tests for Gild Canvas Studio desktop entry, HTTP handler, and LOC budgets."""
import http.client
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import threading
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[3]
CHAT_LAYOUT = ROOT / "apps" / "desktop" / "mods" / "chat-layout"
STUDIO_DIR = CHAT_LAYOUT / "studio"
sys.path.insert(0, str(STUDIO_DIR))

from studio_assets import detect_mode  # noqa: E402


def _count_pure_loc(path: pathlib.Path) -> int:
    lines = [ln.strip() for ln in path.read_text(encoding="utf-8").splitlines()]
    return len([ln for ln in lines if ln and not ln.startswith(("//", "#", "/*", "*"))])


def _req(port: int, method: str, path: str, body=None, headers=None):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=15)
    hdrs = dict(headers or {})
    raw = None
    if body is not None:
        raw = json.dumps(body).encode("utf-8")
        hdrs["Content-Type"] = "application/json"
        hdrs["Content-Length"] = str(len(raw))
    conn.request(method, path, body=raw, headers=hdrs)
    resp = conn.getresponse()
    data = resp.read()
    ctype = resp.getheader("Content-Type", "")
    conn.close()
    return resp.status, ctype, data


class CanvasDesktopEntryTest(unittest.TestCase):
    def test_detect_mode_canvas(self):
        self.assertEqual(detect_mode("", "canvas"), "canvas")
        self.assertEqual(detect_mode("ignored.png", "canvas"), "canvas")

    def test_pure_loc_budgets(self):
        budgets = {
            STUDIO_DIR / "studio_assets.py": 250,
            STUDIO_DIR / "canvas_approval_handler.py": 240,
            STUDIO_DIR / "canvas_server_handler.py": 220,
            STUDIO_DIR / "canvas-state.js": 250,
            STUDIO_DIR / "canvas-approval.js": 220,
            STUDIO_DIR / "server.py": 220,
            CHAT_LAYOUT / "lib" / "canvas-studio.js": 160,
            CHAT_LAYOUT / "ui" / "dag-panel.js": 242,
        }
        for path, cap in budgets.items():
            loc = _count_pure_loc(path)
            self.assertLessEqual(loc, cap, f"{path} pure LOC {loc} exceeds {cap}")

    def test_canvas_server_end_to_end(self):
        with tempfile.TemporaryDirectory() as tmp_ws, tempfile.TemporaryDirectory() as tmp_home:
            env = {**os.environ, "PYTHONDONTWRITEBYTECODE": "1"}
            proc = subprocess.Popen(
                [
                    sys.executable, "-B", str(STUDIO_DIR / "server.py"),
                    "--mode", "canvas", "--cwd", tmp_ws, "--canvas-id", "demo",
                    "--app-home", tmp_home, "--no-browser",
                ],
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env,
            )
            try:
                boot_line = proc.stdout.readline().strip()
                boot = json.loads(boot_line)
                port, token = int(boot["port"]), boot["token"]
                self.assertEqual(boot["mode"], "canvas")
                auth_hdr = {"Authorization": f"Bearer {token}"}

                # Auth checks on / and /api/
                st, _, _ = _req(port, "GET", "/")
                self.assertEqual(st, 403)
                st, _, _ = _req(port, "GET", "/api/canvas/list")
                self.assertEqual(st, 403)

                # Authenticated HTML + config injection
                st, ct, body = _req(port, "GET", f"/?token={token}")
                self.assertEqual(st, 200)
                self.assertIn("text/html", ct)
                html = body.decode("utf-8")
                self.assertNotIn("__STUDIO_CONFIG__", html)
                self.assertIn('"apiBase": "/api"', html)
                self.assertIn('"eventsUrl": "/api/canvas/events?token=', html)
                self.assertIn('"avatarBaseUrl": "/static/avatars"', html)
                self.assertIn('"canvasId": "demo"', html)

                # Static assets & traversal guard
                st, _, js_body = _req(port, "GET", "/canvas-interact.js")
                self.assertEqual(st, 200)
                self.assertIn(b"bootCanvasStudio", js_body)

                st, ct, png_body = _req(port, "GET", "/static/avatars/teammate-sora.png")
                self.assertEqual(st, 200)
                self.assertEqual(ct, "image/png")
                self.assertTrue(png_body.startswith(b"\x89PNG"))

                st, _, _ = _req(port, "GET", "/static/avatars/../server.py")
                self.assertEqual(st, 403)

                # SSE stream receives live canvas.delta
                sse_events = []
                sse_ready = threading.Event()

                def _read_sse():
                    c = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
                    c.request("GET", f"/api/canvas/events?token={token}")
                    r = c.getresponse()
                    while True:
                        ln = r.readline()
                        if not ln:
                            break
                        s = ln.decode("utf-8", "replace").strip()
                        if s == ": connected":
                            sse_ready.set()
                        elif s.startswith("event:"):
                            sse_events.append(s)
                            break
                    c.close()

                t_sse = threading.Thread(target=_read_sse, daemon=True)
                t_sse.start()
                self.assertTrue(sse_ready.wait(timeout=5))

                # CRUD + patch + conflict + failed test + staged + undo/redo + compile + dry-run
                st, _, raw = _req(port, "GET", "/api/canvas/list", headers=auth_hdr)
                self.assertEqual(st, 200)
                self.assertEqual(json.loads(raw)["items"], [])

                st, _, raw = _req(port, "POST", "/api/canvas", {"id": "demo", "title": "Demo", "template": "default"}, headers=auth_hdr)
                self.assertEqual(st, 201)
                self.assertEqual(json.loads(raw)["canvas"]["rev"], 0)

                st, _, raw = _req(port, "GET", "/api/canvas/list", headers=auth_hdr)
                self.assertEqual(st, 200)
                self.assertEqual([i["id"] for i in json.loads(raw)["items"]], ["demo"])

                st, _, raw = _req(port, "GET", "/api/canvas/demo", headers=auth_hdr)
                self.assertEqual(st, 200)
                self.assertEqual(json.loads(raw)["canvas"]["id"], "demo")

                # Patch success
                st, _, raw = _req(port, "POST", "/api/canvas/demo/patch", {
                    "baseRev": 0,
                    "patch": [{"op": "replace", "path": "/nodes/agent_main/label", "value": "Updated Agent"}],
                }, headers=auth_hdr)
                self.assertEqual(st, 200)
                self.assertEqual(json.loads(raw)["canvas"]["rev"], 1)
                t_sse.join(timeout=3)
                self.assertIn("event: canvas.delta", sse_events)

                # 409 REV_CONFLICT
                st, _, raw = _req(port, "POST", "/api/canvas/demo/patch", {
                    "baseRev": 0,
                    "patch": [{"op": "replace", "path": "/nodes/agent_main/label", "value": "Stale"}],
                }, headers=auth_hdr)
                self.assertEqual(st, 409)
                self.assertEqual(json.loads(raw)["code"], "REV_CONFLICT")

                # 422 PATCH_TEST_FAILED
                st, _, raw = _req(port, "POST", "/api/canvas/demo/patch", {
                    "baseRev": 1,
                    "patch": [{"op": "test", "path": "/nodes/agent_main/label", "value": "Wrong"}],
                }, headers=auth_hdr)
                self.assertEqual(st, 422)
                self.assertEqual(json.loads(raw)["code"], "PATCH_TEST_FAILED")

                # Staged + confirm + undo/redo + compile + dry-run
                st, _, raw = _req(port, "POST", "/api/canvas/demo/patch", {
                    "baseRev": 1, "stageOnly": True, "session": "s1",
                    "patch": [{"op": "replace", "path": "/nodes/agent_main/label", "value": "Staged"}],
                }, headers=auth_hdr)
                self.assertEqual(st, 200)
                stg_id = json.loads(raw)["staged"]["stagedId"]

                st, _, raw = _req(port, "POST", "/api/canvas/demo/staged/resolve", {
                    "stagedId": stg_id, "action": "confirm", "session": "s1",
                }, headers=auth_hdr)
                self.assertEqual(st, 200)
                self.assertEqual(json.loads(raw)["canvas"]["rev"], 2)

                st, _, raw = _req(port, "POST", "/api/canvas/demo/undo", {}, headers=auth_hdr)
                self.assertEqual(st, 200)
                self.assertEqual(json.loads(raw)["canvas"]["rev"], 3)

                st, _, raw = _req(port, "POST", "/api/canvas/demo/redo", {}, headers=auth_hdr)
                self.assertEqual(st, 200)
                self.assertEqual(json.loads(raw)["canvas"]["rev"], 4)

                st, _, raw = _req(port, "POST", "/api/canvas/demo/compile", {}, headers=auth_hdr)
                self.assertEqual(st, 200)
                self.assertTrue(json.loads(raw)["ok"])

                st, _, raw = _req(port, "POST", "/api/canvas/demo/run", {"dryRun": True}, headers=auth_hdr)
                self.assertEqual(st, 200)
                self.assertTrue(json.loads(raw)["ok"])

                # Send to chat + clean close
                st, _, raw = _req(port, "POST", "/api/canvas/send-to-chat", {
                    "canvasId": "demo", "summary": "updated agent_main", "delta": {"modifiedNodes": ["agent_main"]},
                }, headers=auth_hdr)
                self.assertEqual(st, 200)

                st, _, raw = _req(port, "POST", "/api/close", {}, headers=auth_hdr)
                self.assertEqual(st, 200)
                self.assertTrue(json.loads(raw)["ok"])

                out_rest, err = proc.communicate(timeout=10)
                self.assertEqual(proc.returncode, 0, f"stderr: {err}")
                res_obj = json.loads(out_rest.strip().splitlines()[-1])
                self.assertEqual(res_obj["canvasId"], "demo")
                self.assertEqual(res_obj["summary"], "updated agent_main")
            finally:
                if proc.poll() is None:
                    proc.terminate()
                    proc.wait(timeout=5)

    def test_canvas_approval_routes_and_touchid(self):
        import base64, hashlib, stat
        with tempfile.TemporaryDirectory() as tmp_ws, tempfile.TemporaryDirectory() as tmp_home, tempfile.TemporaryDirectory() as tmp_bin:
            kp_raw = subprocess.check_output(["node", "-e", "const c=require('crypto');const{publicKey,privateKey}=c.generateKeyPairSync('ec',{namedCurve:'prime256v1'});console.log(JSON.stringify({pub:publicKey.export({type:'spki',format:'pem'}),priv:privateKey.export({type:'pkcs8',format:'pem'})}));"], text=True)
            kp = json.loads(kp_raw)
            key_file = pathlib.Path(tmp_bin) / "key.json"
            key_file.write_text(json.dumps(kp), encoding="utf-8")
            stub_path = pathlib.Path(tmp_bin) / "GildTouchIdSign"
            stub_path.write_text(
                "#!/usr/bin/env python3\n"
                "import json, pathlib, subprocess, sys\n"
                f"KP = json.loads(pathlib.Path({str(key_file)!r}).read_text())\n"
                "cmd = sys.argv[1] if len(sys.argv) > 1 else ''\n"
                "if cmd == 'status': print(json.dumps({'ok': True, 'biometryAvailable': True, 'biometryType': 'touchID', 'secureEnclaveAvailable': True}))\n"
                "elif cmd == 'enroll':\n"
                "    tag = sys.argv[sys.argv.index('--tag') + 1]\n"
                "    att = pathlib.Path(sys.argv[0]).with_name('no_att').exists() is False\n"
                "    print(json.dumps({'ok': True, 'credentialId': tag, 'platform': 'apple_secure_enclave', 'biometryAttested': att, 'publicKeySpkiPem': KP['pub']}))\n"
                "elif cmd == 'sign':\n"
                "    payload = sys.stdin.read()\n"
                "    sig = subprocess.check_output(['node', '-e', \"const c=require('crypto');let d='';process.stdin.on('data',x=>d+=x).on('end',()=>{const i=JSON.parse(d);process.stdout.write(c.sign('sha256',Buffer.from(i.p),i.k).toString('base64'));});\"], input=json.dumps({'p': payload, 'k': KP['priv']}), text=True)\n"
                "    print(json.dumps({'ok': True, 'platform': 'apple_secure_enclave', 'signatureB64': sig}))\n"
                "elif cmd == 'revoke': print(json.dumps({'ok': True, 'revoked': True}))\n",
                encoding="utf-8",
            )
            stub_path.chmod(stub_path.stat().st_mode | stat.S_IXUSR)
            runs_dir = pathlib.Path(tmp_ws) / ".omo" / "dags" / "runs"
            runs_dir.mkdir(parents=True)
            preview = "deploy prod"
            run_doc = {
                "key": "wf-tid", "status": "paused", "pauseReason": "awaiting_approval", "pendingApprovalId": "ap-tid-1",
                "nodes": {"gate": {"status": "paused", "mode": "approval_gate", "pauseReason": "awaiting_approval", "pendingApprovalId": "ap-tid-1"}},
                "pending_approvals": {"ap-tid-1": {
                    "challengeId": "ap-tid-1", "schema": "gild-approval-v1", "workflowKey": "wf-tid", "nodeId": "gate",
                    "nodeMode": "approval_gate", "checkpointSeq": 0, "actionDigestSha256": hashlib.sha256(b"act").hexdigest(),
                    "previewSha256": hashlib.sha256(preview.encode()).hexdigest(), "preview": preview, "targetHost": "local",
                    "nonce": "00112233445566778899aabbccddeeff", "nonceConsumed": False, "initiatorPrincipalId": "",
                    "requireBiometricOnly": True, "preventSelfReview": True, "status": "pending",
                    "createdAt": "2027-01-01T00:00:00+00:00", "expiresAt": "2099-01-01T00:00:00+00:00",
                }},
                "approvals": [],
            }
            (runs_dir / "wf-tid.json").write_text(json.dumps(run_doc), encoding="utf-8")
            (runs_dir / "wf-tid.continuation.json").write_text(json.dumps({"pending_approvals": {"bad": {"status": "pending"}}}), encoding="utf-8")

            env = {**os.environ, "PYTHONDONTWRITEBYTECODE": "1", "GILD_TOUCHID_SIGN_BIN": str(stub_path)}
            proc = subprocess.Popen(
                [sys.executable, "-B", str(STUDIO_DIR / "server.py"), "--mode", "canvas", "--cwd", tmp_ws, "--canvas-id", "wf-tid", "--app-home", tmp_home, "--no-browser"],
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env,
            )
            try:
                boot = json.loads(proc.stdout.readline().strip())
                port, token = int(boot["port"]), boot["token"]
                hdr = {"Authorization": f"Bearer {token}"}

                self.assertEqual(_req(port, "GET", "/api/canvas/approvals")[0], 403)
                self.assertEqual(_req(port, "GET", "/api/canvas/approvers")[0], 403)
                self.assertEqual(_req(port, "DELETE", "/api/canvas/approvers/k1")[0], 403)

                st, _, html_raw = _req(port, "GET", f"/?token={token}")
                self.assertEqual(st, 200)
                self.assertIn('"touchIdAvailable": true', html_raw.decode("utf-8"))

                st, _, raw = _req(port, "GET", "/api/canvas/approvers/touchid/status", headers=hdr)
                self.assertEqual(st, 200)
                self.assertTrue(json.loads(raw)["available"])

                st, _, raw = _req(port, "GET", "/api/canvas/approvals", headers=hdr)
                self.assertEqual(st, 200)
                aps = json.loads(raw)["approvals"]
                self.assertEqual([a["challengeId"] for a in aps], ["ap-tid-1"])
                self.assertIn('"decision":"approve"', aps[0]["canonicalPayload"])
                self.assertIn('"decision":"deny"', aps[0]["denyCanonicalPayload"])
                want_ch = base64.urlsafe_b64encode(hashlib.sha256(aps[0]["canonicalPayload"].encode()).digest()).rstrip(b"=").decode()
                self.assertEqual(aps[0]["challengeB64u"], want_ch)

                # Reject unattested Touch ID enrollment
                no_att = pathlib.Path(tmp_bin) / "no_att"
                no_att.write_text("1", encoding="utf-8")
                st, _, raw = _req(port, "POST", "/api/canvas/approvers/touchid/enroll", {"credentialId": "tid-bad"}, headers=hdr)
                self.assertEqual(st, 403)
                no_att.unlink()

                # Server-invoked Touch ID enroll ignores spoofed principalId and biometryAttested
                st, _, raw = _req(port, "POST", "/api/canvas/approvers/touchid/enroll", {"credentialId": "tid-1", "principalId": "attacker", "biometryAttested": False}, headers=hdr)
                self.assertEqual(st, 201)
                ap1 = json.loads(raw)["approver"]
                self.assertEqual(ap1["principalId"], "local-studio-owner")
                self.assertTrue(ap1["biometryOnly"])

                # WebAuthn HTTP enroll/verify: -7/-8 only, requires COSE authenticatorData, ignores spoofed biometryAttested, consumes challenge once
                st, _, raw = _req(port, "POST", "/api/canvas/approvers/enroll/options", {}, headers=hdr)
                self.assertEqual(st, 200)
                opt = json.loads(raw)
                self.assertEqual(opt["pubKeyCredParams"], [{"type": "public-key", "alg": -7}, {"type": "public-key", "alg": -8}])
                cd_b64 = base64.b64encode(json.dumps({"type": "webauthn.create", "challenge": opt["challenge"], "origin": "http://localhost"}).encode()).decode()
                # Missing authenticatorData rejected with 401 INVALID_ATTESTATION (do not consume? consumes challenge)
                st, _, raw = _req(port, "POST", "/api/canvas/approvers/enroll/verify", {"platform": "webauthn", "credentialId": "web-no-ad", "challenge": opt["challenge"], "rpId": "localhost", "publicKeySpkiPem": kp["pub"], "clientDataJSON": cd_b64}, headers=hdr)
                self.assertEqual(st, 401)
                self.assertEqual(json.loads(raw)["code"], "INVALID_ATTESTATION")

                # Build real COSE EC2 P-256 authenticatorData matching kp["pub"]
                spki_der_hex = subprocess.check_output(["node", "-e", "const c=require('crypto');let d='';process.stdin.on('data',x=>d+=x).on('end',()=>process.stdout.write(c.createPublicKey({key:d,format:'pem',type:'spki'}).export({type:'spki',format:'der'}).toString('hex')));"], input=kp["pub"], text=True).strip()
                spki_der = bytes.fromhex(spki_der_hex)
                x_bytes, y_bytes = spki_der[-64:-32], spki_der[-32:]
                cose = b"\xa5\x01\x02\x03\x26\x20\x01\x21\x58\x20" + x_bytes + b"\x22\x58\x20" + y_bytes
                cred_raw = b"web-1-id"
                auth_data = hashlib.sha256(b"localhost").digest() + bytes([0x45]) + (1).to_bytes(4, "big") + bytes(16) + len(cred_raw).to_bytes(2, "big") + cred_raw + cose
                ad_b64 = base64.b64encode(auth_data).decode()

                # SPKI mismatch rejected with 401 INVALID_ATTESTATION
                other_pub = subprocess.check_output(["node", "-e", "const c=require('crypto');process.stdout.write(c.generateKeyPairSync('ec',{namedCurve:'prime256v1'}).publicKey.export({type:'spki',format:'pem'}));"], text=True)
                opt_m = json.loads(_req(port, "POST", "/api/canvas/approvers/enroll/options", {}, headers=hdr)[2])
                cd_m = base64.b64encode(json.dumps({"type": "webauthn.create", "challenge": opt_m["challenge"], "origin": "http://localhost"}).encode()).decode()
                st, _, raw = _req(port, "POST", "/api/canvas/approvers/enroll/verify", {"platform": "webauthn", "credentialId": "web-mis", "challenge": opt_m["challenge"], "rpId": "localhost", "publicKeySpkiPem": other_pub, "clientDataJSON": cd_m, "authenticatorData": ad_b64}, headers=hdr)
                self.assertEqual(st, 401)
                self.assertEqual(json.loads(raw)["code"], "INVALID_ATTESTATION")

                # Valid COSE authenticatorData enrolls with biometryOnly=False and consumes challenge once
                opt2 = json.loads(_req(port, "POST", "/api/canvas/approvers/enroll/options", {}, headers=hdr)[2])
                cd_b64_2 = base64.b64encode(json.dumps({"type": "webauthn.create", "challenge": opt2["challenge"], "origin": "http://localhost"}).encode()).decode()
                st, _, raw = _req(port, "POST", "/api/canvas/approvers/enroll/verify", {"platform": "webauthn", "credentialId": "web-1", "challenge": opt2["challenge"], "rpId": "localhost", "publicKeySpkiPem": kp["pub"], "clientDataJSON": cd_b64_2, "authenticatorData": ad_b64, "biometryAttested": True}, headers=hdr)
                self.assertEqual(st, 201, raw.decode())
                self.assertFalse(json.loads(raw)["approver"]["biometryOnly"])
                st, _, raw = _req(port, "POST", "/api/canvas/approvers/enroll/verify", {"platform": "webauthn", "credentialId": "web-2", "challenge": opt2["challenge"], "rpId": "localhost", "publicKeySpkiPem": kp["pub"], "clientDataJSON": cd_b64_2, "authenticatorData": ad_b64}, headers=hdr)
                self.assertEqual(st, 401)
                self.assertEqual(json.loads(raw)["code"], "INVALID_CHALLENGE")

                # Native HTTP enroll/verify requires server challenge + gild-enroll-v1 PoP and sets biometryOnly=False
                st, _, raw = _req(port, "POST", "/api/canvas/approvers/enroll/verify", {"platform": "apple_secure_enclave", "credentialId": "nat-no-ch", "publicKeySpkiPem": kp["pub"]}, headers=hdr)
                self.assertEqual(st, 401)
                self.assertEqual(json.loads(raw)["code"], "INVALID_CHALLENGE")
                opt_n = json.loads(_req(port, "POST", "/api/canvas/approvers/enroll/options", {}, headers=hdr)[2])
                st, _, raw = _req(port, "POST", "/api/canvas/approvers/enroll/verify", {"platform": "apple_secure_enclave", "credentialId": "nat-no-pop", "challenge": opt_n["challenge"], "publicKeySpkiPem": kp["pub"]}, headers=hdr)
                self.assertEqual(st, 401)
                self.assertEqual(json.loads(raw)["code"], "INVALID_SIGNATURE")
                opt_n2 = json.loads(_req(port, "POST", "/api/canvas/approvers/enroll/options", {}, headers=hdr)[2])
                pop_msg = json.dumps({"challenge": opt_n2["challenge"], "credentialId": "nat-1", "platform": "apple_secure_enclave", "principalId": "local-studio-owner", "schema": "gild-enroll-v1"}, sort_keys=True, separators=(",", ":"))
                pop_sig = subprocess.check_output(["node", "-e", "const c=require('crypto');let d='';process.stdin.on('data',x=>d+=x).on('end',()=>{const i=JSON.parse(d);process.stdout.write(c.sign('sha256',Buffer.from(i.p),i.k).toString('base64'));});"], input=json.dumps({"p": pop_msg, "k": kp["priv"]}), text=True)
                st, _, raw = _req(port, "POST", "/api/canvas/approvers/enroll/verify", {"platform": "apple_secure_enclave", "credentialId": "nat-1", "challenge": opt_n2["challenge"], "publicKeySpkiPem": kp["pub"], "enrollmentSignature": pop_sig, "biometryAttested": True}, headers=hdr)
                self.assertEqual(st, 201, raw.decode())
                self.assertFalse(json.loads(raw)["approver"]["biometryOnly"])

                # Agent source header and agent: prefix blocked (both header and body)
                st, _, raw = _req(port, "POST", "/api/canvas/approvals/ap-tid-1/touchid-resolve", {"decision": "approve", "credentialId": "tid-1"}, headers={**hdr, "X-Gild-Source": "agent"})
                self.assertEqual(st, 403)
                self.assertEqual(json.loads(raw)["code"], "SELF_REVIEW_FORBIDDEN")
                st, _, raw = _req(port, "POST", "/api/canvas/approvals/ap-tid-1/resolve", {"decision": "approve", "credentialId": "tid-1", "source": "agent:foo"}, headers=hdr)
                self.assertEqual(st, 403)
                self.assertEqual(json.loads(raw)["code"], "SELF_REVIEW_FORBIDDEN")
                st, _, raw = _req(port, "POST", "/api/canvas/approvals/ap-tid-1/touchid-resolve", {"decision": "approve", "credentialId": "tid-1"}, headers={**hdr, "X-Gild-Source": "agent:planner"})
                self.assertEqual(st, 403)
                self.assertEqual(json.loads(raw)["code"], "SELF_REVIEW_FORBIDDEN")

                # SSE receives canvas.approval_resolved on real cryptographic touchid-resolve
                sse_events, sse_ready = [], threading.Event()
                def _watch():
                    c = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
                    c.request("GET", f"/api/canvas/events?token={token}")
                    r = c.getresponse()
                    while True:
                        ln = r.readline()
                        if not ln: break
                        s = ln.decode("utf-8", "replace").strip()
                        if s == ": connected": sse_ready.set()
                        elif s.startswith("event:"): sse_events.append(s); break
                    c.close()
                t = threading.Thread(target=_watch, daemon=True); t.start()
                self.assertTrue(sse_ready.wait(timeout=5))

                st, _, raw = _req(port, "POST", "/api/canvas/approvals/ap-tid-1/touchid-resolve", {"decision": "approve", "credentialId": "tid-1", "reason": "ok"}, headers=hdr)
                self.assertEqual(st, 200, raw.decode())
                res = json.loads(raw)
                self.assertEqual(res["receipt"]["assuranceLevel"], "biometric_hardware")
                self.assertEqual(res["receipt"]["principalId"], "local-studio-owner")
                t.join(timeout=3)
                self.assertIn("event: canvas.approval_resolved", sse_events)

                # Replay rejected with 409
                st, _, raw = _req(port, "POST", "/api/canvas/approvals/ap-tid-1/touchid-resolve", {"decision": "approve", "credentialId": "tid-1"}, headers=hdr)
                self.assertEqual(st, 409)
                self.assertEqual(json.loads(raw)["code"], "ALREADY_RESOLVED")

                # DELETE revokes key
                st, _, raw = _req(port, "DELETE", "/api/canvas/approvers/tid-1", headers=hdr)
                self.assertEqual(st, 200)
                self.assertEqual(json.loads(raw)["approver"]["status"], "revoked")

                # R2-H07: expired challenge persists terminal failed journal, cancels siblings, skips descendants
                exp_doc = {
                    "key": "wf-exp", "status": "paused", "pauseReason": "awaiting_approval", "pendingApprovalId": "ap-exp-1",
                    "nodes": {
                        "gate_a": {"status": "paused", "mode": "approval_gate", "pauseReason": "awaiting_approval", "pendingApprovalId": "ap-exp-1", "deps": []},
                        "gate_b": {"status": "paused", "mode": "approval_gate", "pauseReason": "awaiting_approval", "pendingApprovalId": "ap-sib-1", "deps": []},
                        "deploy": {"status": "pending", "mode": "agent", "deps": ["gate_a"]},
                    },
                    "pending_approvals": {
                        "ap-exp-1": {"challengeId": "ap-exp-1", "schema": "gild-approval-v1", "workflowKey": "wf-exp", "nodeId": "gate_a", "checkpointSeq": 0, "actionDigestSha256": hashlib.sha256(b"a").hexdigest(), "previewSha256": hashlib.sha256(b"pa").hexdigest(), "preview": "pa", "targetHost": "local", "nonce": "aa" * 16, "nonceConsumed": False, "status": "pending", "createdAt": "2020-01-01T00:00:00+00:00", "expiresAt": "2020-01-01T00:05:00+00:00"},
                        "ap-sib-1": {"challengeId": "ap-sib-1", "schema": "gild-approval-v1", "workflowKey": "wf-exp", "nodeId": "gate_b", "checkpointSeq": 0, "actionDigestSha256": hashlib.sha256(b"b").hexdigest(), "previewSha256": hashlib.sha256(b"pb").hexdigest(), "preview": "pb", "targetHost": "local", "nonce": "bb" * 16, "nonceConsumed": False, "status": "pending", "createdAt": "2020-01-01T00:00:00+00:00", "expiresAt": "2099-01-01T00:00:00+00:00"},
                    },
                    "approvals": [],
                }
                exp_fp = runs_dir / "wf-exp.json"
                exp_fp.write_text(json.dumps(exp_doc), encoding="utf-8")
                st, _, raw = _req(port, "POST", "/api/canvas/approvals/ap-exp-1/touchid-resolve", {"decision": "approve", "credentialId": "tid-1"}, headers=hdr)
                self.assertEqual(st, 410)
                self.assertEqual(json.loads(raw)["code"], "CHALLENGE_EXPIRED")
                after = json.loads(exp_fp.read_text(encoding="utf-8"))
                self.assertEqual(after["status"], "failed")
                self.assertEqual(after["pending_approvals"]["ap-exp-1"]["status"], "expired")
                self.assertEqual(after["pending_approvals"]["ap-sib-1"]["status"], "cancelled")
                self.assertEqual(after["nodes"]["gate_a"]["status"], "failed")
                self.assertEqual(after["nodes"]["deploy"]["status"], "skipped")
                self.assertEqual(after["nodes"]["gate_b"]["status"], "skipped")

                # R3-M04: resolving cancelled sibling after expiry or denial returns 409 APPROVAL_DENIED
                st, _, raw = _req(port, "POST", "/api/canvas/approvals/ap-sib-1/touchid-resolve", {"decision": "approve", "credentialId": "tid-1"}, headers=hdr)
                self.assertEqual(st, 409)
                self.assertEqual(json.loads(raw)["code"], "APPROVAL_DENIED")

                den_doc = {
                    "key": "wf-den", "status": "failed",
                    "nodes": {"gate_a": {"status": "failed"}, "gate_b": {"status": "skipped"}},
                    "pending_approvals": {
                        "ap-den-1": {"challengeId": "ap-den-1", "workflowKey": "wf-den", "nodeId": "gate_a", "status": "denied", "nonceConsumed": True},
                        "ap-den-sib": {"challengeId": "ap-den-sib", "workflowKey": "wf-den", "nodeId": "gate_b", "status": "cancelled", "nonceConsumed": True},
                    },
                }
                (runs_dir / "wf-den.json").write_text(json.dumps(den_doc), encoding="utf-8")
                st, _, raw = _req(port, "POST", "/api/canvas/approvals/ap-den-sib/resolve", {"decision": "approve", "credentialId": "web-1", "signature": "AAAA"}, headers=hdr)
                self.assertEqual(st, 409)
                self.assertEqual(json.loads(raw)["code"], "APPROVAL_DENIED")

                _req(port, "POST", "/api/close", {}, headers=hdr)
                proc.communicate(timeout=10)
            finally:
                if proc.poll() is None:
                    proc.terminate()
                    proc.wait(timeout=5)

    def test_canvas_run_passes_local_initiator(self):
        with tempfile.TemporaryDirectory() as tmp_ws, tempfile.TemporaryDirectory() as tmp_home, tempfile.TemporaryDirectory() as tmp_cli:
            argv_log = pathlib.Path(tmp_cli) / "argv.json"
            spy_cli = pathlib.Path(tmp_cli) / "canvas_cli.py"
            spy_cli.write_text(
                "import json, pathlib, sys\n"
                f"pathlib.Path({str(argv_log)!r}).write_text(json.dumps(sys.argv[1:]), encoding='utf-8')\n"
                "print(json.dumps({'ok': True, 'status': 'completed'}))\n",
                encoding="utf-8",
            )
            env = {**os.environ, "PYTHONDONTWRITEBYTECODE": "1", "GILD_CANVAS_CLI_PY": str(spy_cli)}
            proc = subprocess.Popen(
                [sys.executable, "-B", str(STUDIO_DIR / "server.py"), "--mode", "canvas", "--cwd", tmp_ws, "--canvas-id", "demo", "--app-home", tmp_home, "--no-browser"],
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env,
            )
            try:
                boot = json.loads(proc.stdout.readline().strip())
                port, token = int(boot["port"]), boot["token"]
                hdr = {"Authorization": f"Bearer {token}"}
                st, _, raw = _req(port, "POST", "/api/canvas/demo/run", {"dryRun": True}, headers=hdr)
                self.assertEqual(st, 200, raw.decode())
                argv = json.loads(argv_log.read_text(encoding="utf-8"))
                self.assertEqual(argv[:4], ["run", "demo", "--initiator", "local-studio-owner"])
                _req(port, "POST", "/api/close", {}, headers=hdr)
                proc.communicate(timeout=10)
            finally:
                if proc.poll() is None:
                    proc.terminate()
                    proc.wait(timeout=5)


if __name__ == "__main__":
    unittest.main()
