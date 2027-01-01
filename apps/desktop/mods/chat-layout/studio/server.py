#!/usr/bin/env python3
import argparse, base64, http.server, json, os, pathlib, secrets, shutil
import socketserver, subprocess, sys, tempfile, threading, time, urllib.parse

STUDIO_DIR = pathlib.Path(__file__).resolve().parent
UNOPENED_STARTUP_TIMEOUT_S = 15.0
sys.path.insert(0, str(STUDIO_DIR))
from studio_assets import detect_mode, ensure_three_assets, extract_video_keyframes, find_chromium, serve_file_with_range


def build_handler(ctx):
    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, *_args): pass

        def _json(self, code, obj):
            raw = json.dumps(obj, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self):
            u = urllib.parse.urlsplit(self.path)
            qs = urllib.parse.parse_qs(u.query)
            if u.path == "/":
                if (qs.get("token") or [""])[0] != ctx["token"]:
                    self.send_error(403); return
                ctx["opened"] = True
                page = {"audio": "audio.html", "model3d": "model.html"}.get(ctx["mode"], "media.html")
                html = (STUDIO_DIR / page).read_text(encoding="utf-8")
                cfg = {
                    "mode": ctx["mode"], "token": ctx["token"], "fileName": os.path.basename(ctx["source"]),
                    "source": ctx["source"], "ext": pathlib.Path(ctx["file"]).suffix.lower().lstrip("."),
                    "hasFfmpeg": bool(shutil.which("ffmpeg")),
                }
                body = html.replace("__STUDIO_CONFIG__", json.dumps(cfg, ensure_ascii=False)).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            if u.path == "/asset":
                serve_file_with_range(self, ctx["file"]); return
            if u.path == "/api/keyframes":
                cnt = int((qs.get("count") or ["10"])[0] or "10")
                self._json(200, extract_video_keyframes(ctx["file"], cnt)); return
            if u.path.startswith("/static/"):
                rel = pathlib.PurePosixPath(urllib.parse.unquote(u.path[8:]))
                if ".." in rel.parts: self.send_error(403); return
                serve_file_with_range(self, STUDIO_DIR / pathlib.Path(*rel.parts)); return
            if u.path.startswith("/three/"):
                rel = pathlib.PurePosixPath(urllib.parse.unquote(u.path[7:]))
                if ".." in rel.parts: self.send_error(403); return
                try:
                    serve_file_with_range(self, ensure_three_assets(ctx["app_home"]) / pathlib.Path(*rel.parts))
                except Exception as err:
                    self._json(500, {"error": str(err)})
                return
            if u.path.startswith("/rel/"):
                rel = pathlib.PurePosixPath(urllib.parse.unquote(u.path[5:]))
                if ".." in rel.parts: self.send_error(403); return
                base_dir = pathlib.Path(ctx["file"]).resolve().parent
                cand = (base_dir / pathlib.Path(*rel.parts)).resolve()
                if not str(cand).startswith(str(base_dir)): self.send_error(403); return
                serve_file_with_range(self, cand); return
            self.send_error(404)

        def do_POST(self):
            u = urllib.parse.urlsplit(self.path)
            qs = urllib.parse.parse_qs(u.query)
            if (qs.get("token") or [""])[0] != ctx["token"]:
                self.send_error(403); return
            if u.path == "/api/close":
                with ctx["lock"]:
                    if ctx["status"] is not None:
                        self._json(409, {"error": f"already {ctx['status']}"}); return
                    ctx["status"] = "closed"
                try:
                    self._json(200, {"ok": True})
                finally:
                    ctx["done"].set()
                return
            if u.path == "/api/submit":
                ln = int(self.headers.get("Content-Length") or "0")
                if ln > 32 * 1024 * 1024:
                    self._json(413, {"error": "payload too large"}); return
                data = json.loads(self.rfile.read(ln).decode("utf-8"))
                with ctx["lock"]:
                    if ctx["status"] is not None:
                        self._json(409, {"error": f"already {ctx['status']}"}); return
                    paths = []
                    out_dir = pathlib.Path(ctx["app_home"]) / "data" / "chat-layout" / "review-marks"
                    out_dir.mkdir(parents=True, exist_ok=True)
                    stem = "".join(c if c.isalnum() or c in "-_" else "_" for c in pathlib.Path(ctx["source"]).stem)[:48] or "media"
                    stamp = time.strftime("%Y%m%d-%H%M%S") + "-" + secrets.token_hex(3)
                    if data.get("png"):
                        p_img = out_dir / f"{stem}-{stamp}-review.png"
                        p_img.write_bytes(base64.b64decode(data["png"]))
                        paths.append(str(p_img))
                    if data.get("mask"):
                        p_msk = out_dir / f"{stem}-{stamp}-review.mask.png"
                        p_msk.write_bytes(base64.b64decode(data["mask"]))
                        paths.append(str(p_msk))
                    ctx["result"] = {
                        "mode": ctx["mode"], "source": ctx["source"], "paths": paths,
                        "time": str(data.get("time") or ""),
                        "rangeStart": data.get("rangeStart"), "rangeEnd": data.get("rangeEnd"),
                        "keyframe": str(data.get("keyframe") or ""),
                        "actionTag": str(data.get("actionTag") or ""),
                        "bone": data.get("bone"), "clip": str(data.get("clip") or ""),
                        "surfaceMode": str(data.get("surfaceMode") or ""),
                        "skeleton": bool(data.get("skeleton")),
                        "pins": data.get("pins") if isinstance(data.get("pins"), list) else [],
                        "note": str(data.get("note") or "")[:2000],
                    }
                    ctx["status"] = "submitted"
                try:
                    self._json(200, {"ok": True, "paths": paths})
                finally:
                    ctx["done"].set()
                return
            self.send_error(404)
    return Handler


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--file", default="")
    ap.add_argument("--source", default="")
    ap.add_argument("--mode", default="auto")
    ap.add_argument("--cwd", default="")
    ap.add_argument("--canvas-id", default="")
    ap.add_argument("--app-home", required=True)
    ap.add_argument("--no-browser", action="store_true")
    args = ap.parse_args()
    if args.mode == "canvas":
        mode = detect_mode("", "canvas")
        cwd = os.path.abspath(os.path.expanduser(args.cwd or os.getcwd()))
        ctx = {"mode": mode, "cwd": cwd, "canvas_id": args.canvas_id, "app_home": args.app_home,
               "token": secrets.token_urlsafe(18), "done": threading.Event(), "result": None, "opened": False,
               "status": None, "lock": threading.Lock(), "sse_clients": []}
        from canvas_server_handler import build_canvas_handler
        handler_cls = build_canvas_handler(ctx, STUDIO_DIR)
    else:
        if not args.file:
            sys.stderr.write("--file is required outside canvas mode\n"); return 2
        fpath = os.path.abspath(os.path.expanduser(args.file))
        if not os.path.isfile(fpath):
            sys.stderr.write(f"Media file not found: {fpath}\n"); return 2
        mode = detect_mode(fpath, args.mode)
        ctx = {"file": fpath, "source": args.source or fpath, "mode": mode, "app_home": args.app_home,
               "token": secrets.token_urlsafe(18), "done": threading.Event(), "result": None, "opened": False,
               "status": None, "lock": threading.Lock()}
        handler_cls = build_handler(ctx)
    srv = socketserver.ThreadingTCPServer(("127.0.0.1", 0), handler_cls)
    srv.daemon_threads = True
    port = srv.server_address[1]
    url = f"http://127.0.0.1:{port}/?token={ctx['token']}"
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    proc, prof = None, None
    try:
        if args.no_browser:
            print(json.dumps({"url": url, "port": port, "token": ctx["token"], "mode": mode}), flush=True)
            ctx["done"].wait(timeout=300)
        else:
            br = find_chromium()
            started = time.monotonic()
            launcher_exited_early = False
            if br:
                prof = tempfile.mkdtemp(prefix="gild-studio-")
                proc = subprocess.Popen(
                    [br, f"--app={url}", "--window-size=1260,840", "--new-window", f"--user-data-dir={prof}",
                     "--no-first-run", "--no-default-browser-check"],
                    stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                )
                while not ctx["done"].wait(0.25):
                    elapsed = time.monotonic() - started
                    if elapsed > 900 or (not ctx["opened"] and elapsed > UNOPENED_STARTUP_TIMEOUT_S):
                        break
                    exited = proc.poll() is not None
                    if exited and not launcher_exited_early:
                        if not ctx["opened"] or elapsed <= 3.0:
                            launcher_exited_early = True
                        else:
                            break
            else:
                if sys.platform == "darwin": subprocess.Popen(["open", url])
                elif os.name == "nt": os.startfile(url)
                else: subprocess.Popen(["xdg-open", url], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                while not ctx["done"].wait(0.25):
                    elapsed = time.monotonic() - started
                    if (not ctx["opened"] and elapsed > UNOPENED_STARTUP_TIMEOUT_S) or elapsed > 900: break
    finally:
        srv.shutdown(); srv.server_close()
        if proc and proc.poll() is None:
            try:
                proc.terminate(); proc.wait(timeout=2)
            except Exception:
                try: proc.kill(); proc.wait(timeout=2)
                except Exception: pass
        if prof and (proc is None or proc.poll() is not None):
            shutil.rmtree(prof, ignore_errors=True)
    if ctx["result"]:
        print(json.dumps(ctx["result"], ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
