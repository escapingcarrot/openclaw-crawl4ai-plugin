# Crawl4AI Plugin Troubleshooting

## Fast Triage

Start here:

```bash
openclaw crawl4ai status
openclaw crawl4ai doctor
docker inspect crawl4ai --format '{{.HostConfig.NetworkMode}}|{{json .Config.Env}}'
```

`status` tells you whether the container and MCP wiring exist.  
`doctor` tells you whether the configured network path and real fetch path work.

For pre-release verification in an isolated state, use:

```bash
npm run release:verify
```

If the verification environment needs a host proxy, pass it explicitly:

```bash
CRAWL4AI_PROXY_SERVER=http://127.0.0.1:7897 npm run release:verify
```

If you want the failing temporary state kept for inspection:

```bash
npm run release:verify:keep-evidence
```

## Known Root Causes

### Plugin Install Is Blocked Before It Even Copies Files

If `openclaw plugins install <tgz>` fails with dangerous code findings, that is expected for this plugin under the current OpenClaw installer policy.

Why it happens:

- the plugin uses `child_process` to manage Docker and local OpenClaw validation
- the plugin reads environment variables and performs live HTTP probes

Install it as a trusted local plugin:

```bash
openclaw plugins install --dangerously-force-unsafe-install ./openclaw-crawl4ai-plugin-<version>.tgz
```

### `Not connected`

This usually means the MCP client is talking to the wrong transport or to a stale runtime.

What to check:

- `mcp.servers.crawl4ai` must be a local `stdio` bridge config
- it should look like:
  - `command: <node path>`
  - `args: <...>/src/mcp-bridge.js --base-url http://127.0.0.1:11235 --bridge-version <package version>`

Do not configure Crawl4AI as a raw HTTP/SSE MCP server for normal plugin use.

### `Request timed out`

There are two common cases:

1. The bridge is healthy, but the upstream Crawl4AI page load is slow.
2. The wrong Crawl4AI endpoint is being used for the job.

Notes from this integration:

- GitHub repository pages were unstable on the upstream MCP `md` path
- the local bridge is more reliable when `md`, `html`, and `crawl` go through Crawl4AI REST endpoints
- `html` is often a better smoke test than `md` for a dynamic GitHub repository page

### `ERR_PROXY_CONNECTION_FAILED`

This means Crawl4AI is trying to use a proxy address the container cannot reach.

Confirmed failure mode from this project:

- `host.docker.internal:7897` failed in this WSL environment

Confirmed working pattern:

- proxy server: `http://127.0.0.1:7897`
- Docker network mode: `host`

That combination allows the containerized browser to use the host proxy through host networking.

### Docker Can Pull Images But Crawl4AI Still Cannot Reach GitHub

Docker daemon proxy and container runtime proxy are different things.

- Docker daemon proxy only helps Docker itself
- Crawl4AI browser traffic still needs explicit container proxy env

Check for these env vars inside the container:

- `HTTP_PROXY`
- `HTTPS_PROXY`
- `ALL_PROXY`
- `NO_PROXY`

### `release:verify` Skips `down`

If the machine already has a live `crawl4ai` container and the proxy strategy requires host networking, `npm run release:verify` will reuse that shared runtime and intentionally skip the destructive `down` step.

That is expected and prevents the release check from interrupting a service you are already using interactively.

## WSL And Proxy Notes

The safe rule is:

- if the container uses bridge networking, host loopback is not reachable as container loopback
- if the container uses host networking, host loopback proxy can be used directly

This plugin intentionally chooses host networking when the proxy server is loopback.

## Recommended Smoke Tests

Use these to separate "service works" from "proxy works".

1. Static page:

```bash
openclaw crawl4ai doctor
```

Look for a passing `md https://example.com` probe.

2. External page:

```bash
openclaw crawl4ai doctor
```

Look for a passing `html https://github.com/Fincept-Corporation/FinceptTerminal` probe.

If the static page passes but the GitHub page fails, your proxy path or outbound network policy is the most likely problem.

## When To Regenerate MCP Wiring

Run this after:

- upgrading the plugin
- changing proxy config
- changing base URL
- deleting the container manually

```bash
openclaw crawl4ai up
```

This refreshes both the container and the local bridge arguments, including the bridge version.
