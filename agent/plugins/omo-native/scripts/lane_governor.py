#!/usr/bin/env python3
"""Clean-room MIT subsession/worktree lane governor: 3-layer operation policy, 5-action recovery, and bounded sweep audit."""
from __future__ import annotations

import argparse
from dataclasses import asdict, dataclass
import json
import os
import sys
import threading
import time
from typing import Dict, Final, List, Optional

SCRIPT_DIR: Final[str] = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

ALLOWED_OPS: Final[frozenset[str]] = frozenset({
    "lane.status", "lane.read", "lane.list", "lane.inspect",
    "turn.prompt", "turn.tail", "artifact.read", "worktree.inspect",
})
OPERATOR_GATED_OPS: Final[frozenset[str]] = frozenset({
    "turn.steer", "turn.abort", "turn.replace", "lane.kill",
    "lane.retire", "worktree.prune", "gate.answer",
})
DENIED_OPS: Final[frozenset[str]] = frozenset({
    "git.force_push_main", "repo.delete", "release.publish", "broker.purge",
})
VALID_RECOVERY_ACTIONS: Final[frozenset[str]] = frozenset({
    "observe", "fresh_turn", "session_resume", "recreate", "operator_hold",
})


def classify_operation(op: str, operator_approved: bool = False) -> Dict[str, object]:  # noqa: OBJECT_OK
    """Enforce static layer-2 operation allowlist independent of prompt text (unknown ops fail closed)."""
    norm = str(op or "").strip().lower()
    if norm in ALLOWED_OPS:
        return {"op": norm, "policy": "allowed", "allowed": True, "requires_operator": False}
    if norm in OPERATOR_GATED_OPS:
        return {
            "op": norm,
            "policy": "operator_gated",
            "allowed": bool(operator_approved),
            "requires_operator": not bool(operator_approved),
        }
    return {"op": norm, "policy": "denied", "allowed": False, "requires_operator": False}


@dataclass(frozen=True)
class RecoveryDecision:
    action: str
    hold_kind: Optional[str] = None
    reason: str = ""

    def to_dict(self) -> Dict[str, object]:  # noqa: OBJECT_OK
        return asdict(self)


def decide_recovery(
    *,
    authority_valid: bool,
    owner_matches: bool,
    session_live: bool,
    op_active: bool,
    receipt_verified: bool = True,
    side_effects_verified: bool = True,
    resumable: bool = True,
    duplicate_owners: int = 1,
) -> RecoveryDecision:
    """Choose strictly among observe, fresh_turn, session_resume, recreate, or operator_hold.

    Prevents double-mutation owners on a single branch/worktree by verifying authority,
    ownership, active op state, and side effects before recommending resume or recreate.
    """
    if duplicate_owners > 1:
        return RecoveryDecision("operator_hold", "duplicate_owner", f"detected {duplicate_owners} concurrent owners")
    if not authority_valid:
        return RecoveryDecision("operator_hold", "ambiguous_authority", "lane authority could not be verified")
    if not owner_matches:
        return RecoveryDecision("operator_hold", "ownership_changed", "lane owner does not match bound principal")
    if op_active:
        if session_live:
            return RecoveryDecision("observe", None, "live operation in progress; observe without double-sending")
        return RecoveryDecision("operator_hold", "session_not_live_but_op_active", "session not live while operation is still active")
    if not receipt_verified:
        return RecoveryDecision("operator_hold", "operation_uncertain", "prior operation lacks terminal receipt")
    if not side_effects_verified:
        return RecoveryDecision("operator_hold", "side_effects_unverified", "worktree or remote side effects unverified")
    if session_live:
        return RecoveryDecision("fresh_turn", None, "live idle session verified; safe to issue fresh turn")
    if resumable:
        return RecoveryDecision("session_resume", None, "saved idle session verified; safe to resume")
    return RecoveryDecision("recreate", None, "prior session verified terminal and non-resumable; safe to recreate")


class BoundedSweepBudget:
    """Cap concurrent background sweep probes and total probe count per reconcile pass."""

    def __init__(self, max_probes: int = 4, max_concurrency: int = 2, per_probe_timeout_sec: float = 10.0) -> None:
        self.max_probes = max(1, int(max_probes))
        self.per_probe_timeout_sec = max(0.5, float(per_probe_timeout_sec))
        self._sem = threading.BoundedSemaphore(max(1, int(max_concurrency)))
        self._lock = threading.Lock()
        self._used = 0

    @property
    def used(self) -> int:
        with self._lock:
            return self._used

    def try_acquire(self, wait_sec: float = 0.0) -> bool:
        with self._lock:
            if self._used >= self.max_probes:
                return False
            self._used += 1
        acquired = self._sem.acquire(timeout=max(0.0, float(wait_sec)))
        if not acquired:
            with self._lock:
                self._used = max(0, self._used - 1)
        return acquired

    def release(self) -> None:
        try:
            self._sem.release()
        except ValueError:
            return


def audit_worktree_lanes(
    repo: str,
    base: Optional[str] = None,
    caller_cwd: Optional[str] = None,
    max_probes: int = 8,
) -> Dict[str, object]:  # noqa: OBJECT_OK
    """Classify linked git worktrees for commit-preservation retirement using `worktree_hygiene`."""
    import worktree_hygiene as wh  # noqa: PLC0415

    t0 = time.monotonic()
    budget = BoundedSweepBudget(max_probes=max_probes)
    insp = wh.inspect_worktrees(repo, base=base, caller_cwd=caller_cwd)
    if not insp.get("ok"):
        return {"ok": False, "error": insp.get("error") or "worktree inspection failed", "lanes": []}

    lanes: List[Dict[str, object]] = []  # noqa: OBJECT_OK
    truncated = False
    for item in (insp.get("prune_candidates") or []):
        if not budget.try_acquire():
            truncated = True
            break
        try:
            lanes.append({
                "path": item.get("path"),
                "branch": item.get("branch"),
                "state": "retire_safe",
                "reason": item.get("reason") or "patch_equivalent",
            })
        finally:
            budget.release()

    for item in (insp.get("skipped") or []):
        if not budget.try_acquire():
            truncated = True
            break
        try:
            raw_reason = str(item.get("reason") or "")
            if raw_reason == "main_worktree":
                state = "skip_main"
            elif raw_reason in ("dirty_worktree", "dirty_tree"):
                state = "hold_dirty"
            elif raw_reason in ("caller_cwd_inside_worktree", "base_branch"):
                state = "hold_active"
            else:
                state = "hold_unlanded"
            lanes.append({"path": item.get("path"), "branch": item.get("branch"), "state": state, "reason": raw_reason})
        finally:
            budget.release()

    return {
        "ok": True,
        "base": insp.get("base"),
        "lanes": lanes,
        "probes_used": budget.used,
        "truncated": truncated,
        "elapsed_ms": int((time.monotonic() - t0) * 1000),
    }


def main(argv: Optional[List[str]] = None) -> int:
    p = argparse.ArgumentParser(prog="gild governor", description="Subsession and worktree lane governor.")
    sub = p.add_subparsers(dest="cmd", required=True)
    p_op = sub.add_parser("check-op")
    p_op.add_argument("op")
    p_op.add_argument("--operator-approved", action="store_true")

    p_rec = sub.add_parser("recover")
    for flag in ("--authority-valid", "--owner-matches", "--session-live", "--op-active", "--receipt-verified", "--side-effects-verified", "--resumable"):
        p_rec.add_argument(flag, action="store_true")
    p_rec.add_argument("--duplicate-owners", type=int, default=1)

    p_al = sub.add_parser("audit-lanes")
    p_al.add_argument("--repo", default=os.getcwd())
    p_al.add_argument("--base", default=None)
    p_al.add_argument("--max-probes", type=int, default=8)

    args = p.parse_args(argv)
    if args.cmd == "check-op":
        out = classify_operation(args.op, operator_approved=args.operator_approved)
        print(json.dumps(out, indent=2, ensure_ascii=False))
        return 0 if out["allowed"] else 1
    if args.cmd == "recover":
        dec = decide_recovery(
            authority_valid=args.authority_valid,
            owner_matches=args.owner_matches,
            session_live=args.session_live,
            op_active=args.op_active,
            receipt_verified=args.receipt_verified,
            side_effects_verified=args.side_effects_verified,
            resumable=args.resumable,
            duplicate_owners=args.duplicate_owners,
        )
        print(json.dumps(dec.to_dict(), indent=2, ensure_ascii=False))
        return 0 if dec.action != "operator_hold" else 1
    res = audit_worktree_lanes(args.repo, base=args.base, max_probes=args.max_probes)
    print(json.dumps(res, indent=2, ensure_ascii=False))
    return 0 if res.get("ok") else 1


if __name__ == "__main__":
    sys.exit(main())
