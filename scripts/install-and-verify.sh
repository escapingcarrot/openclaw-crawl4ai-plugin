#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

resolve_config_path() {
  if [[ -n "${OPENCLAW_CONFIG_PATH:-}" ]]; then
    printf '%s\n' "$OPENCLAW_CONFIG_PATH"
    return 0
  fi

  local state_dir="${OPENCLAW_STATE_DIR:-}"
  if [[ -z "$state_dir" ]]; then
    local profile="${OPENCLAW_PROFILE:-default}"
    if [[ "$profile" == "default" ]]; then
      state_dir="$HOME/.openclaw"
    else
      state_dir="$HOME/.openclaw-$profile"
    fi
  fi

  printf '%s\n' "$state_dir/openclaw.json"
}

apply_optional_proxy_config() {
  local proxy_enabled="${CRAWL4AI_PROXY_ENABLED:-}"
  local proxy_server="${CRAWL4AI_PROXY_SERVER:-}"
  local proxy_no_proxy="${CRAWL4AI_NO_PROXY:-127.0.0.1,localhost}"

  if [[ -z "$proxy_enabled" && -z "$proxy_server" ]]; then
    return 0
  fi

  local config_path
  config_path="$(resolve_config_path)"

  CONFIG_PATH="$config_path" \
  PROXY_ENABLED="$proxy_enabled" \
  PROXY_SERVER="$proxy_server" \
  PROXY_NO_PROXY="$proxy_no_proxy" \
  node --input-type=module <<'EOF'
import fs from "node:fs/promises";
import path from "node:path";

const configPath = process.env.CONFIG_PATH;
const explicitEnabled = String(process.env.PROXY_ENABLED ?? "").trim().toLowerCase();
const proxyServer = String(process.env.PROXY_SERVER ?? "").trim();
const proxyNoProxy = String(process.env.PROXY_NO_PROXY ?? "127.0.0.1,localhost")
  .split(",")
  .map((entry) => entry.trim())
  .filter(Boolean);

const enabled = ["1", "true", "yes", "on"].includes(explicitEnabled)
  || (!["0", "false", "no", "off"].includes(explicitEnabled) && Boolean(proxyServer));

let config = {};
try {
  const raw = await fs.readFile(configPath, "utf8");
  config = raw.trim() ? JSON.parse(raw) : {};
} catch (error) {
  if (error?.code !== "ENOENT") throw error;
}

const pluginEntry = {
  ...(config.plugins?.entries?.crawl4ai ?? {}),
  enabled: true,
  config: {
    ...(config.plugins?.entries?.crawl4ai?.config ?? {}),
    docker: {
      ...(config.plugins?.entries?.crawl4ai?.config?.docker ?? {}),
      proxy: enabled
        ? {
            enabled: true,
            server: proxyServer || "http://127.0.0.1:7897",
            noProxy: proxyNoProxy.length ? proxyNoProxy : ["127.0.0.1", "localhost"]
          }
        : {
            enabled: false
          }
    }
  }
};

config.plugins = {
  ...(config.plugins ?? {}),
  entries: {
    ...(config.plugins?.entries ?? {}),
    crawl4ai: pluginEntry
  }
};

await fs.mkdir(path.dirname(configPath), { recursive: true });
await fs.writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
EOF

  if [[ "$proxy_enabled" =~ ^(0|false|no|off)$ ]]; then
    echo "[install-and-verify] Proxy explicitly disabled for this install."
  else
    echo "[install-and-verify] Applied proxy config from environment: ${proxy_server:-http://127.0.0.1:7897}"
  fi
}

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  cat <<'EOF'
Usage:
  bash ./scripts/install-and-verify.sh [path-to-tgz]

Behavior:
  - If a .tgz path is provided, install that package.
  - Otherwise, pack the current repository and install the fresh archive.
  - If CRAWL4AI_PROXY_SERVER is set, write proxy settings into the OpenClaw plugin config before start.
  - If CRAWL4AI_PROXY_ENABLED=false, write an explicit "proxy disabled" config before start.
  - Then run:
      openclaw crawl4ai up
      openclaw crawl4ai doctor

Notes:
  - WSL/Linux only.
  - Honors OPENCLAW_STATE_DIR and OPENCLAW_CONFIG_PATH if already set.
EOF
  exit 0
fi

if [[ $# -gt 1 ]]; then
  echo "Expected at most one optional tgz path." >&2
  exit 1
fi

if [[ -n "${1:-}" ]]; then
  TGZ_PATH="$1"
else
  echo "[install-and-verify] Packing plugin archive from repository..."
  PACK_JSON="$(cd "$ROOT_DIR" && npm pack --json)"
  TGZ_FILE="$(printf '%s' "$PACK_JSON" | node -e '
    let input = "";
    process.stdin.on("data", (chunk) => { input += chunk; });
    process.stdin.on("end", () => {
      const pack = JSON.parse(input);
      if (!Array.isArray(pack) || !pack[0]?.filename) {
        process.exitCode = 1;
        throw new Error("npm pack did not return a filename.");
      }
      process.stdout.write(pack[0].filename);
    });
  ')"
  TGZ_PATH="$ROOT_DIR/$TGZ_FILE"
fi

if [[ ! -f "$TGZ_PATH" ]]; then
  echo "Archive not found: $TGZ_PATH" >&2
  exit 1
fi

echo "[install-and-verify] Installing $TGZ_PATH"
openclaw plugins install --dangerously-force-unsafe-install --force "$TGZ_PATH"

apply_optional_proxy_config

echo "[install-and-verify] Starting Crawl4AI runtime"
openclaw crawl4ai up

echo "[install-and-verify] Running health checks"
openclaw crawl4ai doctor

echo "[install-and-verify] Done. Crawl4AI is installed and verified."
