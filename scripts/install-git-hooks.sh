#!/usr/bin/env bash
# 6.29 (DEV-023/SEC-009): install the committed, zero-dependency git hooks.
# Run once per clone:  bash scripts/install-git-hooks.sh
set -euo pipefail

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ROOT_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)

cd "$ROOT_DIR"
git rev-parse --git-dir >/dev/null 2>&1 || { echo "not a git repository" >&2; exit 1; }
[ -f .githooks/pre-commit ] || { echo ".githooks/pre-commit is missing" >&2; exit 1; }

git config core.hooksPath .githooks
chmod +x .githooks/pre-commit 2>/dev/null || true
echo "git hooks installed: core.hooksPath=.githooks (pre-commit secret scan)"
