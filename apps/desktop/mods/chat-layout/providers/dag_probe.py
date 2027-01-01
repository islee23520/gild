#!/usr/bin/env python3
from __future__ import annotations

import datetime, glob, hashlib, json, os, re, sys, tempfile
try:
    from dag_live_sources import collect_extra_live_runs
except ImportError:
    def collect_extra_live_runs(_root: str, _conv_id: str) -> list[dict]: return []

TASK_PHASE_RE = re.compile(r"^-\s+\[phase\]\s+(.+)$")
TASK_AGENT_RE = re.compile(r"^-\s+\[agent:([^\]]+)\]\s+([^:]+):\s+(running|done|completed|failed|cancelled)(?:\s+\(([0-9a-f-]{8,})\))?(?::\s+(.*))?$", re.I)


def read_json(path: str) -> dict | None:
    try:
        obj = json.load(open(path, "r", encoding="utf-8", errors="replace"))
        return obj if isinstance(obj, dict) else None
    except (OSError, ValueError):
        return None


def parse_iso_ts(raw: str | None) -> float | None:
    if not raw or not isinstance(raw, str): return None
    try: return datetime.datetime.fromisoformat(raw.strip().replace("Z", "+00:00")).timestamp()
    except ValueError: return None


def find_project_root(cwd: str) -> str:
    cur = os.path.abspath(os.path.expanduser(cwd)) if cwd else ""
    if not cur or not os.path.isdir(cur): return ""
    for _ in range(8):
        if os.path.isdir(os.path.join(cur, ".omo")) or os.path.exists(os.path.join(cur, ".git")): return cur
        parent = os.path.dirname(cur)
        if parent == cur: break
        cur = parent
    return os.path.abspath(os.path.expanduser(cwd))


def parse_workflow_task_logs(conv_id: str) -> tuple[dict[str, dict], list[dict]]:
    if not conv_id:
        return {}, []
    tdir = os.path.expanduser(f"~/.gemini/antigravity-cli/brain/{conv_id}/.system_generated/tasks")
    if not os.path.isdir(tdir):
        return {}, []
    by_node, synthetic_runs = {}, []
    for fp in sorted(glob.glob(os.path.join(tdir, "task-*.log")), key=os.path.getmtime, reverse=True)[:8]:
        try:
            lines = open(fp, "r", encoding="utf-8", errors="replace").read().splitlines()
        except OSError:
            continue
        phases, nodes, cur_wave = [], {}, 1
        for raw in lines:
            s = raw.strip()
            pm = TASK_PHASE_RE.match(s)
            if pm:
                phases.append(pm.group(1).strip())
                cur_wave = len(phases)
                continue
            am = TASK_AGENT_RE.match(s)
            if am:
                route, nid, st_raw, child_cid, tail = am.groups()
                nid_clean = nid.strip()
                st = "completed" if st_raw.lower() in ("done", "completed") else st_raw.lower()
                rec = {"id": nid_clean, "route": route.strip(), "status": st, "wave": cur_wave, "phase": phases[-1] if phases else "", "conversationId": (child_cid or "").strip(), "preview": (tail or "").strip().strip('"')[:320]}
                by_node[nid_clean] = nodes[nid_clean] = rec
        if nodes:
            synthetic_runs.append({"key": os.path.splitext(os.path.basename(fp))[0], "name": phases[-1] if phases else f"run_workflow ({os.path.basename(fp)})", "kind": "workflow", "updatedAt": os.path.getmtime(fp), "phases": phases, "nodes": nodes})
    return by_node, synthetic_runs


def summarize_result(val) -> dict | None:
    if isinstance(val, str) and val.strip().startswith("{") and val.strip().endswith("}"):
        try:
            val = json.loads(val)
        except ValueError:
            return None
    if not isinstance(val, dict):
        return None
    out: dict = {}
    priority = ("ok", "status", "error", "summary", "verdict", "phase", "passed", "failed", "tests", "files", "changedFiles")
    for k in [k for k in priority if k in val] + [k for k in val if k not in priority]:
        if len(out) >= 8:
            break
        v = val.get(k)
        if v is None or k in out:
            continue
        if isinstance(v, (bool, int, float)):
            out[k] = v
        elif isinstance(v, str) and v.strip():
            out[k] = v.strip()[:120]
        elif k in priority and isinstance(v, list):
            out[k] = len(v)
        elif k in priority and isinstance(v, dict):
            for sk in ("passed", "failed", "total", "ok", "status"):
                if sk in v and isinstance(v[sk], (bool, int, float, str)) and len(out) < 8:
                    out[f"{k}.{sk}"] = v[sk]
    return out or None


def sanitize_activity(raw_act, status: str) -> dict | None:
    if status != "running" or not isinstance(raw_act, dict): return None
    phase, tool = str(raw_act.get("phase") or "")[:80], str(raw_act.get("tool") or "")[:64]
    return {"phase": phase, "tool": tool, "since": str(raw_act.get("since") or ""), "last_at": str(raw_act.get("last_at") or "")} if (phase or tool) else None


def sanitize_focus_hint(raw) -> dict | None:
    if not isinstance(raw, dict): return None
    tk, tn = str(raw.get("target_key") or "").strip(), str(raw.get("target_node") or "").strip()
    if not tk and not tn: return None
    return {"version": int(raw.get("version") or 1), "target_key": tk, "target_node": tn, "kind": str(raw.get("kind") or "").strip().lower(), "seq": int(raw.get("seq") or 0), "at": str(raw.get("at") or ""), "by": str(raw.get("by") or "")}


def normalize_node(nid: str, raw: dict, log_meta: dict | None, now_ts: float) -> dict:
    st = str(raw.get("status") or (log_meta or {}).get("status") or "pending").lower()
    st = "completed" if st == "done" else st
    started, completed = parse_iso_ts(raw.get("started_at")), parse_iso_ts(raw.get("completed_at"))
    end_t = completed if completed is not None else (now_ts if st == "running" else None)
    elapsed = round(end_t - started, 1) if (started is not None and end_t is not None and end_t >= started) else None
    res_val = raw.get("result")
    raw_preview = res_val.strip() if isinstance(res_val, str) else (json.dumps(res_val, ensure_ascii=False) if res_val is not None else str((log_meta or {}).get("preview") or ""))
    deps = raw.get("deps") if isinstance(raw.get("deps"), list) else (raw.get("dependsOn") if isinstance(raw.get("dependsOn"), list) else [])
    raw_mode = str(raw.get("mode") or "").strip().lower()
    mode = ("swarm_group" if raw_mode == "swarm" else raw_mode) or ("hc_lane" if raw.get("lane_address") else ("swarm_group" if raw.get("channel") else "agent"))
    verifiers = raw.get("verifier_for") if isinstance(raw.get("verifier_for"), list) else []
    return {
        "id": str(nid), "label": str(raw.get("label") or ""), "source": str(raw.get("source") or ""),
        "generation": int(raw.get("generation") or 0), "updatedAt": str(raw.get("updated_at") or ""),
        "status": st, "activity": sanitize_activity(raw.get("activity"), st),
        "wave": int(raw["wave"]) if isinstance(raw.get("wave"), int) and raw["wave"] > 0 else ((log_meta or {}).get("wave") or 1),
        "route": str(raw.get("route") or raw.get("category") or (log_meta or {}).get("route") or ""),
        "model": str(raw.get("model") or raw.get("tier") or ""), "mode": mode,
        "deps": [str(d) for d in deps if str(d).strip()],
        "cached": bool(raw.get("cached")), "dynamic": bool(raw.get("dynamic")),
        "forkOf": str(raw.get("fork_of") or ""), "verifierFor": [str(v) for v in verifiers if str(v).strip()],
        "conversationId": str(raw.get("conversation_id") or (log_meta or {}).get("conversationId") or ""),
        "laneAddress": str(raw.get("lane_address") or ""), "channel": str(raw.get("channel") or ""),
        "elapsedSec": elapsed, "error": str(raw.get("error") or "")[:500] if raw.get("error") else "",
        "pauseReason": str(raw.get("pauseReason") or ""), "pendingApprovalId": str(raw.get("pendingApprovalId") or ""),
        "preview": raw_preview[:2000], "previewTruncated": len(raw_preview) > 2000, "summary": summarize_result(res_val),
    }


def collect_runs(root: str, conv_id: str) -> list[dict]:
    now_ts = datetime.datetime.now(datetime.timezone.utc).timestamp()
    log_by_node, synth_runs = parse_workflow_task_logs(conv_id)
    seen_nodes, by_key, cand_files = set(), {}, []
    if root:
        cand_files.extend((p, False) for p in glob.glob(os.path.join(root, ".omo", "dags", "runs", "*.json")) if not p.endswith(".continuation.json"))
    if conv_id:
        surface_base = os.environ.get("OMO_SURFACE_BASE", "").strip() or os.path.join(tempfile.gettempdir(), "omo-native-surface")
        chash = hashlib.sha256(conv_id.encode("utf-8", "replace")).hexdigest()[:24]
        orch_fp = os.path.join(surface_base, chash, "orchestration.json")
        if os.path.isfile(orch_fp):
            cand_files.append((orch_fp, True))
    cand_files.sort(key=lambda item: (os.path.getmtime(item[0]) if os.path.isfile(item[0]) else 0, 1 if item[1] else 0), reverse=True)
    for fp, _is_mirror in cand_files[:16]:
        doc = read_json(fp)
        if not doc or not isinstance(doc.get("nodes"), dict):
            continue
        doc_st = str(doc.get("status") or "").strip().lower()
        raw_nodes = doc["nodes"]
        if not raw_nodes and doc_st != "running":
            continue
        rkey = str(doc.get("key") or os.path.splitext(os.path.basename(fp))[0])
        if rkey in by_key:
            continue
        if raw_nodes:
            norm_nodes = [normalize_node(str(nid), nraw, log_by_node.get(str(nid)), now_ts) for nid, nraw in raw_nodes.items() if isinstance(nraw, dict)]
        else:
            norm_nodes = [normalize_node(rkey, {"status": "running", "route": str(doc.get("kind") or "workflow"), "label": str(doc.get("name") or rkey), "activity": doc.get("activity")}, None, now_ts)]
        seen_nodes.update(n["id"] for n in norm_nodes)
        counts = {"running": 0, "completed": 0, "failed": 0, "pending": 0, "skipped": 0}
        for n in norm_nodes:
            counts[n["status"] if n["status"] in counts else "pending"] += 1
        if doc_st in ("superseded", "cancelled", "completed") and counts["running"] > 0:
            for n in norm_nodes:
                if n["status"] == "running":
                    n["status"] = "completed" if doc_st == "completed" else "skipped"
                    n["activity"] = None
            counts = {"running": 0, "completed": 0, "failed": 0, "pending": 0, "skipped": 0}
            for n in norm_nodes:
                counts[n["status"] if n["status"] in counts else "pending"] += 1
        overall = "paused" if doc_st == "paused" else ("completed" if doc_st in ("superseded", "cancelled", "completed") and counts["failed"] == 0 else ("running" if (counts["running"] > 0 or doc_st == "running") else ("failed" if counts["failed"] > 0 else ("completed" if (counts["completed"] + counts["skipped"]) >= len(norm_nodes) else "pending"))))
        iso_u = str(doc.get("updated_at") or "")
        by_key[rkey] = {
            "key": rkey, "name": str(doc.get("name") or rkey), "kind": str(doc.get("kind") or "dag"),
            "phase": str(doc.get("phase") or ""), "status": overall, "superseded": doc_st == "superseded",
            "pauseReason": str(doc.get("pauseReason") or ""), "pendingApprovalId": str(doc.get("pendingApprovalId") or ""),
            "seq": int(doc.get("seq") or 0), "focusHint": sanitize_focus_hint(doc.get("focus_hint")),
            "activity": sanitize_activity(doc.get("activity"), overall),
            "schemaVersion": int(doc.get("schemaVersion") or 1),
            "updatedAt": iso_u[:19].replace("T", " "), "updatedAtIso": iso_u, "mtime": os.path.getmtime(fp),
            "counts": counts, "total": len(norm_nodes),
            "budget": doc.get("budget") if isinstance(doc.get("budget"), dict) else None,
            "boardTail": (doc.get("board_tail") if isinstance(doc.get("board_tail"), list) else [])[-30:],
            "nodes": norm_nodes,
        }
    runs = list(by_key.values())
    for er in collect_extra_live_runs(root, conv_id):
        if isinstance(er, dict) and er.get("key") and er["key"] not in by_key:
            by_key[er["key"]] = er
            runs.append(er)
    for sr in synth_runs:
        unmatched = [n for nid, n in sr["nodes"].items() if nid not in seen_nodes]
        if not unmatched:
            continue
        norm_nodes = [normalize_node(n["id"], n, n, now_ts) for n in unmatched]
        counts = {"running": sum(1 for x in norm_nodes if x["status"] == "running"), "completed": sum(1 for x in norm_nodes if x["status"] == "completed"), "failed": sum(1 for x in norm_nodes if x["status"] == "failed"), "pending": 0, "skipped": 0}
        runs.append({"key": sr["key"], "name": sr["name"], "kind": "workflow", "phase": sr["phases"][-1] if sr.get("phases") else "", "status": "running" if counts["running"] > 0 else ("failed" if counts["failed"] > 0 else "completed"), "superseded": False, "seq": 0, "focusHint": None, "activity": None, "schemaVersion": 1, "updatedAt": datetime.datetime.fromtimestamp(sr["updatedAt"]).strftime("%Y-%m-%d %H:%M:%S"), "updatedAtIso": "", "mtime": sr["updatedAt"], "counts": counts, "total": len(norm_nodes), "budget": None, "boardTail": [], "nodes": norm_nodes})
    runs.sort(key=lambda r: (-int(r.get("seq") or 0), -float(r.get("mtime") or 0)))
    seen_running_kinds: set[str] = set()
    for r in runs:
        if r.get("status") != "running":
            continue
        rk = str(r.get("kind") or "dag").lower()
        if rk not in seen_running_kinds:
            seen_running_kinds.add(rk)
            continue
        for n in r.get("nodes") or []:
            if isinstance(n, dict) and n.get("status") == "running":
                n["status"], n["activity"] = "skipped", None
        c = {"running": 0, "completed": 0, "failed": 0, "pending": 0, "skipped": 0}
        for n in r.get("nodes") or []:
            st = n.get("status") if isinstance(n, dict) else "pending"
            c[st if st in c else "pending"] += 1
        r["counts"], r["superseded"], r["activity"], r["status"] = c, True, None, ("failed" if c["failed"] > 0 else "completed")
    runs.sort(key=lambda r: (0 if r["status"] == "running" else 1, -int(r.get("seq") or 0), -float(r.get("mtime") or 0)))
    return runs[:10]


def collect_library(root: str) -> list[dict]:
    dirs = ([os.path.join(root, ".omo", "dags", "library"), os.path.join(root, ".omo", "dags")] if root else []) + [os.path.expanduser("~/.omo/dags")]
    items, seen = [], set()
    for d in dirs:
        if not os.path.isdir(d): continue
        for fn in sorted(os.listdir(d)):
            if not fn.endswith(".json"): continue
            fp = os.path.join(d, fn)
            doc = read_json(fp)
            if not doc or ("nodes" not in doc and "script_path" not in doc): continue
            name = str(doc.get("name") or doc.get("key") or fn[:-5]).strip()
            if not name or name in seen: continue
            seen.add(name)
            nodes = doc.get("nodes") if isinstance(doc.get("nodes"), list) else []
            items.append({"name": name, "description": str(doc.get("description") or ""), "nodeCount": len(nodes), "scriptPath": str(doc.get("script_path") or ""), "path": fp})
    return items[:20]


def invalidate_run(root: str, key: str, target: str) -> dict:
    safe = re.sub(r"[^A-Za-z0-9._-]+", "_", key).strip("._")
    fp = os.path.join(root, ".omo", "dags", "runs", f"{safe}.json")
    doc = read_json(fp)
    if not doc or not isinstance(doc.get("nodes"), dict):
        return {"ok": False, "error": "run not found"}
    nodes, removed = doc["nodes"], []
    for nid in list(nodes.keys()):
        if (target == "failed" and (nodes[nid] or {}).get("status") != "completed") or target in ("all", nid):
            nodes.pop(nid, None)
            removed.append(nid)
    tmp = f"{fp}.{os.getpid()}.tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(doc, fh, indent=2, ensure_ascii=False)
    os.replace(tmp, fp)
    return {"ok": True, "removed": removed}


def main() -> None:
    cwd, mode, conv_id = (sys.argv[1] if len(sys.argv) > 1 else ""), (sys.argv[2] if len(sys.argv) > 2 else "list"), (sys.argv[3] if len(sys.argv) > 3 else "")
    root = find_project_root(cwd)
    if mode == "invalidate":
        sys.stdout.write(json.dumps(invalidate_run(root, conv_id, sys.argv[4] if len(sys.argv) > 4 else "failed"), ensure_ascii=False))
        return
    runs, lib = collect_runs(root, conv_id), collect_library(root)
    max_seq = max((int(r.get("seq") or 0) for r in runs), default=0)
    sys.stdout.write(json.dumps({"root": root, "maxSeq": max_seq, "activeCount": sum(1 for r in runs if r["status"] == "running"), "runs": runs, "library": lib}, ensure_ascii=False))


if __name__ == "__main__":
    main()
