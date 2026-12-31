#!/usr/bin/env python3
"""Role-classified runtime capability, guardrail, & local memfs telemetry mirror (`capabilities_memory.json`)."""
from __future__ import annotations

import json, math, os, re, time  # noqa: E401
from typing import Final, List, Mapping, Optional, Tuple

import capabilities_guardrails as cgr
import dag_orchestration as orch
from capabilities_guardrails import (  # noqa: F401
    MAX_LAST_PATHS, MAX_LOADED_SKILLS, MAX_MIRROR_BYTES, _HEX_SHA_RE, _ISO_TS_RE, _SAFE_IDENT_RE,
    _SAFE_PATH_RE, _SECRET_TOKEN_RE, _WIN_DRIVE_RE, _clamp_int, _conv_surface_dir, _doc_ws_hash,
    _dump_bounded, _doc_obs_at, _fmt_utc_mtime, _obs_of, _parse_external_mcp_call, _pos_int,
    _read_surface_json_ro, _safe_hex16, _safe_ident, _safe_iso_ts, _safe_rel_path,
    collect_guardrails, collect_memfs_counts, derive_lifecycle_status, is_advised_dream_fresh,
    is_newer_or_equal, sanitize_guardrails, sanitize_lifecycle_status, sanitize_memfs_counts,
    workspace_hash,
)
from dag_orchestration import JsonMap, utc_now

SCHEMA_VERSION: Final[int] = 1
MAX_RECENT_EVENTS: Final[int] = 12
KEYWORD_TTL_SEC: Final[float] = 1800.0
STANDARD_ROLES: Final[Tuple[str, ...]] = ("skill_catalog", "knowledge_base", "external_memory", "design_audit", "secrets_vault", "image_gen")
_SKILL_LOAD_TOOL_RE: Final[re.Pattern[str]] = re.compile(r"^(?:(?:load|read)_(?:[a-z0-9_]+_)?skill(?:_file)?|skill_(?:load|read))$", re.IGNORECASE)
_MEMORY_PERSONAS: Final[frozenset[str]] = frozenset({"dream", "reflection", "facts", "kibitzer"})


def surface_capabilities_path(conv_id: str) -> Optional[str]:
    """Resolve per-conversation `capabilities_memory.json` path (isolated under pytest)."""
    return os.path.join(cdir, "capabilities_memory.json") if (cdir := _conv_surface_dir(conv_id)) else None


def _ts_within_ttl(raw_ts: object, now: float) -> bool:  # noqa: OBJECT_OK
    if not isinstance(raw_ts, (int, float)) or isinstance(raw_ts, bool): return False
    try: return math.isfinite(t := float(raw_ts)) and 0.0 <= (now - t) <= KEYWORD_TTL_SEC
    except OverflowError: return False


def _parse_kw_list(doc: Mapping[str, object], limit: int = 5) -> List[str]:  # noqa: OBJECT_OK
    raw = doc.get("items") if isinstance(doc.get("items"), list) else (doc.get("keywords") if isinstance(doc.get("keywords"), list) else (doc["keywords"].split(",") if isinstance(doc.get("keywords"), str) else []))
    return [k for k in (x.strip().upper() for x in raw if isinstance(x, str) and x.strip()) if _safe_ident(k, max_len=40)][:limit]


def _sanitize_modes(raw: object) -> Optional[JsonMap]:  # noqa: OBJECT_OK
    if not isinstance(raw, Mapping): return None
    gl = raw["goal_loop"].strip().lower() if isinstance(raw.get("goal_loop"), str) else "none"
    cm = raw["compound_mode"].strip() if isinstance(raw.get("compound_mode"), str) else ""
    out: JsonMap = {"keywords": _parse_kw_list(raw, 5), "armed": raw.get("armed") is True, "goal_loop": gl if gl in ("running", "stopped", "none") else "none", "compound_mode": cm if _safe_ident(cm, 48) else ""}
    if obs := _safe_iso_ts(raw.get("observed_at")): out["observed_at"] = obs
    return out


def _sanitize_memfs(raw: object) -> Optional[JsonMap]:  # noqa: OBJECT_OK
    if not isinstance(raw, Mapping): return None
    sha_raw, kib = raw.get("head_sha"), (raw.get("kibitz") if isinstance(raw.get("kibitz"), Mapping) else {})
    sha = sha_raw[:12] if (isinstance(sha_raw, str) and _HEX_SHA_RE.match(sha_raw)) else ""
    lpaths = [p for p in (_safe_rel_path(x) for x in (kib.get("last_paths") or [])) if p][-MAX_LAST_PATHS:] if isinstance(kib.get("last_paths"), list) else []
    out: JsonMap = {"enabled": raw.get("enabled") is True, "agent_id": _safe_ident(raw.get("agent_id"), 80), "head_sha": sha, "head_updated_at": _safe_iso_ts(raw.get("head_updated_at")), "system_tokens_est": _pos_int(raw.get("system_tokens_est")), "system_token_cap": _pos_int(raw.get("system_token_cap")), "steps_since_reflection": _pos_int(raw.get("steps_since_reflection")), "reflection_due": raw.get("reflection_due") is True, "dream_overdue": raw.get("dream_overdue") is True, "kibitz": {"surfaced_count": _pos_int(kib.get("surfaced_count")), "last_paths": lpaths}}
    if isinstance(raw.get("counts"), Mapping): out["counts"] = sanitize_memfs_counts(raw.get("counts"))
    if "lifecycle_status" in raw: out["lifecycle_status"] = sanitize_lifecycle_status(raw.get("lifecycle_status"))
    if obs := _safe_iso_ts(raw.get("observed_at")): out["observed_at"] = obs
    return out


def _active_kw_valid(ak: Mapping[str, object], conv_id: str, now: float) -> bool: return _ts_within_ttl(ak.get("ts"), now) and ("convId" not in ak or (isinstance(ak.get("convId"), str) and ak["convId"] == conv_id))  # noqa: OBJECT_OK


def _read_active_modes(conv_id: str) -> JsonMap:
    ak, ua, now = _read_surface_json_ro(conv_id, "active_keyword"), _read_surface_json_ro(conv_id, "ultrawork_armed"), time.time()
    ts_ok, ua_ok = _active_kw_valid(ak, conv_id, now), ("convId" not in ua or (isinstance(ua.get("convId"), str) and ua["convId"] == conv_id))
    kws = _parse_kw_list(ak, 5) if ts_ok else []
    armed = bool(ak["armed"]) if (ts_ok and isinstance(ak.get("armed"), bool)) else bool(ua_ok and ua.get("armed"))
    gl = ak["goal_loop"].strip().lower() if (ts_ok and isinstance(ak.get("goal_loop"), str)) else "none"
    cm_raw = (ak["compound_mode"] if isinstance(ak.get("compound_mode"), str) else "") or ("mass-ulw-loop" if ("MASS-ULW" in kws and "ULW-LOOP" in kws) else "")
    return {"keywords": kws, "armed": armed, "goal_loop": gl if gl in ("running", "stopped", "none") else "none", "compound_mode": cm_raw if (ts_ok and _safe_ident(cm_raw, 48)) else ""}


def _read_hook_state_ro(conv_id: str) -> JsonMap:
    if not (sp := __import__("omo_state_resume").hook_state_path(conv_id)) or os.path.islink(sp) or not os.path.isfile(sp): return {}
    try:
        with open(sp, "r", encoding="utf-8") as fh: return data if isinstance(data := json.load(fh), dict) else {}
    except (OSError, ValueError, UnicodeDecodeError): return {}


def collect_memfs_snapshot(
    cwd: str, conv_id: str, *, hook_state_dict: Optional[Mapping[str, object]] = None, reflection_triggered: bool = False,  # noqa: OBJECT_OK
    observed_at: Optional[str] = None,
) -> JsonMap:
    """Collect read-only local `memfs` health, HEAD, counts, lifecycle status, token estimate, and kibitz summary."""
    ce, now, mb = __import__("context_efficiency"), ((_safe_iso_ts(observed_at) if observed_at else "") or utc_now()), __import__("omo_memory_bridge")
    out: JsonMap = {"enabled": False, "agent_id": "", "head_sha": "", "head_updated_at": "", "system_tokens_est": 0, "system_token_cap": int(ce.SYSTEM_MEMFS_TOKEN_CAP), "steps_since_reflection": 0, "reflection_due": False, "dream_overdue": False, "kibitz": {"surfaced_count": 0, "last_paths": []}, "counts": sanitize_memfs_counts({}), "lifecycle_status": "unknown", "observed_at": now}
    if mb._is_lite_profile() or mb._memory_cfg(cwd).get("enabled") is False or (libs := mb._load_mem_libs()) is None: return out
    try:
        if not (ident := mb._resolve_active_identity(libs[0], cwd, auto_create=False)): return out
        repo, rt = str(ident.get("repo") or ""), str(ident.get("runtime") or "")
        sha, gdir, head_mt = (mb._fast_head_sha(repo) or ""), os.path.join(repo, ".git"), 0.0
        if os.path.isdir(gdir):
            try:
                with open(os.path.join(gdir, "HEAD"), "r", encoding="utf-8") as hf: hd = hf.readline().strip()
                ref_p = os.path.join(gdir, *hd[5:].strip().split("/")) if hd.startswith("ref: ") else ""
                head_mt = os.path.getmtime(ref_p) if (ref_p and os.path.isfile(ref_p)) else os.path.getmtime(gdir)
            except OSError: head_mt = 0.0
        hst, mcfg = (hook_state_dict if isinstance(hook_state_dict, Mapping) else _read_hook_state_ro(conv_id)), mb._memory_cfg(cwd)
        rfcfg, dcfg = (mcfg.get("reflection") if isinstance(mcfg.get("reflection"), dict) else {}), (mcfg.get("dream") if isinstance(mcfg.get("dream"), dict) else {})
        tcfg, raw_hrs = (rfcfg.get("trigger") if isinstance(rfcfg.get("trigger"), dict) else {}), dcfg.get("min_hours_between")
        ref_thr = int(tcfg["step_count"]) if isinstance(tcfg.get("step_count"), int) and not isinstance(tcfg.get("step_count"), bool) else 25
        dream_hrs = max(1.0, float(raw_hrs)) if isinstance(raw_hrs, (int, float)) and not isinstance(raw_hrs, bool) and math.isfinite(float(raw_hrs)) and float(raw_hrs) > 0 else 24.0
        dream_st, steps = (libs[1].load_runtime_ledgers(ident).get("dream_state") or {}), _pos_int(hst.get("memStepsSinceReflection"))
        sc = re.sub(r"[^A-Za-z0-9_.-]+", "_", conv_id)[:64].strip("_.-") or "session"
        if sc != conv_id: sc = f"{sc[:40]}-{os.path.basename(_conv_surface_dir(conv_id) or '')[:8]}"
        lg_p, surf_paths = os.path.join(rt, "recall", "ledger", f"{sc}.json"), []
        if conv_id and not os.path.islink(lg_p) and os.path.isfile(lg_p):
            try:
                with open(lg_p, "r", encoding="utf-8") as lf: lg = json.load(lf)
                if isinstance(lg, dict) and isinstance(lg.get("surfaced"), dict): surf_paths = [p for p in (_safe_rel_path(k) for k in lg["surfaced"].keys()) if p]
            except (OSError, ValueError, UnicodeDecodeError): surf_paths = []
        ref_due, drm_due = bool(reflection_triggered or (rfcfg.get("enabled", True) is not False and ref_thr > 0 and steps >= ref_thr)), bool(dcfg.get("enabled", True) is not False and mb._dream_overdue(dream_st if isinstance(dream_st, dict) else {}, dream_hrs))
        mp = cgr._read_conv_doc(conv_id, "memory_persona") if conv_id else {}
        prepared, advised = (isinstance(mp.get("persona"), str) and mp["persona"].strip().lower() in _MEMORY_PERSONAS), bool(hst.get("dreamAdvised") or (drm_due and is_advised_dream_fresh(repo, dream_hrs)))
        out.update({"enabled": True, "agent_id": _safe_ident(ident.get("agent_id"), 80), "head_sha": sha[:12], "head_updated_at": _fmt_utc_mtime(head_mt), "system_tokens_est": max(0, int(ce._system_memfs_est_tokens(cwd=cwd) or 0)), "steps_since_reflection": steps, "reflection_due": ref_due, "dream_overdue": drm_due, "kibitz": {"surfaced_count": len(surf_paths), "last_paths": surf_paths[-MAX_LAST_PATHS:]}, "counts": collect_memfs_counts(repo), "lifecycle_status": derive_lifecycle_status(ref_due, drm_due, advised, prepared), "observed_at": now})
    except Exception: return out  # noqa: BROAD_EXCEPT_OK
    return out


def _empty_role_entry(role: str) -> JsonMap:
    return {"server": "", "connected": False, "calls": 0, **({"loaded_skills": []} if role == "skill_catalog" else ({"recall_count": 0, "retain_count": 0} if role == "external_memory" else {}))}


def _sanitize_role_entry(role: str, raw: Mapping[str, object]) -> JsonMap:  # noqa: OBJECT_OK
    ent = _empty_role_entry(role); ent.update({"server": _safe_ident(raw.get("server"), 64), "connected": raw.get("connected") is True, "calls": _pos_int(raw.get("calls"))})
    if lt := _safe_ident(raw.get("last_tool"), 64): ent["last_tool"] = lt
    if isinstance(raw.get("last_ok"), bool): ent["last_ok"] = raw["last_ok"]
    if lat := _safe_iso_ts(raw.get("last_at")): ent["last_at"] = lat
    if role == "skill_catalog" and isinstance(raw.get("loaded_skills"), list): ent["loaded_skills"] = [s for s in (_safe_ident(x) for x in raw["loaded_skills"]) if s][-MAX_LOADED_SKILLS:]
    elif role == "knowledge_base" and (lp := _safe_ident(raw.get("last_project"))): ent["last_project"] = lp
    elif role == "external_memory": ent["recall_count"], ent["retain_count"] = _pos_int(raw.get("recall_count")), _pos_int(raw.get("retain_count"))
    return ent


def _validate_and_init_doc(prev: Optional[JsonMap], conv_id: str, cwd: str, now: str) -> Optional[Tuple[int, JsonMap]]:
    if prev is not None:
        sv, pseq, caps, pcid = prev.get("schemaVersion"), prev.get("seq"), prev.get("capabilities"), prev.get("conv_id")
        if sv != SCHEMA_VERSION or isinstance(sv, bool) or not isinstance(pseq, int) or isinstance(pseq, bool) or pseq < 1 or not isinstance(pcid, str) or pcid != conv_id: return None
        if not isinstance(caps, dict) or not isinstance(caps.get("by_role"), dict) or not isinstance(caps.get("recent_events"), list): return None
        by_role = {r: _sanitize_role_entry(r, caps["by_role"][r]) if isinstance(caps["by_role"].get(r), dict) else _empty_role_entry(r) for r in STANDARD_ROLES}
        events = [{"ts": ts, "role": str(e["role"]), "server": srv, "tool": tl, "ok": e.get("ok") is True, **({"label": lbl} if lbl else {})} for e in caps["recent_events"][-MAX_RECENT_EVENTS:] if isinstance(e, dict) and e.get("role") in STANDARD_ROLES and (ts := _safe_iso_ts(e.get("ts"))) and (srv := _safe_ident(e.get("server"), 64)) and (tl := _safe_ident(e.get("tool"), 64)) and ((lbl := _safe_ident(e.get("label"))) or True)]
        caps_out: JsonMap = {"by_role": by_role, "recent_events": events, **({"observed_at": c_obs} if (c_obs := _safe_iso_ts(caps.get("observed_at"))) else {})}
        doc_wh, next_seq = (_doc_ws_hash(prev) or workspace_hash(cwd)), pseq + 1
    else:
        caps_out, doc_wh, next_seq = {"by_role": {r: _empty_role_entry(r) for r in STANDARD_ROLES}, "recent_events": []}, workspace_hash(cwd), 1
    doc: JsonMap = {"schemaVersion": SCHEMA_VERSION, "seq": next_seq, "conv_id": conv_id, "workspace_hash": doc_wh, "updated_at": now, "capabilities": caps_out}
    for key, fn in (("modes", _sanitize_modes), ("memfs", _sanitize_memfs), ("guardrails", sanitize_guardrails)):
        if prev is not None and (val := fn(prev.get(key))) is not None: doc[key] = val
    return next_seq, doc


def _role_server_names(raw_entries: object) -> List[str]:  # noqa: OBJECT_OK
    return [safe for item in raw_entries if (safe := _safe_ident(item.get("name") if isinstance(item, dict) else item, 64))] if isinstance(raw_entries, list) else []


def record_pre_invoke_snapshot(
    conv_id: str, cwd: str, *, modes: Optional[JsonMap] = None, home: Optional[str] = None, mcp_dir: Optional[str] = None,
    hook_state_dict: Optional[Mapping[str, object]] = None, reflection_triggered: bool = False,  # noqa: OBJECT_OK
    pre_clear_claim_flags: Optional[Mapping[str, object]] = None, is_subagent: bool = False, observed_at: Optional[str] = None,  # noqa: OBJECT_OK
) -> Optional[str]:
    """Atomically refresh `capabilities_memory.json` with discovery, modes, memfs, and guardrails gathered outside the lock."""
    if is_subagent or not (path := surface_capabilities_path(cid := str(conv_id or "").strip())): return None
    obs_ts, ws_hash = ((_safe_iso_ts(observed_at) if observed_at else "") or utc_now()), workspace_hash(cwd)
    modes_obs = (_sanitize_modes(modes) or _read_active_modes(cid)) if isinstance(modes, Mapping) else _read_active_modes(cid)
    if not modes_obs.get("observed_at"): modes_obs["observed_at"] = obs_ts
    disc = __import__("runtime_capability_discovery").discover_external_capabilities(home=home, cwd=cwd, mcp_dir=mcp_dir)
    disc_ts = _safe_iso_ts(disc.get("observed_at")) or obs_ts
    mem_raw = collect_memfs_snapshot(cwd, cid, hook_state_dict=hook_state_dict, reflection_triggered=reflection_triggered, observed_at=obs_ts)
    memfs_obs = _sanitize_memfs({**mem_raw, "observed_at": obs_ts} if (isinstance(mem_raw, Mapping) and not _safe_iso_ts(mem_raw.get("observed_at"))) else mem_raw)
    gr_raw = collect_guardrails(cid, pre_clear_claim_flags=pre_clear_claim_flags, observed_at=obs_ts)
    gr_obs = sanitize_guardrails({**gr_raw, "observed_at": obs_ts} if (isinstance(gr_raw, Mapping) and not _safe_iso_ts(gr_raw.get("observed_at"))) else gr_raw)
    if not orch.acquire_lock_dir(path + ".lock"): return None
    try:
        st, prev = orch.read_prev_mirror_checked(path)
        if st in ("error", "corrupt") or (prev is not None and not is_newer_or_equal(obs_ts, _doc_obs_at(prev))) or (init := _validate_and_init_doc(prev, cid, cwd, obs_ts)) is None: return None
        _, doc = init; doc["workspace_hash"] = ws_hash
        if is_newer_or_equal(modes_obs.get("observed_at"), _obs_of(doc, "modes")): doc["modes"] = modes_obs
        if is_newer_or_equal(disc_ts, doc["capabilities"].get("observed_at")):
            by_role_raw = disc.get("by_role") if isinstance(disc.get("by_role"), dict) else {}
            for role in STANDARD_ROLES:
                srvs = _role_server_names(by_role_raw.get(role))
                if srvs: doc["capabilities"]["by_role"][role].update({"server": srvs[0], "connected": True})
                else: doc["capabilities"]["by_role"][role]["connected"] = False
            doc["capabilities"]["observed_at"] = disc_ts
        for key, obs in (("memfs", memfs_obs), ("guardrails", gr_obs)):
            if obs is not None and is_newer_or_equal(obs.get("observed_at"), _obs_of(doc, key)): doc[key] = obs
        if (body := _dump_bounded(doc)) is None: return None
        orch.atomic_write_text(path, body, mode=0o600); return path
    except OSError: return None
    finally: orch.release_lock_dir(path + ".lock")


def record_guardrails_only(
    conv_id: str, cwd: str = "", pre_clear_claim_flags: Optional[Mapping[str, object]] = None, observed_at: Optional[str] = None  # noqa: OBJECT_OK
) -> Optional[str]:
    """Fast lock-safe update of only `guardrails` in `capabilities_memory.json`, preserving all other fields."""
    cid, obs_ts = str(conv_id or "").strip(), (_safe_iso_ts(observed_at) or utc_now())
    if not (path := surface_capabilities_path(cid)): return None
    gr_obs = sanitize_guardrails(collect_guardrails(cid, pre_clear_claim_flags=pre_clear_claim_flags, observed_at=obs_ts))
    if gr_obs is None or not orch.acquire_lock_dir(path + ".lock"): return None
    try:
        st, prev = orch.read_prev_mirror_checked(path)
        if st in ("error", "corrupt") or (init := _validate_and_init_doc(prev, cid, cwd, obs_ts)) is None: return None
        _, doc = init
        if not is_newer_or_equal(gr_obs.get("observed_at"), _obs_of(doc, "guardrails")): return None
        prev_upd = str(prev.get("updated_at") or "") if prev is not None else ""
        doc["updated_at"], doc["guardrails"] = (obs_ts if is_newer_or_equal(obs_ts, prev_upd) else prev_upd), gr_obs
        if (body := _dump_bounded(doc)) is None: return None
        orch.atomic_write_text(path, body, mode=0o600); return path
    except OSError: return None
    finally: orch.release_lock_dir(path + ".lock")


def _extract_event_label(role: str, args: Mapping[str, str]) -> str:
    keys = ("mcp_name", "mcp_skill", "mcp_skill_name", "name", "skill", "skill_name") if role == "skill_catalog" else (("mcp_project", "mcp_kb_project", "project", "kb_project") if role == "knowledge_base" else ())
    if hit := next((val for k in keys if (val := _safe_ident(args.get(k)))), ""): return hit
    raw_a = str(args.get("Arguments") or "").strip()
    try: parsed = json.loads(raw_a) if raw_a.startswith("{") else None
    except ValueError: parsed = None
    return next((val for k in (("name", "skill", "skill_name") if role == "skill_catalog" else (("project", "kb_project") if role == "knowledge_base" else ())) if isinstance(parsed, dict) and (val := _safe_ident(parsed.get(k)))), "")


def record_post_tool_mcp(
    conv_id: str, cwd: str, tool_name: str, args: Mapping[str, str], *, ok: bool = True, home: Optional[str] = None,
    mcp_dir: Optional[str] = None, is_subagent: bool = False,
) -> Optional[str]:
    """Record non-secret external MCP call telemetry without relabeling workspace ownership or holding lock during I/O."""
    if is_subagent or (tool_name != "call_mcp_tool" and not tool_name.startswith("mcp_")): return None
    cid, obs_ts = str(conv_id or "").strip(), utc_now()
    if not (path := surface_capabilities_path(cid)): return None
    rcd = __import__("runtime_capability_discovery")
    servers = rcd.discover_external_capabilities(home=home, cwd=cwd, mcp_dir=mcp_dir).get("servers") or {}
    srv, short = _parse_external_mcp_call(tool_name, args, servers) if isinstance(servers, dict) else ("", "")
    safe_srv, safe_tool = _safe_ident(srv, 64), _safe_ident(short, 64)
    if not safe_srv or not safe_tool: return None
    smeta = servers.get(srv) if isinstance(servers.get(srv), dict) else {}
    roles = [str(r) for r in (smeta.get("roles") or []) if str(r) in STANDARD_ROLES] if isinstance(smeta.get("roles"), list) else []
    pat_role = next((r for r, pat in rcd.ROLE_TOOL_PATTERNS if r in STANDARD_ROLES and pat.search(short)), "")
    role = (pat_role if pat_role in roles else (roles[0] if roles else "")) if smeta.get("cached") is not False else (pat_role or (roles[0] if roles else ""))
    pre_st, pre_prev = (orch.read_prev_mirror_checked(path) if role in STANDARD_ROLES else ("skip", None))
    if pre_st in ("skip", "error", "corrupt"): return None
    ak, in_wh = _read_surface_json_ro(cid, "active_keyword"), workspace_hash(cwd)
    ak_valid, modes_obs = _active_kw_valid(ak, cid, time.time()), _read_active_modes(cid)
    modes_obs["observed_at"] = (_fmt_utc_mtime(float(ak["ts"])) if ak_valid else "") or obs_ts
    can_enrich = pre_prev is None or not (pwh := _doc_ws_hash(pre_prev)) or pwh == in_wh
    memfs_obs = _sanitize_memfs(collect_memfs_snapshot(cwd, cid, observed_at=obs_ts)) if (can_enrich and (pre_prev is None or not isinstance(pre_prev.get("memfs"), dict))) else None
    gr_obs = sanitize_guardrails(collect_guardrails(cid, observed_at=obs_ts)) if (can_enrich and (pre_prev is None or not isinstance(pre_prev.get("guardrails"), dict))) else None
    if not orch.acquire_lock_dir(path + ".lock"): return None
    try:
        st, prev = orch.read_prev_mirror_checked(path)
        if st in ("error", "corrupt") or (init := _validate_and_init_doc(prev, cid, cwd, obs_ts)) is None: return None
        _, doc = init
        if not is_newer_or_equal(obs_ts, _obs_of(doc, "capabilities")): return None
        prev_upd = str(prev.get("updated_at") or "") if prev is not None else ""
        doc["updated_at"] = obs_ts if is_newer_or_equal(obs_ts, prev_upd) else prev_upd
        if not doc.get("workspace_hash") or not in_wh or doc["workspace_hash"] == in_wh:
            if (ak_valid or not isinstance(doc.get("modes"), dict)) and is_newer_or_equal(modes_obs.get("observed_at"), _obs_of(doc, "modes")): doc["modes"] = modes_obs
            if not isinstance(doc.get("memfs"), dict) and memfs_obs is not None: doc["memfs"] = memfs_obs
            if not isinstance(doc.get("guardrails"), dict) and gr_obs is not None: doc["guardrails"] = gr_obs
        ent, label = doc["capabilities"]["by_role"][role], _extract_event_label(role, args)
        ent.update({"server": safe_srv, "connected": True, "calls": _pos_int(ent.get("calls")) + 1, "last_tool": safe_tool, "last_ok": bool(ok), "last_at": obs_ts})
        if role == "skill_catalog" and ok and label and _SKILL_LOAD_TOOL_RE.search(short): ent["loaded_skills"] = ([x for x in ent["loaded_skills"] if x != label] + [label])[-MAX_LOADED_SKILLS:]
        elif role == "knowledge_base" and label: ent["last_project"] = label
        elif role == "external_memory":
            low_t = short.lower()
            ent["recall_count"], ent["retain_count"] = _pos_int(ent.get("recall_count")) + int("recall" in low_t or "search" in low_t), _pos_int(ent.get("retain_count")) + int(any(k in low_t for k in ("retain", "store", "reflect")))
        doc["capabilities"]["observed_at"] = obs_ts; doc["capabilities"]["recent_events"] = (list(doc["capabilities"]["recent_events"]) + [{"ts": obs_ts, "role": role, "server": safe_srv, "tool": safe_tool, "ok": bool(ok), **({"label": label} if label else {})}])[-MAX_RECENT_EVENTS:]
        if (body := _dump_bounded(doc)) is None: return None
        orch.atomic_write_text(path, body, mode=0o600); return path
    except OSError: return None
    finally: orch.release_lock_dir(path + ".lock")


def build_omo_summary(doc: Mapping[str, object]) -> Optional[JsonMap]:  # noqa: OBJECT_OK
    """Build standardized `omo_summary` matching `statusline_omo_ext.py` and Rust `statusline_omo.rs`."""
    if not isinstance(doc, Mapping) or doc.get("schemaVersion") != SCHEMA_VERSION or isinstance(doc.get("schemaVersion"), bool): return None
    modes, mem, caps = (_sanitize_modes(doc.get("modes")) or {"keywords": [], "armed": False, "goal_loop": "none", "compound_mode": ""}), (doc.get("memfs") if isinstance(doc.get("memfs"), Mapping) else {}), (doc.get("capabilities") if isinstance(doc.get("capabilities"), Mapping) else {})
    by_role, kib = (caps.get("by_role") if isinstance(caps.get("by_role"), Mapping) else {}), (mem.get("kibitz") if isinstance(mem.get("kibitz"), Mapping) else {})
    sc_ent, gr = by_role.get("skill_catalog"), (sanitize_guardrails(doc.get("guardrails")) or sanitize_guardrails({}) or {})
    hsha = mem["head_sha"][:12] if (isinstance(mem.get("head_sha"), str) and _HEX_SHA_RE.match(mem["head_sha"])) else ""
    k_paths = [p for p in (_safe_rel_path(x) for x in (kib.get("last_paths") or [])) if p][-MAX_LAST_PATHS:] if isinstance(kib.get("last_paths"), list) else []
    l_skills = [s for s in (_safe_ident(x) for x in sc_ent["loaded_skills"]) if s][-MAX_LOADED_SKILLS:] if (isinstance(sc_ent, Mapping) and isinstance(sc_ent.get("loaded_skills"), list)) else []
    return {
        "seq": _pos_int(doc.get("seq")), "keywords": list(modes["keywords"]), "armed": modes["armed"] is True, "goal_loop": str(modes["goal_loop"]), "compound_mode": str(modes["compound_mode"]),
        "memfs_head": hsha, "memfs_tokens_est": _pos_int(mem.get("system_tokens_est")), "kibitz_count": _pos_int(kib.get("surfaced_count")),
        "active_cap_roles": sorted(r for r, e in by_role.items() if r in STANDARD_ROLES and isinstance(e, Mapping) and e.get("connected") is True),
        "reflection_due": mem.get("reflection_due") is True, "dream_overdue": mem.get("dream_overdue") is True, "system_token_cap": _pos_int(mem.get("system_token_cap")),
        "kibitz_paths": k_paths, "loaded_skills": l_skills,
        "guardrails": {k: gr[k] for k in ("alert_count", "claim_unverified", "doom_loop_active", "doom_loop_max_streak", "stale_guard_active", "edit_verify_pending", "nested_pending", "compaction_epoch")},
    }
