from __future__ import annotations

import datetime, glob, json, os


def _read_json_dict(path: str) -> dict | None:
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as f:
            obj = json.load(f)
        return obj if isinstance(obj, dict) else None
    except (OSError, ValueError):
        return None


def _fmt_mtime(ts: float) -> str:
    return datetime.datetime.fromtimestamp(ts).strftime("%Y-%m-%d %H:%M:%S")


def _count_nodes(nodes: list[dict]) -> dict:
    c = {"running": 0, "completed": 0, "failed": 0, "pending": 0, "skipped": 0}
    for n in nodes:
        st = n.get("status") if isinstance(n, dict) else "pending"
        c[st if st in c else "pending"] += 1
    return c


def _make_node(nid: str, *, label: str = "", status: str = "pending", wave: int = 1, route: str = "", model: str = "", mode: str = "agent", deps: list[str] | None = None, conv_id: str = "", lane: str = "", preview: str = "", error: str = "") -> dict:
    return {
        "id": str(nid), "label": str(label or nid), "source": "live", "generation": 0, "updatedAt": "",
        "status": status, "activity": None, "wave": max(1, int(wave or 1)), "route": str(route),
        "model": str(model), "mode": str(mode or "agent"), "deps": [str(d) for d in (deps or []) if str(d).strip()],
        "cached": False, "dynamic": False, "forkOf": "", "verifierFor": [], "conversationId": str(conv_id),
        "laneAddress": str(lane), "channel": "", "elapsedSec": None, "error": str(error)[:500],
        "pauseReason": "", "pendingApprovalId": "", "preview": str(preview)[:1200], "previewTruncated": len(str(preview)) > 1200, "summary": None,
    }


def _collect_canvas_runs(root: str) -> list[dict]:
    if not root:
        return []
    cdir = os.path.join(root, ".omo", "canvas")
    if not os.path.isdir(cdir):
        return []
    out = []
    for fp in sorted(glob.glob(os.path.join(cdir, "*.json")), key=os.path.getmtime, reverse=True)[:6]:
        if os.path.basename(fp).startswith("."):
            continue
        doc = _read_json_dict(fp)
        if not doc or doc.get("schema") != "gild-canvas-v1" or not isinstance(doc.get("nodes"), dict) or not doc["nodes"]:
            continue
        raw_nodes = doc["nodes"]
        raw_edges = doc.get("edges") if isinstance(doc.get("edges"), dict) else {}
        deps_by_id: dict[str, list[str]] = {str(nid): [] for nid in raw_nodes}
        for ed in raw_edges.values():
            if not isinstance(ed, dict):
                continue
            fr = str((ed.get("from") or {}).get("nodeId") or "").strip()
            to = str((ed.get("to") or {}).get("nodeId") or "").strip()
            if fr and to and fr != to and to in deps_by_id and fr in deps_by_id and fr not in deps_by_id[to]:
                deps_by_id[to].append(fr)
        memo: dict[str, int] = {}
        visiting: set[str] = set()
        def wave_of(nid: str) -> int:
            if nid in memo: return memo[nid]
            if nid in visiting: return 1
            visiting.add(nid)
            w = 1
            for d in deps_by_id.get(nid, []):
                if d not in visiting:
                    w = max(w, wave_of(d) + 1)
            visiting.discard(nid)
            memo[nid] = w
            return w
        nodes = []
        for nid, nraw in list(raw_nodes.items())[:32]:
            if not isinstance(nraw, dict):
                continue
            w = wave_of(str(nid))
            acyc = [d for d in deps_by_id.get(str(nid), []) if wave_of(d) < w]
            st_raw = str(nraw.get("status") or "pending").lower()
            st = "completed" if st_raw in ("done", "completed") else (st_raw if st_raw in ("running", "failed", "paused", "skipped") else "pending")
            kind = str(nraw.get("kind") or "agent").lower()
            mode = "hc_lane" if kind == "hc_lane" else ("swarm_group" if kind == "swarm_group" else "agent")
            nodes.append(_make_node(str(nid), label=str(nraw.get("label") or nid), status=st, wave=w, route=str(nraw.get("role") or nraw.get("category") or kind), model=str(nraw.get("model") or ""), mode=mode, deps=acyc, preview=str(nraw.get("prompt") or nraw.get("subtitle") or "")))
        if not nodes:
            continue
        nodes.sort(key=lambda x: (x["wave"], x["id"]))
        c = _count_nodes(nodes)
        mt = os.path.getmtime(fp)
        cid = str(doc.get("id") or os.path.splitext(os.path.basename(fp))[0])
        overall = "running" if c["running"] > 0 else ("failed" if c["failed"] > 0 else ("completed" if c["completed"] == len(nodes) else "pending"))
        out.append({"key": f"canvas:{cid}", "name": str(doc.get("title") or cid), "kind": "canvas", "phase": f"rev {doc.get('rev', 1)}", "status": overall, "superseded": False, "pauseReason": "", "pendingApprovalId": "", "seq": 0, "focusHint": None, "activity": None, "schemaVersion": 1, "updatedAt": _fmt_mtime(mt), "updatedAtIso": "", "mtime": mt, "counts": c, "total": len(nodes), "budget": None, "boardTail": [], "nodes": nodes})
    return out


def _collect_ulw_loop_runs(root: str, conv_id: str) -> list[dict]:
    if not root:
        return []
    udir = os.path.join(root, ".omo", "ulw-loop")
    if not os.path.isdir(udir):
        return []
    cands = []
    if conv_id and os.path.isdir(os.path.join(udir, conv_id)):
        cands.append(os.path.join(udir, conv_id))
    else:
        for d in sorted(glob.glob(os.path.join(udir, "*")), key=os.path.getmtime, reverse=True)[:2]:
            if os.path.isdir(d):
                cands.append(d)
    out = []
    for d in cands:
        st_fp = next((os.path.join(d, fn) for fn in ("state.json", "checkpoint.json", "loop.json") if os.path.isfile(os.path.join(d, fn))), "")
        if not st_fp:
            continue
        doc = _read_json_dict(st_fp)
        if not doc:
            continue
        raw_goals = doc.get("goals") if isinstance(doc.get("goals"), list) else (doc.get("steps") if isinstance(doc.get("steps"), list) else [])
        nodes = []
        for idx, g in enumerate(raw_goals[:16]):
            if not isinstance(g, dict):
                continue
            gst = str(g.get("status") or "pending").lower()
            st = "completed" if gst in ("done", "complete", "completed", "verified") else ("running" if gst in ("in_progress", "running", "active") else ("failed" if gst in ("failed", "blocked") else "pending"))
            gid = str(g.get("id") or f"goal-{idx + 1}")
            nodes.append(_make_node(gid, label=str(g.get("title") or gid), status=st, wave=idx + 1, route="goal", deps=[nodes[-1]["id"]] if nodes else [], preview=str(g.get("title") or g.get("summary") or "")))
        if not nodes:
            continue
        c = _count_nodes(nodes)
        mt = os.path.getmtime(st_fp)
        active = bool(doc.get("active")) or str(doc.get("status") or "").lower() in ("running", "active")
        overall = "running" if (active or c["running"] > 0) else ("failed" if c["failed"] > 0 else ("completed" if c["completed"] == len(nodes) else "pending"))
        sid = os.path.basename(d)
        out.append({"key": f"ulw:{sid[:12]}", "name": str(doc.get("goal") or doc.get("title") or f"ULW Loop ({sid[:8]})")[:80], "kind": "workflow", "phase": f"iter {doc.get('iteration', 0)}" if doc.get("iteration") is not None else "", "status": overall, "superseded": False, "pauseReason": "", "pendingApprovalId": "", "seq": 0, "focusHint": None, "activity": None, "schemaVersion": 1, "updatedAt": _fmt_mtime(mt), "updatedAtIso": "", "mtime": mt, "counts": c, "total": len(nodes), "budget": None, "boardTail": [], "nodes": nodes})
    return out


def _collect_transcript_subagent_runs(conv_id: str) -> list[dict]:
    if not conv_id:
        return []
    tp = os.path.expanduser(f"~/.gemini/antigravity-cli/brain/{conv_id}/.system_generated/logs/transcript.jsonl")
    if not os.path.isfile(tp):
        return []
    try:
        sz = os.path.getsize(tp)
        with open(tp, "rb") as f:
            if sz > 1572864:
                f.seek(sz - 1572864)
                f.readline()
            raw_lines = f.read().splitlines()
    except OSError:
        return []
    by_call, ordered = {}, []
    for raw in raw_lines:
        s = raw.strip()
        if not s.startswith(b"{"):
            continue
        if b"invoke_subagent" not in s and b"conversationId" not in s:
            continue
        try:
            obj = json.loads(s.decode("utf-8", "replace"))
        except (ValueError, UnicodeDecodeError):
            continue
        if not isinstance(obj, dict):
            continue
        for tc in (obj.get("tool_calls") or []):
            if not isinstance(tc, dict) or tc.get("name") != "invoke_subagent":
                continue
            cid_call = str(tc.get("id") or f"sub-{len(ordered) + 1}")
            args = tc.get("args") if isinstance(tc.get("args"), dict) else {}
            role = str(args.get("Role") or args.get("TypeName") or "subagent").strip()
            rec = {"callId": cid_call, "role": role, "typeName": str(args.get("TypeName") or ""), "model": str(args.get("Model") or ""), "prompt": str(args.get("Prompt") or "")[:240], "convId": "", "status": "running"}
            by_call[cid_call] = rec
            ordered.append(rec)
        if obj.get("type") == "tool_response" or obj.get("tool_call_id") in by_call:
            tid = str(obj.get("tool_call_id") or "")
            rec = by_call.get(tid)
            if rec:
                out_raw = obj.get("output") or obj.get("content") or ""
                if isinstance(out_raw, str) and "conversationId" in out_raw:
                    try:
                        parsed = json.loads(out_raw)
                        if isinstance(parsed, dict) and parsed.get("conversationId"):
                            rec["convId"] = str(parsed["conversationId"])
                    except ValueError:
                        pass
                rec["status"] = "completed"
    recent = ordered[-12:]
    if not recent:
        return []
    nodes = [_make_node("orchestrator", label="Orchestrator", status="completed" if all(r["status"] == "completed" for r in recent) else "running", wave=1, route="coordinator", preview=f"{len(ordered)} subagents invoked")]
    for idx, r in enumerate(recent):
        nid = f"{r['role'][:24]}-{idx + 1}"
        nodes.append(_make_node(nid, label=r["role"], status=r["status"], wave=2, route=r["typeName"] or "subagent", model=r["model"], deps=["orchestrator"], conv_id=r["convId"], preview=r["prompt"]))
    c = _count_nodes(nodes)
    mt = os.path.getmtime(tp)
    overall = "running" if c["running"] > 0 else "completed"
    return [{"key": f"subagents:{conv_id[:12]}", "name": f"Subagents ({len(recent)}/{len(ordered)})", "kind": "workflow", "phase": "live session", "status": overall, "superseded": False, "pauseReason": "", "pendingApprovalId": "", "seq": 0, "focusHint": None, "activity": None, "schemaVersion": 1, "updatedAt": _fmt_mtime(mt), "updatedAtIso": "", "mtime": mt, "counts": c, "total": len(nodes), "budget": None, "boardTail": [], "nodes": nodes}]


def collect_extra_live_runs(root: str, conv_id: str) -> list[dict]:
    return _collect_canvas_runs(root) + _collect_ulw_loop_runs(root, conv_id) + _collect_transcript_subagent_runs(conv_id)
