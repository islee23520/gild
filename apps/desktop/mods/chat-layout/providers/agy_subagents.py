import glob
import hashlib
import json
import os
import re

if "collect_cockpit_telemetry" not in globals():
    try: from cockpit_telemetry import collect_cockpit_telemetry
    except ImportError: collect_cockpit_telemetry = lambda *_a, **_kw: None

SUB_CID_RE = re.compile(r"conversation_?[Ii]d[\"'=:\s]+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})")
SYS_MSG_RE = re.compile(
    r"\[Message\]\s+timestamp=([^\s]+)\s+sender=([^\s]+)\s+priority=[^\s]+\s+content=([\s\S]+?)(?:\s*</SYSTEM_MESSAGE>\s*$|$)"
)
UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I)
IDLE_SUB_RE = re.compile(
    r"^Subagent\s+([0-9a-f]{8}-[0-9a-f-]{27,})\s+has\s+gone\s+idle\.\s*(?:This\s+was\s+the\s+subagent's\s+most\s+recent\s+response:\s*)?([\s\S]*)$",
    re.I,
)
TASK_PHASE_RE = re.compile(r"^-\s+\[phase\]\s+(.+)$")
TASK_AGENT_RE = re.compile(
    r"^-\s+\[agent:([^\]]+)\]\s+([^:]+):\s+(running|done|completed|failed|cancelled)(?:\s+\(([0-9a-f-]{8,})\))?(?::\s+(.*))?$",
    re.I,
)
ABS_PATH_RE = re.compile(r"(?:/(?:Users|home|tmp|var|opt|etc)/[^\s'\"`),;:]+|[A-Za-z]:\\[^\s'\"`),;:]+)")
SAFE_SKILL_RE = re.compile(r"^[A-Za-z0-9가-힣._:/-]{1,80}\Z")
SAFE_REL_RE = re.compile(r"^[A-Za-z0-9가-힣._/-]{1,120}\Z")
WIN_DRIVE_RE = re.compile(r"^[A-Za-z]:")
MEMFS_STATES = ("due", "advised", "prepared", "unknown")
MEMFS_COUNT_KEYS = ("system", "notes", "reference", "people", "skills", "facts", "agreements")


def _safe_int(val, default=0):
    if isinstance(val, bool) or val is None: return default
    try: return int(val)
    except (ValueError, TypeError): return default


def _clean_tokens(vals, limit, pattern, reject_dots=True):
    if not isinstance(vals, list): return []
    out, seen = [], set()
    for raw in vals:
        if not isinstance(raw, str) or not raw or raw != raw.strip() or raw in seen: continue
        if raw.startswith(("/", "\\", "~")) or WIN_DRIVE_RE.match(raw) or not pattern.match(raw) or any(p in ("", ".", "..") for p in raw.split("/")): continue
        seen.add(raw)
        out.append(raw)
        if len(out) >= limit: break
    return out


def _read_json_dict(path):
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            obj = json.load(fh)
        return obj if isinstance(obj, dict) else None
    except (OSError, ValueError, TypeError):
        return None


def extract_subagent_duty(prompt):
    s = re.sub(r"```[\s\S]*?```", " ", str(prompt or ""))
    s = ABS_PATH_RE.sub(" ", s)
    s = re.sub(r"\s+", " ", s).strip().strip("\"'` ")
    if not s:
        return ""
    first = re.split(r"(?:\.\s+|[?!\n]|—\s+)", s)[0].strip().strip("\"'` ")
    first = re.sub(r"^(?:you\s+are\s+(?:the\s+)?|you\s+own\s+|please\s+|task:\s*|\*\*task\*\*:?\s*)", "", first, flags=re.I).strip().strip("\"'` ")
    return first[:88]


def register_subagent_call(subagents, args, created_at=""):
    role, tn = str(args.get("Role") or "").strip('"').strip(), str(args.get("TypeName") or "").strip('"').strip()
    if not (role or tn):
        return None
    duty = extract_subagent_duty(args.get("Prompt") or "")
    entry = {"kind": "native-history", "name": role or tn, "role": tn or role, "model": str(args.get("Model") or "").strip('"').strip(), "duty": duty, "status": "working", "detail": duty, "launchedAt": str(created_at or ""), "conversationId": "", "lastReportAt": ""}
    subagents.append(entry)
    return entry


def bind_subagent_cid(subagents, cid_map, raw_content):
    if not (isinstance(raw_content, str) and subagents):
        return ""
    cm = SUB_CID_RE.search(raw_content)
    if not cm:
        return ""
    cid = cm.group(1).strip()
    if not cid or cid in cid_map:
        return cid
    target = next((s for s in subagents if not s.get("conversationId")), subagents[-1])
    target["conversationId"] = cid
    cid_map[cid] = target
    return cid


def mark_subagent_messaged(cid_map, reported_cids, args):
    rcp = str(args.get("Recipient") or "").strip('"').strip()
    if not rcp:
        return
    if rcp in cid_map:
        cid_map[rcp]["status"] = "working"
    reported_cids.discard(rcp)


def _make_subagent_turn(cid, sub, body, ts, status):
    clean = str(body or "").strip()
    if not clean:
        return None
    s = sub or {}
    return {"role": "subagent", "source": "subagent", "at": str(ts or ""), "text": clean[:4000], "work": [], "media": [], "subagent": {"id": cid, "name": s.get("name") or f"Subagent {cid[:6]}", "role": s.get("role") or "subagent", "duty": s.get("duty") or "", "model": s.get("model") or "", "status": status, "kind": "subagent"}}


def parse_system_subagent_message(raw_content, created_at, subagents, cid_map, reported_cids):
    if not isinstance(raw_content, str) or "[Message]" not in raw_content:
        return None
    m = SYS_MSG_RE.search(raw_content)
    if not m:
        return None
    ts = str(m.group(1) or created_at or "").strip()
    sender = str(m.group(2) or "").strip()
    body = str(m.group(3) or "").strip()
    if not body:
        return None
    if UUID_RE.match(sender):
        sub = cid_map.get(sender)
        if sub is None:
            sub = {"kind": "native-history", "name": f"Subagent {sender[:6]}", "role": "subagent", "model": "", "duty": "", "status": "done", "detail": "", "conversationId": sender, "launchedAt": "", "lastReportAt": ts}
            subagents.append(sub)
            cid_map[sender] = sub
        sub["status"] = "done"
        sub["lastReportAt"] = ts
        if not sub.get("detail"):
            sub["detail"] = " ".join(body.split())[:100]
        reported_cids.add(sender)
        return _make_subagent_turn(sender, sub, body, ts, "done")
    if sender.lower() == "system":
        im = IDLE_SUB_RE.match(body)
        if not im:
            return None
        cid = im.group(1).strip()
        resp = str(im.group(2) or "").strip()
        sub = cid_map.get(cid)
        if sub is not None:
            sub["status"] = "done"
            sub["lastReportAt"] = ts
        if cid in reported_cids or not resp:
            return None
        reported_cids.add(cid)
        return _make_subagent_turn(cid, sub, resp, ts, "done")
    return None


def _format_summary_preview(val):
    if isinstance(val, str):
        return val.strip()[:1200]
    if isinstance(val, dict):
        parts = []
        for k in ("verdict", "status", "summary", "phase", "error", "ok"):
            v = val.get(k)
            if v is not None and str(v).strip():
                parts.append(f"{k}: {str(v).strip()[:160]}")
        return "\n".join(parts)[:1200] if parts else json.dumps(val, ensure_ascii=False)[:1200]
    return ""


def collect_dag_reports(roots, conv_id="", surface_base="", brain_dir=""):
    cand_files = []
    for r in roots or []:
        cand_files.extend(glob.glob(os.path.join(r, ".omo", "dags", "runs", "*.json")))
    if conv_id and surface_base:
        chash = hashlib.sha256(conv_id.encode("utf-8", "replace")).hexdigest()[:24]
        orch_fp = os.path.join(surface_base, chash, "orchestration.json")
        if os.path.isfile(orch_fp):
            cand_files.append(orch_fp)
    cand_files.sort(key=lambda p: os.path.getmtime(p) if os.path.isfile(p) else 0, reverse=True)
    reports, seen_keys = [], set()
    for fp in cand_files[:4]:
        doc = _read_json_dict(fp)
        nodes = doc.get("nodes") if isinstance(doc, dict) else None
        if not isinstance(nodes, dict) or not nodes:
            continue
        rkey = str(doc.get("key") or os.path.splitext(os.path.basename(fp))[0]).strip()
        rname = str(doc.get("name") or rkey).strip()[:80]
        doc_at = str(doc.get("updated_at") or "")
        for nid, raw in nodes.items():
            if not isinstance(raw, dict):
                continue
            uid = f"{rkey}:{nid}"
            if uid in seen_keys:
                continue
            seen_keys.add(uid)
            st = str(raw.get("status") or "pending").lower()
            st = "completed" if st == "done" else st
            raw_mode = str(raw.get("mode") or "").strip().lower()
            mode = raw_mode or ("hc_lane" if raw.get("lane_address") else ("swarm_group" if raw.get("channel") else "agent"))
            reports.append({
                "runKey": rkey, "runName": rname, "id": str(nid), "status": st, "mode": mode,
                "wave": int(raw["wave"]) if isinstance(raw.get("wave"), int) and raw["wave"] > 0 else 1,
                "route": str(raw.get("route") or raw.get("category") or ""), "model": str(raw.get("model") or raw.get("tier") or ""),
                "at": str(raw.get("completed_at") or raw.get("started_at") or doc_at), "laneAddress": str(raw.get("lane_address") or ""),
                "conversationId": str(raw.get("conversation_id") or ""), "error": str(raw.get("error") or "")[:400], "preview": _format_summary_preview(raw.get("result")),
            })
            if len(reports) >= 16:
                return reports
    if brain_dir and len(reports) < 16:
        tdir = os.path.join(brain_dir, ".system_generated", "tasks")
        if os.path.isdir(tdir):
            for fp in sorted(glob.glob(os.path.join(tdir, "task-*.log")), key=os.path.getmtime, reverse=True)[:4]:
                rkey = os.path.splitext(os.path.basename(fp))[0]
                wave, phase = 1, ""
                try:
                    with open(fp, "r", encoding="utf-8", errors="replace") as fh:
                        lines = fh.read().splitlines()
                except OSError:
                    continue
                for ln in lines:
                    s = ln.strip()
                    pm = TASK_PHASE_RE.match(s)
                    if pm:
                        phase = pm.group(1).strip()
                        wave += 1
                        continue
                    am = TASK_AGENT_RE.match(s)
                    if am:
                        route, nid, st_raw, cid, tail = am.groups()
                        uid = f"{rkey}:{nid.strip()}"
                        if uid in seen_keys:
                            continue
                        seen_keys.add(uid)
                        st = "completed" if st_raw.lower() in ("done", "completed") else st_raw.lower()
                        reports.append({
                            "runKey": rkey, "runName": phase or rkey, "id": nid.strip(), "status": st,
                            "wave": wave, "route": route.strip(), "model": "", "mode": "agent",
                            "at": "", "laneAddress": "", "conversationId": (cid or "").strip(),
                            "error": "", "preview": (tail or "").strip().strip('"')[:600],
                        })
                        if len(reports) >= 16:
                            return reports
    return reports


def collect_capabilities_memory(sdir, kw_doc, sl):
    d = (_read_json_dict(os.path.join(sdir, "capabilities_memory.json")) if sdir else None) or {}
    g = lambda o, k: o[k] if isinstance(o, dict) and isinstance(o.get(k), dict) else {}
    s_raw, kw = g(sl, "omo_summary"), kw_doc if isinstance(kw_doc, dict) else {}
    use_sum = (not bool(d)) or (bool(s_raw) and _safe_int(s_raw.get("seq")) > _safe_int(d.get("seq")))
    if use_sum:
        s, gr = s_raw, g(s_raw, "guardrails")
        sv = lambda k, fb=None: s[k] if s.get(k) is not None else fb
        cm = str(sv("compound_mode", kw.get("compound_mode") or ""))
        if not (s or cm): return None
        ki, armed, gl = (s["keywords"] if isinstance(s.get("keywords"), list) else (kw.get("items") or [])), bool(sv("armed", kw.get("armed"))), str(sv("goal_loop", kw.get("goal_loop") or "none")) or "none"
        br, recent, loaded, act_roles = {}, [], _clean_tokens(s.get("loaded_skills"), 8, SAFE_SKILL_RE), _clean_tokens(s.get("active_cap_roles"), 8, SAFE_SKILL_RE)
        pick, raw_alert_v = (lambda k: gr[k] if k in gr and gr[k] is not None else s.get(k)), (gr["alert_count"] if gr.get("alert_count") is not None else s.get("guardrail_alerts"))
        head, en, tok_est, tok_cap = str(s.get("memfs_head") or ""), bool(sv("enabled", s.get("memfs_head"))), s.get("memfs_tokens_est"), (s.get("system_token_cap") or s.get("memfs_token_cap"))
        refl, dream, kib_cnt, kib_raw, lc_raw, raw_cnts = bool(s.get("reflection_due")), bool(s.get("dream_overdue")), s.get("kibitz_count"), s.get("kibitz_paths"), str(s.get("lifecycle_status") or "").strip().lower(), {}
        seq, updated = _safe_int(s.get("seq")), ""
    else:
        m, c, mf, gr = g(d, "modes"), g(d, "capabilities"), g(d, "memfs"), g(d, "guardrails")
        cm, ki, armed, gl = str(m.get("compound_mode") or ""), m.get("keywords") if isinstance(m.get("keywords"), list) else [], bool(m.get("armed")), str(m.get("goal_loop") or "none") or "none"
        br = {str(r): {"server": str(v.get("server") or ""), "connected": bool(v.get("connected")), "calls": _safe_int(v.get("calls")), "recallCount": _safe_int(v.get("recall_count")), "retainCount": _safe_int(v.get("retain_count")), "lastTool": str(v.get("last_tool") or ""), "lastOk": v.get("last_ok") is not False, "lastAt": str(v.get("last_at") or ""), "loadedSkills": _clean_tokens(v.get("loaded_skills"), 8, SAFE_SKILL_RE), "lastProject": str(v.get("last_project") or "")} for r, v in g(c, "by_role").items() if isinstance(v, dict)}
        recent, loaded, act_roles = [e for e in (c["recent_events"][-8:] if isinstance(c.get("recent_events"), list) else []) if isinstance(e, dict)], _clean_tokens(br.get("skill_catalog", {}).get("loadedSkills"), 8, SAFE_SKILL_RE), sorted(r for r, v in br.items() if v["connected"])
        pick, raw_alert_v, kb = (lambda k: gr.get(k)), gr.get("alert_count"), g(mf, "kibitz")
        head, en, tok_est, tok_cap = str(mf.get("head_sha") or ""), bool(mf.get("enabled")), mf.get("system_tokens_est"), mf.get("system_token_cap")
        refl, dream, kib_cnt, kib_raw, lc_raw, raw_cnts = bool(mf.get("reflection_due")), bool(mf.get("dream_overdue")), kb.get("surfaced_count"), kb.get("last_paths"), str(mf.get("lifecycle_status") or "").strip().lower(), g(mf, "counts")
        seq, updated = _safe_int(d.get("seq")), str(d.get("updated_at") or "")
    claim_u, edit_p, stale_a, doom_max = bool(pick("claim_unverified")), bool(pick("edit_verify_pending")), bool(pick("stale_guard_active")), max(0, _safe_int(pick("doom_loop_max_streak")))
    doom_a = bool(pick("doom_loop_active")) or doom_max >= 3
    core_alerts = int(claim_u) + int(doom_a) + int(stale_a)
    guardrails = {"alertCount": max(0, _safe_int(raw_alert_v), core_alerts) if raw_alert_v is not None else (core_alerts + int(edit_p)), "claimUnverified": claim_u, "claimFlaggedCount": max(0, _safe_int(pick("claim_flagged_count"))), "editVerifyPending": edit_p, "doomLoopActive": doom_a, "doomLoopMaxStreak": doom_max, "staleGuardActive": stale_a, "nestedPending": max(0, _safe_int(pick("nested_pending"))), "compactionEpoch": max(0, _safe_int(pick("compaction_epoch")))}
    memfs = {"enabled": en, "headSha": head, "systemTokensEst": max(0, _safe_int(tok_est)), "systemTokenCap": max(1, _safe_int(tok_cap, 4000)), "reflectionDue": refl, "dreamOverdue": dream, "kibitzCount": max(0, _safe_int(kib_cnt)), "kibitzPaths": _clean_tokens(kib_raw, 4, SAFE_REL_RE), "lifecycleStatus": lc_raw if lc_raw in MEMFS_STATES else ""}
    if raw_cnts: memfs["counts"] = {k: max(0, _safe_int(raw_cnts.get(k))) for k in MEMFS_COUNT_KEYS}
    return {"seq": seq, "updatedAt": updated, "modes": {"keywords": [str(x).strip().upper() for x in ki if str(x).strip()], "armed": armed, "goalLoop": gl, "compoundMode": cm}, "capabilities": {"byRole": br, "recentEvents": recent, "activeRoles": act_roles}, "memfs": memfs, "guardrails": guardrails, "loadedSkills": loaded}
