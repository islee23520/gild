#!/usr/bin/env python3
"""Native Antigravity DAG/Swarm superset cache, run journal, and saved-workflow library."""
from __future__ import annotations

import argparse, hashlib, json, os, re, sys  # noqa: E401
from typing import Callable, Dict, List, Optional, Tuple, TypeVar, Union

_SCRIPTS_DIR = os.path.dirname(os.path.abspath(__file__))
if _SCRIPTS_DIR not in sys.path: sys.path.insert(0, _SCRIPTS_DIR)

import dag_locks  # noqa: E402
import dag_orchestration as orch  # noqa: E402
from dag_orchestration import JsonMap, JsonVal, utc_now  # noqa: E402

_T = TypeVar("_T")
_RETIRED = frozenset({"superseded", "cancelled", "canceled"})


class DagStoreError(Exception):
    """Raised when a DAG cache or library operation fails."""

    def __init__(self, message: str, code: str = "DAG_ERROR") -> None:
        super().__init__(message)
        self.code = code


def _safe_name(value: object) -> str:  # noqa: OBJECT_OK
    return (re.sub(r"[^A-Za-z0-9._-]+", "_", str(value or "default").strip()).strip("._") or "default")[:120]


def _atomic_write_text(path: str, text: str) -> None: dag_locks.atomic_write_text(path, text)
def _atomic_write_json(path: str, data: JsonMap) -> None: dag_locks._atomic_write_0600(path, data)


def _read_json(path: str) -> JsonMap:
    with open(path, "r", encoding="utf-8") as fh: return json.load(fh)


class DagCache:
    def __init__(self, key: str, cwd: Optional[str] = None, name: Optional[str] = None, conv_id: Optional[str] = None, kind: str = "", budget: Optional[JsonMap] = None, read_only: bool = False):
        import omo_workspace_scan as ws_scan  # noqa: PLC0415

        self.key, raw_cwd = str(key or "default"), os.path.abspath(cwd or os.getcwd())
        resolved = ws_scan.resolve_omo_root(raw_cwd) if not os.path.isdir(os.path.join(raw_cwd, ".omo")) else raw_cwd
        self.cwd, self.name = (resolved if os.path.isdir(os.path.join(resolved, ".omo")) else raw_cwd), (name or self.key)
        self._explicit_conv = bool(str(conv_id or "").strip()) and not read_only
        self.conv_id = "" if read_only else str(conv_id or os.environ.get("AGY_CONVERSATION_ID") or os.environ.get("OMO_CONVERSATION_ID") or "").strip()
        self.base_dir, self.runs_dir = os.path.join(self.cwd, ".omo", "dags"), os.path.join(self.cwd, ".omo", "dags", "runs")
        self.path, self._rwlock = os.path.join(self.runs_dir, f"{_safe_name(self.key)}.json"), os.path.join(self.runs_dir, f"{_safe_name(self.key)}.json.rwlock")
        self._data = self._load_or_init(kind=kind, budget=budget, read_only=read_only)

    def _mutate(self, fn: Callable[[JsonMap], _T]) -> _T:
        def _step() -> _T:
            self._reload(strict=True)
            if str(self._data.get("status") or "").strip().lower() in _RETIRED: raise DagStoreError(f"cannot mutate retired DAG run: {self.key}")
            res = fn(self._data); self._save(); return res
        return dag_locks.run_locked(self._rwlock, _step, DagStoreError)

    def _load_or_init(self, kind: str = "", budget: Optional[JsonMap] = None, read_only: bool = False) -> JsonMap:
        def _run() -> JsonMap:
            dso, missing = __import__("dag_swarm_observer"), object()
            try: raw: object = _read_json(self.path)  # noqa: OBJECT_OK
            except FileNotFoundError: raw = missing
            except (json.JSONDecodeError, OSError) as exc: raise DagStoreError(f"corrupt DAG journal ({self.path}): {exc}") from exc
            if raw is not missing:
                if not (isinstance(raw, dict) and isinstance(raw.get("nodes"), dict)): raise DagStoreError(f"invalid DAG journal shape ({self.path})")
                if read_only or str(raw.get("status") or "").strip().lower() in _RETIRED: return orch.enrich_run_doc(raw)
                set_cid = bool(self.conv_id and (self._explicit_conv or not raw.get("conv_id")) and raw.get("conv_id") != self.conv_id)
                changed = bool((not raw.get("name")) or set_cid or (kind and raw.get("kind") != kind) or isinstance(budget, dict))
                raw.setdefault("name", self.name)
                if set_cid: raw["conv_id"] = self.conv_id
                if kind: raw["kind"] = kind
                if isinstance(budget, dict): orch.update_budget(raw, max_tokens=budget.get("max_tokens"), max_seconds=budget.get("max_seconds"))
                wf_mut, wf_sc = dso.consume_pending_workflow_completion(raw, self.path)
                changed = changed or bool(wf_mut) or bool(dso.drain_pending_supersede(raw, self.runs_dir, self.path, self.key))
                orch.enrich_run_doc(raw)
                if changed: _atomic_write_json(self.path, raw)
                if wf_sc: dso.ack_pending_workflow_completion(wf_sc)
                if changed: orch.mirror_orchestration(raw)
                return raw
            try: preds = [] if read_only else dso.snapshot_prior_run_files(self.runs_dir, self.path)
            except OSError as exc: raise DagStoreError(f"cannot inspect prior DAG runs ({self.runs_dir}): {exc}") from exc
            now = utc_now()
            data: JsonMap = orch.enrich_run_doc({"key": self.key, "name": self.name, "created_at": now, "updated_at": now, "nodes": {}, **({"conv_id": self.conv_id} if self.conv_id else {}), **({"kind": kind} if kind else {}), **({"budget": orch.normalize_budget(budget)} if isinstance(budget, dict) else {}), **({"pending_supersede": preds} if preds else {})})
            if not read_only:
                _atomic_write_json(self.path, data); orch.mirror_orchestration(data)
                if dso.drain_pending_supersede(data, self.runs_dir, self.path, self.key): _atomic_write_json(self.path, data)
            return data
        return _run() if read_only else dag_locks.run_locked(self._rwlock, _run, DagStoreError)

    def _reload(self, strict: bool = False) -> None:
        try: data = _read_json(self.path)
        except FileNotFoundError: return
        except (json.JSONDecodeError, OSError) as exc:
            if strict: raise DagStoreError(f"corrupt DAG journal ({self.path}): {exc}") from exc
            sys.stderr.write(f"dag_store cache reload skipped ({self.path}): {exc}\n"); return
        if isinstance(data, dict) and isinstance(data.get("nodes"), dict): self._data = data
        elif strict: raise DagStoreError(f"invalid DAG journal shape ({self.path})")

    def _save(self) -> None:
        dso = __import__("dag_swarm_observer")
        _, wf_sc = dso.consume_pending_workflow_completion(self._data, self.path)
        dso.drain_pending_supersede(self._data, self.runs_dir, self.path, self.key)
        self._data["updated_at"] = utc_now(); orch.enrich_run_doc(self._data); _atomic_write_json(self.path, self._data)
        if wf_sc: dso.ack_pending_workflow_completion(wf_sc)
        orch.mirror_orchestration(self._data)

    @staticmethod
    def fingerprint(prompt: object, type_name: str = "self", model: str = "inherit", deps: Optional[JsonVal] = None) -> str:  # noqa: OBJECT_OK
        return hashlib.sha256(json.dumps({"prompt": str(prompt or ""), "type_name": str(type_name or "self"), "model": str(model or "inherit"), "deps": deps if deps is not None else []}, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")).hexdigest()[:24]

    def get(self, node_id: str, fingerprint: str) -> Tuple[bool, JsonVal]:
        self._reload()
        entry = (self._data.get("nodes") or {}).get(str(node_id))
        return (True, entry.get("result")) if (isinstance(entry, dict) and entry.get("status") == "completed" and entry.get("fingerprint") == fingerprint) else (False, None)

    def mark_cached(self, node_id: str, mode: str = "") -> None:
        def _op(d: JsonMap) -> None:
            if isinstance(ent := (d.get("nodes") or {}).get(str(node_id)), dict):
                ent["cached"], ent["updated_at"] = True, utc_now()
                if mode: ent["mode"] = orch.normalize_mode(mode)
        self._mutate(_op)

    def declare_nodes(self, specs: Union[Dict[str, JsonMap], List[JsonMap]]) -> None:
        def _op(d: JsonMap) -> None:
            nodes = d.setdefault("nodes", {})
            for nid, meta in (specs.items() if isinstance(specs, dict) else ((s.get("id"), s) for s in specs if isinstance(s, dict))):
                if not nid or str(nid) in nodes: continue
                deps = meta.get("deps") if isinstance(meta.get("deps"), list) else meta.get("dependsOn")
                nodes[str(nid)] = {"status": "pending", "route": str(meta.get("route") or ""), "model": str(meta.get("model") or ""), "mode": orch.normalize_mode(str(meta.get("mode") or "")), "wave": meta.get("wave"), "cached": False, "created_at": utc_now(), **({"deps": [str(d_i) for d_i in deps]} if isinstance(deps, list) else {}), **{k: str(meta[k]) for k in ("channel", "fork_of", "lane_address", "conversation_id") if meta.get(k)}, **({"verifier_for": [str(v) for v in meta["verifier_for"]]} if isinstance(meta.get("verifier_for"), list) and meta["verifier_for"] else {})}
        self._mutate(_op)

    def mark_running(self, node_id: str, route: str = "", model: str = "", wave: Optional[int] = None, deps: Optional[List[str]] = None, mode: str = "", channel: str = "", lane_address: str = "", conversation_id: str = "") -> JsonMap:
        def _op(d: JsonMap) -> JsonMap:
            nodes, gens, now, nid = d.setdefault("nodes", {}), d.setdefault("node_generations", {}), utc_now(), str(node_id)
            raw_prev = nodes.get(nid) if isinstance(nodes.get(nid), dict) else {}
            _g = lambda v: v if isinstance(v, int) and not isinstance(v, bool) and v >= 0 else 0
            next_gen = max(_g(raw_prev.get("generation")), _g(gens.get(nid) if isinstance(gens, dict) else 0)) + 1
            if isinstance(gens, dict): gens[nid] = next_gen
            prev = {k: v for k, v in raw_prev.items() if k not in ("lane_address", "conversation_id", "channel", "completed_at", "error")}
            nodes[nid] = {**prev, "status": "running", "generation": next_gen, "route": str(route or prev.get("route") or ""), "model": str(model or prev.get("model") or ""), "mode": orch.normalize_mode(mode or str(prev.get("mode") or "")), "wave": prev.get("wave") if wave is None else wave, "cached": False, "started_at": now, "updated_at": now, **({"deps": [str(x) for x in deps]} if deps is not None else {}), **{k: str(v) for k, v in (("channel", channel), ("lane_address", lane_address), ("conversation_id", conversation_id)) if v}}
            return nodes[nid]
        return self._mutate(_op)

    def set(self, node_id: str, fingerprint: str, result: JsonVal, status: str = "completed", error: Optional[str] = None, route: Optional[str] = None, model: Optional[str] = None, wave: Optional[int] = None, deps: Optional[List[str]] = None, mode: Optional[str] = None, cached: bool = False, conversation_id: Optional[str] = None, lane_address: Optional[str] = None, channel: Optional[str] = None) -> JsonMap:
        def _op(d: JsonMap) -> JsonMap:
            nodes, now, nid = d.setdefault("nodes", {}), utc_now(), str(node_id)
            raw_prev = nodes.get(nid) if isinstance(nodes.get(nid), dict) else {}
            prev = raw_prev if raw_prev.get("status") == "running" else {k: v for k, v in raw_prev.items() if k not in ("lane_address", "conversation_id", "channel")}
            eff_deps = [str(x) for x in deps] if deps is not None else prev.get("deps")
            nodes[nid] = {**prev, "status": str(status), "fingerprint": str(fingerprint), "result": result, "error": error, "route": str(route if route is not None else prev.get("route") or ""), "model": str(model if model is not None else prev.get("model") or ""), "mode": orch.normalize_mode(mode if mode is not None else str(prev.get("mode") or "")), "wave": prev.get("wave") if wave is None else wave, "cached": bool(cached), "completed_at": now, "updated_at": now, **({"deps": eff_deps} if isinstance(eff_deps, list) else {}), **{k: str(v) for k, v in (("conversation_id", conversation_id), ("lane_address", lane_address), ("channel", channel)) if v}}
            return nodes[nid]
        return self._mutate(_op)

    def add_dynamic_node(self, node_id: str, **kwargs: JsonVal) -> JsonMap: return self._mutate(lambda d: orch.add_dynamic_node(d, node_id, **kwargs))
    def fork_node(self, source_id: str, new_id: str, **kwargs: str) -> JsonMap: return self._mutate(lambda d: orch.fork_node(d, source_id, new_id, **kwargs))
    def append_board_event(self, sender: str, text: str, channel: str = "#default", kind: str = "post") -> JsonMap: return self._mutate(lambda d: orch.append_board_event(d, sender, text, channel=channel, kind=kind))
    def set_phase(self, phase: str) -> None: self._mutate(lambda d: d.__setitem__("phase", str(phase or "")))
    def set_paused(self, reason: str, pending_approval_id: str = "", phase: str = "") -> None:
        self._mutate(lambda d: d.update({"status": "paused", "pauseReason": str(reason or "awaiting_approval"), "phase": str(phase or f"Paused: {reason or 'awaiting_approval'}"), **({"pendingApprovalId": str(pending_approval_id)} if pending_approval_id else {})}))
    def clear_paused(self, next_status: str = "pending") -> None:
        def _op(d: JsonMap) -> None:
            d.pop("pauseReason", None); d.pop("pendingApprovalId", None)
            if str(d.get("status") or "").lower() == "paused": d["status"] = str(next_status or "pending")
        self._mutate(_op)
    def update_budget(self, **kwargs: Union[int, float, None]) -> JsonMap: return self._mutate(lambda d: orch.update_budget(d, **kwargs))
    def clear_budget_exceeded(self) -> None: self._mutate(lambda d: d.__setitem__("budget_exceeded", False))
    def mark_budget_exceeded(self, error: str) -> None: self._mutate(lambda d: d.update({"budget_exceeded": True, "phase": f"Failed: {error}"[:120]}))
    def check_budget(self) -> Optional[str]: self._reload(); return orch.check_budget(self._data)

    def invalidate(self, node_ids: Optional[List[str]] = None, failed_only: bool = False) -> List[str]:
        def _op(d: JsonMap) -> List[str]:
            nodes, tset = d.get("nodes") or {}, ({str(n) for n in node_ids} if node_ids else None)
            removed = [nid for nid in list(nodes.keys()) if (tset is None or nid in tset) and not (failed_only and (nodes[nid] or {}).get("status") == "completed")]
            for nid in removed: nodes.pop(nid, None)
            if removed:
                rmap = {**(dict(d.get("removed_nodes")) if isinstance(d.get("removed_nodes"), dict) else {}), **{str(nid): utc_now() for nid in removed}}
                d["removed_nodes"] = dict(list(rmap.items())[-128:])
            return removed
        return self._mutate(_op)

    def summary(self) -> JsonMap:
        self._reload(); doc = orch.enrich_run_doc(dict(self._data))
        return {"key": doc.get("key", self.key), "name": doc.get("name", self.name), "schemaVersion": doc["schemaVersion"], "kind": doc["kind"], "status": doc["status"], "phase": doc["phase"], "pauseReason": doc.get("pauseReason"), "pendingApprovalId": doc.get("pendingApprovalId"), "pending_approvals": dict(doc["pending_approvals"]) if isinstance(doc.get("pending_approvals"), dict) else {}, "approvals": list(doc["approvals"]) if isinstance(doc.get("approvals"), list) else [], "budget": doc["budget"], "board_tail": doc["board_tail"], "path": self.path, "created_at": doc.get("created_at"), "updated_at": doc.get("updated_at"), "counts": doc["counts"], "nodes": doc["nodes"]}


def _library_dir(cwd: str) -> str: return os.path.join(os.path.abspath(cwd or os.getcwd()), ".omo", "dags", "library")


def cmd_save(args: argparse.Namespace) -> JsonMap:
    lib, safe, src = _library_dir(args.cwd), _safe_name(args.name), os.path.abspath(args.script)
    if not os.path.isfile(src): raise FileNotFoundError(f"Script not found: {src}")
    with open(src, "r", encoding="utf-8") as fh: code = fh.read()
    sp, mp = os.path.join(lib, f"{safe}.py"), os.path.join(lib, f"{safe}.json")
    _atomic_write_text(sp, code)
    meta: JsonMap = {"name": args.name, "safe_name": safe, "description": args.description or "", "script_path": sp, "saved_at": utc_now()}
    _atomic_write_json(mp, meta); return meta


def cmd_list(args: argparse.Namespace) -> JsonMap:
    lib, items = _library_dir(args.cwd), []
    for fn in (sorted(os.listdir(lib)) if os.path.isdir(lib) else []):
        if fn.endswith(".json"):
            try: items.append(_read_json(os.path.join(lib, fn)))
            except (OSError, json.JSONDecodeError): continue
    return {"library_dir": lib, "dags": items}


def cmd_show(args: argparse.Namespace) -> JsonMap:
    lib, safe = _library_dir(args.cwd), _safe_name(args.name)
    mp, sp = os.path.join(lib, f"{safe}.json"), os.path.join(lib, f"{safe}.py")
    if not os.path.isfile(mp) and not os.path.isfile(sp): raise FileNotFoundError(f"Saved DAG '{args.name}' not found in {lib}")
    meta = _read_json(mp) if os.path.isfile(mp) else {"name": args.name, "script_path": sp}
    if os.path.isfile(sp):
        with open(sp, "r", encoding="utf-8") as fh: meta["script"] = fh.read()
    return meta


def _run_cache_cmd(args: argparse.Namespace) -> JsonVal:
    cache = DagCache(args.key, cwd=args.cwd, name=getattr(args, "name", None), read_only=(args.command in ("status", "node-check")))
    if args.command in ("status", "run-init"): return cache.summary()
    if args.command == "node-check":
        hit, value = cache.get(args.id, args.fingerprint)
        return {"hit": hit, "id": args.id, "fingerprint": args.fingerprint, "result": value}
    if args.command == "node-set": return {"id": args.id, "entry": cache.set(args.id, args.fingerprint, json.loads(args.result_json), status=args.status, error=args.error)}
    if args.command == "board": return {"event": cache.append_board_event(args.sender, args.text, channel=args.channel, kind=args.kind), "summary": cache.summary()}
    if args.command == "fork": return {"id": args.id, "entry": cache.fork_node(args.source, args.id, channel=args.channel), "summary": cache.summary()}
    return {"removed": cache.invalidate([n.strip() for n in args.nodes.split(",") if n.strip()] if args.nodes else None, args.failed_only), "summary": cache.summary()}


def main() -> int:
    parser = argparse.ArgumentParser(description="Run agy Swarm x DAG superset graphs; inspect cache, board, and library.")
    sub = parser.add_subparsers(dest="command", required=True)
    opts = {"save": [("--description", {"default": ""})], "run": [("--timeout", {"type": int, "default": 540})], "run-init": [("--name", {})], "node-set": [("--status", {"required": True, "choices": ("completed", "failed", "skipped")}), ("--result-json", {"default": "null"}), ("--error", {})], "invalidate": [("--nodes", {}), ("--failed-only", {"action": "store_true"})], "board": [("--sender", {"default": "coordinator"}), ("--channel", {"default": "#default"}), ("--kind", {"default": "post"})], "fork": [("--channel", {"default": ""})]}
    for name, flags in (("save", "name script"), ("list", ""), ("show", "name"), ("run", "file"), ("run-init", "key"), ("node-check", "key id fingerprint"), ("status", "key"), ("node-set", "key id fingerprint"), ("invalidate", "key"), ("board", "key text"), ("fork", "key source id")):
        cmd = sub.add_parser(name); cmd.add_argument("--cwd", default=os.getcwd())
        for flag in flags.split(): cmd.add_argument("--" + flag, required=True)
        for opt, kw in opts.get(name, []): cmd.add_argument(opt, **kw)
    args = parser.parse_args(); library = {"save": cmd_save, "list": cmd_list, "show": cmd_show}
    try:
        result: JsonVal = __import__("dag_run").launch(args.file, args.cwd, args.timeout) if args.command == "run" else (library[args.command](args) if args.command in library else _run_cache_cmd(args))
        print(json.dumps(result, ensure_ascii=False)); return 0
    except (DagStoreError, OSError, json.JSONDecodeError, ValueError) as exc:
        print(json.dumps({"error": str(exc)}, ensure_ascii=False), file=sys.stderr); return 1


if __name__ == "__main__":
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    sys.modules["dag_store"] = sys.modules[__name__]; sys.exit(main())
