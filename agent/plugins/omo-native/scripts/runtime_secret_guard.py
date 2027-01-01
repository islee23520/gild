#!/usr/bin/env python3
"""Clean-room MIT runtime dynamic secret redactor (raw, window, reversed, hex, base64) for `omo-native`."""
from __future__ import annotations

import base64
import os
import re
from typing import Dict, Final, List, Mapping, Optional, Sequence, Tuple

MIN_SECRET_LEN: Final[int] = 12
WINDOW_LEN: Final[int] = 16
MAX_ENV_SECRETS: Final[int] = 256
MAX_WINDOWS_PER_VAL: Final[int] = 8
REDACTED_TOKEN: Final[str] = "<redacted_env_secret>"

_SECRET_KEY_RE: Final[re.Pattern[str]] = re.compile(
    r"(?:^|_)(?:API_?KEY|ACCESS_?KEY|SECRET(?:_?KEY)?|TOKEN|PASSWORD|PASSWD|CREDENTIAL|PRIVATE_?KEY|AUTH_?TOKEN|SIGNING_?KEY|CLIENT_?SECRET)(?:$|_)",
    re.IGNORECASE,
)
_EXCLUDED_KEY_RE: Final[re.Pattern[str]] = re.compile(
    r"(?:PATH|DIR|FILE|HOME|ROOT|BUDGET|LIMIT|COUNT|TIMEOUT|MODE|ENABLED|DISABLE|URL|HOST|PORT|GUARD|PREFIX|SUFFIX|FORMAT|LEVEL)$",
    re.IGNORECASE,
)
_PLACEHOLDER_RE: Final[re.Pattern[str]] = re.compile(
    r"^(?:redacted|placeholder|example|changeme|dummy|test(?:ing)?|none|null|true|false|0+|1+|x+|\*+)$",
    re.IGNORECASE,
)

_CompiledEntry = Tuple[str, str, str, Tuple[str, ...], Tuple[str, ...]]
_ENV_CACHE: Dict[str, object] = {"sig": None, "entries": ()}  # noqa: OBJECT_OK


def _is_path_like(val: str) -> bool:
    return val.startswith(("/", "~/", "./", "../")) or bool(re.match(r"^[A-Za-z]:[/\\]", val))


def collect_env_secrets(
    env: Optional[Mapping[str, str]] = None,
    min_len: int = MIN_SECRET_LEN,
    max_values: int = MAX_ENV_SECRETS,
) -> List[str]:
    """Collect deduplicated secret values from secret-named environment variables."""
    source = os.environ if env is None else env
    seen = set()
    values: List[str] = []
    for key in sorted(source.keys()):
        if not _SECRET_KEY_RE.search(key) or _EXCLUDED_KEY_RE.search(key):
            continue
        val = str(source.get(key) or "").strip()
        if len(val) < min_len or _PLACEHOLDER_RE.match(val) or _is_path_like(val):
            continue
        if val not in seen:
            seen.add(val)
            values.append(val)
            if len(values) >= max_values:
                break
    values.sort(key=len, reverse=True)
    return values


def _sliding_windows(val: str) -> Tuple[str, ...]:
    n = len(val)
    if n < 24:
        return ()
    step = max(1, (n - WINDOW_LEN) // max(1, MAX_WINDOWS_PER_VAL - 1))
    out: List[str] = []
    pos = 0
    while pos + WINDOW_LEN <= n and len(out) < MAX_WINDOWS_PER_VAL:
        out.append(val[pos : pos + WINDOW_LEN])
        pos += step
    tail = val[-WINDOW_LEN:]
    if tail not in out:
        out.append(tail)
    return tuple(out)


def _b64_variants(val: str) -> Tuple[str, ...]:
    raw = val.encode("utf-8", errors="ignore")
    std = base64.b64encode(raw).decode("ascii").rstrip("=")
    url = base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")
    return (std,) if std == url else (std, url)


def _compile_entries(secrets: Sequence[str]) -> Tuple[_CompiledEntry, ...]:
    out: List[_CompiledEntry] = []
    for val in secrets:
        rev = val[::-1]
        hx = val.encode("utf-8", errors="ignore").hex()
        b64s = tuple(b for b in _b64_variants(val) if len(b) >= 12)
        wins = _sliding_windows(val)
        out.append((val, rev, hx, b64s, wins))
    return tuple(out)


def _get_entries(env: Optional[Mapping[str, str]], min_len: int) -> Tuple[_CompiledEntry, ...]:
    if env is not None or min_len != MIN_SECRET_LEN:
        return _compile_entries(collect_env_secrets(env=env, min_len=min_len))
    secrets = tuple(collect_env_secrets(env=None, min_len=min_len))
    if _ENV_CACHE["sig"] == secrets:
        return _ENV_CACHE["entries"]  # type: ignore[return-value]
    compiled = _compile_entries(secrets)
    _ENV_CACHE["sig"] = secrets
    _ENV_CACHE["entries"] = compiled
    return compiled


def redact_dynamic_secrets(
    text: str,
    env: Optional[Mapping[str, str]] = None,
    min_len: int = MIN_SECRET_LEN,
) -> str:
    """Scrub live env secrets across raw, reversed, hex, base64, and 16-char window forms."""
    if not text or len(text) < min_len:
        return text
    if env is None and os.environ.get("OMO_DISABLE_DYNAMIC_SECRET_REDACT", "").strip() == "1":
        return text
    entries = _get_entries(env, min_len)
    if not entries:
        return text
    out = text
    out_low: Optional[str] = None
    for val, rev, hx, b64s, wins in entries:
        if val in out:
            out = out.replace(val, REDACTED_TOKEN)
            out_low = None
        if rev in out:
            out = out.replace(rev, REDACTED_TOKEN)
            out_low = None
        if hx:
            if out_low is None:
                out_low = out.lower()
            if hx in out_low:
                out = re.sub(re.escape(hx), REDACTED_TOKEN, out, flags=re.IGNORECASE)
                out_low = None
        for b64 in b64s:
            if b64 in out:
                out = re.sub(re.escape(b64) + r"={0,2}", REDACTED_TOKEN, out)
                out_low = None
        for win in wins:
            if win in out:
                out = out.replace(win, REDACTED_TOKEN)
                out_low = None
    return out
