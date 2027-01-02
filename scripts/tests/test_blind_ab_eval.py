from __future__ import annotations

import importlib.util
import json
import pathlib

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
SCRIPT_PATH = REPO_ROOT / "scripts" / "blind_ab_eval.py"

_spec = importlib.util.spec_from_file_location("blind_ab_eval_mod", str(SCRIPT_PATH))
assert _spec is not None and _spec.loader is not None
_mod = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_mod)


def test_prepare_blinds_labels_deterministically() -> None:
    tasks = [{"id": f"t{i}", "prompt": f"Solve task {i}"} for i in range(6)]
    b1 = _mod.prepare_blind_run("old-skill-v1", "new-skill-v2", tasks, seed=7)
    b2 = _mod.prepare_blind_run("old-skill-v1", "new-skill-v2", tasks, seed=7)
    assert b1 == b2
    blind_text = json.dumps(b1["blind"])
    assert "old-skill-v1" not in blind_text
    assert "new-skill-v2" not in blind_text
    assert "baseline" not in blind_text
    assert "candidate" not in blind_text


def test_score_keeps_on_clean_win_and_drops_on_regression_or_low_win_rate() -> None:
    tasks = [{"id": f"t{i}", "prompt": f"Task {i}"} for i in range(4)]
    bundle = _mod.prepare_blind_run("base", "cand", tasks, seed=11)
    sealed = bundle["sealed"]
    assigns = sealed["assignments"]

    def opt_for(tid: str, role: str) -> str:
        return "option_1" if assigns[tid]["option_1"] == role else "option_2"

    # 3 candidate wins, 1 baseline win, 0 regressions -> KEEP (75% >= 55%)
    judgments_keep = [
        {"task_id": "t0", "winner": opt_for("t0", "candidate"), "option_1_pass": True, "option_2_pass": True},
        {"task_id": "t1", "winner": opt_for("t1", "candidate"), "option_1_pass": True, "option_2_pass": True},
        {"task_id": "t2", "winner": opt_for("t2", "candidate"), "option_1_pass": True, "option_2_pass": True},
        {"task_id": "t3", "winner": opt_for("t3", "baseline"), "option_1_pass": True, "option_2_pass": True},
    ]
    res_keep = _mod.score_blind_run(sealed, judgments_keep, min_win_rate=0.55)
    assert res_keep["verdict"] == "KEEP"
    assert res_keep["regressions"] == 0
    assert res_keep["win_rate"] == 0.75

    # Any single regression (baseline pass, candidate fail) -> strict DROP even with 3 wins
    judgments_reg = list(judgments_keep)
    t3_cand = opt_for("t3", "candidate")
    judgments_reg[3] = {
        "task_id": "t3",
        "winner": opt_for("t3", "baseline"),
        "option_1_pass": t3_cand != "option_1",
        "option_2_pass": t3_cand != "option_2",
    }
    res_reg = _mod.score_blind_run(sealed, judgments_reg, min_win_rate=0.55)
    assert res_reg["verdict"] == "DROP"
    assert res_reg["regressions"] == 1

    # 2 wins / 2 losses (50% < 55%) -> DROP
    judgments_low = [
        {"task_id": "t0", "winner": opt_for("t0", "candidate"), "option_1_pass": True, "option_2_pass": True},
        {"task_id": "t1", "winner": opt_for("t1", "candidate"), "option_1_pass": True, "option_2_pass": True},
        {"task_id": "t2", "winner": opt_for("t2", "baseline"), "option_1_pass": True, "option_2_pass": True},
        {"task_id": "t3", "winner": opt_for("t3", "baseline"), "option_1_pass": True, "option_2_pass": True},
    ]
    res_low = _mod.score_blind_run(sealed, judgments_low, min_win_rate=0.55)
    assert res_low["verdict"] == "DROP"
    assert res_low["win_rate"] == 0.5
