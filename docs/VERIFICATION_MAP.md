# Gild Scoped Verification Feature Map

Open only the surface section affected by your change. Every entry answers four questions: **what exists**, **how to drive it**, **what usually lies**, and the **exact local proof command**.

---

## 1. `agent/` — CLI, Lifecycle Hooks, MCP Servers & `gild-agent-core`
- **What exists**: `gild` CLI (+ `agy-omo` compat shim), `omo-native` + `omo-bundle` plugins (31 agents, 41+23 skills, 13 MIT MCP servers, 5 hooks), Rust hot-path binary `crates/gild-agent-core` (+ `bin/agy-omo-core` live-reload symlink), git-backed `memfs`.
- **How to drive it**: Run `gild doctor`, `gild lanes audit`, `gild memory audit`, `gild loop verify`, or invoke MCP servers via stdio JSON-RPC in pytest.
- **What usually lies**:
  - Untracked new scripts are invisible to `install.py` (`git ls-files --cached`) until staged.
  - `log_redactor.py` and `statusline/statusline_log_redactor.py` drifting out of byte-identity.
  - Live-reload sessions caching `bin/agy-omo-core` if the symlink alias is dropped.
  - Stale manifest counts or static token budget bloat (`> 42,000` chars).
- **Local proof**:
  ```bash
  (cd agent && env PYTHONDONTWRITEBYTECODE=1 OMO_AI_ROOT=/nonexistent python3 -B -m pytest -q tests/test_doc_manifest_parity.py tests/test_public_repo_privacy_gate.py tests/test_agy_native_unification.py && python3 -B tests/quality_ast_gate.py plugins statusline install.py tests/quality_ast_gate.py)
  ```

## 2. `services/relay/` — E2EE v2 Relay, SSE Fanout & Probes
- **What exists**: Zero-dependency Node `>=22` E2EE v2 relay (`server/`, `host/`, `probes/`), SSE event stream, WebAuthn/HotL crypto verifier, `hc` mesh bridge.
- **How to drive it**: Local ephemeral HTTP/WS/SSE relay server in `node --test`, plus `python3 -B` direct invocation of `probes/*.py` and concatenated remote probe bundles.
- **What usually lies**:
  - Remote probe concatenation (`hc-bridge.mjs` / `providers/index.js`) breaking on `from __future__ import annotations` in non-first modules or `ImportError` fallbacks clobbering already-defined globals.
  - Relay and Desktop probe copies drifting out of byte-identity.
  - Plaintext E2EE bypasses or `open` auth mode accepting HotL mutations.
- **Local proof**:
  ```bash
  PYTHONDONTWRITEBYTECODE=1 node --test services/relay/tests/*.test.mjs
  ```

## 3. `apps/desktop/` — GPUI Operator Cockpit (`herdr-app` chat-layout)
- **What exists**: QuickJS-hosted GPUI chat-layout mod (`mods/chat-layout/`), Canvas Studio (`studio/`), 1:1 TypeScript pipeline (`src-ts/` -> `scripts/ts-build.mjs`), SWR/memoized inspector and status bar.
- **How to drive it**: `herdr-app check apps/desktop/mods/chat-layout`, `node --test apps/desktop/tests/*.test.mjs`, and `node apps/desktop/scripts/ts-build.mjs --check`.
- **What usually lies**:
  - Any `.js`/`.mjs`/`.py`/`.sh` file exceeding `250` pure LOC.
  - `perf-memo.js` missing a new inspector field so UI never re-renders on state updates.
  - Orchestration/retry logic sneaking into UI components instead of staying read-only.
- **Local proof**:
  ```bash
  PYTHONDONTWRITEBYTECODE=1 python3 -B scripts/enforce-guardrails.py && herdr-app check apps/desktop/mods/chat-layout && (cd apps/desktop && node --test tests/agy-probe.test.mjs)
  ```

## 4. `apps/mobile/` — Flutter Companion Cockpit
- **What exists**: Flutter iOS/iPadOS/Android companion (`lib/src/`): chat, voice, one-tap biometric HotL approval signing (`Secure Enclave` / `BiometricPrompt.CryptoObject`), alert/radar feed, and offline bundled Canvas Studio WebView over E2EE v2.
- **How to drive it**: `flutter analyze --no-pub` and `flutter test` widget/model suites (plus physical-device signing check before TestFlight).
- **What usually lies**:
  - Widget overflow on narrow (`360px`) drawer widths when adding new telemetry chips.
  - Accidentally committing signing secrets (`key.properties`, `*.keystore`, `*.p8`, `ExportOptions*.plist`) or flipping `ITSAppUsesNonExemptEncryption`.
- **Local proof**:
  ```bash
  (cd apps/mobile && flutter analyze --no-pub && flutter test test/capabilities_parity_test.dart)
  ```

## 5. Gild Canvas & HotL Biometric Approvals
- **What exists**: `gild-canvas-v1` store/compiler/evaluator (`canvas_*.py`), `omo-native_canvas` MCP, voice staged preview-diff (`.staged/`), Pause-and-Exit + independent `resume` lifecycle, and `node:crypto` WebAuthn/ECDSA/Ed25519 verifier.
- **How to drive it**: `gild canvas` CLI, `agent/tests/test_canvas_*.py`, `services/relay/tests/canvas-*.test.mjs`, `apps/desktop/tests/canvas-*.test.mjs`.
- **What usually lies**:
  - Voice patches mutating canonical `<slug>.json` instead of forcing `stageOnly=true`.
  - Duplicate or undercounted `pendingApprovalId` across run-level and multi-gate node-level pause records.
  - Scheduled runs bypassing `approval_gate`.
- **Local proof**:
  ```bash
  PYTHONDONTWRITEBYTECODE=1 node --test services/relay/tests/canvas-routes.test.mjs services/relay/tests/canvas-approval.test.mjs services/relay/tests/canvas-e2ee-dispatch.test.mjs
  ```

## 6. `core/gildd` — Local Rust Daemon
- **What exists**: Pure-Rust `gildd` / `gonowd` + `gild-probes` (`core/crates/`): Markdown/prompt render offload, bounded loopback WS, and Tier-2 OS maintenance scheduling.
- **How to drive it**: `cargo clippy` + `cargo test` + live `curl http://127.0.0.1:8787/api/health`.
- **What usually lies**:
  - Introducing `unsafe`, production `.unwrap()`/`.expect()`, or `openssl-sys` transitive deps.
  - Files in `core/crates/gonowd/src/` exceeding `250` pure LOC.
- **Local proof**:
  ```bash
  cargo clippy --manifest-path core/Cargo.toml --workspace --tests -- -D warnings && cargo test --manifest-path core/Cargo.toml --workspace
  ```

---

## Fast Parallel Sweep
Run multiple surfaces concurrently with error-focused folding and local SQLite FTS5 log indexing:
```bash
PYTHONDONTWRITEBYTECODE=1 python3 -B scripts/gild-check.py run --targets guardrails,agent-fast,relay
```
