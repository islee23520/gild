#!/usr/bin/env python3
"""Lazy TTL-cached collector and 4-section vertical Ledger renderer for Cockpit tab `4:OmO`."""
from __future__ import annotations

import json, os, re, time  # noqa: E401
from typing import Dict, List, Optional, Tuple, Union

import statusline_omo_ext as _ext
from statusline_omo_ext import CYAN, DIM, GREEN, MAGENTA, RED, RESET, YELLOW

JsonVal = _ext.JsonVal
JsonMap = _ext.JsonMap
BOLD = "\u001b[1m"
OMO_TAB_TTL_SEC = 1.5
MAX_CFG_BYTES = 32768
_TRAILING_COMMA_RE = re.compile(r",\s*([}\]])")
_CACHE: Dict[str, Tuple[float, JsonMap]] = {}


def clear_cache() -> None:
    """Clear the `4:OmO` tab TTL cache so the next tab-3 collection re-reads disk."""
    _CACHE.clear()


def _omo_home() -> str:
    raw = os.environ.get("OMO_HOME", "").strip()
    return os.path.expanduser(raw) if raw else os.path.join(os.path.expanduser("~"), ".omo")


def _strip_jsonc(text: str) -> str:
    out: List[str] = []
    i, n, in_str, esc = 0, len(text), False, False
    while i < n:
        ch = text[i]
        nxt = text[i + 1] if i + 1 < n else ""
        if in_str:
            out.append(ch)
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
            i += 1
        elif ch == '"':
            in_str = True
            out.append(ch)
            i += 1
        elif ch == "/" and nxt == "/":
            i += 2
            while i < n and text[i] != "\n":
                i += 1
        elif ch == "/" and nxt == "*":
            i += 2
            while i + 1 < n and not (text[i] == "*" and text[i + 1] == "/"):
                i += 1
            i = min(n, i + 2)
        else:
            out.append(ch)
            i += 1
    return _TRAILING_COMMA_RE.sub(r"\1", "".join(out))


def _read_jsonc_bounded(path: str, max_bytes: int = MAX_CFG_BYTES) -> Optional[JsonMap]:
    if not path or os.path.islink(path) or not os.path.isfile(path):
        return None
    try:
        with open(path, "rb") as fh:
            if os.fstat(fh.fileno()).st_size > max_bytes:
                return None
            raw = fh.read(max_bytes + 1)
        if len(raw) > max_bytes:
            return None
        doc = json.loads(_strip_jsonc(raw.decode("utf-8", errors="strict")))
        return doc if isinstance(doc, dict) else None
    except (OSError, ValueError, TypeError, UnicodeDecodeError):
        return None


def _fmt_age(iso_ts: str, now: float) -> str:
    ep = _ext.parse_epoch(iso_ts) if iso_ts else None
    if ep is None: return "—"
    s = max(0, int(now - ep))
    return f"{s}s" if s < 60 else (f"{s // 60}m" if s < 3600 else (f"{s // 3600}h" if s < 86400 else f"{s // 86400}d"))


def _sid_match(raw: JsonVal, conv_id: str) -> bool:
    if not conv_id: return False
    targets = (conv_id, f"agy:{conv_id}", f"senpi:{conv_id}")
    return any(isinstance(x, str) and x.strip() in targets for x in (raw if isinstance(raw, list) else [raw]))


def _read_goal(roots: List[str], conv_id: str) -> Optional[JsonMap]:
    scid = re.sub(r"[^A-Za-z0-9._-]+", "_", conv_id.strip()).strip("._")[:120] if conv_id else ""
    if not scid:
        return None
    for r in roots:
        doc = _ext.read_json_bounded(os.path.join(r, ".omo", "ulw-loop", scid, "goals.json"), MAX_CFG_BYTES)
        goals = doc.get("goals") if doc else None
        if not isinstance(goals, list) or not goals:
            continue
        ds = str(doc.get("driverStatus") or "running").strip().lower()
        act = next((g for g in goals if isinstance(g, dict) and g.get("status") != "complete"), goals[0])
        if not isinstance(act, dict):
            continue
        crits: List[JsonMap] = []
        for c in (act.get("successCriteria") or [])[:6]:
            if isinstance(c, dict):
                st = str(c.get("status") or ("completed" if c.get("done") is True else "pending")).lower()
                crits.append({"text": str(c.get("text") or c.get("title") or c.get("criterion") or c.get("id") or "criterion"), "status": st, "stale": c.get("stale") is True})
        comp = sum(1 for g in goals if isinstance(g, dict) and g.get("status") == "complete")
        return {"id": str(act.get("id") or "G001"), "title": str(act.get("title") or ""), "status": ds, "done": comp, "total": len(goals), "criteria": crits}
    return None


def _count_boulder(roots: List[str], conv_id: str) -> Tuple[int, int]:
    bound, total = 0, 0
    done_st = ("completed", "done", "cancelled", "canceled")
    for r in roots:
        doc = _ext.read_json_bounded(os.path.join(r, ".omo", "boulder.json"), MAX_CFG_BYTES)
        if not doc:
            continue
        works = doc.get("works") if isinstance(doc.get("works"), dict) else {}
        entries = [v for v in works.values() if isinstance(v, dict)] if works else [doc]
        for ent in entries:
            if str(ent.get("status") or "").lower() in done_st:
                continue
            total += 1
            if _sid_match(ent.get("session_ids"), conv_id):
                bound += 1
    return bound, total


def _read_routing(roots: List[str], oh: str) -> Dict[str, Union[str, List[str]]]:
    cands = [os.path.join(r, ".omo", "agy-omo.jsonc") for r in roots] + [os.path.join(oh, "agy-omo.jsonc"), os.path.join(oh, "omo.jsonc")]
    strat, floor, disabled, seen = "auto", "default", [], set()
    for p in cands:
        if not (doc := _read_jsonc_bounded(p)): continue
        if "s" not in seen and isinstance(doc.get("routing_strategy"), str) and doc["routing_strategy"].strip(): strat = doc["routing_strategy"].strip(); seen.add("s")
        if "f" not in seen and isinstance(doc.get("reasoning_floor"), str) and doc["reasoning_floor"].strip(): floor = doc["reasoning_floor"].strip(); seen.add("f")
        ch = doc.get("cross_harness")
        if "d" not in seen and isinstance(ch, dict) and isinstance(ch.get("disabled_harnesses"), list):
            disabled = [str(x).strip() for x in ch["disabled_harnesses"] if isinstance(x, str) and x.strip()]; seen.add("d")
    return {"strategy": strat, "floor": floor, "disabled": sorted(set(disabled))}


def collect_omo_tab_state(
    roots: List[str], conv_id: str, cwd: str = "", now: Optional[float] = None, force: bool = False,
) -> JsonMap:
    """Collect bounded local OmO state for tab `4:OmO` behind a `1.5s` TTL cache."""
    cur_now, oh, sb = (time.time() if now is None else float(now)), _omo_home(), _ext.surface_base()
    ckey = "\0".join((os.path.realpath(cwd) if cwd and os.path.exists(cwd) else cwd, conv_id, oh, sb))
    cached = _CACHE.get(ckey)
    if not force and cached is not None and 0.0 <= (cur_now - cached[0]) < OMO_TAB_TTL_SEC:
        return dict(cached[1])
    cap_doc = _ext.load_capabilities_doc(conv_id) if conv_id else None
    gr, mem = _ext.extract_guardrails(cap_doc), _ext.extract_memfs_signals(cap_doc)
    up_doc = _ext.read_json_bounded(os.path.join(oh, "upstream-adapt.json"), MAX_CFG_BYTES) or {}
    up_ver = str(up_doc.get("version") or "").strip() or "none"
    bound, total = _count_boulder(roots, conv_id)
    data: JsonMap = {
        "ts": cur_now, "guardrails": gr, "memfs": mem, "goal": _read_goal(roots, conv_id),
        "boulder_bound": bound, "boulder_total": total, "routing": _read_routing(roots, oh), "upstream": up_ver,
    }
    _CACHE[ckey] = (cur_now, data)
    return dict(data)


def _edge(label: str, right: str, width: int) -> str:
    lw, rw = _ext._vis_width(label), _ext._vis_width(right)
    if right and rw + 15 <= width:
        lm = max(1, width - 9 - rw)
        lt = _ext._vis_trunc(label, lm) if lw > lm else label
        return f"{DIM}├─{RESET} {lt} {DIM}{'─' * max(1, width - 8 - _ext._vis_width(lt) - rw)}{RESET} {right} {DIM}─┤{RESET}"
    lm = max(1, width - 7)
    lt = _ext._vis_trunc(label, lm) if lw > lm else label
    return f"{DIM}├─{RESET} {lt} {DIM}{'─' * max(1, width - 6 - _ext._vis_width(lt))}─┤{RESET}"


def _row(content: str, width: int) -> str:
    iw = max(8, width - 4)
    c = _ext._vis_trunc(content, iw) if _ext._vis_width(content) > iw else content
    return f"{DIM}│{RESET} {c}{' ' * max(0, iw - _ext._vis_width(c))} {DIM}│{RESET}"


def _crit_glyph(st: str) -> str:
    return f"{GREEN}✓{RESET}" if st in ("complete", "completed", "done") else (f"{RED}✗{RESET}" if st == "failed" else (f"{DIM}⏸{RESET}" if st in _ext.PARKED_STATUSES else f"{YELLOW}▶{RESET}"))


def _gauge(est: int, cap: int, bar_w: int = 8) -> str:
    if cap <= 0:
        return f"{est}/—"
    pct = max(0, min(100, int(round(est * 100.0 / cap))))
    rem_col = RED if pct >= 85 else (YELLOW if pct >= 60 else GREEN)
    filled = max(0, min(bar_w, int(pct * bar_w / 100.0 + 0.5)))
    bar = ("█" * filled + "░" * (bar_w - filled)) if _ext._no_color() else f"{rem_col}{'█' * filled}{RESET}{DIM}{'░' * (bar_w - filled)}{RESET}"
    return f"{bar} {est}/{cap}"


def render_omo_rows(state: JsonMap, width: int, body_h: int) -> List[str]:
    """Render the 4-section vertical Ledger (`Trust`, `Memory`, `Execution`, `Routing & Upstream`)."""
    omo = state.get("omo_tab") if isinstance(state.get("omo_tab"), dict) else {}
    now = float(omo.get("ts") or state.get("ts") or 0.0)
    gr = omo.get("guardrails") if isinstance(omo.get("guardrails"), dict) else _ext.extract_guardrails(None)
    mem = omo.get("memfs") if isinstance(omo.get("memfs"), dict) else _ext.extract_memfs_signals(None)
    goal = omo.get("goal") if isinstance(omo.get("goal"), dict) else None
    rt = omo.get("routing") if isinstance(omo.get("routing"), dict) else {"strategy": "auto", "floor": "default", "disabled": []}
    up_ver = str(omo.get("upstream") or "none")
    b_bound, b_tot = int(omo.get("boulder_bound") or 0), int(omo.get("boulder_total") or 0)
    off_list = rt.get("disabled") if isinstance(rt.get("disabled"), list) else []
    off_txt = ",".join(str(x) for x in off_list) if off_list else "none"

    if gr.get("active"):
        parts = [p for p in (
            f"{RED}!claim unverified{RESET}" if gr.get("claim_unverified") else "",
            f"{RED}!doom:{gr.get('doom_loop_count') or 0}{RESET}" if gr.get("doom_loop_active") else "",
            f"{YELLOW}!stale restart{RESET}" if gr.get("stale_guard_active") else "",
            f"{DIM}nested:{gr.get('nested_pending')}{RESET}" if int(gr.get("nested_pending") or 0) > 0 else "",
        ) if p]
        trust_line = "  ·  ".join(parts) or f"{RED}{gr.get('pill') or '!1 trust'}{RESET}"
    else:
        trust_line = f"{DIM}✓ guardrails clear (claim · doom · stale · nested){RESET}"
    sha = str(mem.get("head_sha") or "")[:8] or "—"
    age = _fmt_age(str(mem.get("head_updated_at") or ""), now) if mem.get("head_updated_at") else "—"
    flags = " ".join(f for f in (f"{YELLOW}ref!{RESET}" if mem.get("reflection_due") else "", f"{YELLOW}dream!{RESET}" if mem.get("dream_overdue") else "") if f)
    mem_l1 = f"{MAGENTA}HEAD {sha}{RESET} · {age}  ·  kibitz:{int(mem.get('kibitz_count') or 0)}"
    mem_l2 = f"tok {_gauge(int(mem.get('system_tokens_est') or 0), int(mem.get('system_token_cap') or 0), 8 if width >= 64 else 5)}" + (f"  {flags}" if flags else f"  {DIM}ref:ok · dream:ok{RESET}")
    rt_line = f"{CYAN}{rt.get('strategy')}{RESET} · floor:{rt.get('floor')} · off:[{off_txt}] · upstream {up_ver}"

    if body_h < 9:
        g_txt = f"{_crit_glyph(str(goal.get('status') or 'running'))} {goal.get('id')} {goal.get('done')}/{goal.get('total')}" if goal else f"{DIM}idle{RESET}"
        rows = [_edge(f"{BOLD}Trust{RESET}", "", width), _row(trust_line, width), _row(mem_l1, width), _row(f"exec {g_txt} · boulder:{b_bound}/{b_tot}", width), _row(rt_line, width)]
        return rows[:max(1, body_h)]
    rows = [_edge(f"{BOLD}Trust{RESET}", f"{RED}{gr.get('pill')}{RESET}" if gr.get("active") else f"{DIM}clear{RESET}", width), _row(trust_line, width), _edge(f"{BOLD}Memory{RESET}", f"{GREEN}on{RESET}" if mem.get("enabled") else f"{DIM}off{RESET}", width), _row(mem_l1, width), _row(mem_l2, width), _edge(f"{BOLD}Execution{RESET}", f"{DIM}boulder {b_bound}/{b_tot}{RESET}", width)]
    if goal:
        crits = goal.get("criteria") if isinstance(goal.get("criteria"), list) else []
        stale_tag = f" {YELLOW}[stale]{RESET}" if any(isinstance(c, dict) and c.get("stale") for c in crits) else ""
        rows.append(_row(f"{_crit_glyph(str(goal.get('status') or 'running'))} {goal.get('id')} {goal.get('done')}/{goal.get('total')} {goal.get('title')}{stale_tag}", width))
        for c in crits[:max(0, body_h - len(rows) - 3)]:
            if isinstance(c, dict):
                rows.append(_row(f"  {_crit_glyph(str(c.get('status') or 'pending'))} {c.get('text')}{' ' + YELLOW + '[stale]' + RESET if c.get('stale') else ''}", width))
    else:
        rows.append(_row(f"{DIM}no active ulw-loop goal · boulder plans {b_bound}/{b_tot}{RESET}", width))
    rows.extend([_edge(f"{BOLD}Routing & Upstream{RESET}", "", width), _row(rt_line, width)])
    return rows[:max(1, body_h)]
