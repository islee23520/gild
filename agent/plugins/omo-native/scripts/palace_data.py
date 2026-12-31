#!/usr/bin/env python3
"""HEAD-anchored, symlink-safe, bounded memfs data collector for `/palace`."""
from __future__ import annotations

import json, math, os, re, subprocess, sys  # noqa: E401
from typing import Dict, Final, List, Mapping, Optional, Tuple
if sys.version_info >= (3, 8): from typing import TypedDict
else: from typing_extensions import TypedDict  # pragma: no cover

SCRIPT_DIR: Final[str] = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

import omo_memory_bridge  # noqa: E402

GIT_TIMEOUT_S: Final[float] = 2.0
MAX_BLOBS: Final[int] = 128
MAX_BLOB_READ_BYTES: Final[int] = 262144
MAX_PREVIEW_BYTES: Final[int] = 8192
MAX_RUNTIME_JSON_BYTES: Final[int] = 65536
MAX_LEDGER_FILES: Final[int] = 32
MAX_AGENTS: Final[int] = 16
SYSTEM_TOKEN_CAP: Final[int] = 4000
HISTORY_LIMIT: Final[int] = 20
APPROVED_SUBTREES: Final[Tuple[str, ...]] = ("system", "notes", "reference", "skills")

_FULL_SHA_RE: Final[re.Pattern[str]] = re.compile(r"^[0-9a-f]{40}(?:[0-9a-f]{24})?$")
_ISO_TS_RE: Final[re.Pattern[str]] = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})\Z")
_WRITER_SAFE_RE: Final[re.Pattern[str]] = re.compile(r"[^A-Za-z0-9._,: -]+")
_PEM_RE: Final[re.Pattern[str]] = re.compile(r"-----BEGIN (?P<pem>[A-Z0-9 ]*)PRIVATE KEY-----[\s\S]*?(?:-----END (?P=pem)PRIVATE KEY-----|$)")
_TOKEN_SECRET_RE: Final[re.Pattern[str]] = re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b|\b(?:gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|gl(?:pat|dt|rt|soat)-[A-Za-z0-9_-]{12,}|xox[baprs]-[A-Za-z0-9-]{10,}|xapp-[A-Za-z0-9-]{10,}|AIza[A-Za-z0-9_-]{20,}|whsec_[A-Za-z0-9_-]{12,}|npm_[A-Za-z0-9]{12,}|pypi-[A-Za-z0-9_-]{12,}|(?:sk|pk|rk)-(?:proj-|ant-|live_|test_)?[A-Za-z0-9_-]{16,}|[spr]k_(?:live|test)_[A-Za-z0-9_-]{12,}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b", re.IGNORECASE)
_AUTH_HEADER_RE: Final[re.Pattern[str]] = re.compile(r"(\b(?:Authorization\s*:\s*)?(?:Bearer|Basic)\s+)[^\s\"'<>]{8,}", re.IGNORECASE)
_CRED_ASSIGN_RE: Final[re.Pattern[str]] = re.compile(r"(\b(?:api[_ -]?key|access[_ -]?key(?:[_ -]?id)?|secret(?:[_ -]?(?:key|access[_ -]?key))?|(?:(?:access|refresh|auth|session|id)[_ -]?)?token|password|passwd|client[_ -]?secret)\b[\"']?\s*[:=]\s*[\"']?)(?!\$\{)(?!process\.env\.)(?!os\.environ)(?!redacted\b)(?!<redacted>)(?!placeholder\b)([^\s\"',;}{]{6,})", re.IGNORECASE)


class FileEntry(TypedDict):
    rel: str; block: str; size_bytes: int; tokens_est: int; truncated: bool; preview: str  # noqa: E702


class HistoryEntry(TypedDict):
    sha: str; date_iso: str; writer: str; files: int; insertions: int; deletions: int  # noqa: E702


class ReflectionInfo(TypedDict):
    steps_since_reflection: int; steps_known: bool; reflection_status: str; reflection_due: bool; dream_overdue: bool; last_dream_at: str; last_reflection_at: str; last_facts_at: str; facts_count: int; agreements_count: int; kibitz_surfaced_count: int  # noqa: E702


class AgentPalaceData(TypedDict):
    agent_id: str; head_sha: str; system_tokens_est: int; system_token_cap: int; total_blobs: int; truncated_blobs: bool; core_files: List[FileEntry]; external_files: List[FileEntry]; people_files: List[FileEntry]; history: List[HistoryEntry]; reflection: ReflectionInfo; error: str  # noqa: E702


class PalacePayload(TypedDict):
    bound: bool; all_agents: bool; include_people: bool; system_token_cap: int; agents: List[AgentPalaceData]; notice: str  # noqa: E702


def redact_preview(text: str) -> str:
    """Redact canary secrets and credential assignments without mangling normal note prose."""
    return _CRED_ASSIGN_RE.sub(r"\1<redacted>", _AUTH_HEADER_RE.sub(r"\1<redacted>", _TOKEN_SECRET_RE.sub("<redacted>", _PEM_RE.sub("<redacted>", text))))


def _git_cmd(repo: str, args: List[str], stdin_bytes: Optional[bytes] = None) -> Optional[bytes]:
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0", "GIT_OPTIONAL_LOCKS": "0"}
    extra: Dict[str, int] = {"creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)} if os.name == "nt" else {}
    cmd = ["git", "-C", repo, "-c", "core.fsmonitor=false", "-c", "diff.external=", "-c", "core.textconv=false", "-c", "core.quotepath=false", "-c", "maintenance.auto=false", "-c", "gc.auto=0", *args]
    try:
        proc = subprocess.run(cmd, input=stdin_bytes, capture_output=True, timeout=GIT_TIMEOUT_S, env=env, **extra)
    except (OSError, subprocess.SubprocessError):
        return None
    return proc.stdout if proc.returncode == 0 else None


def _verified_repo_dir(repo: str) -> bool:
    git_dir = os.path.join(repo, ".git") if repo else ""
    return bool(repo and not os.path.islink(repo) and os.path.isdir(repo) and not os.path.islink(os.path.dirname(repo)) and not os.path.islink(git_dir) and os.path.isdir(git_dir))


def _safe_rel(raw_rel: str) -> str:
    rel = raw_rel.replace("\\", "/")
    parts = rel.split("/") if (rel and not rel.startswith("/") and "\x00" not in rel) else []
    return "/".join(parts) if parts and not any(p in ("", ".", "..") or p.lower() == ".git" for p in parts) else ""


def _tree_specs(include_people: bool) -> Tuple[str, ...]:
    return (*APPROVED_SUBTREES, "people") if include_people else APPROVED_SUBTREES


def _list_regular_blobs(repo: str, head_sha: str, include_people: bool) -> Tuple[List[Tuple[str, str, int]], bool]:
    out = _git_cmd(repo, ["ls-tree", "-r", "-l", "-z", head_sha, "--", *_tree_specs(include_people)])
    if out is None:
        return [], False
    entries: List[Tuple[str, str, int]] = []
    for rec in out.split(b"\x00"):
        if (tab := rec.find(b"\t")) <= 0:
            continue
        meta = rec[:tab].decode("ascii", "ignore").split()
        if len(meta) < 4 or meta[0] not in ("100644", "100755") or meta[1] != "blob" or not _FULL_SHA_RE.match(meta[2]) or not meta[3].isdigit():
            continue
        rel = _safe_rel(rec[tab + 1 :].decode("utf-8", "replace"))
        if rel and (include_people or not (rel == "people" or rel.startswith("people/"))):
            entries.append((rel, meta[2], int(meta[3])))
    entries.sort(key=lambda item: (0 if item[0].startswith("system/") else 1, item[0]))
    return entries[:MAX_BLOBS], len(entries) > MAX_BLOBS


def _read_blobs_batch(repo: str, blobs: List[Tuple[str, str, int]]) -> Dict[str, bytes]:
    wanted = [(rel, oid) for rel, oid, sz in blobs if sz <= MAX_BLOB_READ_BYTES]
    out = _git_cmd(repo, ["cat-file", "--batch"], stdin_bytes=("\n".join(oid for _, oid in wanted) + "\n").encode("ascii")) if wanted else None
    if out is None:
        return {}
    result, pos = {}, 0
    for rel, _ in wanted:
        if (nl := out.find(b"\n", pos)) == -1:
            break
        hdr, pos = out[pos:nl].decode("ascii", "ignore").split(), nl + 1
        if len(hdr) == 3 and hdr[1] == "blob" and hdr[2].isdigit():
            sz = int(hdr[2])
            if pos + sz <= len(out):
                result[rel] = out[pos : pos + sz]
            pos += sz + 1
    return result


def _collect_history(repo: str, head_sha: str, include_people: bool = False) -> List[HistoryEntry]:
    fmt = "%x1e%h%x1f%aI%x1f%(trailers:key=Omo-Writer,valueonly,separator=,)"
    out = _git_cmd(repo, ["log", "--first-parent", f"-n{HISTORY_LIMIT}", "--numstat", f"--format={fmt}", head_sha, "--", *_tree_specs(include_people)])
    if out is None:
        return []
    entries: List[HistoryEntry] = []
    for chunk in out.decode("utf-8", "replace").split("\x1e"):
        lines = [ln for ln in chunk.splitlines() if ln.strip()]
        parts = lines[0].split("\x1f") if lines else []
        short_sha = parts[0].strip()[:12] if parts else ""
        if not short_sha or not re.match(r"^[0-9a-f]+$", short_sha):
            continue
        writer = _WRITER_SAFE_RE.sub("", redact_preview(parts[2].strip() if len(parts) > 2 else "")).strip()[:48]
        stats = [ln.split("\t", 2) for ln in lines[1:]]
        valid = [c for c in stats if len(c) >= 3]
        entries.append({"sha": short_sha, "date_iso": parts[1].strip()[:25] if len(parts) > 1 else "", "writer": writer, "files": len(valid), "insertions": sum(int(c[0]) for c in valid if c[0].isdigit()), "deletions": sum(int(c[1]) for c in valid if c[1].isdigit())})
    return entries


def _read_json_safe(path: str) -> Dict[str, object]:  # noqa: OBJECT_OK
    if not path or os.path.islink(path) or not os.path.isfile(path):
        return {}
    try:
        if os.path.getsize(path) > MAX_RUNTIME_JSON_BYTES:
            return {}
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            return data if isinstance(data := json.load(fh), dict) else {}
    except (OSError, ValueError, TypeError):
        return {}


def _safe_ts(raw: object) -> str: return raw if isinstance(raw, str) and len(raw) <= 48 and _ISO_TS_RE.match(raw) else ""  # noqa: E704, OBJECT_OK


def _collect_reflection(runtime_dir: str, mcfg: Mapping[str, object], facts_count: int, agreements_count: int) -> ReflectionInfo:  # noqa: OBJECT_OK
    safe_rt = bool(runtime_dir and not os.path.islink(runtime_dir))
    dream_state = _read_json_safe(os.path.join(runtime_dir, "dream", "state.json")) if safe_rt else {}
    ref_state = _read_json_safe(os.path.join(runtime_dir, "reflection", "state.json")) if safe_rt else {}
    rfcfg = mcfg.get("reflection") if isinstance(mcfg.get("reflection"), dict) else {}
    tcfg = rfcfg.get("trigger") if isinstance(rfcfg.get("trigger"), dict) else {}
    dcfg = mcfg.get("dream") if isinstance(mcfg.get("dream"), dict) else {}
    raw_thr, raw_hrs = tcfg.get("step_count"), dcfg.get("min_hours_between")
    ref_thr = int(raw_thr) if isinstance(raw_thr, int) and not isinstance(raw_thr, bool) else 25
    dream_hrs = max(1.0, float(raw_hrs)) if isinstance(raw_hrs, (int, float)) and not isinstance(raw_hrs, bool) and math.isfinite(float(raw_hrs)) and float(raw_hrs) > 0 else 24.0
    raw_steps = ref_state["steps_since_reflection"] if "steps_since_reflection" in ref_state else ref_state.get("steps")
    steps_known = bool(ref_state) and isinstance(raw_steps, int) and not isinstance(raw_steps, bool) and raw_steps >= 0
    steps = int(raw_steps) if steps_known else 0
    surfaced, ledger_dir = 0, os.path.join(runtime_dir, "recall", "ledger")
    if safe_rt and not os.path.islink(ledger_dir) and os.path.isdir(ledger_dir):
        try:
            surfaced = sum(len(s) for n in sorted(os.listdir(ledger_dir))[:MAX_LEDGER_FILES] if n.endswith(".json") and isinstance(s := _read_json_safe(os.path.join(ledger_dir, n)).get("surfaced"), dict))
        except OSError:
            surfaced = 0
    ref_due = bool(steps_known and rfcfg.get("enabled", True) is not False and ref_thr > 0 and steps >= ref_thr)
    ref_status = "Unknown" if not steps_known else ("Due" if ref_due else "Idle")
    return {"steps_since_reflection": steps, "steps_known": steps_known, "reflection_status": ref_status, "reflection_due": ref_due, "dream_overdue": bool(dcfg.get("enabled", True) is not False and omo_memory_bridge._dream_overdue(dream_state, dream_hrs)), "last_dream_at": _safe_ts(dream_state.get("lastDreamAt")), "last_reflection_at": _safe_ts(dream_state.get("lastReflectionAt")), "last_facts_at": _safe_ts(dream_state.get("lastFactsAt")), "facts_count": facts_count, "agreements_count": agreements_count, "kibitz_surfaced_count": surfaced}


def _collect_agent(agent_id: str, repo: str, runtime_dir: str, include_people: bool, mcfg: Mapping[str, object]) -> AgentPalaceData:  # noqa: OBJECT_OK
    empty_ref: ReflectionInfo = {"steps_since_reflection": 0, "steps_known": False, "reflection_status": "Unknown", "reflection_due": False, "dream_overdue": False, "last_dream_at": "", "last_reflection_at": "", "last_facts_at": "", "facts_count": 0, "agreements_count": 0, "kibitz_surfaced_count": 0}
    base: AgentPalaceData = {"agent_id": agent_id, "head_sha": "", "system_tokens_est": 0, "system_token_cap": SYSTEM_TOKEN_CAP, "total_blobs": 0, "truncated_blobs": False, "core_files": [], "external_files": [], "people_files": [], "history": [], "reflection": empty_ref, "error": ""}
    if not _verified_repo_dir(repo):
        base["error"] = "Repository directory is missing, not a git repo, or unsafe."
        return base
    raw_head = _git_cmd(repo, ["rev-parse", "--verify", "HEAD"])
    head_sha = raw_head.decode("ascii", "ignore").strip().lower() if raw_head else ""
    if not _FULL_SHA_RE.match(head_sha):
        base["error"] = "Repository has no valid HEAD commit yet."
        return base
    base["head_sha"] = head_sha
    blobs, base["truncated_blobs"] = _list_regular_blobs(repo, head_sha, include_people)
    raw_map, sys_tokens, facts_count, agreements_count = _read_blobs_batch(repo, blobs), 0, 0, 0
    for rel, _, size_bytes in blobs:
        if rel not in raw_map or b"\x00" in (raw := raw_map[rel]):
            continue
        full_text = raw.decode("utf-8", "replace")
        tok_est = len(full_text) // 4
        entry: FileEntry = {"rel": rel, "block": rel.split("/", 1)[0] if "/" in rel else "root", "size_bytes": size_bytes, "tokens_est": tok_est, "truncated": size_bytes > MAX_PREVIEW_BYTES, "preview": redact_preview(raw[:MAX_PREVIEW_BYTES].decode("utf-8", "ignore"))}
        if rel.startswith("system/"):
            sys_tokens += tok_est; base["core_files"].append(entry)  # noqa: E702
            agreements_count += sum(1 for ln in full_text.splitlines() if ln.lstrip().startswith("- ")) if rel == "system/agreements.md" else 0
        elif rel.startswith("people/"):
            if include_people:
                base["people_files"].append(entry)
        else:
            base["external_files"].append(entry)
            facts_count += sum(1 for ln in full_text.splitlines() if ln.lstrip().startswith("- ")) if rel.startswith("notes/facts/") else 0
    base.update({"system_tokens_est": sys_tokens, "total_blobs": len(base["core_files"]) + len(base["external_files"]) + len(base["people_files"]), "history": _collect_history(repo, head_sha, include_people), "reflection": _collect_reflection(runtime_dir, mcfg, facts_count, agreements_count)})
    return base


def collect_palace_data(cwd: Optional[str] = None, agent_id: Optional[str] = None, all_agents: bool = False, include_people: bool = False) -> PalacePayload:
    """Collect bounded, HEAD-anchored memfs data for the bound workspace (or explicit `--agent`/`--all-agents`)."""
    base_cwd = os.path.abspath(os.path.expanduser(cwd or os.getcwd()))
    payload: PalacePayload = {"bound": False, "all_agents": bool(all_agents), "include_people": bool(include_people), "system_token_cap": SYSTEM_TOKEN_CAP, "agents": [], "notice": ""}
    libs = omo_memory_bridge._load_mem_libs()
    if libs is None:
        payload["notice"] = "Memory library is unavailable; run with omo-bundle installed."
        return payload
    mem_core, mcfg, targets = libs[0], omo_memory_bridge._memory_cfg(base_cwd), []
    try:
        if all_agents:
            targets = [(aid, repo, os.path.join(os.path.dirname(repo), "runtime")) for item in mem_core.list_durable_identities()[:MAX_AGENTS] if (aid := str(item.get("agent_id") or "")) and (repo := str(item.get("repo") or "")) and (not agent_id or aid == agent_id)]
        elif agent_id:
            if (ident := mem_core.resolve_identity(agent_id=agent_id)).get("exists"):
                targets = [(str(ident["agent_id"]), str(ident["repo"]), str(ident["runtime"]))]
        elif ident := omo_memory_bridge._resolve_active_identity(mem_core, base_cwd, auto_create=False):
            targets = [(str(ident["agent_id"]), str(ident["repo"]), str(ident["runtime"]))]
    except (OSError, ValueError, TypeError, mem_core.MemoryError) as exc:
        payload["notice"] = f"Unable to resolve memory identity: {redact_preview(str(exc))}"
        return payload
    if not targets:
        payload["notice"] = "No bound memfs repository found for this workspace."
        return payload
    payload.update({"bound": True, "agents": [_collect_agent(aid, repo, rt, include_people, mcfg) for aid, repo, rt in targets]})
    return payload
