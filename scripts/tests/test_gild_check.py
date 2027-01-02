from __future__ import annotations

import importlib.util
import pathlib
import sys
import tempfile

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
SCRIPT_PATH = REPO_ROOT / "scripts" / "gild-check.py"

_spec = importlib.util.spec_from_file_location("gild_check_mod", str(SCRIPT_PATH))
assert _spec is not None and _spec.loader is not None
_mod = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_mod)


def test_parallel_run_folds_pass_and_indexes_fts5_for_large_failures() -> None:
    with tempfile.TemporaryDirectory() as td:
        root = pathlib.Path(td)
        db = root / "check-index.sqlite"
        py = sys.executable or "python3"
        big_fail_code = (
            "for i in range(600): print(f'filler line {i} ' + 'x' * 90)\n"
            "print('ERROR: buried_sentinel_failure_token_42 in widget_alpha')\n"
            "for i in range(600): print(f'trailing line {i} ' + 'y' * 90)\n"
            "raise SystemExit(1)\n"
        )
        cmds = {
            "fast_pass": ([py, "-B", "-c", "print('all green 100%')"], root),
            "big_fail": ([py, "-B", "-c", big_fail_code], root),
        }
        rep = _mod.run_targets(cmds, db, max_inline_bytes=4096)
        assert rep["ok"] is False
        assert rep["indexed_lines"] > 1000
        by_name = {r["target"]: r for r in rep["results"]}

        assert by_name["fast_pass"]["ok"] is True
        assert by_name["fast_pass"]["folded"] == ""
        assert by_name["fast_pass"]["elapsed_ms"] >= 0

        bf = by_name["big_fail"]
        assert bf["ok"] is False
        assert bf["raw_bytes"] > 50_000
        assert len(bf["folded"].encode("utf-8")) <= 4096
        assert "buried_sentinel_failure_token_42" in bf["folded"]

        hits = _mod.query_fts5(db, "buried_sentinel_failure_token_42", target="big_fail", limit=5)
        assert len(hits) == 1
        assert hits[0]["target"] == "big_fail"
        assert "buried_sentinel_failure_token_42" in hits[0]["snippet"]
