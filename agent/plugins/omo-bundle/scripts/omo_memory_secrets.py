#!/usr/bin/env python3
"""Clean-room MIT dynamic environment secret detector (raw, window, reversed, hex, base64) for `omo-bundle`."""
from __future__ import annotations

import base64
import os
import re
from typing import Final, List, Mapping, Optional, Sequence, Tuple

MIN_SECRET_LEN: Final[int] = 12
WINDOW_LEN: Final[int] = 16
MAX_ENV_SECRETS: Final[int] = 256
MAX_WINDOWS_PER_VAL: Final[int] = 8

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


def _is_path_like(val: str) -> bool:
    if val.startswith(("/", "~/", "./", "../")) or re.match(r"^[A-Za-z]:[/\\]", val):
        return True
    return False


def collect_env_secrets(
    env: Optional[Mapping[str, str]] = None,
    min_len: int = MIN_SECRET_LEN,
    max_values: int = MAX_ENV_SECRETS,
) -> List[str]:
    """Collect deduplicated high-signal secret values from secret-named environment variables."""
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
    return values


def _sliding_windows(val: str) -> List[str]:
    n = len(val)
    if n < 24:
        return []
    step = max(1, (n - WINDOW_LEN) // max(1, MAX_WINDOWS_PER_VAL - 1))
    out: List[str] = []
    pos = 0
    while pos + WINDOW_LEN <= n and len(out) < MAX_WINDOWS_PER_VAL:
        out.append(val[pos : pos + WINDOW_LEN])
        pos += step
    tail = val[-WINDOW_LEN:]
    if tail not in out:
        out.append(tail)
    return out


def _b64_variants(val: str) -> Sequence[str]:
    raw = val.encode("utf-8", errors="ignore")
    std = base64.b64encode(raw).decode("ascii").rstrip("=")
    url = base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")
    return (std,) if std == url else (std, url)


def detect_dynamic_secret(
    text: str,
    env: Optional[Mapping[str, str]] = None,
    min_len: int = MIN_SECRET_LEN,
) -> Optional[str]:
    """Return a safe diagnostic kind if `text` contains a live env secret (raw, window, reversed, hex, or base64)."""
    if not text or len(text) < min_len:
        return None
    secrets = collect_env_secrets(env=env, min_len=min_len)
    if not secrets:
        return None
    low = text.lower()
    for val in secrets:
        if val in text:
            return "dynamic_env_secret:raw"
        rev = val[::-1]
        if rev in text:
            return "dynamic_env_secret:reversed"
        hx = val.encode("utf-8", errors="ignore").hex()
        if hx and hx in low:
            return "dynamic_env_secret:hex"
        for b64 in _b64_variants(val):
            if len(b64) >= 12 and b64 in text:
                return "dynamic_env_secret:base64"
        for win in _sliding_windows(val):
            if win in text:
                return "dynamic_env_secret:window"
    return None
