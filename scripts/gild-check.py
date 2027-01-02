#!/usr/bin/env python3
"""Clean-room MIT parallel error-folded verification runner with local SQLite FTS5 spill indexing."""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import os
import pathlib
import re
import sqlite3
import subprocess
import sys
import time
from typing import Dict, Final, List, Optional, Sequence, Tuple

REPO_ROOT: Final[pathlib.Path] = pathlib.Path(__file__).resolve().parents[1]
DEFAULT_DB: Final[str] = ".omo/check-index.sqlite"
DEFAULT_MAX_INLINE_BYTES: Final[int] = 8192
ERROR_LINE_RE: Final[re.Pattern[str]] = re.compile(
    r"(?:FAIL|ERROR|AssertionError|Traceback|Exception|✖|not ok|\berror:|\bpanic\b|SyntaxError|TypeError)",
    re.IGNORECASE,
)


def default_targets(root: pathlib.Path) -> Dict[str, Tuple[List[str], pathlib.Path]]:
    py = sys.executable or "python3"
    return {
        "guardrails": ([py, "-B", str(root / "scripts" / "enforce-guardrails.py")], root),
        "agent-fast": ([
            py, "-B", "-m", "pytest", "-q",
            "tests/test_doc_manifest_parity.py",
            "tests/test_public_repo_privacy_gate.py",
            "tests/test_agy_native_unification.py",
        ], root / "agent"),
        "relay": (["node", "--test", *sorted(str(p) for p in (root / "services" / "relay" / "tests").glob("*.test.mjs"))], root),
        "desktop": (["node", "--test", *sorted(str(p) for p in (root / "apps" / "desktop" / "tests").glob("*.test.mjs"))], root / "apps" / "desktop"),
        "core": (["cargo", "test", "--manifest-path", str(root / "core" / "Cargo.toml"), "--workspace"], root),
        "mobile": (["flutter", "test"], root / "apps" / "mobile"),
    }


def fold_error_output(raw: str, max_inline_bytes: int = DEFAULT_MAX_INLINE_BYTES) -> str:
    """Fold large failing output into error-focused hunks + head/tail strictly <= max_inline_bytes."""
    cap = max(512, int(max_inline_bytes))
    encoded = raw.encode("utf-8", errors="replace")
    if len(encoded) <= cap:
        return raw.strip()
    lines = raw.splitlines()
    picked: List[str] = []
    seen: set[int] = set()
    for idx in range(min(8, len(lines))):
        seen.add(idx)
        picked.append(f"L{idx + 1}: {lines[idx]}")
    err_indices = [i for i, ln in enumerate(lines) if ERROR_LINE_RE.search(ln)]
    for idx in err_indices[:40]:
        for j in range(max(0, idx - 1), min(len(lines), idx + 3)):
            if j not in seen:
                seen.add(j)
                picked.append(f"L{j + 1}: {lines[j]}")
    for idx in range(max(0, len(lines) - 12), len(lines)):
        if idx not in seen:
            seen.add(idx)
            picked.append(f"L{idx + 1}: {lines[idx]}")
    out_lines: List[str] = []
    used = 0
    suffix = "\n... [truncated; query full output via scripts/gild-check.py query]"
    budget = max(128, cap - len(suffix.encode("utf-8")))
    for ln in picked:
        chunk = (ln + "\n").encode("utf-8", errors="replace")
        if used + len(chunk) > budget:
            break
        out_lines.append(ln)
        used += len(chunk)
    return ("\n".join(out_lines) + suffix).strip()


def index_logs_fts5(db_path: pathlib.Path, outputs: Dict[str, str]) -> int:
    """Store full raw target outputs into a local SQLite FTS5 index for on-demand querying."""
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path))
    total_lines = 0
    try:
        conn.execute("DROP TABLE IF EXISTS logs")
        conn.execute("CREATE VIRTUAL TABLE logs USING fts5(target, line_no UNINDEXED, content)")
        rows: List[Tuple[str, int, str]] = []
        for target, text in outputs.items():
            for idx, line in enumerate(text.splitlines(), 1):
                if line.strip():
                    rows.append((target, idx, line))
        conn.executemany("INSERT INTO logs(target, line_no, content) VALUES (?, ?, ?)", rows)
        conn.commit()
        total_lines = len(rows)
    finally:
        conn.close()
    return total_lines


def _fts5_safe_query(raw: str) -> str:
    tokens = [t.replace('"', '""') for t in re.findall(r"[A-Za-z0-9_.:/-]+", raw)]
    if not tokens:
        return '""'
    return " AND ".join(f'"{t}"' for t in tokens[:8])


def query_fts5(db_path: pathlib.Path, term: str, target: Optional[str] = None, limit: int = 12) -> List[Dict[str, object]]:
    if not db_path.is_file():
        return []
    safe_q = _fts5_safe_query(term)
    conn = sqlite3.connect(str(db_path))
    try:
        sql = (
            "SELECT target, line_no, snippet(logs, 2, '[', ']', '...', 14) "
            "FROM logs WHERE logs MATCH ?"
        )
        params: List[object] = [safe_q]
        if target:
            sql += " AND target = ?"
            params.append(target)
        sql += " LIMIT ?"
        params.append(max(1, min(100, int(limit))))
        return [
            {"target": str(r[0]), "line_no": int(r[1]), "snippet": str(r[2])}
            for r in conn.execute(sql, params).fetchall()
        ]
    finally:
        conn.close()


def run_targets(
    commands: Dict[str, Tuple[List[str], pathlib.Path]],
    db_path: pathlib.Path,
    max_inline_bytes: int = DEFAULT_MAX_INLINE_BYTES,
    max_workers: int = 4,
) -> Dict[str, object]:
    env = dict(os.environ)
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    env["OMO_AI_ROOT"] = "/nonexistent"

    def _exec(name: str, cmd: List[str], cwd: pathlib.Path) -> Tuple[str, Dict[str, object], str]:
        t0 = time.monotonic()
        try:
            proc = subprocess.run(cmd, cwd=str(cwd), env=env, capture_output=True, text=True, timeout=300)
            rc = proc.returncode
            raw = (proc.stdout or "") + ("\n" + proc.stderr if proc.stderr else "")
        except (OSError, subprocess.SubprocessError) as exc:
            rc, raw = 1, f"ERROR: {exc}"
        elapsed_ms = int((time.monotonic() - t0) * 1000)
        raw_bytes = len(raw.encode("utf-8", errors="replace"))
        folded = "" if rc == 0 else fold_error_output(raw, max_inline_bytes=max_inline_bytes)
        rec: Dict[str, object] = {
            "target": name,
            "ok": rc == 0,
            "exit_code": rc,
            "elapsed_ms": elapsed_ms,
            "raw_bytes": raw_bytes,
            "folded": folded,
        }
        return name, rec, raw

    t_all = time.monotonic()
    results: List[Dict[str, object]] = []
    raw_map: Dict[str, str] = {}
    with ThreadPoolExecutor(max_workers=max(1, min(max_workers, len(commands) or 1))) as pool:
        futs = [pool.submit(_exec, n, c, d) for n, (c, d) in commands.items()]
        for fut in futs:
            name, rec, raw = fut.result()
            results.append(rec)
            raw_map[name] = raw

    indexed = index_logs_fts5(db_path, raw_map)
    return {
        "ok": all(bool(r["ok"]) for r in results),
        "total_elapsed_ms": int((time.monotonic() - t_all) * 1000),
        "indexed_lines": indexed,
        "db_path": str(db_path),
        "results": results,
    }


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="gild-check", description="Parallel error-folded check runner with SQLite FTS5 spill index.")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_run = sub.add_parser("run")
    p_run.add_argument("--quick", action="store_true", help="Skip Rust core target (default when --targets omitted).")
    p_run.add_argument("--mobile", action="store_true")
    p_run.add_argument("--targets", default="")
    p_run.add_argument("--max-inline-bytes", type=int, default=DEFAULT_MAX_INLINE_BYTES)
    p_run.add_argument("--db", default=str(REPO_ROOT / DEFAULT_DB))
    p_run.add_argument("--json", action="store_true")

    p_q = sub.add_parser("query")
    p_q.add_argument("term")
    p_q.add_argument("--target", default=None)
    p_q.add_argument("--limit", type=int, default=12)
    p_q.add_argument("--db", default=str(REPO_ROOT / DEFAULT_DB))
    p_q.add_argument("--json", action="store_true")

    args = parser.parse_args(argv)
    if args.cmd == "query":
        hits = query_fts5(pathlib.Path(args.db), args.term, target=args.target, limit=args.limit)
        if args.json:
            print(json.dumps({"ok": True, "hits": hits}, indent=2, ensure_ascii=False))
        else:
            for h in hits:
                print(f"{h['target']}:L{h['line_no']}: {h['snippet']}")
        return 0

    all_t = default_targets(REPO_ROOT)
    if args.targets.strip():
        chosen = [t.strip() for t in args.targets.split(",") if t.strip()]
    else:
        chosen = ["guardrails", "agent-fast", "relay", "desktop"]
        if not args.quick:
            chosen.append("core")
        if args.mobile:
            chosen.append("mobile")
    unknown = [t for t in chosen if t not in all_t]
    if unknown:
        print(f"Unknown targets: {unknown}. Available: {sorted(all_t.keys())}", file=sys.stderr)
        return 2
    selected = {k: all_t[k] for k in chosen}
    report = run_targets(selected, pathlib.Path(args.db), max_inline_bytes=args.max_inline_bytes)
    if args.json:
        print(json.dumps(report, indent=2, ensure_ascii=False))
    else:
        for r in report["results"]:
            tag = "PASS" if r["ok"] else "FAIL"
            print(f"[{tag}] {r['target']} ({r['elapsed_ms']}ms, raw={r['raw_bytes']}B)")
            if not r["ok"] and r["folded"]:
                print(r["folded"])
        print(f"Total: {report['total_elapsed_ms']}ms | FTS5 indexed: {report['indexed_lines']} lines -> {report['db_path']}")
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
