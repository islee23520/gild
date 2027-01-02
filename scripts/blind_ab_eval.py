#!/usr/bin/env python3
"""Clean-room MIT blind A/B skill & rule evaluation harness (100% stdlib)."""
from __future__ import annotations

import argparse
import json
import pathlib
import random
import sys
from typing import Dict, List, Sequence


def prepare_blind_run(
    baseline_label: str,
    candidate_label: str,
    tasks: Sequence[Dict[str, object]],
    seed: int = 42,
) -> Dict[str, object]:
    """Create a sealed A/B mapping and a label-free blind packet for unbiased judging."""
    rng = random.Random(int(seed))
    blind_tasks: List[Dict[str, object]] = []
    key_map: Dict[str, Dict[str, str]] = {}
    for idx, raw in enumerate(tasks):
        tid = str(raw.get("id") or f"task-{idx + 1}").strip()
        prompt = str(raw.get("prompt") or "").strip()
        if rng.random() < 0.5:
            mapping = {"option_1": "baseline", "option_2": "candidate"}
        else:
            mapping = {"option_1": "candidate", "option_2": "baseline"}
        key_map[tid] = mapping
        blind_tasks.append({"id": tid, "prompt": prompt, "options": ["option_1", "option_2"]})
    return {
        "sealed": {
            "version": 1,
            "seed": int(seed),
            "baseline": baseline_label,
            "candidate": candidate_label,
            "assignments": key_map,
        },
        "blind": {
            "version": 1,
            "tasks": blind_tasks,
        },
    }


def score_blind_run(
    sealed: Dict[str, object],
    judgments: Sequence[Dict[str, object]],
    min_win_rate: float = 0.55,
) -> Dict[str, object]:
    """Unblind judge decisions, count regressions strictly, and return KEEP or DROP."""
    assignments = sealed.get("assignments")
    if not isinstance(assignments, dict):
        raise ValueError("Invalid sealed mapping: missing assignments")

    cand_wins, base_wins, ties, regressions, scored = 0, 0, 0, 0, 0
    details: List[Dict[str, object]] = []

    for j in judgments:
        tid = str(j.get("task_id") or "").strip()
        amap = assignments.get(tid)
        if not isinstance(amap, dict):
            continue
        scored += 1
        winner_opt = str(j.get("winner") or "tie").strip().lower()
        winner_role = amap.get(winner_opt, "tie") if winner_opt in ("option_1", "option_2") else "tie"
        if winner_role == "candidate":
            cand_wins += 1
        elif winner_role == "baseline":
            base_wins += 1
        else:
            ties += 1

        opt1_pass = bool(j.get("option_1_pass", True))
        opt2_pass = bool(j.get("option_2_pass", True))
        base_pass = opt1_pass if amap.get("option_1") == "baseline" else opt2_pass
        cand_pass = opt1_pass if amap.get("option_1") == "candidate" else opt2_pass
        regressed = bool(base_pass and not cand_pass)
        if regressed:
            regressions += 1
        details.append({"task_id": tid, "winner": winner_role, "baseline_pass": base_pass, "candidate_pass": cand_pass, "regressed": regressed})

    decided = cand_wins + base_wins
    win_rate = round(cand_wins / decided, 4) if decided > 0 else 0.0
    keep = (scored > 0) and (regressions == 0) and (cand_wins > 0) and (win_rate >= float(min_win_rate))
    return {
        "verdict": "KEEP" if keep else "DROP",
        "baseline": sealed.get("baseline"),
        "candidate": sealed.get("candidate"),
        "scored_tasks": scored,
        "candidate_wins": cand_wins,
        "baseline_wins": base_wins,
        "ties": ties,
        "regressions": regressions,
        "win_rate": win_rate,
        "min_win_rate": float(min_win_rate),
        "details": details,
    }


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="blind_ab_eval", description="Blind A/B evaluation harness for skill/rule edits.")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_prep = sub.add_parser("prepare")
    p_prep.add_argument("--baseline", required=True)
    p_prep.add_argument("--candidate", required=True)
    p_prep.add_argument("--tasks", required=True)
    p_prep.add_argument("--seed", type=int, default=42)
    p_prep.add_argument("--out", required=True, help="Path for sealed mapping JSON.")
    p_prep.add_argument("--blind-out", required=True, help="Path for label-free blind tasks JSON.")

    p_sc = sub.add_parser("score")
    p_sc.add_argument("--sealed", required=True)
    p_sc.add_argument("--judgments", required=True)
    p_sc.add_argument("--min-win-rate", type=float, default=0.55)
    p_sc.add_argument("--json", action="store_true")

    args = parser.parse_args(argv)
    if args.cmd == "prepare":
        tasks = json.loads(pathlib.Path(args.tasks).read_text(encoding="utf-8"))
        bundle = prepare_blind_run(args.baseline, args.candidate, tasks, seed=args.seed)
        pathlib.Path(args.out).write_text(json.dumps(bundle["sealed"], indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        pathlib.Path(args.blind_out).write_text(json.dumps(bundle["blind"], indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        print(json.dumps({"ok": True, "tasks": len(bundle["blind"]["tasks"]), "sealed": args.out, "blind": args.blind_out}))
        return 0

    sealed = json.loads(pathlib.Path(args.sealed).read_text(encoding="utf-8"))
    judgments = json.loads(pathlib.Path(args.judgments).read_text(encoding="utf-8"))
    res = score_blind_run(sealed, judgments, min_win_rate=args.min_win_rate)
    if args.json:
        print(json.dumps(res, indent=2, ensure_ascii=False))
    else:
        print(f"VERDICT: {res['verdict']} (win_rate={res['win_rate']}, wins={res['candidate_wins']}/{res['scored_tasks']}, regressions={res['regressions']})")
    return 0 if res["verdict"] == "KEEP" else 1


if __name__ == "__main__":
    sys.exit(main())
