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

echo "==> [2/4] Desktop <=250 pure LOC & bytecode hygiene"
python3 -B - <<'PY'
import pathlib, sys

root = pathlib.Path("apps/desktop/mods/chat-layout")
bad = []
for p in sorted(root.rglob("*")):
    if p.suffix not in {".js", ".mjs", ".py", ".sh"} or not p.is_file():
        continue
    lines = [l.strip() for l in p.read_text(encoding="utf-8").splitlines()]
    pure = [l for l in lines if l and not l.startswith(("//", "#", "/*", "*"))]
    if len(pure) > 250:
        bad.append((str(p), len(pure)))
if bad:
    for path_s, cnt in bad:
        print(f"LOC limit exceeded: {path_s} ({cnt} > 250)")
    sys.exit(1)

pyc = [str(p) for p in pathlib.Path(".").rglob("*.pyc") if ".git" not in p.parts]
if pyc:
    print(f"Bytecode artifacts found: {pyc[:5]}")
    sys.exit(1)

print("Desktop pure LOC & bytecode check passed")
PY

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
