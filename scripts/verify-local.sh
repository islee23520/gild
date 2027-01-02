#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

export PYTHONDONTWRITEBYTECODE=1

RUN_CORE=1
RUN_MOBILE=0
for arg in "$@"; do
  case "$arg" in
    --quick|--no-core) RUN_CORE=0 ;;
    --mobile|--all) RUN_MOBILE=1 ;;
    -h|--help)
      echo "Usage: bash scripts/verify-local.sh [--quick|--no-core] [--mobile|--all]"
      exit 0
      ;;
  esac
done

echo "==> [1/4] Desktop unit tests"
(cd "$ROOT/apps/desktop" && node --test tests/*.test.mjs)

echo "==> [2/4] Monorepo deterministic guardrails (<=250 pure LOC, probe parity, secrets, bytecode)"
python3 -B "$ROOT/scripts/enforce-guardrails.py"

if [ "$RUN_CORE" = "1" ]; then
  echo "==> [3/4] Rust core clippy, tests & release build"
  cargo clippy --manifest-path core/Cargo.toml --workspace --tests -- -D warnings
  cargo test --manifest-path core/Cargo.toml -p gild-crypto -p gild-dori -p gild-omarchy -p gild-probes -p gildd
  cargo build --release --manifest-path core/Cargo.toml --bin gildd
else
  echo "==> [3/4] Rust core skipped (--quick)"
fi

echo "==> [4/4] Relay + web + live gildd E2E tests"
node --test services/relay/tests/*.test.mjs

if [ "$RUN_MOBILE" = "1" ]; then
  if command -v flutter >/dev/null 2>&1; then
    echo "==> [Mobile] Flutter analyze & test"
    (cd "$ROOT/apps/mobile" && flutter analyze --no-pub && flutter test)
  else
    echo "==> [Mobile] flutter CLI not found on this machine; run on a Flutter host"
    exit 1
  fi
fi

echo "ALL LOCAL CHECKS PASSED"
