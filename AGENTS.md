# AGENTS

## Repository Purpose

This repository packages Crawl4AI self-host as an OpenClaw plugin. It is a standalone project and must not depend on modifications inside the OpenClaw installation tree.

## Deployment Assumptions

- Target environment is WSL/Linux first.
- Docker must be available on `PATH`.
- OpenClaw should consume Crawl4AI through the local `stdio` bridge, not a raw HTTP/SSE MCP entry.
- If the environment needs outbound proxying, prefer explicit host-proxy configuration over ambient shell inheritance.

## Proxy Rules

- Proxying is optional and disabled by default.
- Example proxy server for loopback-hosted setups: `http://127.0.0.1:7897`
- Example `NO_PROXY`: `127.0.0.1,localhost`
- If Docker uses bridge networking, container loopback is not host loopback.
- If Docker uses host networking, a loopback proxy such as `http://127.0.0.1:7897` can be correct.
- This plugin intentionally switches to host networking when the configured proxy host is loopback.

## Safety Rules

- Do not modify the user's OpenClaw installation tree unless explicitly asked.
- Keep `web_fetch` semantics unchanged.
- Treat `openclaw crawl4ai doctor` as the main acceptance check after runtime changes.
- Treat `npm run release:verify` as the pre-publish acceptance and cleanup check for this repository.
