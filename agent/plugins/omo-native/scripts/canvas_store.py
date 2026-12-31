#!/usr/bin/env python3
"""Single-writer atomic file store for gild-canvas-v1 graphs and staged previews."""
from __future__ import annotations

import contextlib
import copy
import hashlib
import json
import os
import re
import sys
from typing import Final, Iterator, List, Mapping, Optional, Sequence, Tuple

_SCRIPTS_DIR = os.path.dirname(os.path.abspath(__file__))
if _SCRIPTS_DIR not in sys.path: sys.path.insert(0, _SCRIPTS_DIR)

from canvas_schema import SCHEMA_VERSION, CanvasValidationError, JsonMap, JsonVal, apply_rfc6902_patch, make_template_canvas, validate_canvas_doc, validate_id  # noqa: E402
from dag_orchestration import acquire_lock_dir, atomic_write_text, release_lock_dir, utc_now  # noqa: E402

MAX_UNDO: Final[int] = 50
_SAFE_SESSION_RE = re.compile(r"[^A-Za-z0-9_-]+")


def _safe_session(session_id: str) -> str:
    raw = str(session_id or "default").strip() or "default"
    cleaned = _SAFE_SESSION_RE.sub("_", raw).strip("_") or "default"
    return cleaned if (cleaned == raw and len(cleaned) <= 64) else f"{cleaned[:48]}_{hashlib.sha256(raw.encode('utf-8')).hexdigest()[:8]}"


def _read_json(path: str) -> JsonMap:
    with open(path, "r", encoding="utf-8") as fh:
        data = json.load(fh)
    if not isinstance(data, dict): raise CanvasValidationError(f"corrupt JSON object at {path}", code="INVALID_SCHEMA")
    return data


def _write_json(path: str, payload: Mapping[str, JsonVal]) -> None:
    atomic_write_text(path, json.dumps(dict(payload), indent=2, ensure_ascii=False) + "\n", mode=0o600)


def _compute_delta(before: Mapping[str, JsonVal], after: Mapping[str, JsonVal]) -> JsonMap:
    bn = before.get("nodes") if isinstance(before.get("nodes"), Mapping) else {}
    an = after.get("nodes") if isinstance(after.get("nodes"), Mapping) else {}
    be = before.get("edges") if isinstance(before.get("edges"), Mapping) else {}
    ae = after.get("edges") if isinstance(after.get("edges"), Mapping) else {}
    return {"addedNodes": sorted(k for k in an if k not in bn), "modifiedNodes": sorted(k for k in an if k in bn and an[k] != bn[k]), "removedNodes": sorted(k for k in bn if k not in an), "addedEdges": sorted(k for k in ae if k not in be), "removedEdges": sorted(k for k in be if k not in ae)}


def _safe_unlink(path: str) -> None:
    try: os.remove(path)
    except FileNotFoundError: return


class CanvasStore:
    """Atomic, lock-serialized store for canonical canvas graphs and separate staged previews."""

    def __init__(self, cwd: str = "") -> None:
        self.cwd = os.path.abspath(cwd or os.getcwd())
        self.canvas_dir = os.path.join(self.cwd, ".omo", "canvas")
        self.staged_dir = os.path.join(self.canvas_dir, ".staged")

    def _assert_contained(self, root_dir: str, path: str, label: str) -> str:
        cwd_real = os.path.realpath(self.cwd)
        for candidate in (os.path.join(self.cwd, ".omo"), self.canvas_dir, root_dir, path):
            if os.path.islink(os.path.abspath(candidate)):
                raise CanvasValidationError(f"symlink rejected for {label}", code="INVALID_ID")
        root_real, path_real = os.path.realpath(os.path.abspath(root_dir)), os.path.realpath(os.path.abspath(path))
        if os.path.commonpath([cwd_real, root_real]) != cwd_real or os.path.commonpath([root_real, path_real]) != root_real or os.path.dirname(path_real) != root_real:
            raise CanvasValidationError(f"path escape rejected for {label}", code="INVALID_ID")
        return path

    def _canvas_path(self, canvas_id: str) -> str:
        cid = validate_id(canvas_id, "canvas id")
        path = os.path.abspath(os.path.join(self.canvas_dir, f"{cid}.json"))
        return self._assert_contained(self.canvas_dir, path, canvas_id)

    def _lock_path(self, canvas_id: str) -> str: return self._canvas_path(canvas_id) + ".rwlock"

    def _staged_path(self, canvas_id: str, session_id: str) -> str:
        cid = validate_id(canvas_id, "canvas id")
        path = os.path.abspath(os.path.join(self.staged_dir, f"{cid}.{_safe_session(session_id)}.json"))
        return self._assert_contained(self.staged_dir, path, canvas_id)

    @contextlib.contextmanager
    def _locked(self, canvas_id: str, timeout: float = 2.0) -> Iterator[None]:
        lpath = self._lock_path(canvas_id)
        if not acquire_lock_dir(lpath, timeout=timeout):
            raise CanvasValidationError(f"lock timeout for canvas: {canvas_id}", code="LOCK_TIMEOUT")
        try: yield
        finally: release_lock_dir(lpath)

    def _load_doc(self, canvas_id: str) -> JsonMap:
        path = self._canvas_path(canvas_id)
        try: return _read_json(path)
        except FileNotFoundError as exc: raise CanvasValidationError(f"canvas not found: {canvas_id}", code="NOT_FOUND") from exc
        except (OSError, ValueError) as exc: raise CanvasValidationError(f"cannot read canvas {canvas_id}: {exc}", code="INVALID_SCHEMA") from exc

    def _iter_staged_files(self, canvas_id: str) -> List[Tuple[str, JsonMap]]:
        cid = validate_id(canvas_id, "canvas id")
        if not os.path.isdir(self.staged_dir) or os.path.islink(self.staged_dir): return []
        prefix, found = f"{cid}.", []  # type: str, List[Tuple[str, JsonMap]]
        for name in sorted(os.listdir(self.staged_dir)):
            if not (name.startswith(prefix) and name.endswith(".json")): continue
            fpath = os.path.abspath(os.path.join(self.staged_dir, name))
            try:
                self._assert_contained(self.staged_dir, fpath, name)
                found.append((fpath, _read_json(fpath)))
            except (OSError, ValueError, CanvasValidationError): continue
        return found

    def _load_staged(self, canvas_id: str, session_id: str) -> Optional[JsonMap]:
        if session_id:
            spath = self._staged_path(canvas_id, session_id)
            try:
                rec = _read_json(spath)
                return rec if rec.get("sessionId") == session_id else None
            except (OSError, ValueError): return None
        items = self._iter_staged_files(canvas_id)
        if not items: return None
        items.sort(key=lambda pair: str(pair[1].get("createdAt") or ""))
        return items[-1][1]

    def list_canvases(self) -> List[JsonMap]:
        """List all canonical canvases under .omo/canvas/ ignoring hidden, lock, and symlink entries."""
        if not os.path.isdir(self.canvas_dir) or os.path.islink(self.canvas_dir): return []
        items: List[JsonMap] = []
        for name in sorted(os.listdir(self.canvas_dir)):
            if name.startswith(".") or not name.endswith(".json"): continue
            fpath = os.path.abspath(os.path.join(self.canvas_dir, name))
            try:
                self._assert_contained(self.canvas_dir, fpath, name)
                if not os.path.isfile(fpath): continue
                doc = _read_json(fpath)
            except (OSError, ValueError, CanvasValidationError): continue
            nodes = doc.get("nodes") if isinstance(doc.get("nodes"), Mapping) else {}
            edges = doc.get("edges") if isinstance(doc.get("edges"), Mapping) else {}
            items.append({"id": doc.get("id", name[:-5]), "title": doc.get("title", name[:-5]), "rev": doc.get("rev", 0), "mode": doc.get("mode", "dag"), "nodeCount": len(nodes), "edgeCount": len(edges), "updatedAt": doc.get("updatedAt", "")})
        return items

    def get_canvas(self, canvas_id: str, session_id: str = "") -> JsonMap:
        """Read canonical canvas and any active staged preview for the requested session."""
        cid = validate_id(canvas_id, "canvas id")
        return {"canvas": self._load_doc(cid), "staged": self._load_staged(cid, str(session_id or ""))}

    def create_canvas(self, canvas_id: str, title: str, template: str = "default", nodes: Optional[Mapping[str, JsonVal]] = None, edges: Optional[Mapping[str, JsonVal]] = None) -> JsonMap:
        """Create and atomically persist a new validated canvas document."""
        cid, path = validate_id(canvas_id, "canvas id"), self._canvas_path(canvas_id)
        with self._locked(cid):
            if os.path.exists(path): raise CanvasValidationError(f"canvas already exists: {cid}", code="ALREADY_EXISTS")
            if nodes is not None or edges is not None:
                doc: JsonMap = {"schemaVersion": SCHEMA_VERSION, "id": cid, "title": str(title or cid).strip() or cid, "rev": 0, "mode": "dag", "viewport": {"x": 0, "y": 0, "zoom": 1.0}, "selection": {"nodeIds": [], "edgeIds": []}, "nodes": copy.deepcopy(dict(nodes or {})), "edges": copy.deepcopy(dict(edges or {}))}
            else: doc = make_template_canvas(cid, title, template=template)
            now = utc_now()
            doc["createdAt"], doc["updatedAt"], doc["undoStack"], doc["redoStack"] = now, now, [], []
            validated = validate_canvas_doc(doc)
            _write_json(path, validated)
            return validated

    def _commit_patched(self, cid: str, doc: JsonMap, ops: Sequence[Mapping[str, JsonVal]], source: str, summary: str) -> Tuple[JsonMap, JsonMap]:
        patched, inverse_ops = apply_rfc6902_patch(doc, ops)
        if patched.get("id") != cid: raise CanvasValidationError(f"patch cannot change canvas id from {cid!r}", code="INVALID_ID")
        now, prev_undo = utc_now(), doc.get("undoStack")
        patched["rev"], patched["updatedAt"] = int(doc["rev"]) + 1, now
        undo_stack = list(prev_undo) if isinstance(prev_undo, list) else []
        undo_stack.append({"ops": copy.deepcopy(list(ops)), "inverseOps": inverse_ops, "summary": str(summary or ""), "source": source, "at": now})
        patched["undoStack"], patched["redoStack"] = undo_stack[-MAX_UNDO:], []
        validated = validate_canvas_doc(patched)
        delta = _compute_delta(doc, validated)
        _write_json(self._canvas_path(cid), validated)
        return validated, delta

    def patch_canvas(self, canvas_id: str, base_rev: int, ops: Sequence[Mapping[str, JsonVal]], stage_only: bool = False, source: str = "ui", session_id: str = "default", summary: str = "") -> JsonMap:
        """Apply or stage an RFC 6902 patch under lock; voice edits always force staging."""
        cid, eff_source, eff_session = validate_id(canvas_id, "canvas id"), str(source or "ui").strip().lower(), str(session_id or "default")
        eff_stage_only = True if eff_source == "voice" else bool(stage_only)
        with self._locked(cid):
            doc = self._load_doc(cid)
            if not isinstance(base_rev, int) or isinstance(base_rev, bool) or base_rev != doc.get("rev"):
                raise CanvasValidationError(f"rev conflict: expected {doc.get('rev')}, got {base_rev}", code="REV_CONFLICT")
            if eff_stage_only:
                candidate, _ = apply_rfc6902_patch(doc, ops)
                if candidate.get("id") != cid: raise CanvasValidationError(f"patch cannot change canvas id from {cid!r}", code="INVALID_ID")
                validated = validate_canvas_doc(candidate)
                delta = _compute_delta(doc, validated)
                staged: JsonMap = {"stagedId": f"stg-{os.urandom(6).hex()}", "canvasId": cid, "baseRev": int(doc["rev"]), "sessionId": eff_session, "source": eff_source, "ops": copy.deepcopy(list(ops)), "summary": str(summary or ""), "delta": delta, "preview": validated, "createdAt": utc_now()}
                _write_json(self._staged_path(cid, eff_session), staged)
                return {"canvas": doc, "staged": staged, "delta": delta, "stageOnly": True}
            updated, delta = self._commit_patched(cid, doc, ops, eff_source, summary)
            return {"canvas": updated, "delta": delta, "stageOnly": False}

    def resolve_staged(self, canvas_id: str, staged_id: str, action: str, session_id: str = "default") -> JsonMap:
        """Confirm or cancel a staged preview patch without leaving stale files behind."""
        cid, act, eff_session = validate_id(canvas_id, "canvas id"), str(action or "").strip().lower(), str(session_id or "default")
        if act not in ("confirm", "cancel"): raise CanvasValidationError(f"invalid staged action: {action!r}", code="INVALID_SCHEMA")
        with self._locked(cid):
            doc = self._load_doc(cid)
            match: Optional[Tuple[str, JsonMap]] = next(((fp, rec) for fp, rec in self._iter_staged_files(cid) if rec.get("stagedId") == staged_id), None)
            if match is None: raise CanvasValidationError(f"staged patch not found: {staged_id}", code="NOT_FOUND")
            spath, staged = match
            if act == "cancel":
                _safe_unlink(spath)
                return {"canvas": doc, "resolved": {"stagedId": staged_id, "action": "cancel"}}
            if staged.get("sessionId") != eff_session: raise CanvasValidationError(f"session mismatch for staged patch {staged_id}", code="SESSION_MISMATCH")
            if staged.get("baseRev") != doc.get("rev"): raise CanvasValidationError(f"stale staged patch: baseRev {staged.get('baseRev')} != current rev {doc.get('rev')}", code="STALE_STAGED_PATCH")
            raw_ops = staged.get("ops")
            if not isinstance(raw_ops, list): raise CanvasValidationError("staged patch ops must be a list", code="INVALID_SCHEMA")
            updated, delta = self._commit_patched(cid, doc, raw_ops, str(staged.get("source") or "staged"), str(staged.get("summary") or ""))
            _safe_unlink(spath)
            return {"canvas": updated, "delta": delta, "resolved": {"stagedId": staged_id, "action": "confirm"}}

    def _step_history(self, canvas_id: str, direction: str) -> JsonMap:
        cid = validate_id(canvas_id, "canvas id")
        with self._locked(cid):
            doc = self._load_doc(cid)
            src_key, dst_key, op_key = ("undoStack", "redoStack", "inverseOps") if direction == "undo" else ("redoStack", "undoStack", "ops")
            src_stack = list(doc.get(src_key) or []) if isinstance(doc.get(src_key), list) else []
            dst_stack = list(doc.get(dst_key) or []) if isinstance(doc.get(dst_key), list) else []
            if not src_stack: raise CanvasValidationError(f"nothing to {direction}", code="NOT_FOUND")
            entry = src_stack.pop()
            step_ops = entry.get(op_key) if isinstance(entry, Mapping) else None
            if not isinstance(step_ops, list): raise CanvasValidationError(f"invalid {direction} stack entry", code="INVALID_SCHEMA")
            patched, rev_ops = apply_rfc6902_patch(doc, step_ops)
            now = utc_now()
            patched["rev"], patched["updatedAt"] = int(doc["rev"]) + 1, now
            next_entry: JsonMap = {"ops": rev_ops, "inverseOps": step_ops, "summary": str(entry.get("summary") or ""), "at": now} if direction == "undo" else {"ops": step_ops, "inverseOps": rev_ops, "summary": str(entry.get("summary") or ""), "at": now}
            dst_stack.append(next_entry)
            patched[src_key], patched[dst_key] = src_stack[-MAX_UNDO:], dst_stack[-MAX_UNDO:]
            validated = validate_canvas_doc(patched)
            delta = _compute_delta(doc, validated)
            _write_json(self._canvas_path(cid), validated)
            return {"canvas": validated, "delta": delta}

    def undo(self, canvas_id: str) -> JsonMap: return self._step_history(canvas_id, "undo")
    def redo(self, canvas_id: str) -> JsonMap: return self._step_history(canvas_id, "redo")
