# Crawl4AI Plugin Installation

## Supported Environment

- WSL/Linux
- Docker available on `PATH`
- Optional host proxy if your network requires outbound proxying
- OpenClaw 2026.4.15 or newer recommended

## Default Behavior

- Crawl4AI image: `unclecode/crawl4ai:latest`
- Container name: `crawl4ai`
- Upstream service: `http://127.0.0.1:11235`
- Bridge mode: local `stdio`
- Proxying disabled by default
- Example proxy when needed: `http://127.0.0.1:7897`
- Example `NO_PROXY`: `127.0.0.1,localhost`

When proxying is enabled and the proxy host is loopback, the plugin starts Crawl4AI with Docker host networking so the container can reach the host proxy directly.

## Build A TGZ Package

From the repository root:

```bash
npm install
npm test
npm pack
```

This produces a file like `openclaw-crawl4ai-plugin-<version>.tgz`.

## One-Command Install And Verify

From the repository root:

```bash
bash ./scripts/install-and-verify.sh
```

That command automatically:

- packs the current repository into a `.tgz`
- installs the archive into OpenClaw
- runs `openclaw crawl4ai up`
- runs `openclaw crawl4ai doctor`

If your environment needs a host proxy, pass it explicitly:

```bash
CRAWL4AI_PROXY_SERVER=http://127.0.0.1:7897 bash ./scripts/install-and-verify.sh
```

If you already have a specific archive to install:

```bash
bash ./scripts/install-and-verify.sh ./openclaw-crawl4ai-plugin-<version>.tgz
```

## Install Into OpenClaw

```bash
openclaw plugins install --dangerously-force-unsafe-install ./openclaw-crawl4ai-plugin-<version>.tgz
```

To reinstall or upgrade from a newer archive:

```bash
openclaw plugins install --dangerously-force-unsafe-install --force ./openclaw-crawl4ai-plugin-<version>.tgz
```

## Why The Unsafe-Install Flag Is Required

OpenClaw's plugin installer scans packaged code for dangerous patterns before install.

This plugin is expected to trigger that scan because it:

- shells out to Docker and OpenClaw CLI helpers
- reads environment variables
- performs live network probes for `status` and `doctor`

The flag is not a workaround for hidden malware. It is an explicit trust acknowledgement for a plugin whose purpose is to manage a local container runtime and verify live network access.

## First Start

```bash
openclaw crawl4ai up
openclaw crawl4ai status
openclaw crawl4ai doctor
```

Expected signs of success:

- `status` shows Docker available, container running, endpoint reachable
- `doctor` shows the configured proxy, the effective container proxy env, and passing probes for:
  - `md https://example.com`
  - `html https://github.com/Fincept-Corporation/FinceptTerminal`

## Optional Config

These settings live under `plugins.entries.crawl4ai.config`:

- `baseUrl`
- `transport`
- `apiToken`
- `docker.image`
- `docker.containerName`
- `docker.hostPort`
- `docker.proxy.enabled`
- `docker.proxy.server`
- `docker.proxy.noProxy`

Example:

```json
{
  "plugins": {
    "entries": {
      "crawl4ai": {
        "enabled": true,
        "config": {
          "docker": {
            "proxy": {
              "enabled": true,
              "server": "http://127.0.0.1:7897",
              "noProxy": [
                "127.0.0.1",
                "localhost"
              ]
            }
          }
        }
      }
    }
  }
}
```

Leave `docker.proxy.enabled` unset or set it to `false` if your network does not need outbound proxying.

`mcp.servers.crawl4ai` is written automatically by `openclaw crawl4ai up`. Do not hand-maintain an HTTP/SSE entry unless you are deliberately bypassing this plugin.

## Upgrade

1. Install the new archive with `--force`
2. Run `openclaw crawl4ai up`
3. Run `openclaw crawl4ai doctor`

The bridge version is pinned from the package version, so a successful `up` refreshes the local MCP runtime arguments.

## Release Verification And Cleanup

Before publishing a GitHub release or handing the `.tgz` to another user, run:

```bash
npm run release:verify
```

If the verification environment needs a host proxy, pass it explicitly:

```bash
CRAWL4AI_PROXY_SERVER=http://127.0.0.1:7897 npm run release:verify
```

This uses an isolated `OPENCLAW_STATE_DIR`, verifies:

- `npm ci`
- `npm test`
- `npm pack`
- tgz installation into isolated OpenClaw state
- `openclaw crawl4ai up|status|doctor|down`
- live `md`, `html`, and `crawl` calls

Then it performs balanced cleanup:

- removes temporary state directories and installed plugin residue
- removes temporary Docker/runtime residue
- rechecks that isolated config entries and extension paths are gone
- keeps the `.tgz`, a JSON summary, and the command log under `artifacts/release-verification/`

If a shared host-network Crawl4AI runtime is already active, the verifier reuses that runtime and skips stopping it, so local release checks do not tear down a live service you are already using.

If you need to keep the failed state directory for forensics:

```bash
npm run release:verify:keep-evidence
```

## Uninstall And Rollback

Stop the runtime first:

```bash
openclaw crawl4ai down
```

Then uninstall the plugin:

```bash
openclaw plugins uninstall crawl4ai --force
```

If you want to keep installed files for inspection:

```bash
openclaw plugins uninstall crawl4ai --force --keep-files
```

If you are recovering from a broken setup:

1. Run `openclaw crawl4ai down`
2. Remove `mcp.servers.crawl4ai` if it was hand-edited
3. Remove `plugins.entries.crawl4ai` if you want a clean config reset
4. Reinstall the tgz and rerun `up` and `doctor`
