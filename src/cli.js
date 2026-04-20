import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";

import {
  buildDockerRunArgs,
  buildMcpServerConfig,
  buildRemoteMcpUrl,
  resolvePluginConfig,
  upsertCrawl4aiConfig
} from "./core.js";

const DOCTOR_STATIC_MD_URL = "https://example.com";
const DOCTOR_GITHUB_HTML_URL = "https://github.com/Fincept-Corporation/FinceptTerminal";
const DOCTOR_PROBE_TIMEOUT_MS = 20_000;

function createResultLogger(logger, opts) {
  return (result) => {
    const text = JSON.stringify(result, null, 2);
    if (opts?.json) logger.info(text);
    else logger.info(formatResult(result));
  };
}

function createErrorLogger(logger, opts) {
  return (error) => {
    const message = error instanceof Error ? error.message : String(error);
    if (opts?.json) {
      logger.error(JSON.stringify({
        ok: false,
        error: message
      }, null, 2));
      return;
    }
    logger.error(message);
  };
}

function formatResult(result) {
  if (result.kind === "up") {
    return [
      `Profile: ${result.profile}`,
      `Container: ${result.containerName}`,
      `MCP bridge: ${result.mcp.command} ${result.mcp.args.join(" ")}`,
      `Upstream URL: ${result.upstreamUrl}`,
      `Endpoint reachable: ${String(result.endpoint.reachable)}`,
      `Config path: ${result.configPath}`
    ].join("\n");
  }
  if (result.kind === "down") {
    return [
      `Profile: ${result.profile}`,
      `Container removed: ${String(result.containerRemoved)}`,
      `Config left unchanged: true`
    ].join("\n");
  }
  if (result.kind === "doctor") {
    return [
      `Profile: ${result.profile}`,
      `Docker available: ${String(result.docker.available)}`,
      `Container running: ${String(result.docker.running)}`,
      `MCP bridge: ${result.mcp.command} ${result.mcp.args.join(" ")}`,
      `Upstream URL: ${result.upstreamUrl}`,
      `Endpoint reachable: ${String(result.endpoint.reachable)}`,
      `Plugin configured: ${String(result.config.pluginConfigured)}`,
      `MCP configured: ${String(result.config.mcpConfigured)}`,
      `Container network mode: ${result.runtime.networkMode ?? "unknown"}`,
      `Configured proxy: ${result.runtime.proxy.configured.enabled ? result.runtime.proxy.configured.server : "disabled"}`,
      `Effective HTTP_PROXY: ${result.runtime.proxy.effective.HTTP_PROXY ?? "unset"}`,
      `Probe md (${result.probes.staticMd.url}): ${result.probes.staticMd.ok ? "ok" : result.probes.staticMd.error ?? "failed"}`,
      `Probe html (${result.probes.githubHtml.url}): ${result.probes.githubHtml.ok ? "ok" : result.probes.githubHtml.error ?? "failed"}`
    ].join("\n");
  }
  return [
    `Profile: ${result.profile}`,
    `Docker available: ${String(result.docker.available)}`,
    `Container running: ${String(result.docker.running)}`,
    `MCP bridge: ${result.mcp.command} ${result.mcp.args.join(" ")}`,
    `Upstream URL: ${result.upstreamUrl}`,
    `Endpoint reachable: ${String(result.endpoint.reachable)}`,
    `Plugin configured: ${String(result.config.pluginConfigured)}`,
    `MCP configured: ${String(result.config.mcpConfigured)}`
  ].join("\n");
}

function resolveProfileName(env = process.env) {
  return typeof env.OPENCLAW_PROFILE === "string" && env.OPENCLAW_PROFILE.trim()
    ? env.OPENCLAW_PROFILE.trim()
    : "default";
}

function resolveStateDir(env = process.env) {
  if (typeof env.OPENCLAW_STATE_DIR === "string" && env.OPENCLAW_STATE_DIR.trim()) {
    return env.OPENCLAW_STATE_DIR.trim();
  }
  const profile = resolveProfileName(env);
  const home = os.homedir();
  return profile === "default"
    ? path.join(home, ".openclaw")
    : path.join(home, `.openclaw-${profile}`);
}

function resolveConfigPath(env = process.env) {
  if (typeof env.OPENCLAW_CONFIG_PATH === "string" && env.OPENCLAW_CONFIG_PATH.trim()) {
    return env.OPENCLAW_CONFIG_PATH.trim();
  }
  return path.join(resolveStateDir(env), "openclaw.json");
}

async function readConfig(configPath) {
  try {
    const raw = await readFile(configPath, "utf8");
    return raw.trim() ? JSON.parse(raw) : {};
  } catch (error) {
    if (error && typeof error === "object" && error.code === "ENOENT") return {};
    throw error;
  }
}

async function writeConfig(configPath, config) {
  const nextJson = `${JSON.stringify(config, null, 2)}\n`;
  const tmpPath = `${configPath}.tmp`;
  await mkdir(path.dirname(configPath), { recursive: true });
  await writeFile(tmpPath, nextJson, "utf8");
  await rename(tmpPath, configPath);
}

async function rollbackConfig(configPath, previousConfig) {
  const tmpPath = `${configPath}.rollback`;
  await mkdir(path.dirname(configPath), { recursive: true });
  await writeFile(tmpPath, `${JSON.stringify(previousConfig, null, 2)}\n`, "utf8");
  await rename(tmpPath, configPath);
}

function runProcess(command, args, options = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "pipe"]
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    function finish(result) {
      if (settled) return;
      settled = true;
      resolve(result);
    }

    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", (error) => {
      finish({
        code: 1,
        stdout,
        stderr: stderr || error.message || `${command} failed`
      });
    });
    child.on("close", (code) => {
      finish({
        code: code ?? 1,
        stdout,
        stderr
      });
    });
  });
}

async function dockerExists(env) {
  const result = await runProcess("docker", ["--version"], { env });
  return result.code === 0;
}

async function inspectContainer(containerName, env) {
  const result = await runProcess(
    "docker",
    ["inspect", containerName, "--format", "{{json .State}}"],
    { env }
  );
  if (result.code !== 0) {
    return {
      exists: false,
      running: false
    };
  }
  const state = JSON.parse(result.stdout.trim() || "{}");
  return {
    exists: true,
    running: state.Running === true,
    raw: state
  };
}

function mapEnvListToRecord(values) {
  return Object.fromEntries(
    (Array.isArray(values) ? values : []).map((entry) => {
      const [key, ...rest] = String(entry).split("=");
      return [key, rest.join("=")];
    })
  );
}

async function inspectContainerRuntime(containerName, env) {
  const result = await runProcess(
    "docker",
    ["inspect", containerName, "--format", "{{json .}}"],
    { env }
  );
  if (result.code !== 0) {
    return {
      networkMode: undefined,
      env: {}
    };
  }

  const payload = JSON.parse(result.stdout.trim() || "{}");
  const envRecord = mapEnvListToRecord(payload?.Config?.Env);
  return {
    networkMode: payload?.HostConfig?.NetworkMode,
    env: {
      HTTP_PROXY: envRecord.HTTP_PROXY,
      HTTPS_PROXY: envRecord.HTTPS_PROXY,
      ALL_PROXY: envRecord.ALL_PROXY,
      NO_PROXY: envRecord.NO_PROXY
    }
  };
}

async function removeContainer(containerName, env) {
  const result = await runProcess("docker", ["rm", "-f", containerName], { env });
  if (result.code === 0) return true;
  return /No such container/i.test(result.stderr);
}

async function startContainer(pluginConfig, env) {
  const args = buildDockerRunArgs(pluginConfig.docker);
  const result = await runProcess("docker", args, { env });
  if (result.code !== 0) {
    throw new Error(result.stderr.trim() || "docker run failed");
  }
  return result.stdout.trim();
}

async function validateActiveConfig(env) {
  const result = await runProcess("openclaw", ["config", "validate"], { env });
  if (result.code !== 0) {
    throw new Error(result.stderr.trim() || result.stdout.trim() || "openclaw config validate failed");
  }
}

async function checkEndpoint(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(url, {
      method: "GET",
      signal: controller.signal
    });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

function tryParseJson(text) {
  if (typeof text !== "string" || !text.trim()) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

async function probeRestTool({
  baseUrl,
  apiToken,
  toolName,
  payload,
  timeoutMs = DOCTOR_PROBE_TIMEOUT_MS
}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();
  try {
    const response = await fetch(`${String(baseUrl).replace(/\/+$/, "")}/${toolName}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(apiToken
          ? {
              Authorization: `Bearer ${apiToken}`
            }
          : {})
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    const text = await response.text();
    const parsed = tryParseJson(text);
    return {
      ok: response.ok && parsed?.success !== false,
      toolName,
      url: payload?.url,
      status: response.status,
      durationMs: Date.now() - startedAt,
      error: response.ok ? undefined : parsed?.error || parsed?.message || text || `HTTP ${response.status}`
    };
  } catch (error) {
    return {
      ok: false,
      toolName,
      url: payload?.url,
      durationMs: Date.now() - startedAt,
      error: error instanceof Error && error.name === "AbortError"
        ? `timed out after ${timeoutMs}ms`
        : error instanceof Error
          ? error.message
          : String(error)
    };
  } finally {
    clearTimeout(timeout);
  }
}

async function waitForEndpoint(url, attempts = 20) {
  for (let index = 0; index < attempts; index += 1) {
    if (await checkEndpoint(url)) return true;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return false;
}

export function createCrawl4aiHandlers({ logger, config, env = process.env, deps = {} }) {
  const dockerExistsImpl = deps.dockerExists ?? dockerExists;
  const readConfigImpl = deps.readConfig ?? readConfig;
  const checkEndpointImpl = deps.checkEndpoint ?? checkEndpoint;
  const waitForEndpointImpl = deps.waitForEndpoint ?? waitForEndpoint;
  const writeConfigImpl = deps.writeConfig ?? writeConfig;
  const rollbackConfigImpl = deps.rollbackConfig ?? rollbackConfig;
  const removeContainerImpl = deps.removeContainer ?? removeContainer;
  const startContainerImpl = deps.startContainer ?? startContainer;
  const validateActiveConfigImpl = deps.validateActiveConfig ?? validateActiveConfig;
  const resolveConfigPathImpl = deps.resolveConfigPath ?? resolveConfigPath;
  const inspectContainerImpl = deps.inspectContainer ?? inspectContainer;
  const inspectContainerRuntimeImpl = deps.inspectContainerRuntime ?? inspectContainerRuntime;
  const probeRestToolImpl = deps.probeRestTool ?? probeRestTool;

  return {
    async up() {
      if (!(await dockerExistsImpl(env))) {
        throw new Error("Docker is not available on PATH.");
      }

      const configPath = resolveConfigPathImpl(env);
      const previousConfig = await readConfigImpl(configPath);
      const pluginEntry = config?.plugins?.entries?.crawl4ai?.config;
      const pluginConfig = resolvePluginConfig(pluginEntry);
      try {
        await removeContainerImpl(pluginConfig.docker.containerName, env);
        await startContainerImpl(pluginConfig, env);

        const endpointReachable = await waitForEndpointImpl(`${pluginConfig.baseUrl}/mcp/sse`);
        if (!endpointReachable) {
          throw new Error(`Crawl4AI MCP endpoint did not become reachable at ${pluginConfig.baseUrl}/mcp/sse`);
        }

        const nextConfig = upsertCrawl4aiConfig(previousConfig, {
          pluginConfig
        });

        try {
          await writeConfigImpl(configPath, nextConfig);
          await validateActiveConfigImpl(env);
        } catch (error) {
          await rollbackConfigImpl(configPath, previousConfig);
          throw error;
        }

        logger.info(`Crawl4AI container is running and config is synced to ${configPath}.`);

        return {
          kind: "up",
          profile: resolveProfileName(env),
          configPath,
          containerName: pluginConfig.docker.containerName,
          mcp: buildMcpServerConfig(pluginConfig),
          upstreamUrl: buildRemoteMcpUrl(pluginConfig),
          endpoint: {
            reachable: endpointReachable
          }
        };
      } catch (error) {
        await removeContainerImpl(pluginConfig.docker.containerName, env);
        throw error;
      }
    },

    async down() {
      const pluginEntry = config?.plugins?.entries?.crawl4ai?.config;
      const pluginConfig = resolvePluginConfig(pluginEntry);
      const removed = await removeContainerImpl(pluginConfig.docker.containerName, env);
      return {
        kind: "down",
        profile: resolveProfileName(env),
        containerRemoved: removed
      };
    },

    async status() {
      const pluginEntry = config?.plugins?.entries?.crawl4ai?.config;
      const pluginConfig = resolvePluginConfig(pluginEntry);
      const dockerAvailable = await dockerExistsImpl(env);
      const container = dockerAvailable
        ? await inspectContainerImpl(pluginConfig.docker.containerName, env)
        : { exists: false, running: false };
      const mcp = buildMcpServerConfig(pluginConfig);
      const upstreamUrl = buildRemoteMcpUrl(pluginConfig);
      const endpointReachable = await checkEndpointImpl(upstreamUrl);
      const activeConfig = await readConfigImpl(resolveConfigPathImpl(env));
      const configuredServer = activeConfig?.mcp?.servers?.crawl4ai;
      const pluginConfigured = Boolean(activeConfig?.plugins?.entries?.crawl4ai);
      const mcpConfigured =
        configuredServer &&
        typeof configuredServer === "object" &&
        isDeepStrictEqual(configuredServer, mcp);

      return {
        kind: "status",
        profile: resolveProfileName(env),
        docker: {
          available: dockerAvailable,
          exists: container.exists,
          running: container.running
        },
        endpoint: {
          reachable: endpointReachable
        },
        upstreamUrl,
        mcp,
        config: {
          pluginConfigured,
          mcpConfigured
        }
      };
    },

    async doctor() {
      const pluginEntry = config?.plugins?.entries?.crawl4ai?.config;
      const pluginConfig = resolvePluginConfig(pluginEntry);
      const configPath = resolveConfigPathImpl(env);
      const dockerAvailable = await dockerExistsImpl(env);
      const container = dockerAvailable
        ? await inspectContainerImpl(pluginConfig.docker.containerName, env)
        : { exists: false, running: false };
      const runtime = dockerAvailable && container.exists
        ? await inspectContainerRuntimeImpl(pluginConfig.docker.containerName, env)
        : { networkMode: undefined, env: {} };
      const mcp = buildMcpServerConfig(pluginConfig);
      const upstreamUrl = buildRemoteMcpUrl(pluginConfig);
      const endpointReachable = await checkEndpointImpl(upstreamUrl);
      const activeConfig = await readConfigImpl(configPath);
      const configuredServer = activeConfig?.mcp?.servers?.crawl4ai;
      const pluginConfigured = Boolean(activeConfig?.plugins?.entries?.crawl4ai);
      const mcpConfigured =
        configuredServer &&
        typeof configuredServer === "object" &&
        isDeepStrictEqual(configuredServer, mcp);
      const probeSkipReason = !dockerAvailable
        ? "Docker is not available on PATH."
        : !container.running
          ? "Crawl4AI container is not running."
          : !endpointReachable
            ? "Crawl4AI endpoint is not reachable."
            : undefined;
      const probes = probeSkipReason
        ? {
            staticMd: {
              ok: false,
              toolName: "md",
              url: DOCTOR_STATIC_MD_URL,
              error: probeSkipReason
            },
            githubHtml: {
              ok: false,
              toolName: "html",
              url: DOCTOR_GITHUB_HTML_URL,
              error: probeSkipReason
            }
          }
        : {
            staticMd: await probeRestToolImpl({
              baseUrl: pluginConfig.baseUrl,
              apiToken: pluginConfig.apiToken,
              toolName: "md",
              payload: {
                url: DOCTOR_STATIC_MD_URL,
                f: "fit",
                c: "1"
              }
            }),
            githubHtml: await probeRestToolImpl({
              baseUrl: pluginConfig.baseUrl,
              apiToken: pluginConfig.apiToken,
              toolName: "html",
              payload: {
                url: DOCTOR_GITHUB_HTML_URL
              }
            })
          };

      return {
        kind: "doctor",
        profile: resolveProfileName(env),
        configPath,
        docker: {
          available: dockerAvailable,
          exists: container.exists,
          running: container.running
        },
        endpoint: {
          reachable: endpointReachable
        },
        upstreamUrl,
        mcp,
        config: {
          pluginConfigured,
          mcpConfigured
        },
        runtime: {
          networkMode: runtime.networkMode,
          proxy: {
            configured: pluginConfig.docker.proxy,
            effective: runtime.env
          }
        },
        probes
      };
    }
  };
}

export function registerCrawl4aiCli(program, options = {}) {
  const handlers = options.handlers;
  const logger = options.logger ?? console;
  const crawl4ai = program
    .command("crawl4ai")
    .description("Manage the Crawl4AI Docker runtime and MCP wiring");

  for (const commandName of ["up", "down", "status", "doctor"]) {
    crawl4ai
      .command(commandName)
      .description(`${commandName} the Crawl4AI integration`)
      .option("--json", "Output JSON", false)
      .action(async (opts = {}) => {
        try {
          const result = await handlers[commandName](opts);
          createResultLogger(logger, opts)(result);
        } catch (error) {
          createErrorLogger(logger, opts)(error);
          process.exitCode = 1;
        }
      });
  }
}

export function resolveCliContext(env = process.env) {
  return {
    profile: resolveProfileName(env),
    stateDir: resolveStateDir(env),
    configPath: resolveConfigPath(env)
  };
}

export const internals = {
  checkEndpoint,
  dockerExists,
  inspectContainer,
  inspectContainerRuntime,
  readConfig,
  probeRestTool,
  resolveConfigPath,
  resolveProfileName,
  resolveStateDir,
  runProcess,
  startContainer,
  validateActiveConfig,
  waitForEndpoint,
  writeConfig
};
