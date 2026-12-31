#!/usr/bin/env python3
"""Pure-stdlib quota aging, pace marker, silent-when-healthy trust pill, and priority packer."""
from __future__ import annotations

import datetime, hashlib, json, math, os, re, time, unicodedata  # noqa: E401
from typing import Dict, List, Mapping, Optional, Tuple, Union

ESC = "\u001b["
RESET, DIM, GREEN, YELLOW, RED, CYAN, MAGENTA = ESC + "0m", ESC + "2m", ESC + "32m", ESC + "33m", ESC + "31m", ESC + "36m", ESC + "35m"
ANSI_RE, _ISO_FRAC_RE, _NUM_RE = re.compile(r"\x1b\[[0-9;]*m"), re.compile(r"\.\d+"), re.compile(r"^[+-]?\d+(?:\.\d+)?$")
_HEX_RE = re.compile(r"^[0-9a-fA-F]{0,40}\Z")
PIPE_SEP, DOT_SEP = f" {DIM}│{RESET} ", f" {DIM}·{RESET} "
MAX_CAP_BYTES = 32768
WINDOW_DURATION_SEC: Dict[str, float] = {"5h": 18000.0, "7d": 604800.0, "weekly": 604800.0}
PARKED_STATUSES = frozenset({"paused", "parked", "waiting", "suspended"})

JsonVal = Union[None, bool, int, float, str, list, dict]
JsonMap = Dict[str, JsonVal]


def _no_color() -> bool: return bool(os.environ.get("NO_COLOR", "").strip()) or os.environ.get("TERM", "") == "dumb"
def _strip_ansi(text: str) -> str: return ANSI_RE.sub("", text)
def _is_fin(val: object) -> bool: return isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(float(val))  # noqa: OBJECT_OK
def _nonneg_int(val: object) -> int: return int(val) if isinstance(val, int) and not isinstance(val, bool) and val >= 0 else 0  # noqa: OBJECT_OK


def _char_width(ch: str) -> int:
    if ch < "\x7f": return 0 if ch < " " else 1
    if unicodedata.combining(ch) or unicodedata.category(ch) in ("Mn", "Me", "Cf"): return 0
    return 2 if unicodedata.east_asian_width(ch) in ("W", "F") else 1


def _vis_width(text: str) -> int: return sum(_char_width(ch) for ch in _strip_ansi(text))


def _vis_trunc(text: str, max_cols: int) -> str:
    limit = max(1, int(max_cols))
    if _vis_width(text) <= limit: return text
    out: List[str] = []
    vis, i, n = 0, 0, len(text)
    while i < n:
        m = ANSI_RE.match(text, i) if text[i] == "\x1b" else None
        if m: out.append(m.group(0)); i = m.end(); continue
        cw = _char_width(text[i])
        if vis + cw > limit - 1: break
        out.append(text[i]); vis += cw; i += 1
    out.append("…" + (RESET if "\x1b[" in "".join(out) else ""))
    return "".join(out)


def parse_epoch(val: object) -> Optional[float]:  # noqa: OBJECT_OK
    """Parse Unix epoch (s or ms), numeric string, or ISO-8601 timestamp into UTC seconds."""
    if isinstance(val, (int, float)) and not isinstance(val, bool):
        num = float(val)
        return ((num / 1000.0) if num > 1e12 else (num if num > 0 else None)) if math.isfinite(num) else None
    text = val.strip() if isinstance(val, str) else ""
    if not text: return None
    if _NUM_RE.match(text):
        num = float(text)
        return ((num / 1000.0) if num > 1e12 else (num if num > 0 else None)) if math.isfinite(num) else None
    try:
        dt = datetime.datetime.fromisoformat(_ISO_FRAC_RE.sub("", text[:-1] + "+00:00" if text[-1] in ("Z", "z") else text))
        ts = (dt.replace(tzinfo=datetime.timezone.utc) if dt.tzinfo is None else dt).timestamp()
        return ts if (math.isfinite(ts) and ts > 0) else None
    except ValueError: return None


def window_seconds_for(label: str, window_minutes: Optional[float] = None) -> Optional[float]:
    """Resolve quota window duration in seconds from label/bucket key or Codex `window_minutes`."""
    if window_minutes is not None and _is_fin(window_minutes) and float(window_minutes) > 0.0: return float(window_minutes) * 60.0
    k = str(label or "").strip().lower()
    if k in WINDOW_DURATION_SEC: return WINDOW_DURATION_SEC[k]
    return 18000.0 if (k.endswith(("-5h", "_5h")) or k == "five_hour") else (604800.0 if (k.endswith(("-weekly", "-7d", "_weekly", "_7d")) or k == "seven_day") else None)


def aged_reset_seconds(entry: Mapping[str, JsonVal], cache_ts: Optional[float] = None, now: Optional[float] = None) -> Optional[float]:
    """Return aged `reset_in_seconds`, preferring absolute `reset_time`/`resets_at` over elapsed delta."""
    cur_now = time.time() if now is None else float(now)
    for key in ("reset_time", "resets_at", "resetsAt"):
        if (ep := parse_epoch(entry.get(key))) is not None: return max(0.0, ep - cur_now)
    raw_ris = entry.get("reset_in_seconds")
    if not _is_fin(raw_ris): return None
    elapsed = max(0.0, cur_now - float(cache_ts)) if (cache_ts is not None and math.isfinite(float(cache_ts)) and float(cache_ts) > 0.0) else 0.0
    return max(0.0, float(raw_ris) - elapsed)


def render_paced_bar(
    rem_pct: int, width: int = 5, color_code: str = "", reset_in_sec: Optional[float] = None,
    window_sec: Optional[float] = None, show_pace: bool = True, pace_unicode: bool = False,
) -> str:
    """Render a remaining-quota bar with an optional interior pace tick (`|` default, `┊` opt-in)."""
    if width <= 0: return ""
    clamped = max(0, min(100, int(rem_pct)))
    filled = max(0, min(width, int(clamped * width / 100.0 + 0.5)))
    tick_idx, ideal_rem = -1, 0.0
    if show_pace and width >= 4 and window_sec is not None and _is_fin(window_sec) and float(window_sec) > 0.0 and reset_in_sec is not None and _is_fin(reset_in_sec) and 0.0 < float(reset_in_sec) < float(window_sec):
        ideal_rem = max(0.0, min(1.0, float(reset_in_sec) / float(window_sec)))
        cand = int(ideal_rem * width)
        if 0 < cand < width - 1: tick_idx = cand
    glyph = "┊" if pace_unicode else "|"
    if _no_color():
        cells = list(("█" * filled) + ("░" * (width - filled)))
        if tick_idx >= 0: cells[tick_idx] = glyph
        return "".join(cells)
    col = color_code or (RED if clamped < 20 else (YELLOW if clamped < 50 else GREEN))
    if tick_idx < 0:
        f_str, e_str = "█" * filled, "░" * (width - filled)
        return (f"{col}{f_str}{RESET}" if f_str else "") + (f"{DIM}{e_str}{RESET}" if e_str else "")
    rem_frac = clamped / 100.0
    t_col = RED if rem_frac < ideal_rem - 0.25 else (YELLOW if rem_frac < ideal_rem - 0.10 else DIM)
    return "".join(f"{t_col}{glyph}{RESET}" if i == tick_idx else (f"{col}█{RESET}" if i < filled else f"{DIM}░{RESET}") for i in range(width))


def surface_base() -> str:
    """Resolve `omo-native-surface` base directory using env vars without importing `tempfile`."""
    if (b := os.environ.get("OMO_SURFACE_BASE", "").strip()): return b
    tdir = next((os.environ.get(k, "").strip() for k in ("TMPDIR", "TEMP", "TMP") if os.environ.get(k, "").strip()), "")
    if not tdir:
        import tempfile  # noqa: PLC0415
        tdir = tempfile.gettempdir()
    return os.path.join(tdir, "omo-native-surface")


def read_json_bounded(path: str, max_bytes: int = MAX_CAP_BYTES) -> Optional[JsonMap]:
    """Read a non-symlink JSON object file strictly bounded to `max_bytes`."""
    if not path or os.path.islink(path) or not os.path.isfile(path): return None
    try:
        with open(path, "rb") as fh:
            if os.fstat(fh.fileno()).st_size > max_bytes: return None
            raw = fh.read(max_bytes + 1)
        if len(raw) > max_bytes: return None
        doc = json.loads(raw.decode("utf-8", errors="strict"))
        return doc if isinstance(doc, dict) else None
    except (OSError, ValueError, TypeError, UnicodeDecodeError): return None


def load_capabilities_doc(conv_id: str) -> Optional[JsonMap]:
    """Load bounded `capabilities_memory.json` (`<= 32 KiB`) matching `conv_id` and `schemaVersion == 1`."""
    cid = str(conv_id or "").strip()
    if not cid: return None
    cdir = os.path.join(surface_base(), hashlib.sha256(cid.encode("utf-8", errors="replace")).hexdigest()[:24])
    doc = read_json_bounded(os.path.join(cdir, "capabilities_memory.json"), MAX_CAP_BYTES)
    return doc if (doc and doc.get("schemaVersion") == 1 and not isinstance(doc.get("schemaVersion"), bool) and doc.get("conv_id") == cid) else None


def extract_guardrails(cap_doc: Optional[Mapping[str, JsonVal]]) -> Dict[str, Union[bool, int, str]]:
    """Normalize guardrail alert signals from `capabilities_memory.json` into a compact summary."""
    g = cap_doc.get("guardrails") if (isinstance(cap_doc, Mapping) and isinstance(cap_doc.get("guardrails"), dict)) else {}
    claim, doom, stale = (g.get("claim_unverified") is True), (g.get("doom_loop_active") is True), (g.get("stale_guard_active") is True)
    doom_n = _nonneg_int(g.get("doom_loop_max_streak") if "doom_loop_max_streak" in g else (g.get("doom_loop_count") if "doom_loop_count" in g else g.get("doom_count")))
    fired, raw_alert = (int(claim) + int(doom) + int(stale)), _nonneg_int(g.get("alert_count"))
    alerts = max(raw_alert, fired)
    pill = "" if alerts == 0 else (f"!{alerts} trust" if (fired >= 2 or (fired == 0 and alerts >= 2)) else ("!claim" if claim else ((f"!doom:{doom_n}" if doom_n > 0 else "!doom") if doom else ("!stale" if stale else "!1 trust"))))
    return {"active": alerts > 0, "alert_count": alerts, "claim_unverified": claim, "doom_loop_active": doom, "doom_loop_max_streak": doom_n, "doom_loop_count": doom_n, "stale_guard_active": stale, "edit_verify_pending": (g.get("edit_verify_pending") is True), "nested_pending": _nonneg_int(g.get("nested_pending")), "compaction_epoch": _nonneg_int(g.get("compaction_epoch")), "pill": pill}


def format_trust_pill(cap_doc: Optional[Mapping[str, JsonVal]], show_guards: bool = True) -> Optional[str]:
    """Return `<= 1` consolidated BMP Trust pill when guardrails fire, else `None` (silent when healthy)."""
    info = extract_guardrails(cap_doc) if show_guards else {"active": False}
    if not info["active"]: return None
    pill = str(info["pill"])
    if _no_color(): return pill
    return f"{RED if (info['claim_unverified'] or info['doom_loop_active'] or int(info['alert_count']) >= 2) else YELLOW}{pill}{RESET}"


def extract_memfs_signals(cap_doc: Optional[Mapping[str, JsonVal]]) -> Dict[str, Union[bool, int, str]]:
    """Extract normalized `memfs` fields from `capabilities_memory.json`."""
    mem = cap_doc.get("memfs") if (isinstance(cap_doc, Mapping) and isinstance(cap_doc.get("memfs"), dict)) else {}
    kib, sha_raw, upd_raw = (mem.get("kibitz") if isinstance(mem.get("kibitz"), dict) else {}), mem.get("head_sha"), mem.get("head_updated_at")
    return {
        "enabled": mem.get("enabled") is True, "head_sha": sha_raw[:12] if (isinstance(sha_raw, str) and _HEX_RE.match(sha_raw)) else "",
        "head_updated_at": upd_raw if isinstance(upd_raw, str) else "", "system_tokens_est": _nonneg_int(mem.get("system_tokens_est")),
        "system_token_cap": _nonneg_int(mem.get("system_token_cap")), "steps_since_reflection": _nonneg_int(mem.get("steps_since_reflection")),
        "reflection_due": mem.get("reflection_due") is True, "dream_overdue": mem.get("dream_overdue") is True, "kibitz_count": _nonneg_int(kib.get("surfaced_count")),
    }


def format_memfs_suffix(kib_n: int, reflection_due: bool = False, dream_overdue: bool = False) -> str:
    """Format calm actionable memory suffix (`kibitz:N`, `ref!`, `dream!`); empty when clean."""
    nc = _no_color()
    parts = [p for p in ((f"kibitz:{kib_n}" if nc else f"{DIM}kibitz:{kib_n}{RESET}") if kib_n > 0 else "", ("ref!" if nc else f"{YELLOW}ref!{RESET}") if reflection_due else "", ("dream!" if nc else f"{YELLOW}dream!{RESET}") if dream_overdue else "") if p]
    return (" " + " ".join(parts)) if parts else ""


def format_hc_chip(hc_lanes: List[JsonMap], inactive_st: Tuple[str, ...]) -> Optional[str]:
    """Format compact `hc` summary separating `▶` running vs `⏸` parked lanes."""
    if not hc_lanes: return None
    sts = [str(ln.get("status") or "").lower() for ln in hc_lanes]
    park_n, run_n = sum(1 for s in sts if s in PARKED_STATUSES), sum(1 for s in sts if s not in inactive_st and s not in PARKED_STATUSES)
    if run_n > 0 and park_n > 0: return f"hc {YELLOW}▶{run_n}{RESET} {DIM}⏸{park_n}{RESET}"
    if park_n > 0: return f"hc {DIM}⏸{park_n}{RESET}"
    return f"hc {YELLOW}{run_n}{RESET}" if run_n > 0 else f"hc {RED if any(s in ('failed', 'blocked') for s in sts) else GREEN}{len(hc_lanes)}{RESET}"


def extend_omo_summary(summary: JsonMap, cap_doc: Optional[Mapping[str, JsonVal]]) -> JsonMap:
    """Mirror additive guardrail & memory signals onto `omo_summary` keeping all 9 legacy keys intact."""
    out: JsonMap = dict(summary)
    if not isinstance(cap_doc, Mapping): return out
    mem, gr = extract_memfs_signals(cap_doc), extract_guardrails(cap_doc)
    kib = (cap_doc.get("memfs") or {}).get("kibitz") if isinstance(cap_doc.get("memfs"), dict) else {}
    k_paths = [s.strip() for s in (kib.get("last_paths") if isinstance(kib, dict) and isinstance(kib.get("last_paths"), list) else []) if isinstance(s, str) and s.strip()][-8:]
    caps = cap_doc.get("capabilities") if isinstance(cap_doc.get("capabilities"), dict) else {}
    sk_entry = (caps.get("by_role") or {}).get("skill_catalog") if isinstance(caps.get("by_role"), dict) else {}
    l_skills = [s.strip() for s in (sk_entry.get("loaded_skills") if isinstance(sk_entry, dict) and isinstance(sk_entry.get("loaded_skills"), list) else []) if isinstance(s, str) and s.strip()][-16:]
    out.update({"reflection_due": bool(mem["reflection_due"]), "dream_overdue": bool(mem["dream_overdue"]), "system_token_cap": int(mem["system_token_cap"]), "kibitz_paths": k_paths, "loaded_skills": l_skills, "guardrails": {k: gr[k] for k in ("alert_count", "claim_unverified", "doom_loop_active", "doom_loop_max_streak", "stale_guard_active", "edit_verify_pending", "nested_pending", "compaction_epoch")}})
    return out


def line1_priority_items(cap_doc: Optional[Mapping[str, JsonVal]], extra_lines: List[str], avail: int, show_guards: bool = True, show_mem: bool = True) -> List[str]:
    """Select critical warnings (plus active GOAL when alerts fire) to reserve first on line 1."""
    prio = [p] if (p := format_trust_pill(cap_doc, show_guards=show_guards)) else []
    mem, narrow, nc = extract_memfs_signals(cap_doc), (avail <= 62), _no_color()
    if show_mem and (narrow or not any("mem:" in _strip_ansi(ln) for ln in extra_lines)):
        if mem["reflection_due"]: prio.append("ref!" if nc else f"{YELLOW}ref!{RESET}")
        if mem["dream_overdue"]: prio.append("dream!" if nc else f"{YELLOW}dream!{RESET}")
    if narrow and prio and extra_lines:
        g_tok = next((s.strip() for ln in extra_lines for s in _strip_ansi(ln).split("│") if s.strip().lower().startswith("goal ")), "")
        g_tok = re.sub(r"\s+stale\s+\d+\s*$", "", g_tok) if (g_tok and avail < 52) else g_tok
        if g_tok: prio.append(g_tok if nc else f"{CYAN}{g_tok}{RESET}")
    return prio


def pack_priority_sections(sections: List[Tuple[List[str], str]], avail: int, priority_items: Optional[List[str]] = None) -> List[str]:
    """Reserve `priority_items` first on line 1; on narrow widths drop optional items right-to-left."""
    limit, prio = max(20, int(avail)), [p for p in (priority_items or ()) if p]
    lines, cur, prev_sec, seen_plain, narrow = [], "", -1, set(), (bool(prio) and max(20, int(avail)) <= 62)
    for p in prio:
        seen_plain.add(_strip_ansi(p).strip())
        if not cur: cur = _vis_trunc(p, limit)
        elif _vis_width(cur + DOT_SEP + p) <= limit: cur += DOT_SEP + p
        else: lines.append(cur); cur = _vis_trunc(p, limit)
    for sec_idx, (items, inner_sep) in enumerate(sections):
        for item in items:
            if not item or (seen_plain and _strip_ansi(item).strip() in seen_plain): continue
            if not cur: cur, prev_sec = _vis_trunc(item, limit), sec_idx; continue
            cand = cur + (inner_sep if prev_sec == sec_idx else PIPE_SEP) + item
            if _vis_width(cand) <= limit: cur, prev_sec = cand, sec_idx
            elif not narrow: lines.append(cur); cur, prev_sec = _vis_trunc(item, limit), sec_idx
    if cur: lines.append(cur)
    return lines
