#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LOCAL_BIN="${XDG_BIN_HOME:-$HOME/.local/bin}"
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/gstack"
UNINSTALL=0
CHECK_ONLY=0
TARGET_DIR=""

usage() {
  cat <<'EOF'
Usage: ./install.sh [--target <t3c-agy-config-dir>] [--check] [--uninstall]

Installs gstack exclusively into T3 Code's Antigravity provider plugin directory
(keeping global ~/.gemini/config/plugins untouched and copying plugin files so
symlinked workspace boundaries never block SKILL.md reads), links native
TypeScript CLI helpers into ~/.local/bin, and seeds + validates
~/.config/gstack/models.json.

Options:
  --target <dir>  Explicit T3 Code Antigravity config directory
  --check         Verify plugin install, isolation, Node >= 22.18, PATH, and models.json schema
  --uninstall     Remove installed plugin files and CLI symlinks (preserves ~/.config/gstack/models.json)
  -h, --help      Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --uninstall)
      UNINSTALL=1
      shift
      ;;
    --check)
      CHECK_ONLY=1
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

check_node_version() {
  if ! command -v node >/dev/null 2>&1; then
    echo "Error: node is required (>= 22.18.0 for native TypeScript execution)." >&2
    exit 1
  fi
  if ! node -e '
    const [maj, min] = process.versions.node.split(".").map(Number);
    if (maj < 22 || (maj === 22 && min < 18)) {
      console.error("Error: Node " + process.versions.node + " is too old; need >= 22.18.0 for native .ts execution.");
      process.exit(1);
    }
  '; then
    exit 1
  fi
}

validate_models_json() {
  local file="$1"
  [[ -f "$file" ]] || { echo "Error: missing models config: $file" >&2; return 1; }
  node -e '
    const fs = require("node:fs");
    const file = process.argv[1];
    let cfg;
    try {
      cfg = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (e) {
      console.error("Invalid JSON in " + file + ": " + e.message);
      process.exit(1);
    }
    if (!cfg || cfg.version !== 1 || !cfg.roles || typeof cfg.roles !== "object") {
      console.error("Invalid " + file + ": expected { version: 1, roles: { ... } }");
      process.exit(1);
    }
    const checkEntry = (entry, name) => {
      if (!entry || typeof entry !== "object") {
        console.error("Invalid role " + name + " in " + file);
        process.exit(1);
      }
      if (typeof entry.providerInstanceId !== "string" || !entry.providerInstanceId) {
        console.error("Missing providerInstanceId for roles." + name + " in " + file);
        process.exit(1);
      }
      if (typeof entry.model !== "string" || !entry.model) {
        console.error("Missing model for roles." + name + " in " + file);
        process.exit(1);
      }
      if (!entry.options || typeof entry.options !== "object" || Array.isArray(entry.options)) {
        console.error("Expected options object for roles." + name + " in " + file);
        process.exit(1);
      }
      if (entry.providerInstanceId === "antigravity" && Object.prototype.hasOwnProperty.call(entry.options, "reasoningEffort")) {
        console.error("Invalid option \"reasoningEffort\" for antigravity role roles." + name + " in " + file + "; use \"thought_level\".");
        process.exit(1);
      }
    };
    for (const r of ["lead", "investigator", "uiArchitect", "builder", "visualCritic", "auditor"]) {
      checkEntry(cfg.roles[r], r);
    }
    if (!Array.isArray(cfg.roles.reviewer) || cfg.roles.reviewer.length === 0) {
      console.error("Expected non-empty roles.reviewer array in " + file);
      process.exit(1);
    }
    cfg.roles.reviewer.forEach((e, i) => checkEntry(e, "reviewer[" + i + "]"));
  ' "$file"
}

warn_if_missing_from_path() {
  case ":$PATH:" in
    *":$LOCAL_BIN:"*) ;;
    *)
      echo "Warning: $LOCAL_BIN is not in PATH. Add to your shell profile:" >&2
      echo "  export PATH=\"\$HOME/.local/bin:\$PATH\"" >&2
      ;;
  esac
}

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

sync_plugin_dir() {
  local dest="$1"
  [[ "$dest" == */plugins/gstack ]] || {
    echo "Refusing unexpected plugin destination: $dest" >&2
    exit 1
  }
  if [[ -L "$dest" ]]; then
    rm -f "$dest"
  elif [[ -d "$dest" ]]; then
    rm -rf "$dest"
  fi
  mkdir -p "$dest"
  cp -R "$REPO_DIR/plugin.json" "$REPO_DIR/rules" "$REPO_DIR/skills" "$REPO_DIR/templates" "$dest/"
}

if [[ "$UNINSTALL" -eq 1 ]]; then
  for cfg in "${TARGETS[@]}"; do
    dest="$cfg/plugins/gstack"
    if [[ -L "$dest" ]]; then
      rm -f "$dest"
      echo "Removed plugin symlink: $dest"
    elif [[ -d "$dest" && -f "$dest/plugin.json" ]]; then
      rm -rf "$dest"
      echo "Removed plugin dir: $dest"
    fi
  done
  for bin in gstack-annotate gstack-digest; do
    if [[ -L "$LOCAL_BIN/$bin" ]]; then
      rm -f "$LOCAL_BIN/$bin"
      echo "Removed CLI symlink: $LOCAL_BIN/$bin"
    fi
  done
  echo "Uninstalled gstack files and links (preserved $CONFIG_DIR/models.json)."
  exit 0
fi

check_node_version

if [[ "$CHECK_ONLY" -eq 1 ]]; then
  failures=0
  for cfg in "${TARGETS[@]}"; do
    dest="$cfg/plugins/gstack"
    if [[ -L "$dest" ]]; then
      echo "LEGACY plugin symlink (re-run ./install.sh to sync non-symlinked copy): $dest" >&2
      failures=$((failures + 1))
    elif [[ -d "$dest" && -f "$dest/plugin.json" && -f "$dest/rules/AGENTS.md" && -d "$dest/skills" ]]; then
      echo "OK plugin install: $dest"
    else
      echo "MISSING plugin install: $dest" >&2
      failures=$((failures + 1))
    fi
  done

  if [[ -e "$HOME/.gemini/config/plugins/gstack" ]]; then
    echo "WARN global AGY plugin pollution: $HOME/.gemini/config/plugins/gstack exists" >&2
    failures=$((failures + 1))
  else
    echo "OK isolation: global AGY plugins dir untouched"
  fi

  for bin in gstack-annotate gstack-digest; do
    if [[ -x "$LOCAL_BIN/$bin" ]] && "$LOCAL_BIN/$bin" --help >/dev/null 2>&1; then
      echo "OK CLI: $LOCAL_BIN/$bin"
    else
      echo "FAILED CLI: $LOCAL_BIN/$bin" >&2
      failures=$((failures + 1))
    fi
  done

  if validate_models_json "$CONFIG_DIR/models.json"; then
    echo "OK schema: $CONFIG_DIR/models.json"
  else
    failures=$((failures + 1))
  fi

  warn_if_missing_from_path
  [[ "$failures" -eq 0 ]] || exit 1
  echo "All gstack checks passed."
  exit 0
fi

chmod +x "$REPO_DIR/bin/gstack-annotate.ts" "$REPO_DIR/bin/gstack-digest.ts" "$REPO_DIR/install.sh"

for cfg in "${TARGETS[@]}"; do
  mkdir -p "$cfg/plugins"
  dest="$cfg/plugins/gstack"
  sync_plugin_dir "$dest"
  echo "Synced plugin: $dest <- $REPO_DIR"
done

mkdir -p "$LOCAL_BIN"
ln -sfn "$REPO_DIR/bin/gstack-annotate.ts" "$LOCAL_BIN/gstack-annotate"
ln -sfn "$REPO_DIR/bin/gstack-digest.ts" "$LOCAL_BIN/gstack-digest"
echo "Linked CLIs: $LOCAL_BIN/gstack-annotate, $LOCAL_BIN/gstack-digest"

mkdir -p "$CONFIG_DIR"
if [[ ! -f "$CONFIG_DIR/models.json" ]]; then
  cp "$REPO_DIR/templates/models.json" "$CONFIG_DIR/models.json"
  echo "Seeded model roster: $CONFIG_DIR/models.json"
else
  echo "Kept existing model roster: $CONFIG_DIR/models.json"
fi

validate_models_json "$CONFIG_DIR/models.json"
echo "Validated model roster: $CONFIG_DIR/models.json"
warn_if_missing_from_path
