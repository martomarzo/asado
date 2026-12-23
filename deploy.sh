#!/usr/bin/env bash
# Auto-deploy: test the latest main and, only if it passes, redeploy what changed.
# Runs on the Docker VM via asado-deploy.timer (systemd) every minute.
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$REPO_DIR"
FAILED_FILE="$REPO_DIR/.git/asado-failed-commit"     # don't retest a bad commit every minute
PENDING_FILE="$REPO_DIR/.git/asado-rebuild-pending"  # a rebuild that didn't finish is retried

git fetch --quiet origin main
BEFORE="$(git rev-parse HEAD)"
AFTER="$(git rev-parse origin/main)"

rebuild() {
  echo "[asado-deploy] rebuilding + restarting containers"
  ( cd api && docker compose up -d --build )
  rm -f "$PENDING_FILE"
}

if [ "$BEFORE" = "$AFTER" ]; then
  if [ -e "$PENDING_FILE" ]; then rebuild; fi
  exit 0   # nothing new, stay quiet
fi
if [ "$(cat "$FAILED_FILE" 2>/dev/null || true)" = "$AFTER" ]; then exit 0; fi

# Only move forward: a rewritten history is refused rather than deployed.
if ! git merge-base --is-ancestor "$BEFORE" "$AFTER"; then
  echo "[asado-deploy] origin/main was rewritten; not deploying $AFTER" >&2
  echo "$AFTER" > "$FAILED_FILE"
  exit 1
fi

echo "[asado-deploy] $(date -Is): $BEFORE -> $AFTER"
CHANGED="$(git diff --name-only "$BEFORE" "$AFTER")"
echo "[asado-deploy] changed files:"; echo "$CHANGED" | sed 's/^/  /'

if echo "$CHANGED" | grep -qE '^(api|web)/'; then
  TMP="$(mktemp -d)"
  trap 'rm -rf "$TMP"' EXIT
  git archive "$AFTER" | tar -x -C "$TMP"
  echo "[asado-deploy] running tests"
  if ! docker build --quiet -f "$TMP/api/Dockerfile.test" "$TMP" >/dev/null; then
    echo "[asado-deploy] tests failed; the running version stays" >&2
    echo "[asado-deploy] after a network problem, delete $FAILED_FILE to retry" >&2
    echo "$AFTER" > "$FAILED_FILE"
    exit 1
  fi
fi

# api/ is baked into the image, so changes there need a rebuild (the container
# updates the tables itself when it starts). web/ is mounted and served live.
if echo "$CHANGED" | grep -qE '^api/'; then touch "$PENDING_FILE"; fi

# Move the working tree to the new commit (untracked api/.env is preserved).
git reset --hard --quiet "$AFTER"
if [ -e "$PENDING_FILE" ]; then rebuild; fi

echo "[asado-deploy] done"
