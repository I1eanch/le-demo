#!/usr/bin/env bash
set -euo pipefail

WORKTREE="$(cd "$1" && pwd)"
TASK_FILE="$2"
FAILURES=()

cd "$WORKTREE/demo-app"
if ! npm test -- --run --cache=false; then
  FAILURES+=("TEST_FAILURE: npm test exited non-zero")
fi
if ! npm run build; then
  FAILURES+=("BUILD_FAILURE: npm run build exited non-zero")
fi
criterion="$(node -e "const task = require(process.argv[1]); process.stdout.write(task.acceptanceCriteria[0] ?? '')" "$TASK_FILE")"
if [ -n "$criterion" ] && ! grep -Fq "$criterion" src/calculator.ts; then
  FAILURES+=("CRITERION_MISSING: acceptance criterion not satisfied")
fi
if [ "${#FAILURES[@]}" -eq 0 ]; then
  echo "VALIDATION_RESULT: PASS"
  echo "RULES_PASSED: All rules passed"
else
  echo "VALIDATION_RESULT: FAIL"
  printf '%s\n' "FAILURES:"
  printf '  - %s\n' "${FAILURES[@]}"
  exit 1
fi
