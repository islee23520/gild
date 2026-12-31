from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import stat
import subprocess
import sys
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent
NATIVE_SCRIPTS = REPO_ROOT / "plugins" / "omo-native" / "scripts"
BUNDLE_SCRIPTS = REPO_ROOT / "plugins" / "omo-bundle" / "scripts"
if str(NATIVE_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(NATIVE_SCRIPTS))
if str(BUNDLE_SCRIPTS) not in sys.path:
    sys.path.append(str(BUNDLE_SCRIPTS))

import omo_memory_core  # noqa: E402
import palace_data  # noqa: E402
import palace_diff_render  # noqa: E402
import palace_html  # noqa: E402
import visualize_lint  # noqa: E402
import visualize_mcp  # noqa: E402


def _git(repo: Path, *args: str) -> None:
    subprocess.run(
        ["git", "-C", str(repo), "-c", "user.name=Tester", "-c", "user.email=secret-author@private.example", *args],
        check=True,
        capture_output=True,
        text=True,
    )


def _init_bound_memfs(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, name: str = "proj") -> tuple[Path, dict[str, str | bool]]:
    mem_home = tmp_path / "omo-mem"
    monkeypatch.setenv("OMO_MEMORY_HOME", str(mem_home))
    monkeypatch.setenv("OMO_BUNDLE_SCRIPTS_DIR", str(BUNDLE_SCRIPTS))
    monkeypatch.setenv("OMO_CONFIG_PATH", str(tmp_path / "missing-omo.jsonc"))
    proj = tmp_path / name
    (proj / ".git").mkdir(parents=True)
    ident = omo_memory_core.resolve_identity(cwd=str(proj))
    omo_memory_core.init_repo(ident)
    return proj, ident


def test_visualize_lint_in_memory_uri_and_separation(tmp_path: Path) -> None:
    # Structural checks always apply to full HTML, even inside data-user-content pre blocks
    bad_cdn = (
        '<!doctype html><html lang="en" data-zero-js="1"><head><style>:root{color-scheme:light dark;}</style></head>'
        '<body><pre data-user-content="1"><img src="https://evil.example/x.png"><script>alert(1)</script></pre></body></html>'
    )
    res_bad = visualize_lint.lint_html_text(bad_cdn, path=str(tmp_path / "a b.html"))
    assert res_bad["ok"] is False
    codes = {e["code"] for e in res_bad["errors"]}
    assert "external_network_resource" in codes
    assert "inline_script_forbidden" in codes
    assert str(res_bad["fileUrl"]).startswith("file://")
    assert "%20" in str(res_bad["fileUrl"])

    # Empty path yields empty fileUrl
    empty_path_res = visualize_lint.lint_html_text("<!doctype html><html><head><style>:root{color-scheme:light dark;}</style></head><body>ok</body></html>")
    assert empty_path_res["ok"] is True
    assert empty_path_res["fileUrl"] == ""

    # Editorial emoji/slop inside <pre data-user-content="1"> passes when zero-JS or explicitly allowed
    good_user_content = (
        '<!doctype html><html lang="en" data-zero-js="1"><head><style>:root{color-scheme:light dark;}</style></head>'
        '<body><h1>Memory Ledger</h1><pre data-user-content="1">Emoji: \U0001f989\nseamless workflow</pre></body></html>'
    )
    assert visualize_lint.lint_html_text(good_user_content)["ok"] is True

    # Without zero-JS marker or allow_user_content_markers, slop/emoji is still flagged
    unmarked = (
        '<!doctype html><html lang="en"><head><style>:root{color-scheme:light dark;}</style></head>'
        '<body><pre data-user-content="1">seamless \U0001f680</pre></body></html>'
    )
    assert visualize_lint.lint_html_text(unmarked, allow_user_content_markers=False)["ok"] is False
    assert visualize_lint.lint_html_text(unmarked, allow_user_content_markers=True)["ok"] is True

    # Template chrome outside <pre data-user-content="1"> is never exempted
    bad_chrome = (
        '<!doctype html><html lang="en" data-zero-js="1"><head><style>:root{color-scheme:light dark;}</style></head>'
        '<body><h1>Seamless Ledger \U0001f680</h1><pre data-user-content="1">ok</pre></body></html>'
    )
    assert visualize_lint.lint_html_text(bad_chrome)["ok"] is False

    # Inline event handlers blocked in zero-JS mode
    bad_evt = (
        '<!doctype html><html lang="en" data-zero-js="1"><head><style>:root{color-scheme:light dark;}</style></head>'
        '<body><button onclick="alert(1)">Click</button></body></html>'
    )
    assert "inline_event_forbidden" in {e["code"] for e in visualize_lint.lint_html_text(bad_evt)["errors"]}


def test_visualize_mcp_render_lints_before_write_and_preserves_existing(tmp_path: Path) -> None:
    new_dir = tmp_path / "never-created"
    target_new = new_dir / "bad.html"
    bad_html = '<!doctype html><html><head><script src="https://cdn.example/x.js"></script></head><body>x</body></html>'
    rep_new = visualize_mcp.render_html(html=bad_html, output_path=str(target_new))
    assert rep_new["ok"] is False
    assert not target_new.exists()
    assert not new_dir.exists()

    existing = tmp_path / "existing.html"
    existing.write_text("KEEP_ORIGINAL_BYTES", encoding="utf-8")
    rep_over = visualize_mcp.render_html(
        html='<!doctype html><html><head><style>:root{color-scheme:light dark;}</style></head><body><script>1</script></body></html>',
        output_path=str(existing),
        forbid_scripts=True,
    )
    assert rep_over["ok"] is False
    assert existing.read_text(encoding="utf-8") == "KEEP_ORIGINAL_BYTES"

    good_html = '<!doctype html><html lang="en"><head><style>:root{color-scheme:light dark;}</style></head><body><h1>Ledger</h1></body></html>'
    rep_ok = visualize_mcp.render_html(html=good_html, output_path=str(existing))
    assert rep_ok["ok"] is True
    assert "Ledger" in existing.read_text(encoding="utf-8")
    assert not list(tmp_path.glob(".vis-*.tmp"))
    if os.name != "nt":
        assert stat.S_IMODE(existing.stat().st_mode) == 0o600


def test_palace_unbound_fails_closed_and_all_agents_opt_in(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _, ident_a = _init_bound_memfs(tmp_path, monkeypatch, name="proj-a")
    omo_memory_core.mutate_memory(ident_a, "create", "fact a", file_path="notes/facts/2026-12.md", description="A", file_text="- ALPHA_ONLY_FACT")

    unbound = tmp_path / "unbound-ws"
    unbound.mkdir()
    payload = palace_data.collect_palace_data(cwd=str(unbound))
    assert payload["bound"] is False
    assert payload["agents"] == []
    empty_doc = palace_html.render_palace_html(payload)
    assert "ALPHA_ONLY_FACT" not in empty_doc
    assert str(ident_a["agent_id"]) not in empty_doc
    assert visualize_lint.lint_html_text(empty_doc)["ok"] is True

    all_payload = palace_data.collect_palace_data(cwd=str(unbound), all_agents=True)
    assert all_payload["bound"] is True
    assert any(a["agent_id"] == ident_a["agent_id"] for a in all_payload["agents"])


def test_palace_people_excluded_by_default_and_opt_in(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    proj, ident = _init_bound_memfs(tmp_path, monkeypatch)
    repo = Path(str(ident["repo"]))
    (repo / "people" / "alice").mkdir(parents=True, exist_ok=True)
    (repo / "people" / "alice" / "card.md").write_text("IDENTITY: Alice\nALICE_PRIVATE_CANARY_991\n", encoding="utf-8")
    _git(repo, "add", "people/alice/card.md")
    _git(repo, "commit", "-m", "add alice card")

    default_payload = palace_data.collect_palace_data(cwd=str(proj))
    assert default_payload["include_people"] is False
    assert default_payload["agents"][0]["people_files"] == []
    # people/-only commit must NOT contribute file/line stats to History when include_people=False
    people_sha = subprocess.run(["git", "-C", str(repo), "rev-parse", "--short=7", "HEAD"], check=True, capture_output=True, text=True).stdout.strip()
    assert len(default_payload["agents"][0]["history"]) == 1
    assert all(h["sha"] != people_sha for h in default_payload["agents"][0]["history"])
    default_html = palace_html.render_palace_html(default_payload)
    assert "ALICE_PRIVATE_CANARY_991" not in default_html
    assert "people/alice" not in default_html
    assert "Run with <code>--include-people</code> to inspect people cards." in default_html
    # Honest Unknown reflection state when runtime/reflection/state.json is absent
    default_ref = default_payload["agents"][0]["reflection"]
    assert default_ref["steps_known"] is False
    assert default_ref["reflection_status"] == "Unknown"
    assert '<span class="pill">Unknown</span>' in default_html
    assert '<span class="pill pill-ok">Idle</span>' not in default_html
    assert visualize_lint.lint_html_text(default_html)["ok"] is True

    opt_in_payload = palace_data.collect_palace_data(cwd=str(proj), include_people=True)
    assert opt_in_payload["include_people"] is True
    assert len(opt_in_payload["agents"][0]["people_files"]) == 1
    assert len(opt_in_payload["agents"][0]["history"]) == 2
    assert opt_in_payload["agents"][0]["history"][0]["sha"] == people_sha
    assert opt_in_payload["agents"][0]["history"][0]["files"] == 1
    assert opt_in_payload["agents"][0]["history"][0]["insertions"] == 2
    assert opt_in_payload["agents"][0]["history"][0]["deletions"] == 0
    opt_in_html = palace_html.render_palace_html(opt_in_payload)
    assert "ALICE_PRIVATE_CANARY_991" in opt_in_html
    assert visualize_lint.lint_html_text(opt_in_html)["ok"] is True


def test_palace_head_anchor_symlinks_secrets_history_and_reflection(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    proj, ident = _init_bound_memfs(tmp_path, monkeypatch)
    repo = Path(str(ident["repo"]))
    runtime = Path(str(ident["runtime"]))

    # Identity with real emoji & editorial-flagged word preserved inside <pre data-user-content="1">
    (repo / "system" / "identity.md").write_text("Name: Archive\nEmoji: \U0001f989\nseamless tone\n", encoding="utf-8")
    (repo / "system" / "agreements.md").write_text("- [a1] Keep offline\n- [a2] No scripts\n", encoding="utf-8")
    (repo / "notes" / "facts").mkdir(parents=True, exist_ok=True)
    (repo / "notes" / "facts" / "2026-12.md").write_text(
        "- Port 4321 bound\n- AWS AKIAIOSFODNN7EXAMPLE\n- GH ghp_1234567890abcdefghij\n"
        "- OAI sk-proj-canarysecret1234567890\n- Auth: Bearer canarybearertoken999\n"
        "- password=hunter2canary\n- token=secretcanaryvalue99\n"
        "-----BEGIN RSA PRIVATE KEY-----\nMIIE_CANARY\n-----END RSA PRIVATE KEY-----\n",
        encoding="utf-8",
    )
    (repo / "notes" / "xss.md").write_text('<script>alert(1)</script><img src="https://evil.example/x.png">\n', encoding="utf-8")
    (repo / "notes" / "binary.dat").write_bytes(b"abc\x00def")
    (repo / "notes" / "big.md").write_text("line-content-" * 800, encoding="utf-8")
    (repo / "notes" / "deleted-secret.md").write_text("DELETED_FILE_SECRET_888\n", encoding="utf-8")
    if os.name != "nt":
        outside = tmp_path / "outside-secret.txt"
        outside.write_text("SYMLINK_ESCAPE_CANARY_555", encoding="utf-8")
        (repo / "notes" / "link.md").symlink_to(outside)

    _git(repo, "add", ".")
    _git(repo, "commit", "-m", "COMMIT_MSG_SECRET_CANARY_777", "-m", "Omo-Writer: memory-tool")
    _git(repo, "rm", "-q", "notes/deleted-secret.md")
    _git(repo, "commit", "-m", "remove temp note", "-m", "Omo-Writer: memory-tool")

    # Uncommitted working tree change must NOT appear
    (repo / "notes" / "uncommitted.md").write_text("WORKTREE_UNCOMMITTED_CANARY_444", encoding="utf-8")

    # Runtime reflection/dream/kibitz metadata
    (runtime / "dream").mkdir(parents=True, exist_ok=True)
    (runtime / "dream" / "state.json").write_text(
        json.dumps({"lastDreamAt": "2026-12-30T10:00:00Z", "lastReflectionAt": "2026-12-31T08:00:00Z", "lastFactsAt": "2026-12-31T09:00:00Z"}),
        encoding="utf-8",
    )
    (runtime / "reflection").mkdir(parents=True, exist_ok=True)
    (runtime / "reflection" / "state.json").write_text(json.dumps({"steps_since_reflection": 27}), encoding="utf-8")
    (runtime / "recall" / "ledger").mkdir(parents=True, exist_ok=True)
    (runtime / "recall" / "ledger" / "s1.json").write_text(json.dumps({"surfaced": {"notes/xss.md": {"hash": "abc", "at": "2026-12-31T09:00:00Z"}}}), encoding="utf-8")

    payload = palace_data.collect_palace_data(cwd=str(proj))
    agent = payload["agents"][0]
    rendered = palace_html.render_palace_html(payload)

    # Symlink, binary, uncommitted, deleted secret, commit msg secret, author email all absent
    for forbidden in (
        "SYMLINK_ESCAPE_CANARY_555",
        "WORKTREE_UNCOMMITTED_CANARY_444",
        "DELETED_FILE_SECRET_888",
        "COMMIT_MSG_SECRET_CANARY_777",
        "secret-author@private.example",
        "AKIAIOSFODNN7EXAMPLE",
        "ghp_1234567890abcdefghij",
        "sk-proj-canarysecret1234567890",
        "canarybearertoken999",
        "hunter2canary",
        "secretcanaryvalue99",
        "MIIE_CANARY",
    ):
        assert forbidden not in rendered, f"leaked {forbidden}"
    assert not any(f["rel"] == "notes/binary.dat" for f in agent["external_files"])
    assert not any(f["rel"] == "notes/link.md" for f in agent["external_files"])

    # Real user emoji & prose preserved, XSS escaped, big file truncated
    assert "Emoji: \U0001f989" in rendered
    assert "seamless tone" in rendered
    assert "&lt;script&gt;alert(1)&lt;/script&gt;" in rendered
    big_entry = next(f for f in agent["external_files"] if f["rel"] == "notes/big.md")
    assert big_entry["truncated"] is True
    assert "Preview truncated at 8192 bytes." in rendered

    # History has aggregate metadata only
    assert agent["history"]
    assert agent["history"][0]["writer"] == "memory-tool"
    assert agent["history"][0]["files"] == 1
    assert agent["history"][0]["deletions"] >= 1

    # Reflection stats accurate
    ref = agent["reflection"]
    assert ref["steps_known"] is True
    assert ref["reflection_status"] == "Due"
    assert ref["steps_since_reflection"] == 27
    assert ref["reflection_due"] is True
    assert ref["facts_count"] >= 6
    assert ref["agreements_count"] == 2
    assert ref["kibitz_surfaced_count"] == 1
    assert visualize_lint.lint_html_text(rendered)["ok"] is True

    # Zero steps in an existing state.json renders Idle honestly
    (runtime / "reflection" / "state.json").write_text(json.dumps({"steps_since_reflection": 0}), encoding="utf-8")
    idle_payload = palace_data.collect_palace_data(cwd=str(proj))
    idle_ref = idle_payload["agents"][0]["reflection"]
    assert idle_ref["steps_known"] is True
    assert idle_ref["steps_since_reflection"] == 0
    assert idle_ref["reflection_status"] == "Idle"
    idle_html = palace_html.render_palace_html(idle_payload)
    assert '<span class="pill pill-ok">Idle</span>' in idle_html
    assert visualize_lint.lint_html_text(idle_html)["ok"] is True


def test_palace_csp_hash_a11y_caps_and_blob_limit(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    proj, ident = _init_bound_memfs(tmp_path, monkeypatch)
    repo = Path(str(ident["repo"]))
    notes_dir = repo / "notes" / "bulk"
    notes_dir.mkdir(parents=True, exist_ok=True)
    body = "memory-entry-" * 700
    for idx in range(135):
        (notes_dir / f"n{idx:03d}.md").write_text(f"# Note {idx}\n{body}\n", encoding="utf-8")
    _git(repo, "add", "notes/bulk")
    _git(repo, "commit", "-m", "bulk notes")

    payload = palace_data.collect_palace_data(cwd=str(proj))
    agent = payload["agents"][0]
    assert agent["truncated_blobs"] is True
    assert agent["total_blobs"] <= palace_data.MAX_BLOBS

    doc = palace_html.render_palace_html(payload)
    assert len(doc.encode("utf-8")) <= palace_html.MAX_HTML_BYTES
    assert "<script" not in doc.lower()
    assert "aria-selected" not in doc.lower()
    assert re.search(r"""\sstyle\s*=\s*["']""", doc, re.IGNORECASE) is None
    assert re.search(r"""<[a-z][a-z0-9-]*\b[^>]*\s+on[a-z]{2,}\s*=""", doc, re.IGNORECASE) is None
    assert '<fieldset class="tabs"><legend class="sr-only">' in doc
    assert "color-scheme:light dark" in doc
    assert "light-dark(" in doc
    assert "prefers-color-scheme:dark" in doc
    assert "word-break:keep-all" in doc
    assert "prefers-reduced-motion:reduce" in doc
    assert ":focus-visible" in doc
    assert '<meter ' in doc
    for tab_id in ("tab-core", "tab-external", "tab-history", "tab-reflection", "tab-people"):
        assert f'id="{tab_id}"' in doc and f'for="{tab_id}"' in doc

    # Verify CSP SHA-256 hash matches exact <style> contents
    style_m = re.search(r"<style>(.*?)</style>", doc, re.DOTALL)
    csp_m = re.search(r"style-src 'sha256-([^']+)'", doc)
    assert style_m and csp_m
    expected_b64 = base64.b64encode(hashlib.sha256(style_m.group(1).encode("utf-8")).digest()).decode("ascii")
    assert csp_m.group(1) == expected_b64
    assert "unsafe-inline" not in doc
    assert visualize_lint.lint_html_text(doc)["ok"] is True


def test_palace_cli_default_private_path_and_diff_error_handling(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    proj, _ = _init_bound_memfs(tmp_path, monkeypatch)
    fake_home = tmp_path / "fake-home"
    fake_home.mkdir()
    monkeypatch.setattr(palace_diff_render, "HOME", str(fake_home))

    rep = palace_diff_render.render_view("palace", cwd=str(proj))
    assert rep["ok"] is True
    out_path = Path(str(rep["path"]))
    assert out_path.is_file()
    if os.name != "nt":
        assert str(out_path).startswith(str(fake_home / ".omo" / "cache" / "palace"))
        assert stat.S_IMODE(out_path.parent.stat().st_mode) == 0o700
        assert stat.S_IMODE(out_path.stat().st_mode) == 0o600
    assert visualize_lint.lint_html(str(out_path))["ok"] is True

    # Non-git directory diff reports error honestly rather than clean working tree
    non_git = tmp_path / "not-git"
    non_git.mkdir()
    d_html = palace_diff_render.build_diff_html(str(non_git))
    assert "Git Status Unavailable" in d_html
    assert visualize_lint.lint_html_text(d_html)["ok"] is True

    # Unborn git repo diff reports Diff Unavailable rather than clean diff
    unborn = tmp_path / "unborn"
    unborn.mkdir()
    subprocess.run(["git", "-C", str(unborn), "init", "-q"], check=True)
    u_html = palace_diff_render.build_diff_html(str(unborn))
    assert "Diff Unavailable" in u_html
    assert visualize_lint.lint_html_text(u_html)["ok"] is True
