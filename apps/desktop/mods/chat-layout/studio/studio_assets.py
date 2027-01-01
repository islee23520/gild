import base64, hashlib, io, json, mimetypes, os, pathlib, shutil, subprocess, tarfile, urllib.request

THREE_URL = "https://registry.npmjs.org/three/-/three-0.180.0.tgz"
THREE_SHA512 = "o+qycAMZrh+TsE01GqWUxUIKR1AL0S8pq7zDkYOQw8GqfX8b8VoCKYUoHbhiX5j+7hr8XsuHDVU6+gkQJQKg9w=="
THREE_FILES = (
    "LICENSE", "build/three.module.js", "build/three.core.js",
    "examples/jsm/controls/OrbitControls.js", "examples/jsm/loaders/GLTFLoader.js",
    "examples/jsm/loaders/DRACOLoader.js", "examples/jsm/loaders/FBXLoader.js", "examples/jsm/loaders/OBJLoader.js",
    "examples/jsm/environments/RoomEnvironment.js",
    "examples/jsm/libs/draco/gltf/draco_decoder.js", "examples/jsm/libs/draco/gltf/draco_decoder.wasm",
    "examples/jsm/libs/draco/gltf/draco_wasm_wrapper.js", "examples/jsm/libs/meshopt_decoder.module.js",
    "examples/jsm/utils/BufferGeometryUtils.js", "examples/jsm/curves/NURBSCurve.js",
    "examples/jsm/curves/NURBSUtils.js", "examples/jsm/libs/fflate.module.js",
)
MIME_EXTRA = {
    ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
    ".wasm": "application/wasm",
    ".css": "text/css; charset=utf-8", ".html": "text/html; charset=utf-8",
    ".glb": "model/gltf-binary", ".gltf": "model/gltf+json", ".vrm": "model/gltf-binary",
    ".fbx": "application/octet-stream", ".obj": "text/plain; charset=utf-8",
    ".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4", ".aac": "audio/aac",
    ".ogg": "audio/ogg", ".opus": "audio/ogg", ".flac": "audio/flac", ".weba": "audio/webm",
    ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".m4v": "video/mp4",
    ".mkv": "video/x-matroska", ".webp": "image/webp", ".svg": "image/svg+xml",
}


def detect_mode(path_str, explicit="auto"):
    if explicit in ("image", "video", "audio", "model3d", "canvas"):
        return explicit
    ext = pathlib.Path(path_str).suffix.lower()
    if ext in (".mp3", ".wav", ".m4a", ".aac", ".ogg", ".opus", ".flac", ".weba"): return "audio"
    if ext in (".mp4", ".webm", ".mov", ".m4v", ".mkv"): return "video"
    if ext in (".glb", ".gltf", ".fbx", ".obj", ".vrm"): return "model3d"
    return "image"


def ensure_three_assets(app_home):
    dest = pathlib.Path(app_home) / "data" / "chat-layout" / "studio-assets" / "three"
    if (
        (dest / "examples" / "jsm" / "loaders" / "DRACOLoader.js").is_file()
        and (dest / "examples" / "jsm" / "environments" / "RoomEnvironment.js").is_file()
        and (dest / "examples" / "jsm" / "libs" / "draco" / "gltf" / "draco_decoder.wasm").is_file()
        and (dest / "build" / "three.module.js").is_file()
    ):
        return dest
    dest.mkdir(parents=True, exist_ok=True)
    with urllib.request.urlopen(THREE_URL, timeout=60) as resp:
        data = resp.read(32 << 20)
    if hashlib.sha512(data).digest() != base64.b64decode(THREE_SHA512):
        raise RuntimeError("Three.js integrity check failed")
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as tar:
        for rel in THREE_FILES:
            mem = tar.getmember("package/" + rel)
            out = dest / rel
            out.parent.mkdir(parents=True, exist_ok=True)
            with tar.extractfile(mem) as src:
                out.write_bytes(src.read())
    return dest


def extract_video_keyframes(file_path, count=10):
    ffprobe, ffmpeg = shutil.which("ffprobe"), shutil.which("ffmpeg")
    if not ffprobe or not ffmpeg:
        return {"available": False, "fps": 30.0, "duration": 0.0, "frames": []}
    try:
        pr = subprocess.run([
            ffprobe, "-v", "error", "-select_streams", "v:0",
            "-show_entries", "stream=avg_frame_rate,r_frame_rate,width,height,duration",
            "-show_entries", "format=duration", "-of", "json", file_path,
        ], capture_output=True, text=True, timeout=8)
        meta = json.loads(pr.stdout or "{}") if pr.returncode == 0 else {}
        st = (meta.get("streams") or [{}])[0]
        fmt = meta.get("format") or {}
        dur = float(st.get("duration") or fmt.get("duration") or 0)
        fr = str(st.get("avg_frame_rate") or st.get("r_frame_rate") or "30/1")
        if "/" in fr:
            num, den = fr.split("/", 1)
            fps = float(num) / float(den) if float(den or 0) else 30.0
        else:
            fps = float(fr or 30.0)
        fps = fps if 1.0 <= fps <= 240.0 else 30.0
        if dur <= 0:
            return {"available": False, "fps": round(fps, 3), "duration": 0.0, "frames": []}
        n = max(4, min(12, int(count)))
        frames = []
        for idx in range(n):
            t = 0.0 if n == 1 else (dur * idx / (n - 1)) * 0.98
            r = subprocess.run([
                ffmpeg, "-v", "error", "-ss", f"{t:.3f}", "-i", file_path,
                "-frames:v", "1", "-vf", "scale=160:-2", "-f", "image2pipe", "-vcodec", "mjpeg", "-",
            ], capture_output=True, timeout=6)
            if r.returncode == 0 and r.stdout:
                frames.append({
                    "index": idx + 1, "time": round(t, 3), "frame": int(round(t * fps)),
                    "dataUrl": "data:image/jpeg;base64," + base64.b64encode(r.stdout).decode("ascii"),
                })
        return {"available": bool(frames), "fps": round(fps, 3), "duration": round(dur, 3), "frames": frames}
    except Exception:
        return {"available": False, "fps": 30.0, "duration": 0.0, "frames": []}


def find_chromium():
    names = ("chromium", "google-chrome-stable", "google-chrome", "chromium-browser",
             "brave-browser", "brave", "msedge", "microsoft-edge", "microsoft-edge-stable", "chrome")
    for n in names:
        p = shutil.which(n)
        if p: return p
    cands = [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    ]
    for envk in ("PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA"):
        b = os.environ.get(envk, "")
        if b:
            for rel in ("Google/Chrome/Application/chrome.exe", "Microsoft/Edge/Application/msedge.exe",
                        "Chromium/Application/chrome.exe", "BraveSoftware/Brave-Browser/Application/brave.exe"):
                cands.append(os.path.join(b, rel))
    return next((c for c in cands if os.path.isfile(c)), None)


def serve_file_with_range(handler, file_path):
    p = pathlib.Path(file_path)
    if not p.is_file():
        handler.send_error(404); return
    size = p.stat().st_size
    ext = p.suffix.lower()
    ctype = MIME_EXTRA.get(ext) or mimetypes.guess_type(str(p))[0] or "application/octet-stream"
    rng = handler.headers.get("Range", "")
    start, end, code = 0, size - 1, 200
    if rng.startswith("bytes=") and size > 0:
        parts = rng[6:].split("-", 1)
        try:
            start = int(parts[0]) if parts[0] else 0
            end = min(int(parts[1]), size - 1) if len(parts) > 1 and parts[1] else size - 1
            if start < 0 or start >= size or end < start:
                handler.send_response(416)
                handler.send_header("Content-Range", f"bytes */{size}")
                handler.end_headers(); return
            code = 206
        except ValueError:
            start, end, code = 0, size - 1, 200
    length = max(0, end - start + 1) if size > 0 else 0
    handler.send_response(code)
    handler.send_header("Content-Type", ctype)
    handler.send_header("Accept-Ranges", "bytes")
    handler.send_header("Cache-Control", "no-store")
    handler.send_header("Content-Length", str(length))
    if code == 206:
        handler.send_header("Content-Range", f"bytes {start}-{end}/{size}")
    handler.end_headers()
    if length <= 0:
        return
    with p.open("rb") as fp:
        fp.seek(start)
        rem = length
        while rem > 0:
            buf = fp.read(min(65536, rem))
            if not buf: break
            handler.wfile.write(buf)
            rem -= len(buf)
