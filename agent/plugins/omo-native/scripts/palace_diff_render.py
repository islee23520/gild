#!/usr/bin/env python3
"""Self-contained HTML generator and CLI for `/palace` (memfs) and `/side-panel-diff`."""
from __future__ import annotations

import argparse, base64, hashlib, html, json, os, re, subprocess, sys  # noqa: E401
from typing import Final, List, Optional

if sys.version_info >= (3, 8):
    from typing import TypedDict
else:  # pragma: no cover
    from typing_extensions import TypedDict

SCRIPT_DIR: Final[str] = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

import palace_data, palace_html, visualize_mcp  # noqa: E401, E402

HOME: str = os.path.expanduser("~")
MAX_DIFF_BYTES: Final[int] = 204800
_SAFE_SLUG_RE: Final[re.Pattern[str]] = re.compile(r"[^A-Za-z0-9._-]+")

DIFF_CSS: Final[str] = (
    ":root{color-scheme:light dark;--bg:#f6f3ed;--fg:#1d1a16;--muted:#5a5248;--card:#fffdf9;--border:#d9d0c1;--add-bg:#dcfce7;--add-fg:#14532d;--del-bg:#fee2e2;--del-fg:#7f1d1d;--hunk:#8c4a27;}"
    "@media(prefers-color-scheme:dark){:root{--bg:#141210;--fg:#ede7dd;--muted:#ada396;--card:#1d1a17;--border:#3a342d;--add-bg:#052e16;--add-fg:#86efac;--del-bg:#450a0a;--del-fg:#fca5a5;--hunk:#df9668;}}"
    "body{margin:0;padding:24px 16px;font-family:ui-sans-serif,system-ui,sans-serif;background:var(--bg);color:var(--fg);line-height:1.5;}"
    "main{max-width:1080px;margin:0 auto;}h1{font-size:24px;margin:0 0 8px;}h2{font-size:16px;margin:0 0 10px;}.meta{color:var(--muted);font-size:12px;margin:0 0 16px;}"
    ".card{background:var(--card);border:1px solid var(--border);border-radius:4px;padding:12px 16px;margin-bottom:12px;}"
    "pre{margin:0;white-space:pre-wrap;word-break:break-word;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;}"
    ".add{background:var(--add-bg);color:var(--add-fg);display:block;}.del{background:var(--del-bg);color:var(--del-fg);display:block;}.hunk{color:var(--hunk);font-weight:600;display:block;}"
)
_DIFF_CSP_HASH: Final[str] = base64.b64encode(hashlib.sha256(DIFF_CSS.encode("utf-8")).digest()).decode("ascii")
DIFF_CSP: Final[str] = f"default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'sha256-{_DIFF_CSP_HASH}';"


class RenderReport(TypedDict, total=False):
    ok: bool; mode: str; path: str; fileUrl: str; opened: bool; error: str  # noqa: E702


def _safe_slug(raw: str) -> str:
    return _SAFE_SLUG_RE.sub("-", str(raw or "palace").strip()).strip(".-").lower()[:64] or "palace"


def _default_palace_output(slug: str) -> str:
    """Compute an OS-aware private default cache path for `/palace` HTML output."""
    fname = f"{_safe_slug(slug)}.html"
    if os.name == "nt":
        local_app = os.environ.get("LOCALAPPDATA", "").strip()
        base = os.path.join(local_app, "omo", "palace") if local_app else os.path.join(HOME, "AppData", "Local", "omo", "palace")
        os.makedirs(base, exist_ok=True)
        return os.path.join(base, fname)
    base = os.path.join(HOME, ".omo", "cache", "palace")
    os.makedirs(base, mode=0o700, exist_ok=True)
    try:
        os.chmod(base, 0o700)
    except OSError:
        pass
    return os.path.join(base, fname)


def _wrap_diff_html(title: str, subtitle: str, sections_html: str) -> str:
    return (
        '<!doctype html>\n<html lang="en" data-zero-js="1">\n<head>\n<meta charset="utf-8">\n'
        '<meta name="viewport" content="width=device-width,initial-scale=1">\n'
        f'<meta http-equiv="Content-Security-Policy" content="{DIFF_CSP}">\n'
        f'<title>{html.escape(title, quote=True)}</title>\n<style>{DIFF_CSS}</style>\n</head>\n'
        f'<body><main><h1>{html.escape(title, quote=True)}</h1><p class="meta">{html.escape(subtitle, quote=True)}</p>{sections_html}</main></body>\n</html>\n'
    )


def build_palace_html(agent_filter: Optional[str] = None, cwd: Optional[str] = None, all_agents: bool = False, include_people: bool = False) -> str:
    """Build zero-JS, hash-CSP 5-tab HTML Memory Palace from verified memfs `HEAD` state."""
    return palace_html.render_palace_html(palace_data.collect_palace_data(cwd=cwd, agent_id=agent_filter, all_agents=all_agents, include_people=include_people))


def _format_diff_lines(diff_text: str) -> str:
    raw_bytes = diff_text.encode("utf-8", errors="replace")
    truncated = len(raw_bytes) > MAX_DIFF_BYTES
    lines_html: List[str] = []
    for line in raw_bytes[:MAX_DIFF_BYTES].decode("utf-8", errors="ignore").splitlines():
        esc = html.escape(line, quote=True)
        if line.startswith("+") and not line.startswith("+++"):
            lines_html.append(f'<span class="add">{esc}</span>')
        elif line.startswith("-") and not line.startswith("---"):
            lines_html.append(f'<span class="del">{esc}</span>')
        elif line.startswith("@@") or line.startswith("diff --git"):
            lines_html.append(f'<span class="hunk">{esc}</span>')
        else:
            lines_html.append(esc + "\n")
    banner = '<div class="card"><strong>Notice:</strong> Diff truncated at 200 KB limit.</div>' if truncated else ""
    return f'{banner}<section class="card"><pre data-user-content="1">{"".join(lines_html)}</pre></section>'


def _run_git_text(cwd: str, args: List[str]) -> Optional[subprocess.CompletedProcess[str]]:
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0", "GIT_OPTIONAL_LOCKS": "0"}
    try:
        return subprocess.run(
            ["git", "-C", cwd, "-c", "core.fsmonitor=false", "-c", "diff.external=", "-c", "core.textconv=false", *args],
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=15, env=env,
        )
    except (OSError, subprocess.SubprocessError):
        return None


def build_diff_html(cwd: str) -> str:
    """Build self-contained HTML side-panel diff view from `git status` and `git diff HEAD`."""
    status_proc = _run_git_text(cwd, ["status", "--short"])
    diff_proc = _run_git_text(cwd, ["diff", "HEAD"])
    if status_proc is None or status_proc.returncode != 0:
        err = (status_proc.stderr.strip() if status_proc else "git command unavailable") or "git status failed"
        return _wrap_diff_html("OmO Side Panel Diff", f"Workspace: {cwd}", f'<section class="card"><h2>Git Status Unavailable</h2><pre data-user-content="1">{html.escape(err, quote=True)}</pre></section>')
    status_txt = (status_proc.stdout or "").strip() or "(working tree clean)"
    status_card = f'<section class="card"><h2>Git Status</h2><pre data-user-content="1">{html.escape(status_txt, quote=True)}</pre></section>'
    if diff_proc is None or diff_proc.returncode != 0:
        d_err = (diff_proc.stderr.strip() if diff_proc else "git command unavailable") or f"git diff HEAD exited {diff_proc.returncode if diff_proc else 'error'}"
        diff_card = f'<section class="card"><h2>Diff Unavailable</h2><pre data-user-content="1">{html.escape(d_err, quote=True)}</pre></section>'
    else:
        diff_card = _format_diff_lines(diff_proc.stdout or "") if (diff_proc.stdout or "").strip() else '<section class="card"><p>No diff against HEAD.</p></section>'
    return _wrap_diff_html("OmO Side Panel Diff", f"Workspace: {cwd}", status_card + diff_card)


def render_view(mode: str, cwd: Optional[str] = None, output_path: Optional[str] = None, agent_filter: Optional[str] = None, all_agents: bool = False, include_people: bool = False) -> RenderReport:
    """Render and lint-before-write `palace` or `diff` HTML via `visualize_mcp`."""
    base_cwd = os.path.abspath(os.path.expanduser(cwd or os.getcwd()))
    target_out = output_path
    if mode == "palace":
        payload = palace_data.collect_palace_data(cwd=base_cwd, agent_id=agent_filter, all_agents=all_agents, include_people=include_people)
        page, title = palace_html.render_palace_html(payload), "memory-palace"
        if not target_out:
            slug = "all-agents" if all_agents else (payload["agents"][0]["agent_id"] if len(payload["agents"]) == 1 else (agent_filter or "unbound"))
            target_out = _default_palace_output(slug)
    elif mode == "diff":
        page, title = build_diff_html(base_cwd), "side-panel-diff"
    else:
        return {"ok": False, "mode": mode, "error": f"Unknown mode: {mode}"}
    res = visualize_mcp.render_html(html=page, output_path=target_out, title=title, cwd=base_cwd, allow_user_content_markers=True, forbid_scripts=True)
    if res.get("ok") and mode == "palace" and os.name != "nt" and res.get("path"):
        try:
            os.chmod(str(res["path"]), 0o600)
        except OSError:
            pass
    return {"ok": bool(res.get("ok")), "mode": mode, "path": str(res.get("path") or ""), "fileUrl": str(res.get("fileUrl") or ""), "error": str(res.get("error") or "")}


def main() -> int:
    parser = argparse.ArgumentParser(description="Render local Memory Palace or Side-Panel Diff HTML.")
    parser.add_argument("--mode", choices=("palace", "diff"), required=True)
    parser.add_argument("--cwd", default=None)
    parser.add_argument("--output", default=None)
    parser.add_argument("--agent", default=None)
    parser.add_argument("--all-agents", action="store_true")
    parser.add_argument("--include-people", action="store_true")
    parser.add_argument("--open", action="store_true")
    args = parser.parse_args()
    out = render_view(args.mode, cwd=args.cwd, output_path=args.output, agent_filter=args.agent, all_agents=args.all_agents, include_people=args.include_people)
    if args.open and out.get("ok") and out.get("path"):
        out["opened"] = bool(visualize_mcp.open_html(out["path"], open_browser=True).get("opened"))
    print(json.dumps(out, indent=2, ensure_ascii=False))
    return 0 if out.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())
