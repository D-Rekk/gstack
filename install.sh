#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LOCAL_BIN="${XDG_BIN_HOME:-$HOME/.local/bin}"
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/gstack"
UNINSTALL=0
TARGET_DIR=""

usage() {
  cat <<'EOF'
Usage: ./install.sh [--target <t3c-agy-config-dir>] [--uninstall]

Installs gstack exclusively into T3 Code's Antigravity provider plugin directory
(keeping global ~/.gemini/config/plugins untouched), links CLI helpers into
~/.local/bin, and seeds ~/.config/gstack/models.json if missing.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --uninstall)
      UNINSTALL=1
      shift
      ;;
    --target)
      TARGET_DIR="${2:-}"
      [[ -n "$TARGET_DIR" ]] || { echo "Missing path after --target" >&2; exit 1; }
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

chmod +x "$REPO_DIR/bin/gstack-annotate.mjs" "$REPO_DIR/bin/gstack-digest.mjs" "$REPO_DIR/install.sh"

discover_targets() {
  if [[ -n "$TARGET_DIR" ]]; then
    echo "$TARGET_DIR"
    return
  fi

  local base
  for base in \
    "$HOME/.t3/userdata/providers/antigravity" \
    "${XDG_DATA_HOME:-$HOME/.local/share}/t3/userdata/providers/antigravity" \
    "${XDG_CONFIG_HOME:-$HOME/.config}/t3/userdata/providers/antigravity"; do
    if [[ -d "$base" ]]; then
      local cfg
      for cfg in "$base"/*/config; do
        [[ -d "$cfg" ]] && echo "$cfg"
      done
    fi
  done
}

TARGETS=()
while IFS= read -r line; do
  [[ -n "$line" ]] && TARGETS+=("$line")
done < <(discover_targets)

if [[ ${#TARGETS[@]} -eq 0 ]]; then
  echo "No T3 Code Antigravity config directory found under \$HOME/.t3/userdata/providers/antigravity." >&2
  echo "Pass --target <config-dir> explicitly if installed in a custom location." >&2
  exit 1
fi

if [[ "$UNINSTALL" -eq 1 ]]; then
  for cfg in "${TARGETS[@]}"; do
    dest="$cfg/plugins/gstack"
    if [[ -L "$dest" ]]; then
      rm -f "$dest"
      echo "Removed plugin symlink: $dest"
    fi
  done
  for bin in gstack-annotate gstack-digest; do
    if [[ -L "$LOCAL_BIN/$bin" ]]; then
      rm -f "$LOCAL_BIN/$bin"
      echo "Removed CLI symlink: $LOCAL_BIN/$bin"
    fi
  done
  echo "Uninstalled gstack links (preserved $CONFIG_DIR/models.json)."
  exit 0
fi

for cfg in "${TARGETS[@]}"; do
  mkdir -p "$cfg/plugins"
  dest="$cfg/plugins/gstack"
  ln -sfn "$REPO_DIR" "$dest"
  echo "Linked plugin: $dest -> $REPO_DIR"
done

mkdir -p "$LOCAL_BIN"
ln -sfn "$REPO_DIR/bin/gstack-annotate.mjs" "$LOCAL_BIN/gstack-annotate"
ln -sfn "$REPO_DIR/bin/gstack-digest.mjs" "$LOCAL_BIN/gstack-digest"
echo "Linked CLIs: $LOCAL_BIN/gstack-annotate, $LOCAL_BIN/gstack-digest"

mkdir -p "$CONFIG_DIR"
if [[ ! -f "$CONFIG_DIR/models.json" ]]; then
  cp "$REPO_DIR/templates/models.json" "$CONFIG_DIR/models.json"
  echo "Seeded model roster: $CONFIG_DIR/models.json"
else
  echo "Kept existing model roster: $CONFIG_DIR/models.json"
fi
