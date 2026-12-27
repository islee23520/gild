#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REMOTE_URL="${HERDR_DESKTOP_MIRROR_URL:-https://github.com/islee23520/herdr-chat-layout.git}"
TARGET_BRANCH="${HERDR_DESKTOP_MIRROR_BRANCH:-main}"
DRY_RUN=1
DO_PUSH=0

usage() {
  cat <<'EOF'
Usage: scripts/mirror-desktop.sh [--dry-run] [--push] [--remote <url>] [--branch <name>]

Splits `apps/desktop` using `git subtree split`, verifies neutrality/LOC hygiene
and unit tests on an isolated checkout of the split commit, and optionally pushes
to the public `herdr-chat-layout` mirror repository.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) DRY_RUN=1; DO_PUSH=0; shift ;;
    --push) DRY_RUN=0; DO_PUSH=1; shift ;;
    --remote) REMOTE_URL="$2"; shift 2 ;;
    --branch) TARGET_BRANCH="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown arg: $1" >&2; usage >&2; exit 2 ;;
  esac
done

cd "$REPO_ROOT"

if [[ -n "$(git status --porcelain -- apps/desktop)" ]]; then
  echo "Refusing to mirror: uncommitted changes in apps/desktop" >&2
  exit 1
fi

SPLIT_SHA="$(git subtree split --prefix=apps/desktop HEAD)"
echo "split_sha=$SPLIT_SHA"

TMP_DIR="$(mktemp -d)"
cleanup() {
  git -C "$REPO_ROOT" worktree remove --force "$TMP_DIR/mirror" >/dev/null 2>&1 || true
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

git worktree add --detach -q "$TMP_DIR/mirror" "$SPLIT_SHA"

(cd "$TMP_DIR/mirror" && PYTHONDONTWRITEBYTECODE=1 node --test tests/*.test.mjs >/dev/null)
echo "desktop_tests=PASS"

if command -v repo-hygiene-gate >/dev/null 2>&1; then
  repo-hygiene-gate --repo "$TMP_DIR/mirror"
else
  echo "repo-hygiene-gate not installed; skipping local hygiene gate" >&2
fi

if [[ "$DO_PUSH" -eq 1 ]]; then
  git push "$REMOTE_URL" "${SPLIT_SHA}:refs/heads/${TARGET_BRANCH}"
  echo "mirror_pushed=${REMOTE_URL}#${TARGET_BRANCH} (${SPLIT_SHA})"
else
  echo "dry_run=OK target=${REMOTE_URL}#${TARGET_BRANCH} split_sha=${SPLIT_SHA}"
fi
