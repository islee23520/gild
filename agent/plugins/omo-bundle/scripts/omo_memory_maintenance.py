#!/usr/bin/env python3
"""Clean-room MIT memory corpus self-maintenance: deterministic autolink, debloat, extended audit, and commit-tree verification."""
from __future__ import annotations

import hashlib
import os
import re
from typing import Dict, Final, List, Optional, Sequence, Set, Tuple

import omo_memory_core as core

DEFAULT_DEBLOAT_BYTES: Final[int] = 102_400
DEFAULT_SYSTEM_LIMIT_BYTES: Final[int] = 24_576
MIN_ALIAS_LEN: Final[int] = 3

_HEADING_RE: Final[re.Pattern[str]] = re.compile(r"^#\s+(.+?)\s*$", re.MULTILINE)
_MD_LINK_RE: Final[re.Pattern[str]] = re.compile(r"\[[^\]]*\]\(([^)\s]+)(?:\s+[\"'][^\"']*[\"'])?\)")
_PROTECTED_RE: Final[re.Pattern[str]] = re.compile(
    r"(?:"
    r"```[\s\S]*?```|"
    r"~~~[\s\S]*?~~~|"
    r"`[^`\n]+`|"
    r"\[\[[^\[\]\n]+?\]\]|"
    r"\[[^\]]*\]\([^)\n]+\)|"
    r"<!--[\s\S]*?-->|"
    r"^#{1,6}[ \t]+[^\n]*"
    r")",
    re.MULTILINE,
)


def is_generated_note(raw: str) -> bool:
    """Return True when YAML frontmatter declares a non-empty `generated_by` value."""
    meta, _ = core.parse_frontmatter(raw)
    return bool(str(meta.get("generated_by") or "").strip())


def _walk_markdown(repo: str) -> List[str]:
    if not os.path.isdir(repo):
        return []
    out: List[str] = []
    for cur_dir, dirs, files in os.walk(repo):
        dirs[:] = sorted(d for d in dirs if d not in (".git", ".tmp"))
        for fname in sorted(files):
            if fname.endswith(".md"):
                full = os.path.join(cur_dir, fname)
                if not os.path.islink(full):
                    out.append(os.path.relpath(full, repo).replace("\\", "/"))
    return sorted(out)


def verify_commit_contains(repo: str, commit_sha: str, rel_paths: Sequence[str]) -> bool:
    """Verify via `git ls-tree` that `commit_sha` actually records every path in `rel_paths`."""
    if not commit_sha or not rel_paths:
        return False
    res = core._git(repo, ["ls-tree", "-r", "--name-only", "-z", commit_sha])
    if res.returncode != 0:
        return False
    present = {p.decode("utf-8", errors="replace") for p in res.stdout.split(b"\x00") if p}
    return all(str(p).replace("\\", "/") in present for p in rel_paths)


def find_oversized_files(
    repo: str,
    threshold_bytes: int = DEFAULT_DEBLOAT_BYTES,
    system_limit_bytes: int = DEFAULT_SYSTEM_LIMIT_BYTES,
) -> List[Dict[str, object]]:  # noqa: OBJECT_OK
    """List non-generated Markdown files exceeding size ceilings, largest first."""
    found: List[Dict[str, object]] = []  # noqa: OBJECT_OK
    for rel in _walk_markdown(repo):
        full = os.path.join(repo, rel)
        try:
            size = os.path.getsize(full)
        except OSError:
            continue
        limit = min(threshold_bytes, system_limit_bytes) if rel.startswith("system/") else threshold_bytes
        if size <= limit:
            continue
        try:
            raw = open(full, "r", encoding="utf-8", errors="replace").read()
        except OSError:
            continue
        if is_generated_note(raw):
            continue
        found.append({"path": rel, "bytes": size, "limit_bytes": limit})
    found.sort(key=lambda item: (-int(str(item["bytes"])), str(item["path"])))
    return found


def _is_external_link_target(target: str) -> bool:
    low = target.strip().lower()
    return low.startswith(("http://", "https://", "mailto:", "tel:", "file://", "#"))


def _check_out_of_root_links(repo: str, rel: str, body: str) -> List[Dict[str, object]]:  # noqa: OBJECT_OK
    repo_real = os.path.realpath(repo)
    base_dir = os.path.dirname(os.path.join(repo_real, rel))
    hits: List[Dict[str, object]] = []  # noqa: OBJECT_OK
    for match in _MD_LINK_RE.finditer(body):
        raw_t = match.group(1).strip()
        if not raw_t or _is_external_link_target(raw_t):
            continue
        path_part = raw_t.split("#", 1)[0].split("?", 1)[0]
        if not path_part:
            continue
        if os.path.isabs(path_part) or re.match(r"^[A-Za-z]:[/\\]", path_part):
            resolved = os.path.realpath(path_part)
        else:
            resolved = os.path.realpath(os.path.join(base_dir, path_part))
        if not (resolved == repo_real or resolved.startswith(repo_real + os.sep)):
            hits.append({"code": "out_of_root_link", "path": rel, "detail": f"Link escapes memory root: {raw_t}"})
    return hits


def extended_audit_issues(
    repo: str,
    threshold_bytes: int = DEFAULT_DEBLOAT_BYTES,
    system_limit_bytes: int = DEFAULT_SYSTEM_LIMIT_BYTES,
) -> List[Dict[str, object]]:  # noqa: OBJECT_OK
    """Run extended structural checks: `.git/index.lock`, duplicate hashes, out-of-root links, oversized files."""
    issues: List[Dict[str, object]] = []  # noqa: OBJECT_OK
    if not os.path.isdir(repo):
        return issues
    if os.path.exists(os.path.join(repo, ".git", "index.lock")):
        issues.append({"code": "git_index_locked", "path": ".git/index.lock", "detail": "Git index lock present; inspect owning git process before retrying (never auto-unlink)."})

    seen_hashes: Dict[str, str] = {}
    for rel in _walk_markdown(repo):
        full = os.path.join(repo, rel)
        try:
            raw = open(full, "r", encoding="utf-8", errors="replace").read()
        except OSError:
            continue
        _, body = core.parse_frontmatter(raw)
        norm_body = body.strip()
        if norm_body and not is_generated_note(raw):
            digest = hashlib.sha256(norm_body.encode("utf-8")).hexdigest()
            prev = seen_hashes.get(digest)
            if prev is not None:
                issues.append({"code": "duplicate_file_hash", "path": rel, "detail": f"Duplicate content hash matching {prev}", "related": [prev]})
            else:
                seen_hashes[digest] = rel
        issues.extend(_check_out_of_root_links(repo, rel, body))

    for item in find_oversized_files(repo, threshold_bytes=threshold_bytes, system_limit_bytes=system_limit_bytes):
        issues.append({"code": "oversized_file", "path": str(item["path"]), "detail": f"File size {item['bytes']} B exceeds limit {item['limit_bytes']} B"})
    return issues


def _parse_aliases_field(raw_val: str) -> List[str]:
    val = raw_val.strip()
    if not val:
        return []
    if val.startswith("[") and val.endswith("]"):
        val = val[1:-1]
    return [tok.strip().strip("\"'") for tok in val.split(",") if tok.strip().strip("\"'")]


def _collect_aliases(repo: str, rel_paths: Sequence[str]) -> List[Tuple[str, str]]:
    """Collect unambiguous `(alias, target_rel)` pairs sorted longest-first."""
    by_lower: Dict[str, Optional[Tuple[str, str]]] = {}
    for rel in rel_paths:
        full = os.path.join(repo, rel)
        try:
            raw = open(full, "r", encoding="utf-8", errors="replace").read()
        except OSError:
            continue
        if is_generated_note(raw):
            continue
        meta, body = core.parse_frontmatter(raw)
        cands: List[str] = []
        stem = os.path.splitext(os.path.basename(rel))[0]
        if stem and stem.lower() not in ("index", "readme", "card", "observations"):
            cands.append(stem)
        h_match = _HEADING_RE.search(body)
        if h_match:
            cands.append(h_match.group(1).strip())
        cands.extend(_parse_aliases_field(str(meta.get("aliases") or "")))
        for alias in cands:
            clean = " ".join(alias.split())
            if len(clean) < MIN_ALIAS_LEN:
                continue
            key = clean.lower()
            prev = by_lower.get(key)
            if prev is None and key not in by_lower:
                by_lower[key] = (clean, rel)
            elif prev is not None and prev[1] != rel:
                by_lower[key] = None
    pairs = [val for val in by_lower.values() if val is not None]
    pairs.sort(key=lambda item: (-len(item[0]), item[0].lower(), item[1]))
    return pairs


def _protected_spans(body: str) -> List[Tuple[int, int]]:
    return [m.span() for m in _PROTECTED_RE.finditer(body)]


def _in_spans(spans: Sequence[Tuple[int, int]], start: int, end: int) -> bool:
    for lo, hi in spans:
        if start < hi and end > lo:
            return True
    return False


def _autolink_body(body: str, current_rel: str, aliases: Sequence[Tuple[str, str]]) -> Tuple[str, int]:
    cur = body
    added = 0
    linked_targets: Set[str] = set()
    for alias, target_rel in aliases:
        if target_rel == current_rel or target_rel in linked_targets:
            continue
        target_no_ext = target_rel[:-3] if target_rel.endswith(".md") else target_rel
        if f"[[{target_no_ext}]]" in cur or f"[[{target_no_ext}|" in cur or f"[[{target_rel}]]" in cur:
            linked_targets.add(target_rel)
            continue
        pat = re.compile(rf"(?<![A-Za-z0-9_/-]){re.escape(alias)}(?![A-Za-z0-9_/-])", re.IGNORECASE)
        spans = _protected_spans(cur)
        for m in pat.finditer(cur):
            if _in_spans(spans, m.start(), m.end()):
                continue
            matched = m.group(0)
            link = f"[[{target_no_ext}]]" if matched == target_no_ext else f"[[{target_no_ext}|{matched}]]"
            cur = cur[: m.start()] + link + cur[m.end() :]
            added += 1
            linked_targets.add(target_rel)
            break
    return cur, added


def autolink_corpus(identity: Dict[str, object], dry_run: bool = False) -> Dict[str, object]:  # noqa: OBJECT_OK
    """Deterministically link first plain-text entity mentions across the memory corpus (idempotent)."""
    repo = str(identity["repo"])
    if not os.path.isdir(repo):
        return {"ok": False, "error": f"Memory repository missing: {repo}"}
    rel_paths = [p for p in _walk_markdown(repo) if not p.startswith("system/")]
    aliases = _collect_aliases(repo, rel_paths)
    pending: List[Tuple[str, str, int]] = []
    for rel in rel_paths:
        full = os.path.join(repo, rel)
        try:
            raw = open(full, "r", encoding="utf-8", errors="replace").read()
        except OSError:
            continue
        if is_generated_note(raw):
            continue
        m_fm = core.FM_RE.match(raw)
        prefix = raw[: m_fm.end()] if m_fm else ""
        body = raw[m_fm.end() :] if m_fm else raw
        new_body, cnt = _autolink_body(body, rel, aliases)
        if cnt > 0 and new_body != body:
            pending.append((rel, prefix + new_body, cnt))

    total_links = sum(cnt for _, _, cnt in pending)
    if dry_run or not pending:
        return {"ok": True, "dry_run": bool(dry_run), "aliases": len(aliases), "files_changed": len(pending), "links_added": total_links, "changed_paths": [rel for rel, _, _ in pending], "commit_sha": None, "verified": True}

    changed_rels: List[str] = []
    with core.RepoWriteLock(identity["locks"], "agy-memory-autolink"):
        for rel, content, _ in pending:
            _, full = core.safe_rel_path(repo, rel)
            tmp = f"{full}.tmp.{os.getpid()}"
            with open(tmp, "w", encoding="utf-8") as fh:
                fh.write(content)
            core.atomic_replace(tmp, full)
            changed_rels.append(rel)
        core._git(repo, ["add", "--", *changed_rels])
        core._git(repo, core._git_commit_args(str(identity["agent_id"]), f"autolink: add {total_links} link(s) across {len(changed_rels)} file(s)"))
        sha = core.head_sha(repo) or ""
        verified = verify_commit_contains(repo, sha, changed_rels)
    return {"ok": verified, "dry_run": False, "aliases": len(aliases), "files_changed": len(changed_rels), "links_added": total_links, "changed_paths": changed_rels, "commit_sha": sha[:12] if sha else None, "verified": verified}
