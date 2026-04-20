import test from "node:test";
import assert from "node:assert/strict";

import {
  buildDockerRunArgs,
  buildMcpServerConfig,
  buildRemoteMcpUrl,
  removeCrawl4aiConfig,
  resolvePluginConfig,
  upsertCrawl4aiConfig
} from "../src/core.js";

test("buildRemoteMcpUrl normalizes the upstream Crawl4AI MCP endpoint", () => {
  const result = buildRemoteMcpUrl({
    baseUrl: "http://127.0.0.1:11235/"
  });

  assert.equal(result, "http://127.0.0.1:11235/mcp/sse");
});

test("buildMcpServerConfig points OpenClaw at the local stdio bridge by default", () => {
  const result = buildMcpServerConfig({
    baseUrl: "http://127.0.0.1:11235/",
    transport: "sse"
  });

  assert.equal(result.command, process.execPath);
  assert.match(result.args[0], /[\\/]src[\\/]mcp-bridge\.js$/);
  assert.deepEqual(result.args.slice(1, 3), [
    "--base-url",
    "http://127.0.0.1:11235"
  ]);
  assert.equal(result.args[3], "--bridge-version");
  assert.match(result.args[4], /^\d+\.\d+\.\d+$/);
  assert.equal(result.env, undefined);
  assert.equal(result.transport, undefined);
  assert.equal(result.url, undefined);
});

test("buildMcpServerConfig passes the optional api token to the bridge through env", () => {
  const result = buildMcpServerConfig({
    baseUrl: "http://127.0.0.1:11235",
    transport: "sse",
    apiToken: "secret-token"
  });

  assert.equal(result.command, process.execPath);
  assert.deepEqual(result.env, {
    CRAWL4AI_API_TOKEN: "secret-token"
  });
});

test("buildMcpServerConfig forwards proxy env only when proxy is explicitly enabled", () => {
  const result = buildMcpServerConfig({
    docker: {
      proxy: {
        enabled: true,
        server: "http://127.0.0.1:7897",
        noProxy: ["127.0.0.1", "localhost"]
      }
    }
  });

  assert.deepEqual(result.env, {
    CRAWL4AI_PROXY_SERVER: "http://127.0.0.1:7897",
    CRAWL4AI_NO_PROXY: "127.0.0.1,localhost"
  });
});

test("resolvePluginConfig keeps proxy disabled by default", () => {
  const config = resolvePluginConfig({});

  assert.deepEqual(config.docker.proxy, {
    enabled: false
  });
});

test("resolvePluginConfig migrates the old generated host.docker.internal proxy to loopback", () => {
  const config = resolvePluginConfig({
    docker: {
      proxy: {
        enabled: true,
        server: "http://host.docker.internal:7897",
        noProxy: [
          "127.0.0.1",
          "localhost",
          "host.docker.internal"
        ]
      }
    }
  });

  assert.deepEqual(config.docker.proxy, {
    enabled: true,
    server: "http://127.0.0.1:7897",
    noProxy: [
      "127.0.0.1",
      "localhost"
    ]
  });
});

test("buildDockerRunArgs publishes the local port when proxying is not enabled", () => {
  const args = buildDockerRunArgs({
    image: "unclecode/crawl4ai:latest",
    containerName: "crawl4ai",
    hostPort: 11235
  });

  assert.deepEqual(args, [
    "run",
    "-d",
    "--name",
    "crawl4ai",
    "--shm-size=1g",
    "-p",
    "127.0.0.1:11235:11235",
    "unclecode/crawl4ai:latest"
  ]);
});

test("buildDockerRunArgs uses host networking when the proxy is bound on the WSL host loopback", () => {
  const args = buildDockerRunArgs({
    image: "unclecode/crawl4ai:latest",
    containerName: "crawl4ai",
    hostPort: 11235,
    proxy: {
      enabled: true,
      server: "http://127.0.0.1:7897",
      noProxy: ["127.0.0.1", "localhost"]
    }
  });

  assert.deepEqual(args, [
    "run",
    "-d",
    "--name",
    "crawl4ai",
    "--shm-size=1g",
    "--network",
    "host",
    "-e",
    "HTTP_PROXY=http://127.0.0.1:7897",
    "-e",
    "HTTPS_PROXY=http://127.0.0.1:7897",
    "-e",
    "ALL_PROXY=http://127.0.0.1:7897",
    "-e",
    "NO_PROXY=127.0.0.1,localhost",
    "unclecode/crawl4ai:latest"
  ]);
});

test("upsertCrawl4aiConfig writes the plugin entry and MCP server without disturbing unrelated config", () => {
  const initial = {
    plugins: {
      entries: {
        openai: {
          enabled: true
        }
      }
    },
    mcp: {
      servers: {
        exa: {
          url: "https://example.com/mcp",
          transport: "sse"
        }
      }
    }
  };

  const next = upsertCrawl4aiConfig(initial, {
    pluginConfig: {
      baseUrl: "http://127.0.0.1:11235",
      transport: "sse",
      docker: {
        image: "unclecode/crawl4ai:latest",
        containerName: "crawl4ai",
        hostPort: 11235,
        proxy: {
          enabled: true,
          server: "http://127.0.0.1:7897",
          noProxy: [
            "127.0.0.1",
            "localhost"
          ]
        }
      }
    }
  });

  assert.equal(next.plugins.entries.openai.enabled, true);
  assert.deepEqual(next.plugins.entries.crawl4ai, {
    enabled: true,
    config: {
      baseUrl: "http://127.0.0.1:11235",
      transport: "sse",
      docker: {
        image: "unclecode/crawl4ai:latest",
        containerName: "crawl4ai",
        hostPort: 11235,
        proxy: {
          enabled: true,
          server: "http://127.0.0.1:7897",
          noProxy: [
            "127.0.0.1",
            "localhost"
          ]
        }
      }
    }
  });
  assert.equal(next.mcp.servers.crawl4ai.command, process.execPath);
  assert.match(next.mcp.servers.crawl4ai.args[0], /[\\/]src[\\/]mcp-bridge\.js$/);
  assert.deepEqual(next.mcp.servers.crawl4ai.args.slice(1, 3), [
    "--base-url",
    "http://127.0.0.1:11235"
  ]);
  assert.equal(next.mcp.servers.crawl4ai.args[3], "--bridge-version");
  assert.match(next.mcp.servers.crawl4ai.args[4], /^\d+\.\d+\.\d+$/);
  assert.deepEqual(next.mcp.servers.exa, initial.mcp.servers.exa);
});

test("removeCrawl4aiConfig removes only the Crawl4AI plugin and MCP wiring", () => {
  const initial = {
    plugins: {
      entries: {
        crawl4ai: {
          enabled: true,
          config: {
            baseUrl: "http://127.0.0.1:11235",
            transport: "sse",
            docker: {
              proxy: {
                enabled: true,
                server: "http://127.0.0.1:7897",
                noProxy: [
                  "127.0.0.1",
                  "localhost"
                ]
              }
            }
          }
        },
        openai: {
          enabled: true
        }
      }
    },
    mcp: {
      servers: {
        crawl4ai: {
          command: process.execPath,
          args: [
            "/opt/openclaw/extensions/crawl4ai/src/mcp-bridge.js",
            "--base-url",
            "http://127.0.0.1:11235",
            "--bridge-version",
            "0.1.1"
          ]
        },
        exa: {
          url: "https://example.com/mcp",
          transport: "sse"
        }
      }
    }
  };

  const next = removeCrawl4aiConfig(initial);

  assert.equal("crawl4ai" in next.plugins.entries, false);
  assert.equal("crawl4ai" in next.mcp.servers, false);
  assert.deepEqual(next.plugins.entries.openai, initial.plugins.entries.openai);
  assert.deepEqual(next.mcp.servers.exa, initial.mcp.servers.exa);
});
