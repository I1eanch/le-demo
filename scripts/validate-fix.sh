#!/usr/bin/env bash
set -euo pipefail
# Usage: scripts/validate-fix.sh <worktree-dir> <issue-key> <acceptance-criterion>
WORKTREE="$1"
ISSUE_KEY="$2"
CRITERION="$3"

cd "$WORKTREE/demo-app"
FAILURES=()

# Rule 1: npm test passes
if ! npm test -- --run 2>/dev/null; then
  FAILURES+=("TEST_FAILURE: npm test exited non-zero")
fi

# Rule 2: npm run build passes
if ! npm run build 2>/dev/null; then
  FAILURES+=("BUILD_FAILURE: npm run build exited non-zero")
fi

# Rule 3: calculator.ts contains correct implementation (a + b)
if ! grep -q "a + b" src/calculator.ts && ! grep -q "a+b" src/calculator.ts; then
  FAILURES+=("IMPLEMENTATION_WRONG: src/calculator.ts does not use a+b")
fi

# Determine main repo path (the repo this script lives in)
MAIN_REPO_GIT_DIR="$(cd "$(dirname "$0")/.." && pwd)/.git"

# Rule 4: acceptance criterion is met (sourced from the issue)
if [ -n "$CRITERION" ] && [ "$CRITERION" != "none" ]; then
  CRITERION_FOUND=false
  # Try diff against main branch in the main repo
  if git --git-dir="$MAIN_REPO_GIT_DIR" diff main -- "$WORKTREE/demo-app/src/calculator.ts" 2>/dev/null | grep -q "$CRITERION"; then
    CRITERION_FOUND=true
  fi
  # If that fails, try diff against ORIG_HEAD
  if [ "$CRITERION_FOUND" = false ]; then
    if git --git-dir="$WORKTREE/.git" diff ORIG_HEAD 2>/dev/null | grep -q "$CRITERION"; then
      CRITERION_FOUND=true
    fi
  fi
  # Fallback: check file content directly for the criterion
  if [ "$CRITERION_FOUND" = false ]; then
    if grep -q "$CRITERION" "$WORKTREE/demo-app/src/calculator.ts" 2>/dev/null; then
      CRITERION_FOUND=true
    fi
  fi
  if [ "$CRITERION_FOUND" = false ]; then
    FAILURES+=("CRITERION_MISSING: acceptance criterion not satisfied")
  else
    : # criterion met
  fi
fi

# Output
if [ ${#FAILURES[@]} -eq 0 ]; then
  echo "VALIDATION_RESULT: PASS"
  echo "RULES_PASSED: All rules passed"
  exit 0
else
  echo "VALIDATION_RESULT: FAIL"
  echo "FAILURES:"
  for f in "${FAILURES[@]}"; do echo "  - $f"; done
  exit 1
fi
