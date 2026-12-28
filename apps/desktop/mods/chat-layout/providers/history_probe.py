from contextlib import closing
from datetime import datetime, timedelta
import json, os, shutil, sqlite3, sys, urllib.parse
from pathlib import Path

ALL_PROVIDERS = ("agy", "codex", "claude", "omo", "opencode")
_ENV_DIR = {"agy": "AGY_DATA_DIR", "codex": "CODEX_HOME", "claude": "CLAUDE_CONFIG_DIR", "omo": "OMO_HOME"}


def _norm_path(p):
    s = os.path.expanduser(str(p or "").strip())
    if not s:
        return ""
    s = (s[0].lower() + ":" + s[2:].replace("\\", "/")) if (len(s) >= 2 and s[1] == ":" and s[0].isalpha()) else s.replace("\\", "/")
    return os.path.normcase(os.path.normpath(s.rstrip("/") or ("/" if s.startswith("/") else s)))


def same(a, b):
    if not (a and b):
        return False
    if _norm_path(a) == _norm_path(b):
        return True
    try:
        ra = os.path.normcase(os.path.realpath(os.path.expanduser(str(a).strip())))
        rb = os.path.normcase(os.path.realpath(os.path.expanduser(str(b).strip())))
        return bool(ra and rb and ra == rb)
    except OSError:
        return False


def _parse_file_uri(uri):
    s = str(uri or "").strip()
    if not s.lower().startswith("file://"):
        return s
    path = urllib.parse.unquote(urllib.parse.urlparse(s).path or "")
    return path[1:] if (os.name == "nt" and len(path) >= 3 and path[0] == "/" and path[2] == ":") else path


def _parse_iso_ms(raw):
    s = str(raw or "").strip()
    if not s or s.startswith("0001-01-01"):
        return 0
    try:
        s = s.replace(" ", "T", 1)
        s = (s[:-1] + "+00:00") if s.endswith("Z") else s
        dot = s.find(".")
        if dot != -1:
            tz = max(s.find("+", dot), s.find("-", dot))
            s = f"{s[:dot]}.{s[dot + 1:tz if tz != -1 else None][:6]}{s[tz:] if tz != -1 else ''}"
        return int(datetime.fromisoformat(s).timestamp() * 1000)
    except (ValueError, TypeError, OverflowError):
        return 0


def _find_binary(provider):
    if provider not in ALL_PROVIDERS:
        return ""
    hit = shutil.which(provider)
    if hit:
        return hit
    home = Path.home()
    extra = (home / ".local/bin", home / ".bun/bin", home / ".cargo/bin", Path("/usr/local/bin"), Path("/opt/homebrew/bin"))
    exts = (".exe", ".cmd", "") if os.name == "nt" else ("",)
    return next((str(c) for b in extra for e in exts if (c := b / f"{provider}{e}").is_file() and os.access(c, os.X_OK)), "")


def installed_providers():
    return [p for p in ALL_PROVIDERS if _find_binary(p)]


def started_sessions(provider, cwd, created):
    return list(candidates(provider, cwd, int(created)))[:2] if (cwd and provider in ALL_PROVIDERS) else []


def launch_time(provider, obj):
    if provider == "codex":
        if obj.get("originator") not in ("codex-tui", "codex_cli_rs") or obj.get("thread_source") not in (None, "user"):
            return None
    elif obj.get("isSidechain") or obj.get("type") not in ("user", "assistant"):
        return None
    return _parse_iso_ms(obj.get("timestamp")) if isinstance(obj.get("timestamp"), str) else None


def _query_sqlite(db_path, sql):
    if not db_path.is_file():
        return []
    try:
        with closing(sqlite3.connect(f"{db_path.resolve().as_uri()}?mode=ro", uri=True, timeout=0.6)) as conn:
            return conn.execute(sql).fetchall()
    except (sqlite3.Error, OSError):
        return []


def _tail_lines(path, max_bytes):
    with path.open("rb") as fh:
        fh.seek(0, os.SEEK_END)
        start = max(0, fh.tell() - max_bytes)
        fh.seek(start)
        lines = fh.read().decode("utf-8", "replace").splitlines()
        return lines[1:] if (start > 0 and lines) else lines


def _json_dict(raw):
    try:
        obj = json.loads(raw)
        return obj if isinstance(obj, dict) else None
    except (ValueError, TypeError):
        return None


def _agy_candidates(cwd, created=None):
    db = Path(os.getenv("AGY_DATA_DIR") or Path.home() / ".gemini/antigravity-cli") / "conversation_summaries.db"
    sql = ("SELECT conversation_id, title, workspace_uris, last_modified_time FROM conversation_summaries "
           "WHERE killed = 0 AND non_top_level = 0 AND (parent_conversation_id = '' OR parent_conversation_id IS NULL) "
           f"ORDER BY last_modified_time DESC LIMIT {1000 if cwd else 80}")
    for cid, title, uris_raw, lm in _query_sqlite(db, sql):
        if not cid:
            continue
        ws_path, matched = "", not bool(cwd)
        try:
            for p in (_parse_file_uri(u) for u in json.loads(uris_raw or "[]")):
                if p:
                    ws_path = ws_path or p
                    if cwd and same(p, cwd):
                        ws_path, matched = p, True
                        break
        except (ValueError, TypeError):
            pass
        ts_ms = _parse_iso_ms(lm)
        if (cwd and not matched) or (created is not None and (ts_ms <= 0 or not (created - 15000 <= ts_ms <= created + 20000))):
            continue
        yield {"id": str(cid), "time": ts_ms, "title": str(title or "").strip()[:120], "cwd": ws_path, "provider": "agy"}


def _omo_first_title(fh):
    for _ in range(24):
        ln = fh.readline(65536)
        if not ln:
            break
        if b'"user"' not in ln and b'"text"' not in ln:
            continue
        m = _json_dict(ln)
        txt = (m.get("text") or (m.get("message") or {}).get("content")) if m else None
        if isinstance(txt, str) and txt.strip():
            return txt.strip().splitlines()[0][:120]
    return ""


def _omo_candidates(cwd, created=None):
    root = Path(os.getenv("OMO_HOME") or Path.home() / ".omo") / "agent/sessions"
    if not root.is_dir():
        return
    files = sorted(root.rglob("*.jsonl"), key=lambda p: p.stat().st_mtime if p.is_file() else 0, reverse=True)[:80]
    for path in files:
        try:
            mt = int(path.stat().st_mtime * 1000)
            if created is not None and mt < created:
                continue
            with path.open("rb") as fh:
                obj = _json_dict(fh.readline(65536))
                if not obj or obj.get("type") != "session":
                    continue
                sid, scwd = str(obj.get("id") or "").strip(), str(obj.get("cwd") or "").strip()
                if not sid or (cwd and not same(scwd, cwd)):
                    continue
                title = str(obj.get("title") or obj.get("name") or "").strip()[:120] or _omo_first_title(fh)
                yield {"id": sid, "time": mt, "title": title, "cwd": scwd, "provider": "omo", "sessionFile": str(path)}
        except (OSError, ValueError, TypeError):
            continue


def _opencode_candidates(cwd, created=None):
    db = Path(os.getenv("XDG_DATA_HOME") or Path.home() / ".local/share") / "opencode/opencode.db"
    sql = ("SELECT id, title, directory, time_updated, time_created FROM session "
           "WHERE (parent_id IS NULL OR parent_id = '') AND time_archived IS NULL "
           "ORDER BY COALESCE(time_updated, time_created) DESC LIMIT 80")
    for sid, title, directory, tu, tc in _query_sqlite(db, sql):
        scwd = str(directory or "").strip()
        if not sid or (cwd and not same(scwd, cwd)):
            continue
        ts = int(tu or tc or 0)
        ts = ts * 1000 if 0 < ts < 10**12 else ts
        if created is not None and ts < created:
            continue
        yield {"id": str(sid), "time": ts, "title": str(title or "").strip()[:120], "cwd": scwd, "provider": "opencode"}


def _codex_title_map():
    idx = Path(os.getenv("CODEX_HOME") or Path.home() / ".codex") / "session_index.jsonl"
    titles = {}
    if not idx.is_file():
        return titles
    try:
        for ln in _tail_lines(idx, 262144):
            obj = _json_dict(ln)
            name = (obj.get("thread_name") or obj.get("title")) if obj else None
            if obj and obj.get("id") and name:
                titles[str(obj["id"])] = str(name).strip()[:120]
    except OSError:
        pass
    return titles


def _claude_title(path):
    try:
        for ln in reversed(_tail_lines(path, 65536)):
            if '"custom-title"' not in ln and '"summary"' not in ln:
                continue
            obj = _json_dict(ln)
            t = (obj.get("customTitle") if obj.get("type") == "custom-title" else obj.get("summary") if obj.get("type") == "summary" else "") if obj else ""
            if t:
                return str(t).strip()[:120]
    except OSError:
        pass
    return ""


_DIRECT = {"agy": _agy_candidates, "omo": _omo_candidates, "opencode": _opencode_candidates}


def candidates(provider, cwd, created=None):
    if provider in _DIRECT:
        yield from _DIRECT[provider](cwd, created)
        return
    if provider == "claude":
        paths = (Path(os.getenv("CLAUDE_CONFIG_DIR") or Path.home() / ".claude") / "projects").glob("*/*.jsonl")
    elif provider == "codex":
        root = Path(os.getenv("CODEX_HOME") or Path.home() / ".codex") / "sessions"
        day = datetime.fromtimestamp(created / 1000) if created is not None else None
        paths = ((f for n in (-1, 0, 1) for f in (root / (day + timedelta(days=n)).strftime("%Y/%m/%d")).glob("rollout-*.jsonl"))
                 if day else root.glob("*/*/*/rollout-*.jsonl"))
    else:
        return
    codex_titles = _codex_title_map() if provider == "codex" else {}
    for path in paths:
        try:
            if created is not None and path.stat().st_mtime * 1000 < created:
                continue
            with path.open("rb") as f:
                for _ in range(64):
                    line = f.readline(512 * 1024)
                    if not line or not line.endswith(b"\n"):
                        break
                    obj = json.loads(line)
                    if provider == "codex":
                        if obj.get("type") != "session_meta":
                            continue
                        obj = obj["payload"]
                        sid = obj.get("id") or obj.get("session_id")
                    else:
                        sid = obj.get("sessionId")
                    if not sid or not obj.get("cwd"):
                        continue
                    if created is not None:
                        ts = launch_time(provider, obj)
                        if ts is None:
                            continue
                        if not created <= ts <= created + 15000:
                            break
                    if (not cwd or same(obj["cwd"], cwd)) and path.stem.endswith(sid):
                        title = codex_titles.get(sid, "") if provider == "codex" else _claude_title(path)
                        yield {"id": sid, "time": int(path.stat().st_mtime * 1000), "title": title, "cwd": obj["cwd"], "provider": provider}
                    break
        except (OSError, ValueError, AttributeError, KeyError, TypeError):
            continue


def recent_all(cwd=""):
    provs = [p for p in ALL_PROVIDERS if _find_binary(p) or (p in _ENV_DIR and os.getenv(_ENV_DIR[p]))]
    items = [entry for prov in provs for entry in candidates(prov, cwd)]
    items.sort(key=lambda r: -int(r.get("time") or 0))
    return items[:80]


def resolve(provider, folder):
    if provider not in ALL_PROVIDERS or not os.path.isdir(folder):
        return {"error": "작업 폴더를 찾지 못했습니다. 다른 폴더를 선택하세요."}
    hit = _find_binary(provider)
    return {"binary": hit} if hit else {"error": "PATH에서 실행 파일을 찾지 못했습니다."}


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    arg2 = sys.argv[2] if len(sys.argv) > 2 else ""
    out = (started_sessions(*sys.argv[2:5]) if cmd == "started"
           else resolve(*sys.argv[2:4]) if cmd == "resolve"
           else installed_providers() if cmd == "installed"
           else recent_all(arg2) if cmd == "recent"
           else sorted(candidates(cmd, arg2), key=lambda r: -r["time"])[:30])
    print(json.dumps(out))
