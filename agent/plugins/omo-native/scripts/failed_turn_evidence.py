#!/usr/bin/env python3
"""Clean-room MIT structured failed-turn evidence extractor for worker transcripts and error logs."""
from __future__ import annotations

from dataclasses import asdict, dataclass
import json
import os
import re
from typing import Dict, Final, Optional, Tuple

VALID_REASONS: Final[frozenset[str]] = frozenset({
    "context_exhausted",
    "provider_quota_exhausted",
    "provider_rate_limited",
    "provider_refusal",
    "unsupported_input",
})
DEFAULT_MAX_BYTES: Final[int] = 2 * 1024 * 1024
DEFAULT_MAX_LINES: Final[int] = 20_000
MAX_RETRY_AFTER_MS: Final[int] = 3_600_000

_REFUSAL_RE: Final[re.Pattern[str]] = re.compile(
    r"\b(?:content[_\s-]?filter|policy[_\s-]?violation|safety[_\s-]?refusal|provider[_\s-]?refusal|refusal[_\s-]?reason|blocked\s+by\s+safety|moderation[_\s-]?block)\b",
    re.IGNORECASE,
)
_REFUSAL_CAT_RE: Final[re.Pattern[str]] = re.compile(
    r"\b(?:refusal[_\s-]?category|policy[_\s-]?category|category|policy[_\s-]?token)\s*[:=]\s*[\"']?([a-zA-Z0-9_-]{2,32})[\"']?",
    re.IGNORECASE,
)
_CONTEXT_RE: Final[re.Pattern[str]] = re.compile(
    r"\b(?:context[_\s-]?(?:length|window)[_\s-]?exceeded|maximum\s+context\s+length|prompt\s+is\s+too\s+long|token\s+limit\s+exceeded|context_exhausted|input\s+exceeds\s+the\s+maximum\s+number\s+of\s+tokens)\b",
    re.IGNORECASE,
)
_QUOTA_RE: Final[re.Pattern[str]] = re.compile(
    r"\b(?:insufficient[_\s-]?quota|quota[_\s-]?exceeded|billing[_\s-]?hard[_\s-]?limit|usage[_\s-]?limit[_\s-]?reached|resource[_\s-]?exhausted|out\s+of\s+quota|credits?\s+exhausted)\b",
    re.IGNORECASE,
)
_RATE_RE: Final[re.Pattern[str]] = re.compile(
    r"\b(?:rate[_\s-]?limit(?:ed)?|too\s+many\s+requests|throttl(?:ed|ing)|http\s*429|status\s*[:=]?\s*429)\b",
    re.IGNORECASE,
)
_UNSUPPORTED_RE: Final[re.Pattern[str]] = re.compile(
    r"\b(?:unsupported[_\s-]?(?:media|mime|image|audio|video|file|input|content)[_\s-]?type|invalid[_\s-]?media[_\s-]?format|unsupported_input|http\s*415|status\s*[:=]?\s*415)\b",
    re.IGNORECASE,
)
_RETRY_AFTER_RE: Final[re.Pattern[str]] = re.compile(
    r"\bretry[-_\s]?after(?:-ms)?\s*[:=]\s*[\"']?(\d{1,7})(?:\s*(ms|s|sec|seconds?))?[\"']?",
    re.IGNORECASE,
)
_HTTP_STATUS_RE: Final[re.Pattern[str]] = re.compile(r"\b(?:http[_\s]?status|status[_\s]?code|status)\s*[:=]\s*(4\d{2}|5\d{2})\b", re.IGNORECASE)
_TOKEN_SAFE_RE: Final[re.Pattern[str]] = re.compile(r"^[a-z0-9_-]{2,32}$")


@dataclass(frozen=True)
class FailedTurnEvidence:
    reason: str
    retry_after_ms: Optional[int] = None
    refusal_category: Optional[str] = None
    http_status: Optional[int] = None

    def to_dict(self) -> Dict[str, object]:  # noqa: OBJECT_OK
        return asdict(self)


def _extract_retry_after_ms(text: str) -> Optional[int]:
    m = _RETRY_AFTER_RE.search(text)
    if not m:
        return None
    raw_num = int(m.group(1))
    unit = (m.group(2) or "").lower()
    is_ms = unit == "ms" or "-ms" in m.group(0).lower() or "_ms" in m.group(0).lower()
    val = raw_num if is_ms else raw_num * 1000
    return max(0, min(val, MAX_RETRY_AFTER_MS))


def _extract_refusal_category(text: str) -> Optional[str]:
    m = _REFUSAL_CAT_RE.search(text)
    if not m:
        return None
    tok = m.group(1).strip().lower()
    return tok if _TOKEN_SAFE_RE.match(tok) else None


def _extract_http_status(text: str, explicit: Optional[int]) -> Optional[int]:
    if isinstance(explicit, int) and not isinstance(explicit, bool) and 100 <= explicit <= 599:
        return explicit
    m = _HTTP_STATUS_RE.search(text)
    return int(m.group(1)) if m else None


def extract_evidence_from_text(text: str, http_status: Optional[int] = None) -> Optional[FailedTurnEvidence]:
    """Extract normalized failed-turn evidence from error text without retaining sensitive prose."""
    raw = str(text or "")
    if not raw.strip() and http_status is None:
        return None
    status = _extract_http_status(raw, http_status)
    if _REFUSAL_RE.search(raw):
        return FailedTurnEvidence(reason="provider_refusal", refusal_category=_extract_refusal_category(raw), http_status=status)
    if _CONTEXT_RE.search(raw):
        return FailedTurnEvidence(reason="context_exhausted", http_status=status)
    if _QUOTA_RE.search(raw):
        return FailedTurnEvidence(reason="provider_quota_exhausted", http_status=status)
    if _RATE_RE.search(raw) or status == 429:
        return FailedTurnEvidence(reason="provider_rate_limited", retry_after_ms=_extract_retry_after_ms(raw), http_status=status or 429)
    if _UNSUPPORTED_RE.search(raw) or status == 415:
        return FailedTurnEvidence(reason="unsupported_input", http_status=status or 415)
    return None


def _extract_text_and_status(obj: Dict[str, object]) -> Tuple[str, Optional[int]]:  # noqa: OBJECT_OK
    parts = []
    status: Optional[int] = None
    for key in ("http_status", "status_code", "status"):
        val = obj.get(key)
        if isinstance(val, int) and not isinstance(val, bool) and 100 <= val <= 599:
            status = val
            break
    for key in ("error", "message", "detail", "reason", "stop_reason", "finish_reason", "content", "stderr"):
        val = obj.get(key)
        if isinstance(val, str) and val.strip():
            parts.append(val[:4096])
        elif isinstance(val, dict):
            sub_txt, sub_st = _extract_text_and_status(val)
            if sub_txt:
                parts.append(sub_txt)
            if status is None and sub_st is not None:
                status = sub_st
    return "\n".join(parts), status


def extract_evidence_from_jsonl(
    path: str,
    max_bytes: int = DEFAULT_MAX_BYTES,
    max_lines: int = DEFAULT_MAX_LINES,
) -> Optional[FailedTurnEvidence]:
    """Scan the bounded tail of a JSONL transcript newest-first and return the most recent evidence."""
    if not path or not os.path.isfile(path):
        return None
    try:
        size = os.path.getsize(path)
        start = max(0, size - max(1024, int(max_bytes)))
        with open(path, "rb") as fh:
            if start > 0:
                fh.seek(start)
                fh.readline()
            raw = fh.read()
    except OSError:
        return None
    lines = raw.splitlines()[-max(1, int(max_lines)) :]
    for raw_ln in reversed(lines):
        s = raw_ln.strip()
        if not s:
            continue
        if s.startswith(b"{"):
            try:
                obj = json.loads(s.decode("utf-8", errors="replace"))
            except ValueError:
                obj = None
            if isinstance(obj, dict):
                txt, st = _extract_text_and_status(obj)
                ev = extract_evidence_from_text(txt, http_status=st)
                if ev is not None:
                    return ev
                continue
        ev = extract_evidence_from_text(s.decode("utf-8", errors="replace")[:4096])
        if ev is not None:
            return ev
    return None


def attach_failure_diagnostics(result: Dict[str, object]) -> Dict[str, object]:  # noqa: OBJECT_OK
    """Attach structured `failureEnvelope` (and `failureEvidence` when detected) to failed agent results."""
    if not isinstance(result, dict) or result.get("ok") is True:
        return result
    import failure_envelope as fe  # noqa: PLC0415

    blob = "\n".join(str(result.get(k) or "")[:4096] for k in ("error", "stderr", "output") if result.get(k))
    ev = extract_evidence_from_text(blob)
    raw_rc = result.get("exitCode")
    rc = raw_rc if isinstance(raw_rc, int) and not isinstance(raw_rc, bool) else None
    timed_out = "timed out" in str(result.get("error") or "").lower()
    _, env = fe.classify_worker_outcome(
        exit_code=rc,
        saw_result=False,
        saw_action=bool(result.get("output")),
        cancelled=bool(result.get("cancelled")),
        timed_out=timed_out,
        evidence=ev,
    )
    if env is not None:
        result["failureEnvelope"] = env.to_dict()
    if ev is not None:
        result["failureEvidence"] = ev.to_dict()
    return result
