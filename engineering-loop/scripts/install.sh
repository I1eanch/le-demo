#!/usr/bin/env bash
set -euo pipefail

PACKAGE_DIR="$(cd "$(dirname "$0")/.." && pwd)"
TARGET="$HOME/.omp/agent"
FORCE=false
[ "${1:-}" = "--force" ] && FORCE=true
VERSION="$(cat "$PACKAGE_DIR/VERSION")"
MARKER="$TARGET/engineering-loop.version"
PREVIOUS_VERSION="$(cat "$MARKER" 2>/dev/null || true)"

if [ -f "$MARKER" ] && [ "$(cat "$MARKER")" = "$VERSION" ]; then
  echo "engineering-loop $VERSION already installed"
  exit 0
fi

install_file() {
  local source="$1" target="$2"
  mkdir -p "$(dirname "$target")"
  if [ -e "$target" ] && ! cmp -s "$source" "$target"; then
    if [ "$FORCE" = false ]; then
      echo "Refusing to overwrite $target; rerun with --force" >&2
      exit 1
    fi
    cp "$target" "$target.backup.$(date +%Y%m%d%H%M%S)"
  fi
  cp "$source" "$target"
}

install_file "$PACKAGE_DIR/skills/engineering-loop/SKILL.md" "$TARGET/skills/engineering-loop/SKILL.md"
install_file "$PACKAGE_DIR/skills/engineering-loop/bin/loopctl.mjs" "$TARGET/skills/engineering-loop/bin/loopctl.mjs"
install_file "$PACKAGE_DIR/tools/loop-validate.js" "$TARGET/tools/loop-validate.js"
install_file "$PACKAGE_DIR/agents/loop-maker.md" "$TARGET/agents/loop-maker.md"
install_file "$PACKAGE_DIR/agents/loop-checker.md" "$TARGET/agents/loop-checker.md"
if [[ "$PREVIOUS_VERSION" == 0.1.* ]]; then
  rm -f "$TARGET/tools/loop-validate.mjs"
fi
printf '%s\n' "$VERSION" > "$MARKER"
echo "Installed engineering-loop $VERSION"
