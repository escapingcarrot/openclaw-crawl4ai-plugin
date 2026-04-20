# One-Shot AI Deployment Prompt

Use this in a fresh environment when you want an AI agent to deploy and verify the Crawl4AI plugin end to end.

## Prompt

```text
Please deploy the OpenClaw `crawl4ai` plugin from a local `.tgz` package and keep going until the plugin is actually usable.

Constraints:
- Prefer WSL/Linux handling for this environment.
- Do not modify the OpenClaw installation tree itself.
- If this environment needs outbound proxying, configure the plugin to use the host proxy explicitly instead of relying on ambient shell inheritance.
- If Docker, proxying, MCP bridge wiring, config writes, or tool probes fail at any step, do not assume success. Keep debugging until you can report a clear final state.

Known target behavior:
- The plugin package is a `.tgz` archive.
- Install with `openclaw plugins install --dangerously-force-unsafe-install <tgz>`.
- Crawl4AI must be wired through a local `stdio` bridge, not a raw HTTP/SSE MCP entry.
- After deployment, these commands should work:
  - `openclaw crawl4ai up`
  - `openclaw crawl4ai status`
  - `openclaw crawl4ai doctor`

Execute in this order:
1. Check whether Docker is available.
2. If the environment needs outbound proxying, check whether the host proxy is available and write the plugin proxy config before first start.
3. Install the `.tgz` plugin.
4. Run `openclaw crawl4ai up`.
5. Run `openclaw crawl4ai doctor`.
6. Verify that `crawl4ai__md`, `crawl4ai__html`, and `crawl4ai__crawl` can each succeed at least once.
7. If anything fails, use the plugin's installation and troubleshooting docs and continue fixing the setup until the final state is explicit.

Acceptance criteria:
- `status` shows Docker available, container running, and endpoint reachable.
- `doctor` shows the configured proxy and the effective proxy environment inside the container.
- `doctor` passes both probes:
  - `md https://example.com`
  - `html GitHub repo page`
- OpenClaw can actually call the `crawl4ai__*` tools in a live session.
```

## What This Prompt Assumes

- The plugin package already exists.
- The environment should prefer explicit proxy configuration over ambient shell inheritance.
- The installer should use the plugin's own docs instead of relying on prior chat history.
