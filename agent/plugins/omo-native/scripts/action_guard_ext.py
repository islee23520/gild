#!/usr/bin/env python3
"""Clean-room MIT extended action guards: recursive `rm` path-scope floor and destructive `gh` CLI checks."""
from __future__ import annotations

import os
import re
import tempfile
from typing import Dict, Final, List, Optional, Tuple

from shell_parse import strip_quotes

_PROTECTED_POSIX_ROOTS: Final[Tuple[str, ...]] = (
    "/etc", "/usr", "/bin", "/sbin", "/lib", "/var", "/opt", "/System", "/Library", "/Applications", "/boot", "/dev", "/proc", "/sys",
)
_PROTECTED_HOME_SUBDIRS: Final[Tuple[str, ...]] = (
    ".ssh", ".gnupg", ".aws", ".kube", ".config", ".omo", ".gemini",
)
_GH_VALUE_FLAGS: Final[frozenset[str]] = frozenset({
    "-R", "--repo", "--hostname", "-H", "--header", "-f", "--raw-field", "-F", "--field", "-q", "--jq", "-t", "--template",
})
_GH_METHOD_FLAGS: Final[frozenset[str]] = frozenset({"-X", "--method"})
_GH_FORCE_ASK_PAIRS: Final[frozenset[Tuple[str, str]]] = frozenset({
    ("repo", "archive"),
    ("secret", "delete"),
    ("secret", "remove"),
    ("secret", "set"),
    ("variable", "delete"),
    ("variable", "remove"),
    ("release", "delete"),
    ("ssh-key", "delete"),
    ("gpg-key", "delete"),
})


def _norm(path: str) -> str:
    try:
        return os.path.normcase(os.path.realpath(os.path.abspath(path)))
    except OSError:
        return os.path.normcase(os.path.abspath(path))


def _is_within(child: str, parent: str) -> bool:
    try:
        return os.path.commonpath([child, parent]) == parent
    except ValueError:
        return False


def _expand_target(raw: str, cwd: str) -> Optional[str]:
    t = raw.strip()
    if not t or any(ch in t for ch in ("*", "?", "[")):
        return None
    home = os.path.expanduser("~")
    if t == "~" or t.startswith("~/") or t.startswith("~\\"):
        t = os.path.join(home, t[2:]) if len(t) > 2 else home
    elif t.startswith("$HOME/"):
        t = os.path.join(home, t[6:])
    elif t.startswith("${HOME}/"):
        t = os.path.join(home, t[8:])
    elif "$" in t or "`" in t:
        return None
    if os.path.isabs(t) or re.match(r"^[A-Za-z]:[/\\]", t):
        return _norm(t)
    if not cwd:
        return None
    return _norm(os.path.join(cwd, t))


def _is_temp_path(target: str) -> bool:
    tmp_roots = [_norm(tempfile.gettempdir())]
    for cand in ("/tmp", "/var/tmp", "/private/tmp", "/private/var/tmp"):
        if os.path.exists(cand):
            tmp_roots.append(_norm(cand))
    return any(_is_within(target, r) and target != r for r in tmp_roots)


def check_rm_path_scope(cmd_base: str, args: List[str], cwd: str = "") -> Optional[Dict[str, str]]:
    """Block recursive deletion targeting protected system/credential roots or ancestors outside workspace scope."""
    if cmd_base not in ("rm", "rm.exe"):
        return None
    plain = [strip_quotes(a) for a in args]
    flags = "".join(a for a in plain if a.startswith("-") and a != "--")
    is_recursive = ("r" in flags) or ("R" in flags) or ("--recursive" in plain)
    if not is_recursive:
        return None

    targets: List[str] = []
    after_dd = False
    for tok in plain:
        if tok == "--":
            after_dd = True
            continue
        if after_dd or not tok.startswith("-"):
            targets.append(tok)
    if not targets:
        return None

    home_norm = _norm(os.path.expanduser("~"))
    cwd_norm = _norm(cwd) if cwd else ""
    cwd_in_temp = bool(cwd_norm and _is_temp_path(cwd_norm))
    protected_home = [os.path.join(home_norm, sub) for sub in _PROTECTED_HOME_SUBDIRS]

    first_ask: Optional[Dict[str, str]] = None
    for raw_t in targets:
        resolved = _expand_target(raw_t, cwd)
        if not resolved:
            continue
        for sys_root in _PROTECTED_POSIX_ROOTS:
            sr = _norm(sys_root)
            if resolved == sr or _is_within(resolved, sr):
                if _is_temp_path(resolved):
                    break
                return {"decision": "deny", "reason": f"ActionGuard blocked recursive deletion of protected system path `{raw_t}`."}
        if resolved == home_norm:
            return {"decision": "deny", "reason": f"ActionGuard blocked recursive deletion of home directory `{raw_t}`."}
        if not cwd_in_temp:
            for ph in protected_home:
                if resolved == ph or _is_within(resolved, ph):
                    return {"decision": "deny", "reason": f"ActionGuard blocked recursive deletion of protected user config `{raw_t}`."}
        if cwd_norm:
            if resolved == cwd_norm or _is_within(cwd_norm, resolved):
                return {"decision": "deny", "reason": f"ActionGuard blocked recursive deletion of current workspace or ancestor `{raw_t}`."}
            if not _is_within(resolved, cwd_norm) and not _is_temp_path(resolved):
                if first_ask is None:
                    first_ask = {"decision": "force_ask", "reason": f"ActionGuard: recursive deletion `{raw_t}` targets a path outside current workspace; confirm."}
    return first_ask


def check_gh_destructive(args: List[str]) -> Optional[Dict[str, str]]:
    """Guard destructive GitHub CLI operations (`gh repo delete`, `gh secret delete`, `gh api -X DELETE`)."""
    plain = [strip_quotes(a) for a in args]
    pos: List[str] = []
    i = 0
    while i < len(plain):
        tok = plain[i]
        if tok == "--":
            pos.extend(plain[i + 1 :])
            break
        if tok in _GH_VALUE_FLAGS:
            i += 2
            continue
        if tok in _GH_METHOD_FLAGS:
            i += 2
            continue
        if tok.startswith("-"):
            i += 1
            continue
        pos.append(tok.lower())
        i += 1

    if not pos:
        return None
    sub = pos[0]
    action = pos[1] if len(pos) > 1 else ""
    if (sub, action) == ("repo", "delete"):
        return {"decision": "deny", "reason": "ActionGuard blocked destructive `gh repo delete`."}
    if (sub, action) in _GH_FORCE_ASK_PAIRS:
        return {"decision": "force_ask", "reason": f"ActionGuard: destructive `gh {sub} {action}` requires confirmation."}
    if sub == "api":
        for idx, tok in enumerate(plain):
            low = tok.lower()
            if low in ("--method=delete", "-xdelete"):
                return {"decision": "force_ask", "reason": "ActionGuard: `gh api` DELETE request requires confirmation."}
            if tok in _GH_METHOD_FLAGS and idx + 1 < len(plain) and plain[idx + 1].strip().upper() == "DELETE":
                return {"decision": "force_ask", "reason": "ActionGuard: `gh api` DELETE request requires confirmation."}
    return None
