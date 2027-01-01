import hmac, http.server, json, os, pathlib, queue, subprocess, sys, urllib.parse
from canvas_approval_handler import LOCAL_PRINCIPAL, dispatch_approval, touchid_status
from studio_assets import serve_file_with_range

STATUS_BY_CODE = {"NOT_FOUND": 404, "REV_CONFLICT": 409, "ALREADY_EXISTS": 409, "STALE_STAGED_PATCH": 409, "LOCK_TIMEOUT": 409, "SESSION_MISMATCH": 403, "INVALID_JSON": 400, "CLI_TIMEOUT": 504, "CLI_MISSING": 500}


def resolve_canvas_cli(studio_dir):
    env_p = os.environ.get("GILD_CANVAS_CLI_PY", "").strip()
    if env_p and os.path.isfile(env_p): return env_p
    for p in pathlib.Path(studio_dir).resolve().parents:
        cand = p / "agent" / "plugins" / "omo-native" / "scripts" / "canvas_cli.py"
        if cand.is_file(): return str(cand)
    home_cand = pathlib.Path.home() / ".gild-agent" / "plugins" / "omo-native" / "scripts" / "canvas_cli.py"
    return str(home_cand) if home_cand.is_file() else None


def run_canvas_cli(ctx, studio_dir, cli_args, stdin_text=None, timeout=60):
    cli = resolve_canvas_cli(studio_dir)
    if not cli: return 500, {"ok": False, "code": "CLI_MISSING", "error": "canvas_cli.py not found"}
    cmd = [sys.executable, "-I", "-B", cli, *cli_args, "--cwd", ctx["cwd"], "--json"]
    try: proc = subprocess.run(cmd, input=stdin_text, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired: return 504, {"ok": False, "code": "CLI_TIMEOUT", "error": "canvas_cli.py timed out"}
    try: data = json.loads((proc.stdout or "").strip())
    except ValueError: return 500, {"ok": False, "code": "CLI_ERROR", "error": (proc.stderr or proc.stdout or "CLI failed").strip()[:400]}
    if not isinstance(data, dict): return 500, {"ok": False, "code": "CLI_ERROR", "error": "invalid CLI JSON response"}
    if proc.returncode != 0 or data.get("ok") is False:
        return STATUS_BY_CODE.get(str(data.get("code") or "INVALID_SCHEMA"), 422), data
    return 200, data


def broadcast_sse(ctx, event_name, payload):
    with ctx["lock"]: clients = list(ctx.get("sse_clients") or [])
    for q in clients:
        try: q.put_nowait((event_name, payload))
        except queue.Full: pass


def _norm_api_path(path):
    if path == "/api/events": return "/api/canvas/events"
    if path.startswith("/api/canvas/canvas/"): return "/api/canvas/" + path[19:]
    return path


def _dispatch_canvas_sub(ctx, studio_dir, cid, sub, body):
    if sub == "patch":
        base_rev = body.get("baseRev")
        ops = body.get("patch") if "patch" in body else body.get("ops")
        if not isinstance(base_rev, int) or isinstance(base_rev, bool) or not isinstance(ops, list):
            return 422, {"ok": False, "code": "INVALID_SCHEMA", "error": "baseRev (int) and patch (list) required"}
        sess = str(body.get("session") or body.get("sessionId") or "default")
        args = ["patch", cid, "--base-rev", str(base_rev), "--stdin", "--source", str(body.get("source") or "ui"), "--session", sess]
        if body.get("stageOnly"): args.append("--stage-only")
        if body.get("summary"): args += ["--summary", str(body["summary"])]
        code, data = run_canvas_cli(ctx, studio_dir, args, stdin_text=json.dumps(ops, ensure_ascii=False))
        if code == 200:
            if data.get("stageOnly"): broadcast_sse(ctx, "canvas.staged", {"canvasId": cid, "staged": data.get("staged")})
            else: broadcast_sse(ctx, "canvas.delta", {"canvasId": cid, "baseRev": base_rev, "patch": ops, "rev": (data.get("canvas") or {}).get("rev"), "delta": data.get("delta")})
        return code, data
    if sub == "staged/resolve":
        sess = str(body.get("session") or body.get("sessionId") or "default")
        args = ["staged-resolve", cid, "--staged-id", str(body.get("stagedId") or ""), "--action", str(body.get("action") or ""), "--session", sess]
        code, data = run_canvas_cli(ctx, studio_dir, args)
        if code == 200 and body.get("action") == "confirm":
            broadcast_sse(ctx, "canvas.delta", {"canvasId": cid, "rev": (data.get("canvas") or {}).get("rev"), "delta": data.get("delta")})
        return code, data
    if sub in ("undo", "redo"):
        code, data = run_canvas_cli(ctx, studio_dir, [sub, cid])
        if code == 200:
            broadcast_sse(ctx, "canvas.run_update", {"canvasId": cid, "rev": (data.get("canvas") or {}).get("rev"), "delta": data.get("delta")})
        return code, data
    if sub == "compile":
        return run_canvas_cli(ctx, studio_dir, ["compile", cid] + (["--pure-dag"] if body.get("pureDag") else []))
    if sub == "run":
        args = ["run", cid, "--initiator", LOCAL_PRINCIPAL] + (["--dry-run"] if body.get("dryRun") else [])
        if body.get("timeout") is not None: args += ["--timeout", str(int(body["timeout"]))]
        code, data = run_canvas_cli(ctx, studio_dir, args, timeout=int(body.get("timeout") or 300) + 15)
        if code == 200: broadcast_sse(ctx, "canvas.run_update", {"canvasId": cid, "overlay": data})
        return code, data
    return None, None


def _serve_contained(handler, root_dir, rel_path):
    root_real = pathlib.Path(root_dir).resolve()
    cand = pathlib.Path(root_dir) / rel_path
    if cand.is_symlink(): handler.send_error(403); return
    try: resolved = cand.resolve(strict=True)
    except OSError: handler.send_error(404); return
    if not resolved.is_relative_to(root_real) or not resolved.is_file(): handler.send_error(403); return
    serve_file_with_range(handler, resolved)


def build_canvas_handler(ctx, studio_dir):
    studio_dir = pathlib.Path(studio_dir)
    avatars_dir = studio_dir.parent / "avatars"

    class CanvasHandler(http.server.BaseHTTPRequestHandler):
        def log_message(self, *_args): pass

        def _authed(self, qs):
            tok = (qs.get("token") or [""])[0]
            if tok and hmac.compare_digest(tok, ctx["token"]): return True
            auth = self.headers.get("Authorization") or ""
            return auth.startswith("Bearer ") and hmac.compare_digest(auth[7:].strip(), ctx["token"])

        def _json(self, code, obj):
            raw = json.dumps(obj, ensure_ascii=False).encode("utf-8")
            self.send_response(code); self.send_header("Content-Type", "application/json; charset=utf-8"); self.send_header("Cache-Control", "no-store"); self.send_header("Content-Length", str(len(raw))); self.end_headers(); self.wfile.write(raw)

        def _approval(self, m, ap, qs, body): return dispatch_approval(m, ap, qs, body, self.headers, ctx, studio_dir, run_canvas_cli, broadcast_sse)

        def _read_json(self, max_bytes=4 * 1024 * 1024):
            ln = int(self.headers.get("Content-Length") or "0")
            if ln < 0 or ln > max_bytes: self._json(413, {"ok": False, "code": "PAYLOAD_TOO_LARGE", "error": "payload too large"}); return None
            if ln == 0: return {}
            try: data = json.loads(self.rfile.read(ln).decode("utf-8"))
            except (ValueError, UnicodeDecodeError): self._json(400, {"ok": False, "code": "INVALID_JSON", "error": "invalid JSON body"}); return None
            if not isinstance(data, dict): self._json(422, {"ok": False, "code": "INVALID_SCHEMA", "error": "JSON object required"}); return None
            return data

        def _serve_sse(self):
            self.send_response(200); self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-store"); self.send_header("Connection", "close"); self.end_headers()
            q = queue.Queue(maxsize=64)
            with ctx["lock"]: ctx.setdefault("sse_clients", []).append(q)
            ticks = 0
            try:
                self.wfile.write(b": connected\n\n"); self.wfile.flush()
                while not ctx["done"].is_set():
                    try:
                        ev, payload = q.get(timeout=0.5)
                        self.wfile.write(f"event: {ev}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n".encode("utf-8"))
                        self.wfile.flush(); ticks = 0
                    except queue.Empty:
                        ticks += 1
                        if ticks >= 30: self.wfile.write(b": keepalive\n\n"); self.wfile.flush(); ticks = 0
            except (BrokenPipeError, ConnectionResetError, OSError): pass
            finally:
                with ctx["lock"]:
                    clients = ctx.get("sse_clients") or []
                    if q in clients: clients.remove(q)

        def do_GET(self):
            u = urllib.parse.urlsplit(self.path)
            qs, raw_path = urllib.parse.parse_qs(u.query), urllib.parse.unquote(u.path)
            if raw_path == "/":
                if not self._authed(qs): self.send_error(403); return
                ctx["opened"] = True
                cfg = {"mode": "canvas", "token": ctx["token"], "apiBase": "/api", "eventsUrl": f"/api/canvas/events?token={urllib.parse.quote(ctx['token'])}", "avatarBaseUrl": "/static/avatars", "canvasId": ctx.get("canvas_id") or "", "cwd": ctx["cwd"], "touchIdAvailable": touchid_status()["available"]}
                html = (studio_dir / "canvas.html").read_text(encoding="utf-8")
                body = html.replace("__STUDIO_CONFIG__", json.dumps(cfg, ensure_ascii=False).replace("</", "<\\/")).encode("utf-8")
                self.send_response(200); self.send_header("Content-Type", "text/html; charset=utf-8"); self.send_header("Cache-Control", "no-store"); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body); return
            if raw_path.startswith("/static/avatars/"):
                name = raw_path[16:]
                if not name or ".." in name or "/" in name or "\\" in name or not name.endswith(".png"): self.send_error(403); return
                _serve_contained(self, avatars_dir, name); return
            if raw_path.startswith("/static/"):
                sub = raw_path[8:]
                if not sub or ".." in sub.split("/") or "\\" in sub or sub.startswith("/") or sub.endswith(".py"): self.send_error(403); return
                _serve_contained(self, studio_dir, sub); return
            if raw_path == "/canvas.css" or (raw_path.startswith("/canvas-") and raw_path.endswith(".js") and "/" not in raw_path[1:]):
                _serve_contained(self, studio_dir, raw_path[1:]); return
            if raw_path.startswith("/api/"):
                if not self._authed(qs): self.send_error(403); return
                ap = _norm_api_path(raw_path)
                if (res := self._approval("GET", ap, qs, {})) is not None: self._json(*res); return
                if ap == "/api/canvas/events": self._serve_sse(); return
                if ap == "/api/canvas/selection": self._json(200, {"ok": True, "selection": ctx.get("selection")}); return
                if ap == "/api/canvas/list": code, data = run_canvas_cli(ctx, studio_dir, ["list"]); self._json(code, data); return
                if ap.startswith("/api/canvas/"):
                    cid = ap[12:]
                    if not cid or "/" in cid or ".." in cid: self._json(400, {"ok": False, "code": "INVALID_ID", "error": "invalid canvas id"}); return
                    sess = (qs.get("session") or [""])[0]
                    code, data = run_canvas_cli(ctx, studio_dir, ["show", cid] + (["--session", sess] if sess else []))
                    if code == 200 and "staged" in data and "stagedPatch" not in data: data["stagedPatch"] = data["staged"]
                    self._json(code, data); return
            self.send_error(404)

        def do_POST(self):
            u = urllib.parse.urlsplit(self.path)
            qs = urllib.parse.parse_qs(u.query)
            if not self._authed(qs): self.send_error(403); return
            ap = _norm_api_path(urllib.parse.unquote(u.path))
            if ap == "/api/close":
                with ctx["lock"]:
                    if ctx["status"] is None: ctx["status"] = "closed"
                    if ctx.get("selection") and ctx.get("result") is None:
                        ctx["result"] = {"mode": "canvas", "canvasId": ctx["selection"].get("canvasId", ""), "selection": ctx["selection"]}
                try: self._json(200, {"ok": True})
                finally: ctx["done"].set()
                return
            body = self._read_json()
            if body is None: return
            if (res := self._approval("POST", ap, qs, body)) is not None: self._json(*res); return
            if ap == "/api/canvas/selection":
                cid = str(body.get("canvasId") or ctx.get("canvas_id") or "").strip()[:64]
                if not cid or "/" in cid or "\\" in cid or ".." in cid:
                    self._json(422, {"ok": False, "code": "INVALID_ID", "error": "invalid canvasId"}); return
                sel = {"canvasId": cid, "selectedNodeIds": [str(x)[:64] for x in (body.get("selectedNodeIds") or [])[:16] if x], "selectedEdgeIds": [str(x)[:64] for x in (body.get("selectedEdgeIds") or [])[:16] if x], "cwd": str(body.get("cwd") or ctx["cwd"])[:260]}
                with ctx["lock"]: ctx["selection"] = sel
                try:
                    cdir = pathlib.Path(ctx["cwd"]).resolve() / ".omo" / "canvas"
                    cdir.mkdir(parents=True, exist_ok=True)
                    tmp_p = cdir / ".selection.json.tmp"
                    tmp_p.write_text(json.dumps(sel, ensure_ascii=False), encoding="utf-8")
                    os.replace(tmp_p, cdir / ".selection.json")
                except OSError: pass
                broadcast_sse(ctx, "canvas.selection", {"canvasId": cid, "selection": sel})
                self._json(200, {"ok": True, "selection": sel}); return
            if ap == "/api/canvas/send-to-chat" or (ap.startswith("/api/canvas/") and ap.endswith("/send-to-chat")):
                cid_path = ap[12:-13].strip("/") if ap != "/api/canvas/send-to-chat" else ""
                cid = str(body.get("canvasId") or cid_path or ctx.get("canvas_id") or "")
                res_obj = {"mode": "canvas", "canvasId": cid, "summary": str(body.get("summary") or "")[:4000], "delta": body.get("delta"), "selection": ctx.get("selection")}
                with ctx["lock"]:
                    ctx["result"] = res_obj
                    if body.get("closeAfterSend"): ctx["status"] = "submitted"
                try: self._json(200, {"ok": True, "result": res_obj})
                finally:
                    if body.get("closeAfterSend"): ctx["done"].set()
                return
            if ap == "/api/canvas":
                args = ["create", str(body.get("id") or "").strip()]
                if body.get("title"): args += ["--title", str(body["title"])]
                if body.get("template"): args += ["--template", str(body["template"])]
                if body.get("nodes") is not None: args += ["--nodes-json", json.dumps(body["nodes"], ensure_ascii=False)]
                if body.get("edges") is not None: args += ["--edges-json", json.dumps(body["edges"], ensure_ascii=False)]
                code, data = run_canvas_cli(ctx, studio_dir, args)
                self._json(201 if code == 200 else code, data); return
            if ap.startswith("/api/canvas/"):
                rest = ap[12:].split("/")
                code, data = _dispatch_canvas_sub(ctx, studio_dir, rest[0], "/".join(rest[1:]), body)
                if code is not None: self._json(code, data); return
            self.send_error(404)

        def do_DELETE(self):
            u = urllib.parse.urlsplit(self.path); qs = urllib.parse.parse_qs(u.query)
            if not self._authed(qs): self.send_error(403); return
            res = self._approval("DELETE", _norm_api_path(urllib.parse.unquote(u.path)), qs, {})
            self._json(*res) if res is not None else self.send_error(404)
    return CanvasHandler
