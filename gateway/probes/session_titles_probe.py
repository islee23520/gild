import glob
import json
import os
from pathlib import Path
import re
import sqlite3
import sys
import tempfile
import urllib.parse

NOISE_RE = re.compile(r"^(?:antigravity|agy|codex|omo|claude|bash|zsh|fish|sh|pwsh|powershell|terminal|session|\d+|tab\s*#\d+)$", re.I)
UUID_RE = re.compile(r"(?:resume\s+conversation|conversation)\s+[0-9a-f-]{8,}", re.I)
RESUME_RE = re.compile(
    r"(?:(?:^|\s)(?:--resume|-r)(?:=|\s+)|(?:^|\s)resume\s+(?:--all\s+)?)([0-9a-f]{8}-[0-9a-f-]{20,}|[0-9a-f]{8,})",
    re.I,
)


def real(p):
    s = str(p or "").strip()
    if not s:
        return ""
    if len(s) >= 2 and s[0].isalpha() and s[1] == ":" and os.name != "nt":
        return s.replace("\\", "/").rstrip("/").lower()
    try:
        return os.path.normcase(os.path.realpath(s))
    except OSError:
        return ""


def clean_title(raw):
    s = str(raw or "").strip()
    if not s:
        return ""
    first = (s.splitlines() or [""])[0].strip()
    if not first or first.startswith("<hc ") or NOISE_RE.match(first) or UUID_RE.search(first):
        return ""
    return first[:120]


def resume_id_from_item(it):
    explicit = str(it.get("resumeId") or "").strip()
    if explicit:
        return explicit
    argv = it.get("fgArgv")
    if not isinstance(argv, list):
        return ""
    m = RESUME_RE.search(" ".join(str(x) for x in argv))
    return m.group(1).strip() if m else ""


def parse_file_uri(uri):
    s = str(uri or "").strip()
    if not s.lower().startswith("file://"):
        return s
    p = urllib.parse.unquote(urllib.parse.urlparse(s).path or "")
    if len(p) >= 3 and p[0] == "/" and p[1].isalpha() and p[2] == ":":
        p = p[1:]
    return p


def ro_sqlite(fp):
    return sqlite3.connect(f"{Path(fp).resolve().as_uri()}?mode=ro", uri=True, timeout=0.5)


def read_tail_lines(fp, max_bytes=262144):
    with open(fp, "rb") as fh:
        fh.seek(0, os.SEEK_END)
        start = max(0, fh.tell() - max_bytes)
        fh.seek(start)
        lines = fh.read().decode("utf-8", "replace").splitlines()
    return lines[1:] if start > 0 and lines else lines


def load_agy_titles(home):
    agy_dir = os.environ.get("AGY_DATA_DIR", "").strip() or os.path.join(home, ".gemini", "antigravity-cli")
    db_path = os.path.join(agy_dir, "conversation_summaries.db")
    by_id, by_cwd = {}, {}
    if os.path.isfile(db_path):
        conn = None
        try:
            conn = ro_sqlite(db_path)
            rows = conn.execute(
                "SELECT conversation_id, title, workspace_uris FROM conversation_summaries "
                "WHERE killed = 0 AND non_top_level = 0 AND (parent_conversation_id = '' OR parent_conversation_id IS NULL) "
                "ORDER BY last_modified_time DESC LIMIT 80"
            ).fetchall()
            for cid, title, uris_raw in rows:
                t = clean_title(title)
                if not cid or not t:
                    continue
                by_id[str(cid)] = t
                try:
                    for u in json.loads(uris_raw or "[]"):
                        rp = real(parse_file_uri(u))
                        if rp and rp not in by_cwd:
                            by_cwd[rp] = t
                except (ValueError, TypeError):
                    pass
        except (sqlite3.Error, OSError):
            pass
        finally:
            if conn:
                try:
                    conn.close()
                except sqlite3.Error:
                    pass
    pid_to_cid = {}
    sbase = os.environ.get("OMO_SURFACE_BASE", "").strip() or os.path.join(tempfile.gettempdir(), "omo-native-surface")
    if os.path.isdir(sbase):
        try:
            for dn in os.listdir(sbase):
                if dn[:1] in ("_", "."):
                    continue
                sd = os.path.join(sbase, dn)
                try:
                    with open(os.path.join(sd, "resume_state.json"), "r", encoding="utf-8", errors="replace") as fh:
                        pid = int((json.load(fh) or {}).get("lastParentPid") or 0)
                except (OSError, ValueError, TypeError, AttributeError):
                    pid = 0
                if pid <= 0:
                    continue
                for fn in ("active_keyword.json", "active_todos.json"):
                    try:
                        with open(os.path.join(sd, fn), "r", encoding="utf-8", errors="replace") as fh:
                            cid = str((json.load(fh) or {}).get("convId") or "").strip()
                        if cid:
                            pid_to_cid[pid] = cid
                            break
                    except (OSError, ValueError, TypeError, AttributeError):
                        pass
        except OSError:
            pass
    return by_id, by_cwd, pid_to_cid


def load_codex_titles(home):
    ch = os.environ.get("CODEX_HOME", "").strip() or os.path.join(home, ".codex")
    by_id, by_cwd = {}, {}
    idx = os.path.join(ch, "session_index.jsonl")
    if os.path.isfile(idx):
        try:
            for ln in read_tail_lines(idx, 262144):
                try:
                    obj = json.loads(ln)
                except ValueError:
                    continue
                if isinstance(obj, dict) and obj.get("id"):
                    t = clean_title(obj.get("thread_name") or obj.get("title"))
                    if t:
                        by_id[str(obj["id"])] = t
        except OSError:
            pass
    for db_fp in sorted(glob.glob(os.path.join(ch, "state_*.sqlite")), reverse=True)[:1]:
        conn = None
        try:
            conn = ro_sqlite(db_fp)
            for sid, cwd, nm, title in conn.execute("SELECT id, cwd, name, title FROM threads ORDER BY updated_at DESC LIMIT 80"):
                t = by_id.get(str(sid)) or clean_title(nm) or clean_title(title)
                if not t:
                    continue
                if sid and str(sid) not in by_id:
                    by_id[str(sid)] = t
                rp = real(cwd)
                if rp and rp not in by_cwd:
                    by_cwd[rp] = t
        except (sqlite3.Error, OSError):
            pass
        finally:
            if conn:
                try:
                    conn.close()
                except sqlite3.Error:
                    pass
    return by_id, by_cwd


def load_claude_titles(home):
    root = os.path.join(os.environ.get("CLAUDE_CONFIG_DIR", "").strip() or os.path.join(home, ".claude"), "projects")
    by_id, by_cwd = {}, {}
    if not os.path.isdir(root):
        return by_id, by_cwd
    files = sorted(glob.glob(os.path.join(root, "*", "*.jsonl")), key=lambda p: os.path.getmtime(p), reverse=True)[:24]
    for fp in files:
        try:
            with open(fp, "rb") as fh:
                head = fh.readline(65536).decode("utf-8", "replace")
            tail = read_tail_lines(fp, 49152)
            sid, cwd = "", ""
            try:
                hobj = json.loads(head)
                sid = str(hobj.get("sessionId") or "")
                cwd = str(hobj.get("cwd") or "")
            except ValueError:
                pass
            title = ""
            for ln in reversed(tail):
                if '"custom-title"' not in ln and '"summary"' not in ln:
                    continue
                try:
                    obj = json.loads(ln)
                except ValueError:
                    continue
                if obj.get("type") == "custom-title" and obj.get("customTitle"):
                    title = clean_title(obj["customTitle"])
                    break
                if obj.get("type") == "summary" and obj.get("summary") and not title:
                    title = clean_title(obj["summary"])
            if title:
                if sid:
                    by_id[sid] = title
                rp = real(cwd)
                if rp and rp not in by_cwd:
                    by_cwd[rp] = title
        except OSError:
            continue
    return by_id, by_cwd


def load_omo_titles(home):
    by_id, by_cwd = {}, {}
    db_fp = os.path.join(home, ".local", "share", "opencode", "opencode.db")
    if os.path.isfile(db_fp):
        conn = None
        try:
            conn = ro_sqlite(db_fp)
            for sid, d, title in conn.execute("SELECT id, directory, title FROM session ORDER BY time_updated DESC LIMIT 60"):
                t = clean_title(title)
                if not t:
                    continue
                if sid:
                    by_id[str(sid)] = t
                rp = real(d)
                if rp and rp not in by_cwd:
                    by_cwd[rp] = t
        except (sqlite3.Error, OSError):
            pass
        finally:
            if conn:
                try:
                    conn.close()
                except sqlite3.Error:
                    pass
    return by_id, by_cwd


def main():
    raw_arg = sys.argv[1] if len(sys.argv) > 1 else "[]"
    try:
        items = json.loads(raw_arg)
    except ValueError:
        items = []
    if not isinstance(items, list) or not items:
        print("{}")
        return
    home = os.path.expanduser("~")
    home_norm = real(home)
    provs = {str(it.get("provider") or "").lower() for it in items if isinstance(it, dict)}
    cwd_counts = {}
    for it in items:
        if not isinstance(it, dict):
            continue
        k = (str(it.get("provider") or "").lower(), real(it.get("cwd") or ""))
        if k[1]:
            cwd_counts[k] = cwd_counts.get(k, 0) + 1
    agy = load_agy_titles(home) if "agy" in provs else ({}, {}, {})
    cdx = load_codex_titles(home) if "codex" in provs else ({}, {})
    cld = load_claude_titles(home) if "claude" in provs else ({}, {})
    omo = load_omo_titles(home) if "omo" in provs else ({}, {})
    out = {}
    for it in items:
        if not isinstance(it, dict):
            continue
        addr = str(it.get("address") or "").strip()
        prov = str(it.get("provider") or "").lower()
        cwd_norm = real(it.get("cwd") or "")
        is_home = bool(cwd_norm and home_norm and cwd_norm == home_norm)
        rid = resume_id_from_item(it)
        fg_pid = int(it.get("fgPid") or 0)
        status_title = clean_title(it.get("statusTitle"))
        allow_cwd = bool(cwd_norm) and not is_home and cwd_counts.get((prov, cwd_norm), 0) == 1
        title = ""
        if prov == "agy":
            by_id, by_cwd, pid_map = agy
            cid = rid or pid_map.get(fg_pid, "")
            if rid:
                title = by_id.get(rid, "") or status_title
            elif status_title:
                title = status_title
            elif cid:
                title = by_id.get(cid, "")
            elif allow_cwd:
                title = by_cwd.get(cwd_norm, "")
        elif prov == "codex":
            by_id, by_cwd = cdx
            title = by_id.get(rid, "") if rid else (status_title or (by_cwd.get(cwd_norm, "") if allow_cwd else ""))
        elif prov == "claude":
            by_id, by_cwd = cld
            title = by_id.get(rid, "") if rid else (status_title or (by_cwd.get(cwd_norm, "") if allow_cwd else ""))
        elif prov == "omo":
            by_id, by_cwd = omo
            title = by_id.get(rid, "") if rid else (status_title or (by_cwd.get(cwd_norm, "") if allow_cwd else ""))
        if addr and title:
            out[addr] = title
    print(json.dumps(out, ensure_ascii=False))


if __name__ == "__main__":
    main()
