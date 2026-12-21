#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VAULT_PATH="${1:-${OBSIDIAN_VAULT:-$HOME/obsidian_vault}}"

if [[ ! -d "$VAULT_PATH/.obsidian" ]]; then
  echo "Error: '$VAULT_PATH/.obsidian' does not exist." >&2
  echo "Usage: ./scripts/install.sh /path/to/your/obsidian/vault" >&2
  exit 1
fi

echo "==> Building and deploying Shakthi into: $VAULT_PATH"
OBSIDIAN_VAULT="$VAULT_PATH" npm --prefix "$ROOT_DIR" run deploy

# Install optional companion Obsidian community plugins
COMPANION_PLUGINS=(
  "lumen-pdf-annotator"
  "pdf-plus"
)

install_companion_plugin() {
  local plugin_id="$1"
  local plugin_dir="$VAULT_PATH/.obsidian/plugins/$plugin_id"

  if [[ -f "$plugin_dir/manifest.json" && -f "$plugin_dir/main.js" ]]; then
    echo "==> Companion plugin '$plugin_id' is already installed."
    return 0
  fi

  if command -v obsidian >/dev/null 2>&1; then
    local vault_name
    vault_name="$(basename "$VAULT_PATH")"
    if obsidian "vault=$vault_name" plugin:install "id=$plugin_id" >/dev/null 2>&1; then
      obsidian "vault=$vault_name" plugin:enable "id=$plugin_id" >/dev/null 2>&1 || true
      echo "==> Installed and enabled '$plugin_id' via Obsidian CLI."
      return 0
    fi
  fi

  echo "==> Fetching '$plugin_id' from Obsidian community plugin registry..."
  local repo
  repo="$(node -e '
    const https = require("node:https");
    const id = process.argv[1];
    https.get("https://raw.githubusercontent.com/obsidianmd/obsidian-releases/HEAD/community-plugins.json", res => {
      let body = "";
      res.on("data", chunk => body += chunk);
      res.on("end", () => {
        try {
          const list = JSON.parse(body);
          const entry = list.find(item => item.id === id);
          if (entry && entry.repo) process.stdout.write(entry.repo);
        } catch {}
      });
    }).on("error", () => {});
  ' "$plugin_id")"

  if [[ -z "$repo" ]]; then
    echo "    Skipping '$plugin_id' (not listed in public registry; install manually if needed)."
    return 0
  fi

  mkdir -p "$plugin_dir"
  local base_url="https://github.com/$repo/releases/latest/download"
  if curl -fsSL "$base_url/manifest.json" -o "$plugin_dir/manifest.json" &&
     curl -fsSL "$base_url/main.js" -o "$plugin_dir/main.js"; then
    curl -fsSL "$base_url/styles.css" -o "$plugin_dir/styles.css" 2>/dev/null || true
    node -e '
      const fs = require("node:fs");
      const file = process.argv[1];
      const id = process.argv[2];
      const list = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : [];
      if (!list.includes(id)) {
        list.push(id);
        fs.writeFileSync(file, JSON.stringify(list, null, 2) + "\n");
      }
    ' "$VAULT_PATH/.obsidian/community-plugins.json" "$plugin_id"
    echo "==> Installed and enabled '$plugin_id' ($repo)."
  else
    rm -rf "$plugin_dir"
    echo "    Could not download release assets for '$plugin_id'."
  fi
}

for plugin_id in "${COMPANION_PLUGINS[@]}"; do
  install_companion_plugin "$plugin_id"
done

echo ""
echo "==> Checking optional macOS companion tools:"
if command -v op >/dev/null 2>&1; then
  echo "  [ok] 1Password CLI (op) found at $(command -v op)"
else
  echo "  [optional] 1Password CLI not found. For automatic book/course logins:"
  echo "             brew install --cask 1password-cli"
fi

if [[ -d "/Applications/Speechify.app" ]] || pgrep -il "speechify" >/dev/null 2>&1; then
  echo "  [ok] Speechify macOS app detected"
else
  echo "  [optional] Speechify macOS app not detected (used for Option+click / toolbar read-aloud)."
fi

echo ""
echo "Done. Reload Obsidian (Command Palette -> 'Reload app without saving') to activate Shakthi."
