import hashlib, json, os, re, sys, tempfile, time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from agy_discover import _extract_needles, _has_any_uri, _match_row_workspace, _norm_title_hint, _read_db_rows, collect_pid_owners, conv_born_ts, conv_matches_hints, is_owned_by_other_pid, lookup_db_meta, match_by_screen_hint, proc_start_ts, query_db_candidates, real_path as real
from agy_subagents import collect_capabilities_memory, collect_cockpit_telemetry, collect_dag_reports
from agy_swarm import collect_artifacts, collect_dags_summary, collect_statusline_prefs, collect_swarm
from agy_transcript import IMG_EXTS, is_transcript_settled, parse_steps, read_tail_lines, reduce_transcript_window

IO_ERR, _NUM = (OSError, ValueError, TypeError, KeyError), (int, float)
_j, _f, _d = os.path.join, os.path.isfile, os.path.isdir
MD_EXTS = (".md", ".txt", ".json")
REPO_PATH_RE = re.compile(r"([A-Za-z]:[\\/][^\s\"'<>|*?,;()]+|/(?!dev/|proc/|sys/)[^\s\"'<>|*?:,;()]+/[^\s\"'<>|*?:,;()]+)")
SLUG_NON_ALNUM_RE, ESCAPED_WS_RE = re.compile(r"[^a-z0-9]+"), re.compile(r'\\[nrt"]')
CHECK_DONE_RE, CHECK_TODO_RE = re.compile(r"^\s*[-*]\s+\[[xX]\]\s+", re.M), re.compile(r"^\s*[-*]\s+\[\s\]\s+", re.M)
_tpath = lambda a, c: _j(a, "brain", c, ".system_generated", "logs", "transcript.jsonl")
_lpath = lambda a, c: _j(a, "presence", f"{c}.lock")


def read_json(p):
    try: v = json.load(open(p, "r", encoding="utf-8", errors="replace")); return v if isinstance(v, dict) else None
    except IO_ERR: return None


def read_text(p):
    try: return open(p, "r", encoding="utf-8", errors="replace").read()
    except OSError: return ""


def fmt_dur(sec):
    try: s = int(max(0, float(sec)))
    except (ValueError, TypeError): return ""
    return f"{s // 86400}d{(s % 86400) // 3600}h" if s >= 86400 else (f"{s // 3600}h{(s % 3600) // 60}m" if s >= 3600 else f"{max(1, (s + 59) // 60)}m")


def conv_mtime(agy_dir, cid, fallback_ts=0.0):
    best = float(fallback_ts or 0.0)
    for fp in (_tpath(agy_dir, cid), _lpath(agy_dir, cid)):
        try:
            if _f(fp): best = max(best, os.path.getmtime(fp))
        except OSError: pass
    return best


def _pin_ws_ok(ad, cid, cn):
    return next((not _has_any_uri(r[2]) or bool(_match_row_workspace(r[2], cn, False, None)[0]) for r in _read_db_rows(ad, 200) if str(r[0] or "").strip() == cid), True)


def resolve_conv(agy_dir, surface_base, cwd_norm, sl, now, fg_pid=0, created_s=0.0, home_norm="", space_hint="", screen_hint="", resume_id="", title_hint=""):
    has_brain = lambda cid: bool(cid and _f(_tpath(agy_dir, cid)))
    eff_start_s = max(float(created_s or 0.0), proc_start_ts(fg_pid) if fg_pid > 0 else 0.0)
    owners = collect_pid_owners(surface_base) if fg_pid > 0 else {}
    def fresh_ok(cid, ts=0.0, check_born=True):
        if is_owned_by_other_pid(cid, fg_pid, owners): return False
        if eff_start_s > 0:
            if conv_mtime(agy_dir, cid, ts) < (eff_start_s - 30.0): return False
            if check_born:
                born = conv_born_ts(agy_dir, cid)
                if born > 0 and born < (eff_start_s - 60.0): return False
        return True
    base_eq = lambda p: bool(space_hint and os.path.basename(str(p or "").rstrip("\\/")).lower() == space_hint)
    is_blank = str(screen_hint or "").strip() == "__BLANK__"
    broad = not cwd_norm or (home_norm and cwd_norm == home_norm)
    th_low, has_scr = _norm_title_hint(title_hint), bool(_extract_needles(screen_hint))
    rid, pin_fb, pid_fb = str(resume_id or "").strip().lower(), None, None
    if rid.startswith("pin:"):
        pc = rid[4:].strip()
        if not is_blank and pc and has_brain(pc) and not is_owned_by_other_pid(pc, fg_pid, owners) and (broad or _pin_ws_ok(agy_dir, pc, cwd_norm)):
            ph, pcf, _, ps = conv_matches_hints(agy_dir, pc, title_hint, screen_hint)
            if ps or (not pcf and not has_scr and (ph or not th_low)): return pc, "pin", ""
            if not pcf: pin_fb = (pc, "pin", "")
    elif rid and has_brain(rid): return rid, "resume_arg", ""
    if fg_pid > 0 and _d(surface_base):
        best = None
        try:
            for dn in os.listdir(surface_base):
                if dn[:1] in ("_", "."): continue
                sdir = _j(surface_base, dn)
                rs = read_json(_j(sdir, "resume_state.json")) or {}
                try: pid = int(rs.get("lastParentPid") or 0)
                except (ValueError, TypeError): pid = 0
                if pid != fg_pid: continue
                kw, td = read_json(_j(sdir, "active_keyword.json")) or {}, read_json(_j(sdir, "active_todos.json")) or {}
                cid = str(kw.get("convId") or td.get("convId") or "").strip()
                if not cid: continue
                sc = (int(has_brain(cid)), int(_f(_lpath(agy_dir, cid))), int(bool(sl and sl.get("conversation_id") == cid)), conv_mtime(agy_dir, cid, max(float(kw.get("ts") or 0), float(td.get("ts") or 0))))
                if best is None or sc > best[0]: best = (sc, cid, str(kw.get("cwd") or ""))
        except OSError: pass
        if best:
            bh, bcf, _, bs = conv_matches_hints(agy_dir, best[1], title_hint, screen_hint)
            if bs or (not bcf and not has_scr and (bh or not th_low)): return best[1], "pid", best[2]
            if not bcf: pid_fb = (best[1], "pid", best[2])
    if is_blank: return "", "", ""
    has_scope, sl_fb = bool((cwd_norm and not broad) or (broad and space_hint)), None
    if sl and isinstance(sl.get("conversation_id"), str):
        sl_cid, sl_cwd, sl_ts = sl["conversation_id"].strip(), str(sl.get("cwd") or ""), float(sl.get("ts") or 0)
        if (cwd_norm and not broad and real(sl_cwd) == cwd_norm) or (broad and base_eq(sl_cwd)):
            sl_hit, sl_conflict, _, sl_scr_strong = conv_matches_hints(agy_dir, sl_cid, title_hint, screen_hint)
            if (sl_scr_strong or not sl_conflict) and fresh_ok(sl_cid, sl_ts, check_born=not (sl_hit or sl_scr_strong)):
                sl_res = (sl_cid, ("statusline" if not broad else "statusline_space"), sl_cwd)
                if sl_scr_strong or (not has_scr and (sl_hit or not th_low)): return sl_res
                sl_fb = sl_res
    if cwd_norm or broad:
        best_sc, best_cid, best_cwd, best_src, surface_cwds = None, "", "", "surface_cwd", {}
        if _d(surface_base):
            try:
                for dn in os.listdir(surface_base):
                    if dn[:1] in ("_", "."): continue
                    kw = read_json(_j(surface_base, dn, "active_keyword.json"))
                    if not (kw and kw.get("convId")): continue
                    kw_cwd, cid = str(kw.get("cwd") or ""), str(kw["convId"]).strip()
                    if kw_cwd: surface_cwds[cid] = kw_cwd
                    exact = bool(cwd_norm and not broad and real(kw_cwd) == cwd_norm)
                    if not (exact or (broad and base_eq(kw_cwd))): continue
                    ts = float(kw.get("ts") or 0)
                    if not fresh_ok(cid, ts): continue
                    sc = (int(has_brain(cid)), 0, 0, 0, 1, 1, 1, 0, 0, 1, int(_f(_lpath(agy_dir, cid))), ts if ts > 0 else conv_mtime(agy_dir, cid, ts))
                    if best_sc is None or sc > best_sc: best_sc, best_cid, best_cwd, best_src = sc, cid, kw_cwd, ("surface_cwd" if exact else "surface_space")
            except OSError: best_cid = ""
        db_hit = query_db_candidates(agy_dir, cwd_norm, broad, base_eq if space_hint else None, has_brain, fresh_ok, eff_start_s, now, fg_pid, owners, title_hint, screen_hint, surface_cwds)
        if db_hit and db_hit[2] in ("db_screen", "db_title"): return db_hit[1], db_hit[2], db_hit[3]
        if pid_fb or pin_fb: return pid_fb or pin_fb
        if db_hit and (best_sc is None or db_hit[0] > best_sc): return db_hit[1], db_hit[2], db_hit[3]
        if sl_fb: return sl_fb
        if best_cid and has_brain(best_cid): return best_cid, best_src, best_cwd
        if cwd_norm and not broad and _d(surface_base):
            ckey = hashlib.sha256(cwd_norm.encode("utf-8", "replace")).hexdigest()[:12]
            ctodo = read_json(_j(surface_base, "_cwd_todos", f"{ckey}.json")) or {}
            if ctodo.get("convId") and fresh_ok(str(ctodo["convId"]).strip(), float(ctodo.get("ts") or 0)) and has_brain(str(ctodo["convId"]).strip()):
                return str(ctodo["convId"]).strip(), "cwd_todos", ""
        if best_cid: return best_cid, best_src, best_cwd
    if screen_hint and not has_scope:
        scr_hit = match_by_screen_hint(agy_dir, screen_hint, has_brain, lambda cid, ts=0.0: fresh_ok(cid, ts, False), now, fg_pid, owners, cwd_norm, broad, base_eq if space_hint else None)
        if scr_hit: return scr_hit[1], scr_hit[2], scr_hit[3]
    return pid_fb or pin_fb or ("", "", "")


def _safe_ts(doc, path, now):
    try: mt = os.path.getmtime(path) if path and _f(path) else 0.0
    except OSError: mt = 0.0
    try: raw = float(doc.get("ts") or 0) if isinstance(doc, dict) else 0.0
    except (ValueError, TypeError): raw = 0.0
    return mt if (raw <= 0 or raw > now + 120.0) else raw


def collect_quotas(agy_dir, sl, now):
    qs, sl_p, cu_p = [], _j(agy_dir, "statusline-last.json"), _j(agy_dir, "cache", "agy-usage.json")
    cu = read_json(cu_p) or {}
    sl_q = sl.get("quota") if isinstance(sl.get("quota"), dict) else {}
    cu_q = cu.get("quota") if isinstance(cu.get("quota"), dict) else {}
    qsrc = {**sl_q, **cu_q} if (bool(cu_q) and (_safe_ts(cu, cu_p, now) >= _safe_ts(sl, sl_p, now) or not sl_q)) else {**cu_q, **sl_q}
    if isinstance(qsrc, dict):
        for k, lbl in (("gemini-5h", "G5h"), ("gemini-weekly", "G7d"), ("3p-5h", "3P5h"), ("3p-weekly", "3P7d")):
            b = qsrc.get(k)
            if isinstance(b, dict) and isinstance(b.get("remaining_fraction"), _NUM):
                rf, rt = float(b["remaining_fraction"]), str(b.get("reset_time") or "")
                if lbl.startswith("3P") and rf >= 0.999 and (not rt or rt.startswith("1970")): continue
                ris = b.get("reset_in_seconds")
                qs.append({"label": lbl, "pct": int(round(rf * 100)), "reset": fmt_dur(ris) if isinstance(ris, _NUM) and ris > 0 and not rt.startswith("1970") else ""})
    cdx = read_json(_j(agy_dir, "cache", "codex-rate-limits.json")) or {}
    rl = cdx.get("rate_limits") if isinstance(cdx.get("rate_limits"), dict) else cdx
    for wk in ("primary", "secondary"):
        w = rl.get(wk) if isinstance(rl, dict) else None
        if isinstance(w, dict) and isinstance(w.get("window_minutes"), _NUM) and w["window_minutes"] >= 7200 and isinstance(w.get("used_percent"), _NUM):
            ra = w.get("resets_at")
            qs.append({"label": "codex 7d", "pct": max(0, min(100, int(round(100 - float(w["used_percent"]))))), "reset": fmt_dur(float(ra) - now) if isinstance(ra, _NUM) and float(ra) > now else ""})
    cld = (read_json(_j(agy_dir, "cache", "claude-rate-limits.json")) or {}).get("seven_day")
    if isinstance(cld, dict) and isinstance(cld.get("used_percentage"), _NUM):
        ra = cld.get("resets_at")
        if not (isinstance(ra, _NUM) and float(ra) <= now): qs.append({"label": "claude 7d", "pct": max(0, min(100, int(round(100 - float(cld["used_percentage"]))))), "reset": fmt_dur(float(ra) - now) if isinstance(ra, _NUM) and float(ra) > now else ""})
    return qs


def collect_workspace(cwd_arg, conv_id, home, now, surface_base="", brain_dir=""):
    goal, plan, mem = None, None, None
    cur = os.path.abspath(cwd_arg) if cwd_arg and _d(cwd_arg) else ""
    roots = [cur] if cur else []
    for _ in range(6):
        if not cur or os.path.dirname(cur) == cur: break
        cur = os.path.dirname(cur)
        if _d(_j(cur, ".omo")) or os.path.exists(_j(cur, ".git")): roots.append(cur)
    scid = re.sub(r"[^A-Za-z0-9._-]+", "_", conv_id).strip("._")[:120] if conv_id else ""
    mdir = _j(os.environ.get("OMO_MEMORY_HOME", "").strip() or _j(home, ".omo", "memory"), "agents")
    for r in roots:
        if scid and not goal:
            gd = read_json(_j(r, ".omo", "ulw-loop", scid, "goals.json"))
            gl = gd.get("goals") if gd else None
            if isinstance(gl, list) and gl and str(gd.get("driverStatus") or "").lower() not in ("completed", "paused", "stopped"):
                dn = sum(1 for g in gl if isinstance(g, dict) and g.get("status") == "complete")
                if dn < len(gl):
                    act = next((g for g in gl if isinstance(g, dict) and g.get("status") != "complete"), gl[0])
                    goal = {"id": str(act.get("id") or "G001"), "title": str(act.get("title") or ""), "done": dn, "total": len(gl)}
        if not mem and _d(mdir):
            slug = SLUG_NON_ALNUM_RE.sub("-", (os.path.basename(r) or "agent").lower()).strip("-")[:40] or "agent"
            gdir = _j(mdir, f"{slug}-{hashlib.sha256(r.encode('utf-8', 'replace')).hexdigest()[:8]}", "repo", ".git")
            if _d(gdir): mem = {"name": slug, "age": fmt_dur(now - os.path.getmtime(gdir)), "kibitz": 0}
        bd = read_json(_j(r, ".omo", "boulder.json")) if conv_id and not plan else None
        if bd and conv_id in str(bd.get("session_ids") or ""):
            ap = str(bd.get("active_plan") or bd.get("plan_path") or "")
            txt = read_text(ap if os.path.isabs(ap) else _j(r, ap)) if ap else ""
            c, u = len(CHECK_DONE_RE.findall(txt)), len(CHECK_TODO_RE.findall(txt))
            if u > 0: plan = {"name": str(bd.get("plan_name") or os.path.basename(ap)), "done": c, "total": c + u}
    return goal, plan, collect_dags_summary(roots), collect_dag_reports(roots, conv_id, surface_base, brain_dir), mem


def infer_repo_from_brain(brain_dir, home_norm, space_hint=""):
    tp, fb, seen = _j(brain_dir, ".system_generated", "logs", "transcript.jsonl"), "", set()
    for raw in reversed(read_tail_lines(tp, 524288)[-120:]):
        clean = ESCAPED_WS_RE.sub(" ", raw.decode("utf-8", "replace")).replace("\\\\", "\\")
        for m in reversed(list(REPO_PATH_RE.finditer(clean))):
            cand = m.group(1).rstrip(".,;:)]}'\"\\")
            if os.name == "nt": cand = os.path.normpath(cand)
            cur = cand if _d(cand) else os.path.dirname(cand)
            for _ in range(10):
                if not cur or cur in seen or real(cur) == home_norm or os.path.dirname(cur) == cur or ".omo" in cur.replace("\\", "/").split("/"): break
                seen.add(cur)
                if os.path.exists(_j(cur, ".git")):
                    if not space_hint or os.path.basename(cur.rstrip("\\/")).lower() == space_hint: return cur
                    fb = fb or cur; break
                cur = os.path.dirname(cur)
    return fb


def main():
    av = lambda i: sys.argv[i] if len(sys.argv) > i else ""
    cwd, bare, sp_h, sc_h, r_id, t_h = av(1), av(2), av(5).strip().lower(), av(6), av(7).strip(), av(8).strip()
    try: fg_pid, created_s = (int(av(3)) if av(3).strip() else 0), (float(av(4)) / 1000.0 if av(4).strip() else 0.0)
    except ValueError: fg_pid, created_s = 0, 0.0
    home = os.path.expanduser("~")
    h_norm, c_norm, now = real(home), real(cwd), time.time()
    ad, sbase = _j(home, ".gemini", "antigravity-cli"), os.environ.get("OMO_SURFACE_BASE", "").strip() or _j(tempfile.gettempdir(), "omo-native-surface")
    sl, cfg = read_json(_j(ad, "statusline-last.json")) or {}, read_json(_j(ad, "settings.json")) or {}
    cid, csrc, rcwd = resolve_conv(ad, sbase, c_norm, sl, now, fg_pid, created_s, h_norm, sp_h, sc_h, r_id, t_h)
    if not cid: return print("null")
    ecwd, sl_ok = rcwd or (cwd if c_norm and c_norm != h_norm else ""), bool(sl.get("conversation_id") == cid)
    cw = sl.get("context_window") if sl_ok and isinstance(sl.get("context_window"), dict) else {}
    ctx = round(float(cw["used_percentage"]), 1) if isinstance(cw.get("used_percentage"), _NUM) else None
    smdl = str(sl["model"].get("display_name") or sl["model"].get("id") or "") if sl_ok and isinstance(sl.get("model"), dict) else ""
    mdl, cyc = smdl or str(cfg.get("model") or ""), (str(sl.get("cycle_mode") or "") if sl_ok else "") or str(cfg.get("agentMode") or "")
    bdir = _j(ad, "brain", cid)
    _mt_raw = av(10).strip().lower()
    max_turns = 0 if _mt_raw in ("0", "all") else (int(_mt_raw) if re.fullmatch(r"[1-9]\d*", _mt_raw) else 32)
    turns, todos, subs, arts, pp, total_turns, has_more_older = reduce_transcript_window(bdir, mdl, max_turns)
    if not ecwd or real(ecwd) == h_norm: ecwd = infer_repo_from_brain(bdir, h_norm, sp_h) or ecwd
    sdir = _j(sbase, hashlib.sha256(cid.encode("utf-8", "replace")).hexdigest()[:24])
    if todos is None:
        td = read_json(_j(sdir, "active_todos.json")) or {}
        if (now - float(td.get("ts") or 0)) <= 21600: todos = parse_steps(td.get("incomplete_json"))
    kwr = read_json(_j(sdir, "active_keyword.json"))
    kwd = kwr if (kwr and (now - float(kwr.get("ts") or 0)) < 1800) else None
    rkw = (kwd.get("items") or kwd.get("keywords")) if kwd else ""
    kws = [str(x).strip().upper() for x in (rkw if isinstance(rkw, list) else str(rkw or "").split(",")) if str(x).strip()]
    cm = collect_capabilities_memory(sdir, kwd, sl if sl_ok else None)
    for k in (cm["modes"]["keywords"] if cm else ()):
        if k not in kws: kws.append(k)
    armed = bool((read_json(_j(sdir, "ultrawork_armed.json")) or {}).get("armed") or (cm and cm["modes"]["armed"]))
    cmode = cm["modes"]["compoundMode"] if cm else (str(kwd.get("compound_mode") or "") if kwd else "")
    sb = re.sub(r"[^A-Za-z0-9._-]+", "_", bare).strip("._")
    hcs = [{"kind": "hc", "address": str(x["address"]), "name": str(x.get("name") or x.get("role") or x["address"]), "model": str(x.get("model") or ""), "category": str(x.get("category") or x.get("template") or ""), "status": str(x.get("status") or "idle"), "detail": str(x.get("summary") or x.get("title") or "")} for x in ((read_json(_j(sbase, f"_hc_live_{sb}.json")) or {}).get("lanes") or []) if sb and isinstance(x, dict) and x.get("address")]
    goal, plan, dags, dreps, mem = collect_workspace(ecwd or cwd, cid, home, now, sbase, bdir)
    if mem and cm and cm["memfs"]["kibitzCount"] > 0: mem["kibitz"] = cm["memfs"]["kibitzCount"]
    tl = todos or []
    act = next((str(x.get("title") or "") for x in tl if isinstance(x, dict) and x.get("status") == "in_progress" and x.get("title")), "")
    ctitle, dbs = lookup_db_meta(ad, cid)
    for s in subs[-8:]:
        if isinstance(s, dict) and s.get("status") == "working" and s.get("conversationId") and lookup_db_meta(ad, s["conversationId"])[1] == "CASCADE_RUN_STATUS_IDLE": s["status"] = "done"
    sw = collect_swarm(bdir)
    has_sub = any(str(x.get("status") or "").lower() in ("working", "running", "active", "busy") for x in hcs) or any(str(x.get("status") or "").lower() == "working" for x in subs[-8:]) or (isinstance(sw, dict) and int((sw.get("counts") or {}).get("working") or 0) > 0) or any(int(d.get("running") or 0) > 0 for d in (dags or []) if isinstance(d, dict))
    tset = False if (has_sub and not pp) else is_transcript_settled(bdir, pp)
    ast = (str(sl.get("agent_state") or "") if sl_ok else "") or ("BLOCKED" if pp else ("WORKING" if (dbs == "CASCADE_RUN_STATUS_RUNNING" or has_sub) else ("READY" if dbs == "CASCADE_RUN_STATUS_IDLE" and tset else "")))
    if has_sub and not pp and ast.upper() in ("", "READY", "IDLE"): ast = "WORKING"
    print(json.dumps({"provider": "agy", "resolvedCwd": ecwd, "convId": cid, "convSource": csrc, "convTitle": ctitle, "model": mdl, "agentState": ast, "dbStatus": dbs, "turnSettled": tset, "hasActiveSubagents": has_sub, "cycleMode": cyc, "ctxPct": ctx, "quotas": collect_quotas(ad, sl, now), "statuslinePrefs": collect_statusline_prefs(ad), "keywords": kws, "compoundMode": cmode, "ulwArmed": armed, "capabilitiesMemory": cm, "cockpitTelemetry": collect_cockpit_telemetry(ecwd or cwd, cid, home, bdir, dreps, hcs, cm), "mem": mem, "goal": goal, "plan": plan, "dags": dags, "dagReports": dreps, "todos": tl, "todoDone": sum(1 for x in tl if x.get("status") in ("done", "skipped")), "todoTotal": len(tl), "activeTodoPreview": act, "hcLanes": hcs, "recentSubagents": subs, "turns": turns, "totalTurns": total_turns, "hasMoreOlder": has_more_older, "artifacts": collect_artifacts(bdir, arts, turns), "pendingPrompt": pp, "swarm": sw}))


if __name__ == "__main__":
    main()
