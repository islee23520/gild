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
            STUDIO_DIR / "canvas_server_handler.py": 220,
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


if __name__ == "__main__":
    unittest.main()
