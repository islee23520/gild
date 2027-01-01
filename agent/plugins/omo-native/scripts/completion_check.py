#!/usr/bin/env python3
"""Clean-room MIT 4-state deterministic completion check gate (`passed` / `failed` / `waiting` / `unavailable`)."""
from __future__ import annotations

import argparse
from dataclasses import asdict, dataclass
import os
import signal
import subprocess
import time
from typing import Dict, Final, Optional, Sequence, Tuple

STDOUT_LIMIT_BYTES: Final[int] = 65_536
STDERR_LIMIT_BYTES: Final[int] = 4_096
DEFAULT_WAITING_CODES: Final[Tuple[int, ...]] = (75,)


@dataclass(frozen=True)
class CompletionOutcome:
    kind: str
    output: str = ""
    overflow: bool = False
    cause: Optional[str] = None
    exit_code: Optional[int] = None
    detail: str = ""
    elapsed_ms: int = 0

    def to_dict(self) -> Dict[str, object]:  # noqa: OBJECT_OK
        return asdict(self)


def _decode_bounded(raw: bytes, limit: int) -> Tuple[str, bool]:
    if not raw:
        return "", False
    overflow = len(raw) > limit
    chunk = raw[:limit] if overflow else raw
    return chunk.decode("utf-8", errors="replace"), overflow


def _kill_proc_group(proc: subprocess.Popen[bytes]) -> None:
    if os.name == "nt":
        try:
            proc.kill()
        except OSError:
            return
        return
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except OSError:
        try:
            proc.kill()
        except OSError:
            return


def run_completion_check(
    argv: Sequence[str],
    cwd: str,
    timeout_sec: float = 60.0,
    waiting_codes: Tuple[int, ...] = DEFAULT_WAITING_CODES,
) -> CompletionOutcome:
    """Execute a verification command with `shell=False` and classify into 4 strict states.

    Infrastructure problems (`timeout`, `spawn_failed`, `abnormal_exit`) return `unavailable`
    rather than `failed` so check harness errors never falsely blame the worker.
    """
    t0 = time.monotonic()
    cmd = [str(a) for a in argv if str(a) != ""]
    if not cmd:
        return CompletionOutcome(kind="unavailable", cause="spawn_failed", detail="empty verification command")
    if not cwd or not os.path.isdir(cwd):
        return CompletionOutcome(kind="unavailable", cause="spawn_failed", detail=f"working directory does not exist: {cwd}")

    popen_kwargs: Dict[str, object] = {  # noqa: OBJECT_OK
        "cwd": cwd,
        "stdout": subprocess.PIPE,
        "stderr": subprocess.PIPE,
        "shell": False,
    }
    if os.name == "nt":
        popen_kwargs["creationflags"] = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0x00000200)
    else:
        popen_kwargs["start_new_session"] = True

    try:
        proc = subprocess.Popen(cmd, **popen_kwargs)  # type: ignore[arg-type]
    except OSError as exc:
        elapsed = int((time.monotonic() - t0) * 1000)
        return CompletionOutcome(kind="unavailable", cause="spawn_failed", detail=str(exc)[:STDERR_LIMIT_BYTES], elapsed_ms=elapsed)

    try:
        out_b, err_b = proc.communicate(timeout=max(0.1, float(timeout_sec)))
    except subprocess.TimeoutExpired:
        _kill_proc_group(proc)
        try:
            out_b, err_b = proc.communicate(timeout=2.0)
        except (OSError, subprocess.TimeoutExpired):
            out_b, err_b = b"", b""
        elapsed = int((time.monotonic() - t0) * 1000)
        detail, _ = _decode_bounded(err_b, STDERR_LIMIT_BYTES)
        return CompletionOutcome(
            kind="unavailable",
            cause="timeout",
            detail=detail or f"verification timed out after {timeout_sec}s",
            elapsed_ms=elapsed,
        )

    elapsed = int((time.monotonic() - t0) * 1000)
    rc = proc.returncode
    stdout_txt, out_over = _decode_bounded(out_b or b"", STDOUT_LIMIT_BYTES)
    stderr_txt, _ = _decode_bounded(err_b or b"", STDERR_LIMIT_BYTES)

    if rc == 0:
        return CompletionOutcome(kind="passed", output=stdout_txt, overflow=out_over, exit_code=0, detail=stderr_txt, elapsed_ms=elapsed)
    if rc in waiting_codes:
        return CompletionOutcome(kind="waiting", output=stdout_txt, overflow=out_over, exit_code=rc, detail=stderr_txt, elapsed_ms=elapsed)
    if rc is None or rc < 0 or rc >= 128:
        return CompletionOutcome(
            kind="unavailable",
            cause="abnormal_exit",
            exit_code=rc,
            detail=stderr_txt or f"verification exited abnormally (rc={rc})",
            elapsed_ms=elapsed,
        )
    return CompletionOutcome(
        kind="failed",
        output=stdout_txt,
        overflow=out_over,
        exit_code=rc,
        detail=stderr_txt,
        elapsed_ms=elapsed,
    )


def cmd_verify(args: argparse.Namespace) -> Tuple[Dict[str, object], int]:  # noqa: OBJECT_OK
    """Run a 4-state completion check for a `ulw-loop` criterion and record evidence only on `passed`/`failed`."""
    import ulw_loop_ops as ops  # noqa: PLC0415
    import ulw_loop_store as store  # noqa: PLC0415

    cwd = os.path.abspath(args.cwd or os.getcwd())
    cmd = list(args.cmd or [])
    if cmd and cmd[0] == "--":
        cmd = cmd[1:]
    outcome = run_completion_check(cmd, cwd=cwd, timeout_sec=float(args.timeout))
    if outcome.kind in ("waiting", "unavailable"):
        return store.envelope(
            False,
            "verify",
            code=f"ULW_LOOP_CHECK_{outcome.kind.upper()}",
            message=outcome.detail or f"Completion check returned {outcome.kind}",
            result={"goalId": args.goal_id, "criterionId": args.criterion_id, "outcome": outcome.to_dict()},
            next_actions=["Retry verification once the check harness or external dependency is ready."],
        ), (75 if outcome.kind == "waiting" else 2)

    excerpt = (outcome.output or outcome.detail or f"exit_code={outcome.exit_code}").strip()[:600]
    ev_ns = argparse.Namespace(
        session=args.session,
        goal_id=args.goal_id,
        criterion_id=args.criterion_id,
        status="pass" if outcome.kind == "passed" else "fail",
        evidence=f"[{outcome.kind} rc={outcome.exit_code} {outcome.elapsed_ms}ms] {excerpt}",
        artifacts=None,
        notes=f"overflow={outcome.overflow}" if outcome.overflow else None,
        cwd=cwd,
    )
    res, rc = ops.cmd_record_evidence(ev_ns)
    if isinstance(res, dict) and isinstance(res.get("result"), dict):
        res["result"]["outcome"] = outcome.to_dict()
    return res, (0 if (rc == 0 and outcome.kind == "passed") else 1)
