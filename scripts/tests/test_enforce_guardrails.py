from __future__ import annotations

import importlib.util
import json
import pathlib
import tempfile

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
SCRIPT_PATH = REPO_ROOT / "scripts" / "enforce-guardrails.py"

_spec = importlib.util.spec_from_file_location("enforce_guardrails_mod", str(SCRIPT_PATH))
assert _spec is not None and _spec.loader is not None
_mod = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_mod)
enforce_guardrails = _mod.enforce_guardrails


def _rules_hit(report: dict) -> set[str]:
    return {str(v["rule"]) for v in report.get("violations") or []}


def test_real_repo_passes_all_guardrails() -> None:
    report = enforce_guardrails(REPO_ROOT)
    assert report["ok"] is True, f"Unexpected repo guardrail violations: {report['violations']}"
    assert report["violation_count"] == 0
    assert len(report["checked_rules"]) == 7


def test_planted_bug_1_github_workflow_caught() -> None:
    with tempfile.TemporaryDirectory() as td:
        root = pathlib.Path(td)
        wf = root / ".github" / "workflows" / "ci.yml"
        wf.parent.mkdir(parents=True)
        wf.write_text("name: CI\n", encoding="utf-8")
        rep = enforce_guardrails(root)
        assert rep["ok"] is False
        assert "no_github_workflows" in _rules_hit(rep)


def test_planted_bug_2_mobile_signing_secret_caught() -> None:
    with tempfile.TemporaryDirectory() as td:
        root = pathlib.Path(td)
        kp = root / "apps" / "mobile" / "android" / "key.properties"
        kp.parent.mkdir(parents=True)
        kp.write_text("storePassword=secret\n", encoding="utf-8")
        rep = enforce_guardrails(root)
        assert rep["ok"] is False
        assert "no_mobile_signing_secrets" in _rules_hit(rep)


def test_planted_bug_3_mobile_encryption_flag_flip_caught() -> None:
    with tempfile.TemporaryDirectory() as td:
        root = pathlib.Path(td)
        plist = root / "apps" / "mobile" / "ios" / "Runner" / "Info.plist"
        plist.parent.mkdir(parents=True)
        plist.write_text("<plist><dict><key>ITSAppUsesNonExemptEncryption</key><true/></dict></plist>\n", encoding="utf-8")
        rep = enforce_guardrails(root)
        assert rep["ok"] is False
        assert "mobile_encryption_flag_locked" in _rules_hit(rep)


def test_planted_bug_4_desktop_pure_loc_over_250_caught() -> None:
    with tempfile.TemporaryDirectory() as td:
        root = pathlib.Path(td)
        js = root / "apps" / "desktop" / "mods" / "chat-layout" / "ui" / "bloated.js"
        js.parent.mkdir(parents=True)
        js.write_text("\n".join(f"const x{i} = {i};" for i in range(255)) + "\n", encoding="utf-8")
        rep = enforce_guardrails(root)
        assert rep["ok"] is False
        assert "pure_loc_cap_250" in _rules_hit(rep)


def test_planted_bug_5_probe_byte_parity_drift_caught() -> None:
    with tempfile.TemporaryDirectory() as td:
        root = pathlib.Path(td)
        a = root / "services" / "relay" / "probes" / "cockpit_telemetry.py"
        b = root / "apps" / "desktop" / "mods" / "chat-layout" / "providers" / "cockpit_telemetry.py"
        a.parent.mkdir(parents=True)
        b.parent.mkdir(parents=True)
        a.write_text("X = 1\n", encoding="utf-8")
        b.write_text("X = 2\n", encoding="utf-8")
        rep = enforce_guardrails(root)
        assert rep["ok"] is False
        assert "probe_byte_parity" in _rules_hit(rep)


def test_planted_bug_6_relay_external_dep_and_bytecode_caught() -> None:
    with tempfile.TemporaryDirectory() as td:
        root = pathlib.Path(td)
        pkg = root / "services" / "relay" / "package.json"
        pkg.parent.mkdir(parents=True)
        pkg.write_text(json.dumps({"name": "relay", "dependencies": {"express": "^4.0.0"}}), encoding="utf-8")
        pyc = root / "scripts" / "stale.pyc"
        pyc.parent.mkdir(parents=True)
        pyc.write_bytes(b"\x00\x00")
        rep = enforce_guardrails(root)
        assert rep["ok"] is False
        hits = _rules_hit(rep)
        assert "zero_relay_external_deps" in hits
        assert "zero_bytecode_artifacts" in hits
