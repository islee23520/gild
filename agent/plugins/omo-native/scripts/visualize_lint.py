#!/usr/bin/env python3
"""Pure-Python offline HTML, no-network, zero-JS, and draft-guard linter."""
from __future__ import annotations

import os
import pathlib
import re
from typing import Dict, Final, List, Tuple, Union

EXTERNAL_RESOURCE_RE: Final[re.Pattern[str]] = re.compile(
    r"""(?:<(?:script|link|img|iframe|source|embed|object|video|audio|form)\b[^>]*\b(?:src|href|data|poster|action)\s*=\s*["'](?:https?:)?//|@import\s+(?:url\()?["']?(?:https?:)?//|url\(\s*["']?(?:https?:)?//)""",
    re.IGNORECASE,
)
ZERO_JS_MARKER_RE: Final[re.Pattern[str]] = re.compile(r"""\bdata-zero-js\s*=\s*["']1["']""", re.IGNORECASE)
INLINE_SCRIPT_RE: Final[re.Pattern[str]] = re.compile(r"<script\b", re.IGNORECASE)
INLINE_EVENT_RE: Final[re.Pattern[str]] = re.compile(r"<[a-z][a-z0-9-]*\b[^>]*\s+on[a-z]{2,}\s*=", re.IGNORECASE)
USER_CONTENT_PRE_RE: Final[re.Pattern[str]] = re.compile(
    r"""<pre\b[^>]*\bdata-user-content\s*=\s*["']1["'][^>]*>(?:(?!</?pre\b).)*?</pre>""",
    re.IGNORECASE | re.DOTALL,
)
EMOJI_ICON_RE: Final[re.Pattern[str]] = re.compile(r"[\U0001F300-\U0001FAFF]")
PROMO_SLOP_RE: Final[re.Pattern[str]] = re.compile(
    r"\b(?:delve|seamless(?:ly)?|cutting-edge|game-?changer|next-?gen(?:eration)?|revolutionize)\b",
    re.IGNORECASE,
)

FindingObj = Dict[str, Union[str, int]]
LintResult = Dict[str, Union[bool, str, List[FindingObj], List[str]]]


def _file_uri(target: str) -> str:
    """Build a platform-native `file://` URI using `pathlib.Path.as_uri()`."""
    if not target:
        return ""
    try:
        return pathlib.Path(os.path.abspath(target)).as_uri()
    except ValueError:
        return ""


def _strip_user_content_blocks(text: str) -> str:
    """Blank `<pre data-user-content="1">...</pre>` bodies while preserving line numbers."""
    return USER_CONTENT_PRE_RE.sub(lambda m: "\n" * m.group(0).count("\n"), text)


def _line_excerpt(lines: List[str], idx: int, limit: int = 160) -> str:
    return lines[idx - 1].strip()[:limit] if 1 <= idx <= len(lines) else ""


def run_draft_guard(html_path: str, text: str) -> Tuple[bool, List[FindingObj], str]:
    """Run pure-Python offline draft-guard checks for emoji icons and promotional copy."""
    findings: List[FindingObj] = []
    for idx, line in enumerate(text.splitlines(), 1):
        if EMOJI_ICON_RE.search(line):
            findings.append({"file": html_path, "line": idx, "rule": "emoji-icon", "excerpt": line.strip()[:120]})
        if PROMO_SLOP_RE.search(line):
            findings.append({"file": html_path, "line": idx, "rule": "promo-copy", "excerpt": line.strip()[:120]})
    return len(findings) == 0, findings, "python-offline"


def lint_html_text(
    text: str,
    path: str = "",
    allow_user_content_markers: bool = False,
    forbid_scripts: bool = False,
) -> LintResult:
    """Validate HTML text in memory before disk write (security on full HTML, editorial after stripping user blocks)."""
    target = os.path.abspath(os.path.expanduser(path)) if path else ""
    errors: List[FindingObj] = []
    warnings: List[str] = []
    lines = text.splitlines()

    if not text.strip():
        errors.append({"code": "empty_document", "message": "HTML file is empty."})

    for match in EXTERNAL_RESOURCE_RE.finditer(text):
        ln = text.count("\n", 0, match.start()) + 1
        errors.append({
            "code": "external_network_resource",
            "line": ln,
            "message": "External http(s) asset found; inline all assets for offline visualization.",
            "excerpt": _line_excerpt(lines, ln),
        })

    zero_js = bool(forbid_scripts or ZERO_JS_MARKER_RE.search(text))
    if zero_js:
        for match in INLINE_SCRIPT_RE.finditer(text):
            ln = text.count("\n", 0, match.start()) + 1
            errors.append({
                "code": "inline_script_forbidden",
                "line": ln,
                "message": "Inline <script> tag is forbidden in zero-JS HTML output.",
                "excerpt": _line_excerpt(lines, ln),
            })
        for match in INLINE_EVENT_RE.finditer(text):
            ln = text.count("\n", 0, match.start()) + 1
            errors.append({
                "code": "inline_event_forbidden",
                "line": ln,
                "message": "Inline event handler attribute is forbidden in zero-JS HTML output.",
                "excerpt": _line_excerpt(lines, ln),
            })

    editorial_text = _strip_user_content_blocks(text) if (allow_user_content_markers or zero_js) else text
    dg_ok, dg_findings, dg_engine = run_draft_guard(target, editorial_text)
    if not dg_ok:
        errors.append({"code": "draft_guard_failed", "message": f"Draft guard reported {len(dg_findings)} violation(s)."})

    lower = text.lower()
    if "color-scheme" not in lower:
        warnings.append("Missing `:root { color-scheme: light dark; }` for dual-theme fallback.")
    if "<html" not in lower and "<svg" not in lower:
        warnings.append("Document lacks top-level <html> or <svg> root tag.")

    return {
        "ok": len(errors) == 0,
        "path": target,
        "fileUrl": _file_uri(target),
        "engine": dg_engine,
        "errors": errors,
        "warnings": warnings,
        "draftGuard": dg_findings,
    }


def lint_html(path: str) -> LintResult:
    """Validate self-contained offline HTML on disk by delegating to `lint_html_text`."""
    target = os.path.abspath(os.path.expanduser(path))
    if not os.path.isfile(target):
        return {"ok": False, "path": target, "errors": [{"code": "not_found", "message": f"File not found: {target}"}], "warnings": [], "draftGuard": []}
    with open(target, encoding="utf-8", errors="replace") as f:
        text = f.read()
    return lint_html_text(text, path=target)
