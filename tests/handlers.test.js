import test from "node:test";
import assert from "node:assert/strict";

import { createCrawl4aiHandlers } from "../src/cli.js";

function createLogger() {
  return {
    info() {},
    warn() {},
    error() {}
  };
}

test("status reports Docker as unavailable without throwing when the runtime says docker is missing", async () => {
  const handlers = createCrawl4aiHandlers({
    logger: createLogger(),
    config: {},
    env: {
      OPENCLAW_PROFILE: "crawl4ai-test"
    },
    deps: {
      dockerExists: async () => false,
      readConfig: async () => ({}),
      checkEndpoint: async () => false
    }
  });

  const result = await handlers.status();

  assert.equal(result.profile, "crawl4ai-test");
  assert.equal(result.docker.available, false);
  assert.equal(result.docker.running, false);
  assert.equal(result.config.pluginConfigured, false);
  assert.equal(result.config.mcpConfigured, undefined);
});

test("up writes the Crawl4AI config and validates it when the container becomes reachable", async () => {
  let writtenConfig;
  let rollbackCalled = false;
  const removeCalls = [];

  const handlers = createCrawl4aiHandlers({
    logger: createLogger(),
    config: {
      plugins: {
        entries: {
          crawl4ai: {
            config: {
              baseUrl: "http://127.0.0.1:11300"
            }
          }
        }
      }
    },
    env: {
      OPENCLAW_PROFILE: "crawl4ai-test"
    },
    deps: {
      dockerExists: async () => true,
      resolveConfigPath: () => "/tmp/openclaw.json",
      readConfig: async () => ({ theme: "kept" }),
      removeContainer: async (name) => {
        removeCalls.push(name);
        return true;
      },
      startContainer: async () => "container-id",
      waitForEndpoint: async () => true,
      writeConfig: async (_configPath, config) => {
        writtenConfig = config;
      },
      validateActiveConfig: async () => {},
      rollbackConfig: async () => {
        rollbackCalled = true;
      }
    }
  });

  const result = await handlers.up();

  assert.equal(result.kind, "up");
  assert.equal(result.profile, "crawl4ai-test");
  assert.equal(result.configPath, "/tmp/openclaw.json");
  assert.equal(result.endpoint.reachable, true);
  assert.equal(result.upstreamUrl, "http://127.0.0.1:11300/mcp/sse");
  assert.equal(result.mcp.command, process.execPath);
  assert.match(result.mcp.args[0], /[\\/]src[\\/]mcp-bridge\.js$/);
  assert.deepEqual(result.mcp.args.slice(1, 4), [
    "--base-url",
    "http://127.0.0.1:11300",
    "--bridge-version"
  ]);
  assert.match(result.mcp.args[4], /^\d+\.\d+\.\d+$/);
  assert.deepEqual(removeCalls, ["crawl4ai"]);
  assert.equal(rollbackCalled, false);
  assert.equal(writtenConfig.theme, "kept");
  assert.equal(writtenConfig.plugins.entries.crawl4ai.enabled, true);
  assert.equal(writtenConfig.mcp.servers.crawl4ai.command, process.execPath);
  assert.match(writtenConfig.mcp.servers.crawl4ai.args[0], /[\\/]src[\\/]mcp-bridge\.js$/);
});

test("up rolls back config and removes the container when validation fails", async () => {
  const previousConfig = {
    existing: true
  };
  const removeCalls = [];
  let rollbackArgs;

  const handlers = createCrawl4aiHandlers({
    logger: createLogger(),
    config: {},
    env: {
      OPENCLAW_PROFILE: "crawl4ai-test"
    },
    deps: {
      dockerExists: async () => true,
      resolveConfigPath: () => "/tmp/openclaw.json",
      readConfig: async () => previousConfig,
      removeContainer: async (name) => {
        removeCalls.push(name);
        return true;
      },
      startContainer: async () => "container-id",
      waitForEndpoint: async () => true,
      writeConfig: async () => {},
      validateActiveConfig: async () => {
        throw new Error("invalid config");
      },
      rollbackConfig: async (configPath, config) => {
        rollbackArgs = { configPath, config };
      }
    }
  });

  await assert.rejects(() => handlers.up(), /invalid config/);

  assert.deepEqual(removeCalls, ["crawl4ai", "crawl4ai"]);
  assert.deepEqual(rollbackArgs, {
    configPath: "/tmp/openclaw.json",
    config: previousConfig
  });
});

test("down removes the Crawl4AI container without mutating config", async () => {
  const calls = [];
  const handlers = createCrawl4aiHandlers({
    logger: createLogger(),
    config: {},
    env: {
      OPENCLAW_PROFILE: "crawl4ai-test"
    },
    deps: {
      removeContainer: async (name) => {
        calls.push(name);
        return true;
      }
    }
  });

  const result = await handlers.down();

  assert.deepEqual(calls, ["crawl4ai"]);
  assert.equal(result.kind, "down");
  assert.equal(result.containerRemoved, true);
});

test("doctor reports runtime diagnostics, proxy wiring, and smoke probes", async () => {
  const handlers = createCrawl4aiHandlers({
    logger: createLogger(),
    config: {
      plugins: {
        entries: {
          crawl4ai: {
            config: {
              baseUrl: "http://127.0.0.1:11235",
              docker: {
                proxy: {
                  enabled: true,
                  server: "http://127.0.0.1:7897",
                  noProxy: ["127.0.0.1", "localhost"]
                }
              }
            }
          }
        }
      }
    },
    env: {
      OPENCLAW_PROFILE: "crawl4ai-test"
    },
    deps: {
      dockerExists: async () => true,
      inspectContainer: async () => ({ exists: true, running: true }),
      inspectContainerRuntime: async () => ({
        networkMode: "host",
        env: {
          HTTP_PROXY: "http://127.0.0.1:7897",
          HTTPS_PROXY: "http://127.0.0.1:7897",
          ALL_PROXY: "http://127.0.0.1:7897",
          NO_PROXY: "127.0.0.1,localhost"
        }
      }),
      resolveConfigPath: () => "/tmp/openclaw.json",
      readConfig: async () => ({
        plugins: {
          entries: {
            crawl4ai: {
              enabled: true,
              config: {
                baseUrl: "http://127.0.0.1:11235"
              }
            }
          }
        },
        mcp: {
          servers: {
            crawl4ai: {
              command: process.execPath,
              args: [
                "/tmp/mcp-bridge.js",
                "--base-url",
                "http://127.0.0.1:11235",
                "--bridge-version",
                "0.1.3"
              ]
            }
          }
        }
      }),
      checkEndpoint: async () => true,
      probeRestTool: async ({ toolName }) => ({
        ok: true,
        toolName,
        url: toolName === "md" ? "https://example.com" : "https://github.com/Fincept-Corporation/FinceptTerminal",
        durationMs: 1234,
        status: 200
      })
    }
  });

  const result = await handlers.doctor();

  assert.equal(result.kind, "doctor");
  assert.equal(result.profile, "crawl4ai-test");
  assert.equal(result.docker.available, true);
  assert.equal(result.docker.running, true);
  assert.equal(result.endpoint.reachable, true);
  assert.equal(result.runtime.networkMode, "host");
  assert.deepEqual(result.runtime.proxy, {
    configured: {
      enabled: true,
      server: "http://127.0.0.1:7897",
      noProxy: ["127.0.0.1", "localhost"]
    },
    effective: {
      HTTP_PROXY: "http://127.0.0.1:7897",
      HTTPS_PROXY: "http://127.0.0.1:7897",
      ALL_PROXY: "http://127.0.0.1:7897",
      NO_PROXY: "127.0.0.1,localhost"
    }
  });
  assert.equal(result.probes.staticMd.ok, true);
  assert.equal(result.probes.githubHtml.ok, true);
});
