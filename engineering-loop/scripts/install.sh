#!/usr/bin/env bash
set -euo pipefail

PACKAGE_DIR="$(cd "$(dirname "$0")/.." && pwd)"
TARGET="$HOME/.omp/agent"
FORCE=false
if [ "$#" -gt 1 ] || { [ "$#" -eq 1 ] && [ "$1" != "--force" ]; }; then
  echo "Usage: $0 [--force]" >&2
  exit 1
fi
[ "${1:-}" = "--force" ] && FORCE=true
VERSION="$(cat "$PACKAGE_DIR/VERSION")"
MARKER="$TARGET/engineering-loop.version"

assert_safe_path() {
  local target="$1" current
  case "$target" in
    "$HOME"/*) ;;
    *)
      echo "Refusing path outside HOME: $target" >&2
      exit 1
      ;;
  esac
  current="$target"
  while [ "$current" != "$HOME" ]; do
    if [ -L "$current" ]; then
      echo "Refusing symlinked install path: $current" >&2
      exit 1
    fi
    if [ -e "$current" ] && [ "$current" != "$target" ] && [ ! -d "$current" ]; then
      echo "Refusing non-directory install ancestor: $current" >&2
      exit 1
    fi
    current="$(dirname "$current")"
  done
  if [ -e "$target" ] && [ ! -f "$target" ]; then
    echo "Refusing non-regular install target: $target" >&2
    exit 1
  fi
}

assert_safe_path "$MARKER"
PREVIOUS_VERSION="$(cat "$MARKER" 2>/dev/null || true)"
if [ -f "$MARKER" ] && [ "$PREVIOUS_VERSION" = "$VERSION" ]; then
  echo "engineering-loop $VERSION already installed"
  exit 0
fi

preflight_file() {
  local source="$1" target="$2"
  if [ ! -f "$source" ]; then
    echo "Missing package file: $source" >&2
    exit 1
  fi
  assert_safe_path "$target"
  if [ -e "$target" ] && ! cmp -s "$source" "$target" && [ "$FORCE" = false ]; then
    echo "Refusing to overwrite $target; rerun with --force" >&2
    exit 1
  fi
}

unique_backup() {
  local target="$1" stamp candidate sequence
  stamp="$(date +%Y%m%d%H%M%S)"
  candidate="$target.backup.$stamp"
  sequence=1
  while [ -e "$candidate" ] || [ -L "$candidate" ]; do
    candidate="$target.backup.$stamp.$sequence"
    sequence=$((sequence + 1))
  done
  printf '%s\n' "$candidate"
}

install_file() {
  local source="$1" target="$2" parent backup stage_dir
  parent="$(dirname "$target")"
  mkdir -p "$parent"
  assert_safe_path "$target"
  if [ -e "$target" ] && ! cmp -s "$source" "$target" && [ "$FORCE" = true ]; then
    backup="$(unique_backup "$target")"
    cp -p "$target" "$backup"
  fi
  stage_dir="$(mktemp -d "$parent/.engineering-loop-install.XXXXXX")"
  if ! cp "$source" "$stage_dir/payload"; then
    rm -rf "$stage_dir"
    return 1
  fi
  if ! mv -f "$stage_dir/payload" "$target"; then
    rm -rf "$stage_dir"
    return 1
  fi
  rmdir "$stage_dir"
}

obsolete=""
if [[ "$PREVIOUS_VERSION" == 0.1.* ]]; then
  obsolete="$TARGET/tools/loop-validate.mjs"
  assert_safe_path "$obsolete"
fi

preflight_file "$PACKAGE_DIR/skills/engineering-loop/SKILL.md" "$TARGET/skills/engineering-loop/SKILL.md"
preflight_file "$PACKAGE_DIR/skills/engineering-loop/bin/loopctl.mjs" "$TARGET/skills/engineering-loop/bin/loopctl.mjs"
preflight_file "$PACKAGE_DIR/skills/engineering-loop-bootstrap/SKILL.md" "$TARGET/skills/engineering-loop-bootstrap/SKILL.md"
preflight_file "$PACKAGE_DIR/skills/engineering-loop-bootstrap/bin/loop-bootstrap.mjs" "$TARGET/skills/engineering-loop-bootstrap/bin/loop-bootstrap.mjs"
preflight_file "$PACKAGE_DIR/tools/loop-validate.js" "$TARGET/tools/loop-validate.js"
preflight_file "$PACKAGE_DIR/agents/loop-maker.md" "$TARGET/agents/loop-maker.md"
preflight_file "$PACKAGE_DIR/agents/loop-checker.md" "$TARGET/agents/loop-checker.md"

install_file "$PACKAGE_DIR/skills/engineering-loop/SKILL.md" "$TARGET/skills/engineering-loop/SKILL.md"
install_file "$PACKAGE_DIR/skills/engineering-loop/bin/loopctl.mjs" "$TARGET/skills/engineering-loop/bin/loopctl.mjs"
install_file "$PACKAGE_DIR/skills/engineering-loop-bootstrap/SKILL.md" "$TARGET/skills/engineering-loop-bootstrap/SKILL.md"
install_file "$PACKAGE_DIR/skills/engineering-loop-bootstrap/bin/loop-bootstrap.mjs" "$TARGET/skills/engineering-loop-bootstrap/bin/loop-bootstrap.mjs"
install_file "$PACKAGE_DIR/tools/loop-validate.js" "$TARGET/tools/loop-validate.js"
install_file "$PACKAGE_DIR/agents/loop-maker.md" "$TARGET/agents/loop-maker.md"
install_file "$PACKAGE_DIR/agents/loop-checker.md" "$TARGET/agents/loop-checker.md"
if [ -n "$obsolete" ]; then
  rm -f "$obsolete"
fi
mkdir -p "$TARGET"
marker_tmp="$(mktemp "$TARGET/.engineering-loop.version.XXXXXX")"
printf '%s\n' "$VERSION" > "$marker_tmp"
mv -f "$marker_tmp" "$MARKER"
echo "Installed engineering-loop $VERSION"
