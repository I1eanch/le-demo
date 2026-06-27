#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

# Load .env if present (auto-export with set -a)
if [ -f "$REPO_ROOT/.env" ]; then
  set -a
  source "$REPO_ROOT/.env"
  set +a
fi

# Derive REPO_OWNER and REPO_NAME from git remote
REMOTE_URL="$(git remote get-url origin 2>/dev/null || echo "")"
if [[ "$REMOTE_URL" =~ github\.com[:/]([^/]+)/([^/.]+)(\.git)?$ ]]; then
  REPO_OWNER="${BASH_REMATCH[1]}"
  REPO_NAME="${BASH_REMATCH[2]}"
fi
DEFAULT_BRANCH="${DEFAULT_BRANCH:-$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo "main")}"

export REPO_OWNER="${REPO_OWNER:-epro}"
export REPO_NAME="${REPO_NAME:-le-demo-2}"
export DEFAULT_BRANCH="${DEFAULT_BRANCH:-main}"
export DEMO_MODE

# Defaults
DEMO_MODE="${DEMO_MODE:-false}"
MCP_TEMPLATE="$REPO_ROOT/.omp/mcp.json.template"
MCP_CONFIG="$REPO_ROOT/.omp/mcp.json"
MCP_BACKUP="$REPO_ROOT/.omp/mcp.json.bak"

# Ensure required directories exist
mkdir -p "$REPO_ROOT/state" "$REPO_ROOT/fixtures"

# Initialize state file if missing
if [ ! -f "$REPO_ROOT/state/loop-state.md" ]; then
  cat > "$REPO_ROOT/state/loop-state.md" << 'STATEEOF'
# Loop State

## Completed

## Failures

## In Progress
STATEEOF
fi

cleanup() {
  # Restore original MCP config if we backed it up
  if [ -f "$MCP_BACKUP" ]; then
    mv "$MCP_BACKUP" "$MCP_CONFIG"
  fi
}
trap cleanup EXIT


if [ "$DEMO_MODE" = "true" ]; then
  echo "============================================"
  echo " DEMO MODE"
  echo " Using local fixtures, no GitHub network calls."
  echo "============================================"

  # Backup and replace MCP config with empty one so GitHub server doesn't load
  if [ -f "$MCP_CONFIG" ]; then
    cp "$MCP_CONFIG" "$MCP_BACKUP"
  fi
  echo '{"mcpServers":{}}' > "$MCP_CONFIG"

  export GITHUB_PERSONAL_ACCESS_TOKEN="demo-stub-token"
else
  # Resolve GITHUB_PERSONAL_ACCESS_TOKEN from env (sourced from .env or shell)
  TOKEN="${GITHUB_PERSONAL_ACCESS_TOKEN:-}"
  if [ -z "$TOKEN" ]; then
    echo "ERROR: GITHUB_PERSONAL_ACCESS_TOKEN is not set."
    echo "  Add it to .env (see .env.example) or export it."
    echo "  Or run with DEMO_MODE=true for a dry run."
    exit 1
  fi

  # Backup current mcp.json if it exists
  if [ -f "$MCP_CONFIG" ]; then
    cp "$MCP_CONFIG" "$MCP_BACKUP"
  fi

  # Generate mcp.json from template, injecting the actual token
  # This ensures omp gets the resolved value regardless of ${...} support
  if [ -f "$MCP_TEMPLATE" ]; then
    sed "s/\${GITHUB_PERSONAL_ACCESS_TOKEN}/$TOKEN/g" "$MCP_TEMPLATE" > "$MCP_CONFIG"
  else
    echo "ERROR: $MCP_TEMPLATE not found."
    exit 1
  fi
fi

cd "$REPO_ROOT"
echo ""
echo "Starting loop orchestrator..."
echo "============================================"
exec omp -p --auto-approve \
  --cwd "$REPO_ROOT" \
  "Use /skill:loop-demo to run the full loop – discover work, delegate to maker and checker, and act on the result."
