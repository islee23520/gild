---
name: logs
description: "Collect, deduplicate, triage, and report agy-omo-plugins error and slow-path debug logs across local and connected hc fleet machines."
---

# Fleet Plugin Error & Debug Logs (`/logs` / `gild logs`)

Use this skill whenever diagnosing hook crashes, slow hooks, statusline failures, MCP errors, or Windows/macOS/Linux cross-machine issues across `agy-omo-plugins`.

## Quick Commands

| Command | Action |
|---|---|
| `gild logs collect` | Collect `~/.omo/logs/agy-omo-errors.jsonl` + Antigravity CLI `cli-*.log` plugin/statusline/MCP errors from local and ALL connected `hc` machines, deduplicated by fingerprint |
| `gild logs collect --machine <name> --hours 24` | Collect from one specific fleet machine over the last 24 hours |
| `gild logs summary` | Show local + last collected fleet triage summary (`~/.omo/logs/fleet-inbox/latest.json`) |
| `gild logs tail -n 30` | Inspect latest local redacted plugin errors & slow-execution alerts |
| `gild logs report --fingerprint <fp> [--dry-run]` | Forward a deduplicated, secret-redacted, host-anonymized error signature to `gild report-issue` |
| `gild logs clear [--all-fleet]` | Clear local (or all connected fleet) `agy-omo-errors.jsonl` logs after fixing |

## Privacy & Safety Guarantees
- Every log record automatically redacts tokens (`#t=`, `ghp_`, `sk-`, `Bearer`, `AIza`, CSRF tokens, API keys) and normalizes home-directory paths to `~`.
- Log files rotate automatically at `2 MB` (`agy-omo-errors.jsonl.1`) and never crash hooks, MCP servers, or statusline renders.
- Public issue exports via `gild logs report` anonymize hosts (`host-<8hex>`) by default.
