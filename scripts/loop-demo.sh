#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
FIXTURE="$REPO_ROOT/fixtures/demo-issues.json"
RUNTIME="$REPO_ROOT/.omp/runtime/engineering-loop"

if [ "${DEMO_MODE:-}" != "true" ]; then
  echo "ERROR: This launcher is offline-only. Run with DEMO_MODE=true." >&2
  exit 1
fi

mkdir -p "$RUNTIME"
TASK_FILE="$RUNTIME/demo-task.json"
node -e '
const fs = require("fs");
const issue = JSON.parse(fs.readFileSync(process.argv[1], "utf8"))[0];
fs.writeFileSync(process.argv[2], JSON.stringify({
  id: issue.key,
  title: issue.summary,
  body: issue.description,
  acceptanceCriteria: [issue.acceptance_criterion],
  sourceUrl: "fixture://demo-issues.json",
  allowedPaths: ["demo-app/src/calculator.ts"]
}, null, 2) + "\n");
' "$FIXTURE" "$TASK_FILE"

exec omp -p --auto-approve --cwd "$REPO_ROOT" \
  "/skill:engineering-loop Use task JSON at $TASK_FILE and return the verified branch and commit SHA."
