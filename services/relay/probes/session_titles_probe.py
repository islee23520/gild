import glob
import json
import os
from datetime import datetime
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
AGY_TITLE_PFX_RE = re.compile(r"^(?:Antigravity\s+CLI|Antigravity)\s*[·•-]\s*", re.I)
STEP_META_RE = re.compile(r"^\s*(?:Created At|Completed At|Duration):")
ASK_ANSWER_RE = re.compile(r"^A\d+:")
ASK_SETTLED_RE = re.compile(
    r"^(?:Answers?:|User (?:answered|cancelled|canceled|declined|dismissed)|Question (?:cancelled|canceled)|The user (?:cancelled|canceled|declined))",
    re.I | re.M,
)
TOOL_RES_RE = re.compile(r"^(?:Command exited|Showing lines|Edited |Created file|Wrote |Deleted |Tool (?:output|result)|Error:|MCP )", re.I)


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


def norm_agy_title_key(raw):
    s = AGY_TITLE_PFX_RE.sub("", str(raw or "").strip()).strip()
    return clean_title(s).lower()


def _strip_step_meta(content):
    if not isinstance(content, str) or not content.strip():
        return ""
    lines, idx = content.splitlines(), 0
    while idx < len(lines) and STEP_META_RE.match(lines[idx]):
        idx += 1
    return "\n".join(lines[idx:]).strip()


def _is_skippable_generic(rec):
    if rec.get("tool_call_id") or rec.get("tool_name") or rec.get("call_id") or rec.get("media"):
        return False
    raw = rec.get("content")
    if not isinstance(raw, str):
        return True
    body = _strip_step_meta(raw)
    return not (body and (ASK_ANSWER_RE.match(body) or ASK_SETTLED_RE.match(body) or TOOL_RES_RE.match(body)))


def _read_tail_bytes_meta(fp, max_bytes=12582912):
    sz = os.path.getsize(fp)
    trunc = bool(max_bytes and max_bytes > 0 and sz > max_bytes)
    with open(fp, "rb") as fh:
        if trunc:
            fh.seek(sz - max_bytes)
            fh.readline()
        return fh.read().splitlines(), trunc


def _ingest_full_step(raw, target_si, out):
    if not raw.strip().startswith(b"{"):
        return
    try:
        obj = json.loads(raw.decode("utf-8", "replace"))
    except (ValueError, UnicodeDecodeError):
        return
    if not isinstance(obj, dict) or obj.get("step_index") != target_si:
        return
    if isinstance(obj.get("content"), str):
        out["content"] = obj["content"]
    if isinstance(obj.get("tool_calls"), list):
        out["tool_calls"] = obj["tool_calls"]


def _load_full_step(logs_dir, step_index, need_content, need_tools):
    fp = os.path.join(logs_dir, "transcript_full.jsonl")
    if not (isinstance(step_index, int) and (need_content or need_tools) and os.path.isfile(fp)):
        return {}
    found = {}
    try:
        raw_lines, trunc = _read_tail_bytes_meta(fp, 12582912)
        for raw in raw_lines:
            _ingest_full_step(raw, step_index, found)
        missing = (need_content and "content" not in found) or (need_tools and "tool_calls" not in found)
        if trunc and missing:
            fb = {}
            with open(fp, "rb") as fh:
                for raw in fh:
                    _ingest_full_step(raw, step_index, fb)
            for k, v in fb.items():
                found.setdefault(k, v)
    except OSError:
        return found
    return found


def is_agy_turn_settled(agy_dir, cid):
    if not agy_dir or not cid:
        return False
    logs_dir = os.path.join(agy_dir, "brain", str(cid), ".system_generated", "logs")
    tp = os.path.join(logs_dir, "transcript.jsonl")
    if not os.path.isfile(tp):
        return False
    try:
        lines = read_tail_lines(tp, 4194304)
    except OSError:
        return False
    records = []
    for raw in lines:
        s = raw.strip()
        if not s.startswith("{"):
            continue
        try:
            obj = json.loads(s)
        except ValueError:
            continue
        if not isinstance(obj, dict):
            continue
        si = obj.get("step_index")
        if isinstance(si, int) and records and isinstance(records[-1].get("step_index"), int) and si <= records[-1]["step_index"]:
            while records and isinstance(records[-1].get("step_index"), int) and records[-1]["step_index"] >= si:
                if records[-1].get("step_index") == si and records[-1] == obj:
                    obj = None
                    break
                records.pop()
            if obj is None:
                continue
        records.append(obj)
    unresolved_ask = False
    last_non_sys = None
    for rec in records:
        rtype = str(rec.get("type") or "").strip().upper()
        if rtype == "SYSTEM_MESSAGE":
            continue
        if rtype == "GENERIC":
            raw_c = rec.get("content")
            body = _strip_step_meta(raw_c) if isinstance(raw_c, str) else ""
            if body and (ASK_ANSWER_RE.match(body) or ASK_SETTLED_RE.match(body)):
                unresolved_ask = False
            if _is_skippable_generic(rec):
                continue
        last_non_sys = rec
        if rtype == "USER_INPUT":
            unresolved_ask = False
        elif rtype == "PLANNER_RESPONSE":
            tcs = rec.get("tool_calls")
            if isinstance(tcs, list) and any(isinstance(tc, dict) and str(tc.get("name") or "") == "ask_question" for tc in tcs):
                unresolved_ask = True
    if not last_non_sys or unresolved_ask:
        return False
    if str(last_non_sys.get("type") or "").strip().upper() != "PLANNER_RESPONSE":
        return False
    tcs = last_non_sys.get("tool_calls")
    if isinstance(tcs, list) and len(tcs) > 0:
        return False
    content = last_non_sys.get("content")
    tf = last_non_sys.get("truncated_fields") or []
    need_content = "content" in tf
    need_tools = "tool_calls" in tf
    if need_content or need_tools:
        found = _load_full_step(logs_dir, last_non_sys.get("step_index"), need_content, need_tools)
        if need_tools:
            if "tool_calls" not in found:
                return False
            tcs = found["tool_calls"]
        if need_content and "content" in found:
            content = found["content"]
    if isinstance(tcs, list) and len(tcs) > 0:
        return False
    if need_tools and not isinstance(tcs, list):
        return False
    return bool(str(content or "").strip())


def parse_ts_ms(val):
    if val is None or val == "":
        return 0
    if isinstance(val, (int, float)):
        n = float(val)
        return int(n * 1000) if 0 < n < 1e11 else int(n)
    s = str(val).strip()
    if not s:
        return 0
    try:
        n = float(s)
        return int(n * 1000) if 0 < n < 1e11 else int(n)
    except ValueError:
        pass
    try:
        return int(datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp() * 1000)
    except ValueError:
        return 0


def agy_transcript_mtime_ms(agy_dir, cid):
    if not agy_dir or not cid:
        return 0
    tp = os.path.join(agy_dir, "brain", str(cid), ".system_generated", "logs", "transcript.jsonl")
    try:
        return int(os.path.getmtime(tp) * 1000) if os.path.isfile(tp) else 0
    except OSError:
        return 0


def load_agy_titles(home, extra_rids=None):
    agy_dir = os.environ.get("AGY_DATA_DIR", "").strip() or os.path.join(home, ".gemini", "antigravity-cli")
    db_path = os.path.join(agy_dir, "conversation_summaries.db")
    by_id, by_cwd, cid_by_cwd, cid_by_title, status_by_id, updated_by_id = {}, {}, {}, {}, {}, {}
    if os.path.isfile(db_path):
        conn = None
        try:
            conn = ro_sqlite(db_path)
            has_status = True
            try:
                rows = conn.execute(
                    "SELECT conversation_id, title, workspace_uris, status, last_modified_time FROM conversation_summaries "
                    "WHERE killed = 0 AND non_top_level = 0 AND (parent_conversation_id = '' OR parent_conversation_id IS NULL) "
                    "ORDER BY last_modified_time DESC LIMIT 120"
                ).fetchall()
            except sqlite3.OperationalError:
                has_status = False
                rows = [
                    (cid, title, uris_raw, "", "")
                    for cid, title, uris_raw in conn.execute(
                        "SELECT conversation_id, title, workspace_uris FROM conversation_summaries "
                        "WHERE killed = 0 AND non_top_level = 0 AND (parent_conversation_id = '' OR parent_conversation_id IS NULL) "
                        "ORDER BY last_modified_time DESC LIMIT 120"
                    ).fetchall()
                ]
            for cid, title, uris_raw, db_status, lmt in rows:
                if not cid:
                    continue
                cid_s = str(cid)
                if has_status and cid_s not in status_by_id:
                    status_by_id[cid_s] = str(db_status or "").strip()
                if cid_s not in updated_by_id:
                    updated_by_id[cid_s] = parse_ts_ms(lmt)
                t = clean_title(title)
                if t:
                    by_id[cid_s] = t
                    tk = norm_agy_title_key(title)
                    if tk and tk not in cid_by_title:
                        cid_by_title[tk] = cid_s
                try:
                    for u in json.loads(uris_raw or "[]"):
                        rp = real(parse_file_uri(u))
                        if rp:
                            if rp not in cid_by_cwd:
                                cid_by_cwd[rp] = cid_s
                            if t and rp not in by_cwd:
                                by_cwd[rp] = t
                except (ValueError, TypeError):
                    pass
            if extra_rids:
                for rid in extra_rids:
                    if not rid or rid in status_by_id:
                        continue
                    try:
                        if has_status:
                            row = conn.execute(
                                "SELECT title, status, last_modified_time FROM conversation_summaries WHERE conversation_id = ? LIMIT 1",
                                (rid,),
                            ).fetchone()
                        else:
                            row = conn.execute(
                                "SELECT title, '', '' FROM conversation_summaries WHERE conversation_id = ? LIMIT 1",
                                (rid,),
                            ).fetchone()
                        if row:
                            t = clean_title(row[0])
                            if t and rid not in by_id:
                                by_id[rid] = t
                            if has_status:
                                status_by_id[rid] = str(row[1] or "").strip()
                            if rid not in updated_by_id:
                                updated_by_id[rid] = parse_ts_ms(row[2])
                    except sqlite3.Error:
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
    return by_id, by_cwd, pid_to_cid, cid_by_cwd, cid_by_title, status_by_id, updated_by_id, agy_dir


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
    with_status = "--with-status" in sys.argv[2:]
    try:
        items = json.loads(raw_arg)
    except ValueError:
        items = []
    if not isinstance(items, list) or not items:
        print(json.dumps({"titles": {}, "statuses": {}}) if with_status else "{}")
        return
    home = os.path.expanduser("~")
    home_norm = real(home)
    provs = {str(it.get("provider") or "").lower() for it in items if isinstance(it, dict)}
    cwd_counts = {}
    agy_rids = set()
    for it in items:
        if not isinstance(it, dict):
            continue
        prov_k = str(it.get("provider") or "").lower()
        k = (prov_k, real(it.get("cwd") or ""))
        if k[1]:
            cwd_counts[k] = cwd_counts.get(k, 0) + 1
        if prov_k == "agy":
            rid_k = resume_id_from_item(it)
            if rid_k:
                agy_rids.add(rid_k)
    agy = load_agy_titles(home, agy_rids) if "agy" in provs else ({}, {}, {}, {}, {}, {}, {}, "")
    cdx = load_codex_titles(home) if "codex" in provs else ({}, {})
    cld = load_claude_titles(home) if "claude" in provs else ({}, {})
    omo = load_omo_titles(home) if "omo" in provs else ({}, {})
    out = {}
    statuses = {}
    settled_cache = {}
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
            by_id, by_cwd, pid_map, cid_by_cwd, cid_by_title, status_by_id, updated_by_id, agy_dir = agy
            cid = rid or pid_map.get(fg_pid, "")
            if rid:
                title = by_id.get(rid, "") or status_title
            elif status_title:
                title = status_title
            elif cid:
                title = by_id.get(cid, "")
            elif allow_cwd:
                title = by_cwd.get(cwd_norm, "")
            if with_status and addr:
                st_key = norm_agy_title_key(it.get("statusTitle"))
                resolved_cid = (
                    rid
                    or pid_map.get(fg_pid, "")
                    or (cid_by_title.get(st_key, "") if st_key else "")
                    or (cid_by_cwd.get(cwd_norm, "") if allow_cwd else "")
                )
                if resolved_cid and resolved_cid in status_by_id:
                    db_status = status_by_id.get(resolved_cid, "")
                    if db_status == "CASCADE_RUN_STATUS_IDLE":
                        if resolved_cid not in settled_cache:
                            settled_cache[resolved_cid] = is_agy_turn_settled(agy_dir, resolved_cid)
                        turn_settled = settled_cache[resolved_cid]
                    else:
                        turn_settled = False
                    updated_ms = max(updated_by_id.get(resolved_cid, 0), agy_transcript_mtime_ms(agy_dir, resolved_cid))
                    statuses[addr] = {"dbStatus": db_status, "turnSettled": turn_settled, "updatedMs": updated_ms}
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
    if with_status:
        print(json.dumps({"titles": out, "statuses": statuses}, ensure_ascii=False))
    else:
        print(json.dumps(out, ensure_ascii=False))


if __name__ == "__main__":
    main()
