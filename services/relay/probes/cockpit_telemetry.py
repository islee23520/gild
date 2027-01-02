import datetime, glob, hashlib, json, os, re

VALID_REASONS = frozenset({"context_exhausted", "provider_quota_exhausted", "provider_rate_limited", "provider_refusal", "unsupported_input"})
DEFAULT_DEBLOAT_BYTES, DEFAULT_SYSTEM_LIMIT_BYTES = 102_400, 24_576
MAX_MONITOR_BYTES, MAX_MEMFS_FILES, MAX_MEMFS_DEPTH, MAX_RETRY_AFTER_MS = 262_144, 500, 4, 3_600_000

_SLUG_RE = re.compile(r"[^a-z0-9]+")
_REFUSAL_RE = re.compile(r"\b(?:content[_\s-]?filter|policy[_\s-]?violation|safety[_\s-]?refusal|provider[_\s-]?refusal|blocked\s+by\s+safety|moderation[_\s-]?block)\b", re.I)
_CONTEXT_RE = re.compile(r"\b(?:context[_\s-]?(?:length|window)[_\s-]?exceeded|maximum\s+context\s+length|prompt\s+is\s+too\s+long|token\s+limit\s+exceeded|context_exhausted)\b", re.I)
_QUOTA_RE = re.compile(r"\b(?:insufficient[_\s-]?quota|quota[_\s-]?exceeded|billing[_\s-]?hard[_\s-]?limit|usage[_\s-]?limit[_\s-]?reached|resource[_\s-]?exhausted|out\s+of\s+quota)\b", re.I)
_RATE_RE = re.compile(r"\b(?:rate[_\s-]?limit(?:ed)?|too\s+many\s+requests|throttl(?:ed|ing)|http\s*429|status\s*[:=]?\s*429)\b", re.I)
_UNSUPPORTED_RE = re.compile(r"\b(?:unsupported[_\s-]?(?:media|mime|image|audio|video|file|input|content)[_\s-]?type|unsupported_input|http\s*415|status\s*[:=]?\s*415)\b", re.I)
_HTTP_STATUS_RE = re.compile(r"\b(?:http[_\s]?status|status[_\s]?code|status)\s*[:=]\s*(4\d{2}|5\d{2})\b", re.I)
_RETRY_AFTER_RE = re.compile(r"\bretry[-_\s]?after(?:-ms)?\s*[:=]\s*[\"']?(\d{1,7})(?:\s*(ms|s|sec|seconds?))?[\"']?", re.I)
_GENERATED_RE = re.compile(r"^generated\s*:\s*true\s*$", re.I | re.M)


def _safe_int(val, default=0):
    if isinstance(val, bool) or val is None: return default
    try: return int(val)
    except (ValueError, TypeError): return default


def _parse_ts(raw):
    if not isinstance(raw, str) or not raw.strip(): return None
    try: return datetime.datetime.fromisoformat(raw.strip().replace("Z", "+00:00")).timestamp()
    except ValueError: return None


def _node_ts(obj, fallback_ts=0.0):
    for key in ("completed_at", "updated_at", "at", "started_at"):
        ts = _parse_ts(obj.get(key))
        if ts is not None: return ts
    return float(fallback_ts or 0.0)


def _read_json_bounded(path, max_bytes=MAX_MONITOR_BYTES):
    if not path or os.path.islink(path) or not os.path.isfile(path): return None
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            raw = fh.read(max_bytes + 1)
        if len(raw) > max_bytes: return None
        obj = json.loads(raw)
        return obj if isinstance(obj, dict) else None
    except (OSError, ValueError, TypeError):
        return None


def _workspace_roots(cwd):
    cur = os.path.abspath(cwd) if cwd and os.path.isdir(cwd) else ""
    if not cur: return []
    roots = [cur]
    for _ in range(6):
        parent = os.path.dirname(cur)
        if not parent or parent == cur: break
        cur = parent
        if os.path.isdir(os.path.join(cur, ".omo")) or os.path.exists(os.path.join(cur, ".git")):
            roots.append(cur)
    return roots


def _classify_error_text(text):
    raw = str(text or "")[:4096]
    if not raw.strip(): return "", None, None
    sm = _HTTP_STATUS_RE.search(raw)
    status = int(sm.group(1)) if sm else None
    if _REFUSAL_RE.search(raw): return "provider_refusal", status, None
    if _CONTEXT_RE.search(raw): return "context_exhausted", status, None
    if _QUOTA_RE.search(raw): return "provider_quota_exhausted", status, None
    if _RATE_RE.search(raw) or status == 429:
        rm, retry_ms = _RETRY_AFTER_RE.search(raw), None
        if rm:
            num, unit = int(rm.group(1)), (rm.group(2) or "").lower()
            is_ms = unit == "ms" or "-ms" in rm.group(0).lower() or "_ms" in rm.group(0).lower()
            retry_ms = max(0, min(num if is_ms else num * 1000, MAX_RETRY_AFTER_MS))
        return "provider_rate_limited", status or 429, retry_ms
    if _UNSUPPORTED_RE.search(raw) or status == 415: return "unsupported_input", status or 415, None
    return "", status, None


def _extract_structured_evidence(node):
    ev = node.get("failureEvidence") if isinstance(node.get("failureEvidence"), dict) else None
    if ev:
        reason = str(ev.get("reason") or "").strip().lower()
        if reason in VALID_REASONS:
            hs, ra = _safe_int(ev.get("http_status"), -1), _safe_int(ev.get("retry_after_ms"), -1)
            return reason, (hs if 100 <= hs <= 599 else None), (min(ra, MAX_RETRY_AFTER_MS) if ra >= 0 else None)
    blob = "\n".join(str(node.get(k) or "")[:2048] for k in ("error", "preview") if node.get(k))
    return _classify_error_text(blob)


def _collect_run_signals(roots, dag_reports):
    failed_count, latest_reason, http_status, retry_after_ms, latest_ts = 0, "", None, None, -1.0
    pending_approval_ids, seen_failed = set(), set()

    run_files = [
        p for r in roots for p in glob.glob(os.path.join(r, ".omo", "dags", "runs", "*.json"))
        if not p.endswith(".continuation.json")
    ]
    run_files.sort(key=lambda p: os.path.getmtime(p) if os.path.isfile(p) else 0, reverse=True)

    for fp in run_files[:8]:
        doc = _read_json_bounded(fp)
        if not doc: continue
        rkey = str(doc.get("key") or os.path.splitext(os.path.basename(fp))[0])
        doc_ts = _parse_ts(doc.get("updated_at")) or (os.path.getmtime(fp) if os.path.isfile(fp) else 0.0)
        nodes = doc.get("nodes") if isinstance(doc.get("nodes"), dict) else {}
        run_node_approvals = set()
        for nid, node in nodes.items():
            if not isinstance(node, dict): continue
            st = str(node.get("status") or "").lower()
            if st == "paused" and str(node.get("pauseReason") or "") == "awaiting_approval":
                aid = str(node.get("pendingApprovalId") or f"{rkey}:{nid}").strip()
                run_node_approvals.add(aid)
                pending_approval_ids.add(aid)
            if st != "failed": continue
            uid = f"{rkey}:{nid}"
            if uid in seen_failed: continue
            seen_failed.add(uid)
            failed_count += 1
            reason, hs, ra = _extract_structured_evidence(node)
            ev_ts = _node_ts(node, doc_ts)
            if reason and (not latest_reason or ev_ts > latest_ts):
                latest_reason, http_status, retry_after_ms, latest_ts = reason, hs, ra, ev_ts
        if not run_node_approvals and str(doc.get("status") or "").lower() == "paused" and str(doc.get("pauseReason") or "") == "awaiting_approval":
            pending_approval_ids.add(str(doc.get("pendingApprovalId") or f"{rkey}:run").strip())

    for rep in dag_reports or []:
        if not isinstance(rep, dict) or str(rep.get("status") or "").lower() != "failed": continue
        uid = f"{rep.get('runKey') or ''}:{rep.get('id') or ''}"
        if uid not in seen_failed:
            seen_failed.add(uid)
            failed_count += 1
        reason, hs, ra = _extract_structured_evidence(rep)
        ev_ts = _node_ts(rep, 0.0)
        if reason and (not latest_reason or ev_ts > latest_ts):
            latest_reason, http_status, retry_after_ms, latest_ts = reason, hs, ra, ev_ts

    return {"count": failed_count, "latestReason": latest_reason, "httpStatus": http_status, "retryAfterMs": retry_after_ms}, len(pending_approval_ids)


def _collect_monitor_state(roots):
    for r in roots:
        doc = _read_json_bounded(os.path.join(r, ".omo", "monitors", "change-state.json"))
        if not doc or not isinstance(doc.get("monitors"), dict): continue
        monitors, confirmed, pending = doc["monitors"], 0, 0
        for bucket in monitors.values():
            if not isinstance(bucket, dict): continue
            if isinstance(bucket.get("confirmed"), dict): confirmed += len(bucket["confirmed"])
            if isinstance(bucket.get("pending"), dict): pending += len(bucket["pending"])
        return {"monitorCount": len(monitors), "confirmedCount": confirmed, "pendingCount": pending, "seq": max(0, _safe_int(doc.get("seq")))}
    return {"monitorCount": 0, "confirmedCount": 0, "pendingCount": 0, "seq": 0}


def _is_generated_md(path):
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            return bool(_GENERATED_RE.search(fh.read(512)))
    except OSError:
        return False


def _count_memory_oversized(roots, home):
    mdir = os.path.join(os.environ.get("OMO_MEMORY_HOME", "").strip() or os.path.join(home, ".omo", "memory"), "agents")
    if not os.path.isdir(mdir): return 0
    repo = ""
    for r in roots:
        slug = _SLUG_RE.sub("-", (os.path.basename(r) or "agent").lower()).strip("-")[:40] or "agent"
        cand = os.path.join(mdir, f"{slug}-{hashlib.sha256(r.encode('utf-8', 'replace')).hexdigest()[:8]}", "repo")
        if os.path.isdir(cand) and not os.path.islink(cand):
            repo = cand
            break
    if not repo: return 0
    oversized, scanned, stack = 0, 0, [(repo, "", 0)]
    while stack and scanned < MAX_MEMFS_FILES:
        cur, rel_dir, depth = stack.pop()
        if depth > MAX_MEMFS_DEPTH: continue
        try:
            with os.scandir(cur) as it:
                for ent in it:
                    if ent.name.startswith(".") or ent.is_symlink(): continue
                    rel = f"{rel_dir}/{ent.name}" if rel_dir else ent.name
                    if ent.is_dir(follow_symlinks=False) and depth < MAX_MEMFS_DEPTH:
                        stack.append((ent.path, rel, depth + 1))
                    elif ent.is_file(follow_symlinks=False) and ent.name.endswith(".md"):
                        scanned += 1
                        limit = DEFAULT_SYSTEM_LIMIT_BYTES if rel.startswith("system/") else DEFAULT_DEBLOAT_BYTES
                        try:
                            if ent.stat(follow_symlinks=False).st_size > limit and not _is_generated_md(ent.path):
                                oversized += 1
                        except OSError:
                            continue
                        if scanned >= MAX_MEMFS_FILES: break
        except OSError:
            continue
    return oversized


def collect_cockpit_telemetry(cwd, conv_id, home, brain_dir, dag_reports, hc_lanes, cap_mem=None):
    _ = (conv_id, brain_dir)
    roots = _workspace_roots(cwd)
    fail_ev, pending_approvals = _collect_run_signals(roots, dag_reports)
    lanes = [x for x in (hc_lanes or []) if isinstance(x, dict)]
    working = sum(1 for x in lanes if str(x.get("status") or "").lower() in ("working", "running", "active", "busy"))
    failed = sum(1 for x in lanes if str(x.get("status") or "").lower() in ("failed", "error", "dead"))
    monitor_st, oversized = _collect_monitor_state(roots), _count_memory_oversized(roots, home)
    if isinstance(cap_mem, dict) and isinstance(cap_mem.get("memfs"), dict):
        cap_mem["memfs"]["oversizedCount"] = oversized
    return {
        "failedTurnEvidence": fail_ev,
        "laneGovernorSummary": {"total": len(lanes), "working": working, "failed": failed, "pendingApprovals": pending_approvals},
        "monitorContractState": monitor_st,
        "memoryOversizedCount": oversized,
    }
