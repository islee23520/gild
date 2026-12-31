#!/usr/bin/env python3
"""Privacy-safe guardrail, memfs count, and sanitizer helpers for `capabilities_memory.json`."""
from __future__ import annotations

import datetime, hashlib, json, math, os, re, tempfile  # noqa: E401
from typing import Final, Mapping, Optional, Tuple

import orchestration_focus as ofoc
from dag_orchestration import JsonMap, utc_now

MAX_LAST_PATHS: Final[int] = 8
MAX_LOADED_SKILLS: Final[int] = 16
MAX_SURFACE_READ_BYTES: Final[int] = 131072
MAX_NESTED_SCAN: Final[int] = 500
MAX_MEMFS_FILES_PER_CAT: Final[int] = 500
MAX_MEMFS_DEPTH: Final[int] = 4
MAX_MIRROR_BYTES: Final[int] = 65536
MAX_CLAIM_ITEMS: Final[int] = 200
MAX_RING_ENTRIES: Final[int] = 16
MAX_ITEMS_JSON_CHARS: Final[int] = 65536
VALID_LIFECYCLE_STATUSES: Final[Tuple[str, ...]] = ("due", "advised", "prepared", "unknown")
MEMFS_COUNT_KEYS: Final[Tuple[str, ...]] = ("system", "notes", "reference", "people", "skills", "facts", "agreements")
_MEMFS_DIR_CATS: Final[Tuple[str, ...]] = ("system", "notes", "reference", "people", "skills")
_SAFE_IDENT_RE: Final[re.Pattern[str]] = re.compile(r"^[A-Za-z0-9가-힣._:/-]{1,80}$")
_SAFE_PATH_RE: Final[re.Pattern[str]] = re.compile(r"^[A-Za-z0-9가-힣._/-]{1,120}$")
_ISO_TS_RE: Final[re.Pattern[str]] = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|\+00:00)\Z")
_HEX_SHA_RE: Final[re.Pattern[str]] = re.compile(r"^[0-9a-fA-F]{0,40}$")
_HEX16_RE: Final[re.Pattern[str]] = re.compile(r"^[0-9a-f]{16}\Z")
_WIN_DRIVE_RE: Final[re.Pattern[str]] = re.compile(r"^[A-Za-z]:")
_SECRET_TOKEN_RE: Final[re.Pattern[str]] = re.compile(r"(?:^|[/._:-])(?:gh[pousr]_|github_pat_|gl(?:pat|dt|rt|soat)-|[spr]k_(?:live|test)_|whsec_|sk-(?:ant-|proj-)?[A-Za-z0-9_-]{8,}|akia[0-9a-z]{12,}|asia[0-9a-z]{12,}|aiza[0-9a-z_-]{16,}|xox[baprs]-|xapp-|npm_[a-z0-9]{12,}|pypi-[a-z0-9_-]{12,}|eyj[a-z0-9_-]{10,}\.|bearer\b|basic\b)", re.IGNORECASE)


def _conv_surface_dir(conv_id: str) -> Optional[str]:
    cid, override = str(conv_id or "").strip(), os.environ.get("OMO_SURFACE_BASE", "").strip()
    if not cid or cid == "default" or (os.environ.get("PYTEST_CURRENT_TEST", "").strip() and not override): return None
    return os.path.join(override or os.path.join(tempfile.gettempdir(), "omo-native-surface"), hashlib.sha256(cid.encode("utf-8", errors="replace")).hexdigest()[:24])


def _read_surface_json_ro(conv_id: str, name: str) -> JsonMap:
    if not (cdir := _conv_surface_dir(conv_id)) or os.path.islink(path := os.path.join(cdir, f"{name}.json")) or not os.path.isfile(path): return {}
    try:
        with open(path, "r", encoding="utf-8") as fh: raw = fh.read(MAX_SURFACE_READ_BYTES + 1)
        if len(raw) > MAX_SURFACE_READ_BYTES: return {}
        return data if isinstance(data := json.loads(raw), dict) else {}
    except (OSError, ValueError, UnicodeDecodeError): return {}


def _safe_ident(raw: object, max_len: int = 80) -> str:  # noqa: OBJECT_OK
    if not isinstance(raw, str) or not raw or raw != raw.strip() or len(raw) > max_len or any(ord(c) < 32 or c in " \t\r\n=?#&" for c in raw): return ""
    if raw.startswith(("/", "\\", "~")) or _WIN_DRIVE_RE.match(raw) or _SECRET_TOKEN_RE.search(raw) or not _SAFE_IDENT_RE.match(raw) or any(p in ("", ".", "..") for p in raw.split("/")): return ""
    red = ofoc._redact_text(raw, limit=max_len + 16, fallback="")
    return raw if (red == raw and "<redacted>" not in red.lower()) else ""


def _safe_rel_path(raw: object) -> str:  # noqa: OBJECT_OK
    if not isinstance(raw, str) or not raw or raw != raw.strip() or len(raw) > 120 or any(ord(c) < 32 or c in " \t\r\n=?#&" for c in raw): return ""
    s = raw.replace("\\", "/")
    if s.startswith(("/", "~")) or _WIN_DRIVE_RE.match(s) or _SECRET_TOKEN_RE.search(s) or not _SAFE_PATH_RE.match(s) or any(p in ("", ".", "..") for p in s.split("/")): return ""
    red = ofoc._redact_text(s, limit=140, fallback="")
    return s if (red == s and "<redacted>" not in red.lower()) else ""


def _safe_iso_ts(raw: object) -> str:  # noqa: OBJECT_OK
    if not isinstance(raw, str) or raw != raw.strip() or len(raw) > 48 or not _ISO_TS_RE.match(raw): return ""
    try: datetime.datetime.fromisoformat(raw.replace("Z", "+00:00")); return raw
    except ValueError: return ""


def parse_iso_epoch(raw: object) -> Optional[float]:  # noqa: OBJECT_OK
    """Parse a strictly validated UTC ISO-8601 timestamp into epoch seconds."""
    if not (safe := _safe_iso_ts(raw)): return None
    try: return datetime.datetime.fromisoformat(safe.replace("Z", "+00:00")).timestamp()
    except (ValueError, OverflowError): return None


def is_newer_or_equal(cand_ts: object, prev_ts: object) -> bool:  # noqa: OBJECT_OK
    """Return True if `cand_ts` should overwrite `prev_ts` without resurrecting stale observations."""
    prev_ep = parse_iso_epoch(prev_ts)
    if prev_ep is None: return True
    cand_ep = parse_iso_epoch(cand_ts)
    return cand_ep is not None and cand_ep >= prev_ep


def _pos_int(raw: object) -> int: return int(raw) if isinstance(raw, int) and not isinstance(raw, bool) and raw > 0 else 0  # noqa: OBJECT_OK
def _clamp_int(raw: object, hi: int = 999999) -> int: return (hi if raw > hi else int(raw)) if (isinstance(raw, int) and not isinstance(raw, bool) and raw > 0) else 0  # noqa: OBJECT_OK
def _safe_hex16(raw: object) -> str: return raw.strip().lower() if (isinstance(raw, str) and _HEX16_RE.match(raw.strip().lower())) else ""  # noqa: OBJECT_OK


def workspace_hash(cwd: str) -> str:
    """Return opaque 16-hex SHA-256 hash of `realpath(cwd)` distinguishing worktrees without leaking paths."""
    if not (raw := str(cwd or "").strip()): return ""
    try: real = os.path.realpath(raw)
    except OSError: real = raw
    return hashlib.sha256(real.encode("utf-8", errors="replace")).hexdigest()[:16]


def sanitize_lifecycle_status(raw: object) -> str:  # noqa: OBJECT_OK
    """Allowlist `memfs.lifecycle_status` strictly to `due|advised|prepared|unknown`."""
    return low if (isinstance(raw, str) and (low := raw.strip().lower()) in VALID_LIFECYCLE_STATUSES) else "unknown"


def derive_lifecycle_status(reflection_due: bool, dream_overdue: bool, dream_advised: bool, persona_prepared: bool) -> str:
    """Derive factual memfs lifecycle status without fabricating `running` or `completed`."""
    return "prepared" if persona_prepared else ("due" if reflection_due else ("advised" if dream_advised else ("due" if dream_overdue else "unknown")))


def sanitize_memfs_counts(raw: object) -> JsonMap:  # noqa: OBJECT_OK
    """Sanitize memfs category counts strictly to bounded non-negative integers."""
    src = raw if isinstance(raw, Mapping) else {}
    return {k: _clamp_int(src.get(k), 9999) for k in MEMFS_COUNT_KEYS}


def _count_md_bounded(root: str) -> int:
    if not root or os.path.islink(root) or not os.path.isdir(root): return 0
    count, base_depth, stack = 0, root.rstrip(os.sep).count(os.sep), [(root, 0)]
    while stack and count < MAX_MEMFS_FILES_PER_CAT:
        cur, depth = stack.pop()
        if depth > MAX_MEMFS_DEPTH: continue
        try:
            with os.scandir(cur) as it:
                for ent in it:
                    if ent.name.startswith(".") or ent.is_symlink(): continue
                    if ent.is_file(follow_symlinks=False) and ent.name.endswith(".md"):
                        count += 1
                        if count >= MAX_MEMFS_FILES_PER_CAT: break
                    elif ent.is_dir(follow_symlinks=False) and depth < MAX_MEMFS_DEPTH and (ent.path.rstrip(os.sep).count(os.sep) - base_depth) <= MAX_MEMFS_DEPTH:
                        stack.append((ent.path, depth + 1))
        except OSError: continue
    return count


def _count_agreements_bounded(repo_dir: str) -> int:
    path = os.path.join(repo_dir, "system", "agreements.md")
    if not repo_dir or os.path.islink(path) or not os.path.isfile(path): return 0
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as fh: text = fh.read(MAX_ITEMS_JSON_CHARS)
    except OSError: return 0
    lines, cnt = text.splitlines(), 0
    in_fm, idx = (True, 1) if (lines and lines[0].strip() == "---") else (False, 0)
    while idx < len(lines) and cnt < 999:
        stripped = lines[idx].strip(); idx += 1
        if in_fm:
            if stripped == "---": in_fm = False
            continue
        if stripped.startswith("- ") and len(stripped) > 2: cnt += 1
    return cnt


def collect_memfs_counts(repo_dir: str) -> JsonMap:
    """Count markdown files and agreements in a memfs repo with bounded walk and zero filenames/PII."""
    base = str(repo_dir or "").strip()
    if not base or os.path.islink(base) or not os.path.isdir(base): return {k: 0 for k in MEMFS_COUNT_KEYS}
    out: JsonMap = {cat: _count_md_bounded(os.path.join(base, cat)) for cat in _MEMFS_DIR_CATS}
    out["facts"], out["agreements"] = _count_md_bounded(os.path.join(base, "notes", "facts")), _count_agreements_bounded(base)
    return out


def _read_conv_doc(conv_id: str, name: str) -> JsonMap:
    d = _read_surface_json_ro(conv_id, name)
    return {} if ("convId" in d and (not isinstance(d.get("convId"), str) or d["convId"] != conv_id)) else d


def _parse_claim_flags_count(cf: Mapping[str, object]) -> int:  # noqa: OBJECT_OK
    raw_ij = cf.get("items_json")
    if isinstance(raw_ij, str) and raw_ij.strip() and len(raw_ij) <= MAX_ITEMS_JSON_CHARS:
        try: parsed = json.loads(raw_ij); return min(MAX_CLAIM_ITEMS, len(parsed)) if isinstance(parsed, list) else 0
        except (ValueError, TypeError): return 0
    return min(MAX_CLAIM_ITEMS, len(raw_ij)) if isinstance(raw_ij, list) else 0


def _doom_loop_streak(ring: Mapping[str, object]) -> Tuple[int, bool]:  # noqa: OBJECT_OK
    has_adv = isinstance(ring.get("advised_fp"), str) and bool(ring["advised_fp"].strip())
    last_step, raw_entries = _clamp_int(ring.get("last_edit_step")), ring.get("entries")
    max_s, cur_s, prev_fp = 0, 0, ""
    if isinstance(raw_entries, list):
        for item in raw_entries[-MAX_RING_ENTRIES:]:
            if not isinstance(item, Mapping): cur_s, prev_fp = 0, ""; continue
            raw_es = item.get("edit_step")
            if raw_es is not None and not isinstance(raw_es, bool):
                try:
                    if int(str(raw_es).strip()) < last_step: cur_s, prev_fp = 0, ""; continue
                except ValueError: pass
            fp = item["fp"] if isinstance(item.get("fp"), str) else ""
            if not fp: cur_s, prev_fp = 0, ""; continue
            cur_s, prev_fp = (cur_s + 1, fp) if fp == prev_fp else (1, fp)
            if cur_s > max_s: max_s = cur_s
    return min(99, max_s), bool(max_s >= 3 or has_adv)


def _count_nested_pending(cdir: str) -> int:
    qdir = os.path.join(cdir, "nested_q")
    if os.path.islink(qdir) or not os.path.isdir(qdir): return 0
    cnt, scanned = 0, 0
    try:
        with os.scandir(qdir) as it:
            for ent in it:
                scanned += 1
                if scanned > MAX_NESTED_SCAN: break
                if ent.name.endswith(".json") and not ent.is_symlink() and ent.is_file(follow_symlinks=False): cnt += 1
    except OSError: return cnt
    return min(MAX_NESTED_SCAN, cnt)


def sanitize_guardrails(raw: object) -> Optional[JsonMap]:  # noqa: OBJECT_OK
    """Sanitize `guardrails` strictly to bounded ints, booleans, and UTC ISO timestamp."""
    if not isinstance(raw, Mapping): return None
    cu, da, sa = (raw.get("claim_unverified") is True), (raw.get("doom_loop_active") is True), (raw.get("stale_guard_active") is True)
    return {
        "claim_flagged_count": _clamp_int(raw.get("claim_flagged_count"), MAX_CLAIM_ITEMS), "claim_unverified": cu,
        "edit_verify_pending": raw.get("edit_verify_pending") is True, "edit_debt_files": _clamp_int(raw.get("edit_debt_files"), 999),
        "doom_loop_max_streak": _clamp_int(raw.get("doom_loop_max_streak"), 99), "doom_loop_active": da,
        "stale_guard_active": sa, "nested_pending": _clamp_int(raw.get("nested_pending"), MAX_NESTED_SCAN),
        "compaction_epoch": _clamp_int(raw.get("compaction_epoch"), 99999), "alert_count": int(cu) + int(da) + int(sa),
        "observed_at": _safe_iso_ts(raw.get("observed_at")),
    }


def collect_guardrails(
    conv_id: str, pre_clear_claim_flags: Optional[Mapping[str, object]] = None,  # noqa: OBJECT_OK
    *, observed_at: Optional[str] = None,
) -> JsonMap:
    """Collect privacy-safe per-conversation guardrail counters (zero prose/paths/commands)."""
    cid, now = str(conv_id or "").strip(), (_safe_iso_ts(observed_at) if observed_at else "") or utc_now()
    if not (cdir := _conv_surface_dir(cid)): return sanitize_guardrails({"observed_at": now}) or {}
    cf = pre_clear_claim_flags if isinstance(pre_clear_claim_flags, Mapping) else _read_conv_doc(cid, "claim_flags")
    if "convId" in cf and (not isinstance(cf.get("convId"), str) or cf["convId"] != cid): cf = {}
    claim_cnt, ev = _parse_claim_flags_count(cf), _read_conv_doc(cid, "edit_verify_state")
    ce_step, ver_step, ep = _clamp_int(ev.get("code_edit_step")), _clamp_int(ev.get("last_verified_step")), ev.get("edited_paths")
    edit_pending = bool(ce_step > 0 and ce_step > ver_step)
    streak, doom_active = _doom_loop_streak(_read_conv_doc(cid, "tool_fail_ring"))
    raw: JsonMap = {
        "claim_flagged_count": claim_cnt, "claim_unverified": claim_cnt > 0,
        "edit_verify_pending": edit_pending, "edit_debt_files": min(999, len(ep)) if (edit_pending and isinstance(ep, list)) else 0,
        "doom_loop_max_streak": streak, "doom_loop_active": doom_active,
        "stale_guard_active": _read_conv_doc(cid, "stale_restart_guard").get("active") is True,
        "nested_pending": _count_nested_pending(cdir), "compaction_epoch": _clamp_int(_read_conv_doc(cid, "resume_state").get("compactionEpoch"), 99999),
        "observed_at": now,
    }
    return sanitize_guardrails(raw) or {}


def _fmt_utc_mtime(mt: float) -> str:
    if not (math.isfinite(mt) and mt > 0.0): return ""
    try: return datetime.datetime.fromtimestamp(mt, datetime.timezone.utc).isoformat()
    except (OSError, ValueError, OverflowError): return ""
def _obs_of(doc: Mapping[str, object], key: str) -> str: return str(doc[key].get("observed_at") or "") if isinstance(doc.get(key), dict) else ""  # noqa: OBJECT_OK
def _doc_obs_at(doc: Mapping[str, object]) -> str:  # noqa: OBJECT_OK
    best_ts, best_ep = "", -1.0
    for cand in (doc.get("updated_at"), _obs_of(doc, "modes"), _obs_of(doc, "capabilities"), _obs_of(doc, "memfs"), _obs_of(doc, "guardrails")):
        ep = parse_iso_epoch(cand)
        if ep is not None and ep > best_ep: best_ep, best_ts = ep, str(cand)
    return best_ts
def _doc_ws_hash(prev: Optional[JsonMap]) -> str:
    if not isinstance(prev, dict): return ""
    pcwd = prev["cwd"] if (isinstance(prev.get("cwd"), str) and prev["cwd"].strip()) else ""
    return _safe_hex16(prev.get("workspace_hash")) or (workspace_hash(pcwd) if pcwd else "")
def _dump_bounded(doc: JsonMap) -> Optional[str]:
    text = json.dumps(doc, indent=2, ensure_ascii=False) + "\n"
    if len(text.encode("utf-8")) <= MAX_MIRROR_BYTES: return text
    caps, mem = (doc.get("capabilities") if isinstance(doc.get("capabilities"), dict) else {}), (doc.get("memfs") if isinstance(doc.get("memfs"), dict) else {})
    if isinstance(caps.get("recent_events"), list): caps["recent_events"] = caps["recent_events"][-4:]
    if isinstance(mem.get("kibitz"), dict) and isinstance(mem["kibitz"].get("last_paths"), list): mem["kibitz"]["last_paths"] = mem["kibitz"]["last_paths"][-2:]
    if isinstance(caps.get("by_role"), dict) and isinstance(caps["by_role"].get("skill_catalog"), dict) and isinstance(caps["by_role"]["skill_catalog"].get("loaded_skills"), list): caps["by_role"]["skill_catalog"]["loaded_skills"] = caps["by_role"]["skill_catalog"]["loaded_skills"][-8:]
    compact = json.dumps(doc, separators=(",", ":"), ensure_ascii=False) + "\n"
    return compact if len(compact.encode("utf-8")) <= MAX_MIRROR_BYTES else None
def _parse_external_mcp_call(tool_name: str, args: Mapping[str, str], disc_servers: Mapping[str, object]) -> Tuple[str, str]:  # noqa: OBJECT_OK
    if tool_name == "call_mcp_tool": srv, short = str(args.get("ServerName") or "").strip(), str(args.get("ToolName") or "").strip()
    elif tool_name.startswith("mcp_"):
        rest = tool_name[4:]
        srv, short = next(((c, rest[len(c) + 1:]) for c in sorted(disc_servers.keys(), key=len, reverse=True) if rest.startswith(c + "_")), ("", ""))
    else: return "", ""
    return (srv, short) if (srv and short and srv in disc_servers and not srv.startswith(("omo-native_", "omo-bundle_"))) else ("", "")


def is_advised_dream_fresh(repo_dir: str, dream_hrs: float) -> bool:
    """Return True if sibling `advised.json` records a `dream_ts` within `dream_hrs` hours."""
    adv_p = os.path.join(os.path.dirname(repo_dir), "advised.json") if repo_dir else ""
    if not adv_p or os.path.islink(adv_p) or not os.path.isfile(adv_p): return False
    try:
        with open(adv_p, "r", encoding="utf-8", errors="replace") as fh: raw = json.loads(fh.read(4096))
        ts = raw.get("dream_ts") if isinstance(raw, dict) else None
        if not isinstance(ts, (int, float)) or isinstance(ts, bool): return False
        tval, age = float(ts), datetime.datetime.now(datetime.timezone.utc).timestamp() - float(ts)
        return math.isfinite(tval) and tval > 0.0 and 0.0 <= age < (dream_hrs * 3600.0)
    except (OSError, ValueError, OverflowError): return False
