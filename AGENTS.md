# Gild Monorepo Agent Rules

## Architecture North Star
- Canonical architecture anchor: [docs/NORTH_STAR.md](docs/NORTH_STAR.md) (`agy`-native-first), paired with [docs/DECISION_PRINCIPLES.md](docs/DECISION_PRINCIPLES.md) and [docs/VERIFICATION_MAP.md](docs/VERIFICATION_MAP.md).
- **Deterministic Enforcement & Fast Checks**: Enforce monorepo guardrails via `python3 -B scripts/enforce-guardrails.py`, run parallel error-folded verification with SQLite FTS5 log querying via `python3 -B scripts/gild-check.py`, and evaluate skill/rule edits blind via `python3 -B scripts/blind_ab_eval.py`.
- **Orchestration**: `agy` native is the primary runtime; `hc` Codex auxiliary lanes are reserved for independent cross-model reviews (`gate-reviewer`, `plan-reviewer`, `code-reviewer`) and high-difficulty/remote-machine work (`omo-hybrid`).
- **Background Operations**: 2-tier split — Tier 1 project/task monitors use `agy /schedule` + `gild monitor` (`changeOnly`); Tier 2 reboot-persistent maintenance (memory `autolink`/`debloat`/`audit`, fleet health, persistent canvas triggers) uses `gildd` + OS scheduler. Never add a duplicate cron daemon in Relay or bypass HotL `approval_gate`.
- **UI & CLI Boundaries**: Desktop (`apps/desktop/`) is the full operator cockpit and Mobile (`apps/mobile/`) is the chat/voice/biometric-HotL/alerts companion — zero orchestration logic in UI. Standardize on one canonical CLI per concern (`gild lanes`, `gild init-deep`, `gild memory`, `gild loop`, `gild monitor`, `gild canvas`) while keeping legacy compatibility aliases.

## Structure & Ownership
- `core/`: Rust `gildd` / `gonowd` binary, 5 core crates, and canonical specs (`core/spec/wire-v2.md`, `e2ee-v2-vectors.json`, `theme-tokens-v1.schema.json`).
- `agent/`: Embedded Gild Agent Plugin Suite (migrated from `agy-omo-plugins`, MIT) — Antigravity plugins (`plugins/omo-native`, `plugins/omo-bundle`), Rust hot-path core (`crates/gild-agent-core`), `statusline/`, `templates/herdr-core/`, `install.py`, and `gild` CLI (+ `agy-omo` compat shim).
- `services/relay/`: Node E2EE v2 relay server (`server/`, `host/`, `probes/`, `installers/`, `tests/`). Resolves static web assets from `apps/web/` (with standalone `site/` fallback).
- `apps/desktop/`: Canonical Gild desktop `herdr-app` chat-layout mod (`mods/chat-layout/`, `install.py`, `deploy_fleet.py`, `tests/`).
- `apps/mobile/`: Flutter iOS/iPadOS/Android client (`lib/`, `ios/`, `android/`, `assets/`, `test/`, `scripts/`).
- `apps/web/`: Product website served by `services/relay/server/site-routes.mjs`.

## Guardrails
1. **Strict public neutrality across the monorepo**:
   - Every `.js`, `.mjs`, `.py`, and `.sh` under `apps/desktop/mods/chat-layout/` MUST stay `<= 250` pure LOC.
   - Never hardcode personal hostnames, usernames, bot names (`"Dori"`), Tailscale domains, secrets, or local absolute paths anywhere in `apps/desktop/` or `core/`.
2. **Rust `core/` hygiene**:
   - Keep pure-Rust `rustls` (zero `openssl-sys`), zero `unsafe`, zero production `.unwrap()`/`.expect()`, and `<= 250` pure LOC per file in `core/crates/gonowd/src/`.
3. **Mobile signing & compliance gates**:
   - Never commit `apps/mobile/android/key.properties`, `*.keystore`, `*.p8`, or `ExportOptions*.plist`.
   - Never flip `apps/mobile/ios/Runner/Info.plist` `ITSAppUsesNonExemptEncryption` or upload to TestFlight without explicit owner/legal approval.
4. **General discipline**:
   - Always pass `PYTHONDONTWRITEBYTECODE=1` / `python3 -B` (zero `__pycache__` / `*.pyc`).
   - Do not add `Co-Authored-By` trailers to commits.
5. **Local-only verification & unified releases (No GitHub Actions CI)**:
   - This repository does **not** use GitHub Actions CI. Never add `.github/workflows/*.yml`.
   - Always verify directly on local/fleet hosts before pushing or deploying via `bash scripts/verify-local.sh` (or `--quick` when `core/` is untouched, plus `flutter analyze && flutter test` for `apps/mobile/`).
   - All Gild monorepo releases are managed independently per component track via `python3 -B scripts/release.py status|pack|publish --target agent|desktop|core` using non-colliding tag prefixes (`agent-vX.Y.Z`, `desktop-vX.Y.Z`, `vX.Y.Z` for Core/Relay) with deterministic tarballs + `SHA256SUMS-*.txt` uploaded to GitHub Releases on `islee23520/gild`.
