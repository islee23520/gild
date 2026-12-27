from datetime import datetime, timedelta
import json
import os
from pathlib import Path
import shutil
import sqlite3
import sys
import urllib.parse

ALL_PROVIDERS = ("agy", "codex", "claude", "omo", "opencode")


def _norm_path(p):
    s = str(p or "").strip()
    if not s:
        return ""
    if s.startswith("~"):
        s = os.path.expanduser(s)
    s = (s[0].lower() + ":" + s[2:].replace("\\", "/")) if (len(s) >= 2 and s[1] == ":" and s[0].isalpha()) else s.replace("\\", "/")
    s = s.rstrip("/") or ("/" if s.startswith("/") else s)
    return os.path.normcase(os.path.normpath(s))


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
    if not s:
        return ""
    if s.lower().startswith("file://"):
        parsed = urllib.parse.urlparse(s)
        path = urllib.parse.unquote(parsed.path or "")
        if os.name == "nt" and len(path) >= 3 and path[0] == "/" and path[2] == ":":
            path = path[1:]
        return path
    return s


def _parse_iso_ms(raw):
    s = str(raw or "").strip()
    if not s or s.startswith("0001-01-01"):
        return 0
    try:
        s = s.replace(" ", "T", 1)
        if s.endswith("Z"):
            s = s[:-1] + "+00:00"
        dot = s.find(".")
        if dot != -1:
            tz_pos = max(s.find("+", dot), s.find("-", dot))
            frac = s[dot + 1:tz_pos] if tz_pos != -1 else s[dot + 1:]
            tail = s[tz_pos:] if tz_pos != -1 else ""
            s = f"{s[:dot]}.{frac[:6]}{tail}"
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
    extra = [home / ".local" / "bin", home / ".bun" / "bin", home / ".cargo" / "bin", Path("/usr/local/bin"), Path("/opt/homebrew/bin")]
    exts = (".exe", ".cmd", "") if os.name == "nt" else ("",)
    for base in extra:
        for ext in exts:
            cand = base / f"{provider}{ext}"
            if cand.is_file() and os.access(cand, os.X_OK):
                return str(cand)
    return ""


def installed_providers():
    return [p for p in ALL_PROVIDERS if _find_binary(p)]


def started_sessions(provider, cwd, created):
    if not cwd or provider not in ALL_PROVIDERS:
        return []
    return list(candidates(provider, cwd, int(created)))[:2]


def launch_time(provider, obj):
    if provider == "codex":
        if obj.get("originator") not in ("codex-tui", "codex_cli_rs") or obj.get("thread_source") not in (None, "user"):
            return None
    elif obj.get("isSidechain") or obj.get("type") not in ("user", "assistant"):
        return None
    stamp = obj.get("timestamp")
    return _parse_iso_ms(stamp) if isinstance(stamp, str) else None


def _agy_candidates(cwd, created=None):
    db_path = Path(os.getenv("AGY_DATA_DIR") or Path.home() / ".gemini" / "antigravity-cli") / "conversation_summaries.db"
    if not db_path.is_file():
        return
    conn = None
    try:
        conn = sqlite3.connect(f"{db_path.resolve().as_uri()}?mode=ro", uri=True, timeout=0.6)
        limit = 1000 if cwd else 80
        rows = conn.execute(
            "SELECT conversation_id, title, workspace_uris, last_modified_time FROM conversation_summaries "
            "WHERE killed = 0 AND non_top_level = 0 AND (parent_conversation_id = '' OR parent_conversation_id IS NULL) "
            f"ORDER BY last_modified_time DESC LIMIT {limit}"
        ).fetchall()
    except (sqlite3.Error, OSError):
        return
    finally:
        if conn is not None:
            try:
                conn.close()
            except sqlite3.Error:
                pass
    for cid, title, uris_raw, lm in rows:
        if not cid:
            continue
        ws_path, matched = "", not bool(cwd)
        try:
            for u in json.loads(uris_raw or "[]"):
                p = _parse_file_uri(u)
                if p:
                    if not ws_path:
                        ws_path = p
                    if cwd and same(p, cwd):
                        ws_path, matched = p, True
                        break
        except (ValueError, TypeError):
            pass
        if cwd and not matched:
            continue
        ts_ms = _parse_iso_ms(lm)
        if created is not None and (ts_ms <= 0 or not (created - 15000 <= ts_ms <= created + 20000)):
            continue
        yield {"id": str(cid), "time": ts_ms, "title": str(title or "").strip()[:120], "cwd": ws_path, "provider": "agy"}


def _omo_candidates(cwd, created=None):
    root = Path(os.getenv("OMO_HOME") or Path.home() / ".omo") / "agent" / "sessions"
    if not root.is_dir():
        return
    files = sorted(root.rglob("*.jsonl"), key=lambda p: p.stat().st_mtime if p.is_file() else 0, reverse=True)[:80]
    for path in files:
        try:
            mt = int(path.stat().st_mtime * 1000)
            if created is not None and mt < created:
                continue
            with path.open("rb") as fh:
                first = fh.readline(65536)
                if not first:
                    continue
                obj = json.loads(first)
                if not isinstance(obj, dict) or obj.get("type") != "session":
                    continue
                sid, scwd = str(obj.get("id") or "").strip(), str(obj.get("cwd") or "").strip()
                if not sid or (cwd and not same(scwd, cwd)):
                    continue
                title = str(obj.get("title") or obj.get("name") or "").strip()[:120]
                if not title:
                    for _ in range(24):
                        ln = fh.readline(65536)
                        if not ln:
                            break
                        if b'"user"' not in ln and b'"text"' not in ln:
                            continue
                        try:
                            m = json.loads(ln)
                            txt = m.get("text") or (m.get("message") or {}).get("content")
                            if isinstance(txt, str) and txt.strip():
                                title = txt.strip().splitlines()[0][:120]
                                break
                        except ValueError:
                            continue
                yield {"id": sid, "time": mt, "title": title, "cwd": scwd, "provider": "omo", "sessionFile": str(path)}
        except (OSError, ValueError, TypeError):
            continue


def _opencode_candidates(cwd, created=None):
    db_path = Path(os.getenv("XDG_DATA_HOME") or Path.home() / ".local" / "share") / "opencode" / "opencode.db"
    if not db_path.is_file():
        return
    conn = None
    try:
        conn = sqlite3.connect(f"{db_path.resolve().as_uri()}?mode=ro", uri=True, timeout=0.6)
        rows = conn.execute(
            "SELECT id, title, directory, time_updated, time_created FROM session "
            "WHERE (parent_id IS NULL OR parent_id = '') AND time_archived IS NULL "
            "ORDER BY COALESCE(time_updated, time_created) DESC LIMIT 80"
        ).fetchall()
    except (sqlite3.Error, OSError):
        return
    finally:
        if conn is not None:
            try:
                conn.close()
            except sqlite3.Error:
                pass
    for sid, title, directory, tu, tc in rows:
        if not sid:
            continue
        scwd = str(directory or "").strip()
        if cwd and not same(scwd, cwd):
            continue
        ts = int(tu or tc or 0)
        if 0 < ts < 10**12:
            ts *= 1000
        if created is not None and ts < created:
            continue
        yield {"id": str(sid), "time": ts, "title": str(title or "").strip()[:120], "cwd": scwd, "provider": "opencode"}


def _codex_title_map():
    idx = Path(os.getenv("CODEX_HOME") or Path.home() / ".codex") / "session_index.jsonl"
    titles = {}
    if not idx.is_file():
        return titles
    try:
        with idx.open("rb") as fh:
            fh.seek(0, os.SEEK_END)
            start = max(0, fh.tell() - 262144)
            fh.seek(start)
            lines = fh.read().decode("utf-8", "replace").splitlines()
            if start > 0 and lines:
                lines = lines[1:]
        for ln in lines:
            try:
                obj = json.loads(ln)
                if isinstance(obj, dict) and obj.get("id") and (obj.get("thread_name") or obj.get("title")):
                    titles[str(obj["id"])] = str(obj.get("thread_name") or obj.get("title")).strip()[:120]
            except ValueError:
                continue
    except OSError:
        pass
    return titles


def _claude_title(path):
    try:
        with path.open("rb") as fh:
            fh.seek(0, os.SEEK_END)
            fh.seek(max(0, fh.tell() - 65536))
            lines = fh.read().decode("utf-8", "replace").splitlines()
        for ln in reversed(lines):
            if '"custom-title"' not in ln and '"summary"' not in ln:
                continue
            obj = json.loads(ln)
            if isinstance(obj, dict):
                if obj.get("type") == "custom-title" and obj.get("customTitle"):
                    return str(obj["customTitle"]).strip()[:120]
                if obj.get("type") == "summary" and obj.get("summary"):
                    return str(obj["summary"]).strip()[:120]
    except (OSError, ValueError):
        pass
    return ""


def candidates(provider, cwd, created=None):
    if provider == "agy":
        yield from _agy_candidates(cwd, created)
        return
    if provider == "omo":
        yield from _omo_candidates(cwd, created)
        return
    if provider == "opencode":
        yield from _opencode_candidates(cwd, created)
        return
    if provider == "claude":
        root = Path(os.getenv("CLAUDE_CONFIG_DIR") or Path.home() / ".claude") / "projects"
        paths = root.glob("*/*.jsonl")
    elif provider == "codex":
        root = Path(os.getenv("CODEX_HOME") or Path.home() / ".codex") / "sessions"
        paths = root.glob("*/*/*/rollout-*.jsonl")
    else:
        return
    if created is not None and provider == "codex":
        day = datetime.fromtimestamp(created / 1000)
        paths = (f for n in (-1, 0, 1) for f in (root / (day + timedelta(days=n)).strftime("%Y/%m/%d")).glob("rollout-*.jsonl"))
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
    provs = installed_providers()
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
    if cmd == "started":
        print(json.dumps(started_sessions(*sys.argv[2:5])))
    elif cmd == "resolve":
        print(json.dumps(resolve(*sys.argv[2:4])))
    elif cmd == "installed":
        print(json.dumps(installed_providers()))
    elif cmd == "recent":
        print(json.dumps(recent_all(sys.argv[2] if len(sys.argv) > 2 else "")))
    else:
        print(json.dumps(sorted(candidates(*sys.argv[1:3]), key=lambda r: -r["time"])[:30]))
