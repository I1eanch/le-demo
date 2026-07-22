#!/usr/bin/env bash
set -euo pipefail

WORKTREE="$(cd "$1" && pwd)"
cd "$WORKTREE/demo-app"
npm ci
