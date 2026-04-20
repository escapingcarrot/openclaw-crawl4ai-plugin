import { spawn } from "node:child_process";
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ARTIFACT_ROOT = join(REPO_ROOT, "artifacts", "release-verification");
const TMP_PREFIX = "openclaw-crawl4ai-";
const DEFAULT_PROXY_SERVER = "http://127.0.0.1:7897";
const DEFAULT_NO_PROXY = "127.0.0.1,localhost";
const GITHUB_REPO_URL = "https://github.com/Fincept-Corporation/FinceptTerminal";

export function parseArgs(argv) {
  return {
    keepEvidence: argv.includes("--keep-evidence")
  };
}

export function buildRetentionPolicy({ keepEvidence, failed }) {
  return {
    keepArtifacts: true,
    keepFailureLogs: true,
    keepTempState: keepEvidence && failed,
    cleanupTmpDirs: !(keepEvidence && failed)
  };
}

export function shouldUseSharedRuntime({ proxyServer, hasRunningDefaultContainer }) {
  return Boolean(proxyServer) && isLoopbackProxyServer(proxyServer) && hasRunningDefaultContainer;
}

function parseBooleanFlag(value) {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().toLowerCase();
  if (!normalized) return undefined;
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return undefined;
}

function splitCsv(value, fallback) {
  if (typeof value !== "string") return [...fallback];
  const normalized = value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  return normalized.length ? normalized : [...fallback];
}

export function resolveReleaseProxyConfig(env = process.env) {
  const explicitEnabled = parseBooleanFlag(env.CRAWL4AI_PROXY_ENABLED);
  const server = typeof env.CRAWL4AI_PROXY_SERVER === "string"
    ? env.CRAWL4AI_PROXY_SERVER.trim()
    : "";
  const enabled = explicitEnabled === true || (explicitEnabled !== false && Boolean(server));

  if (!enabled) {
    return {
      enabled: false
    };
  }

  return {
    enabled: true,
    server: server || DEFAULT_PROXY_SERVER,
    noProxy: splitCsv(env.CRAWL4AI_NO_PROXY, DEFAULT_NO_PROXY.split(","))
  };
}

function timestampForFile(date = new Date()) {
  return date.toISOString().replaceAll(":", "-").replaceAll(".", "-");
}

function stripAnsi(text) {
  return text.replaceAll(/\u001B\[[0-9;]*m/g, "");
}

function printStep(message) {
  console.log(`[release:verify] ${message}`);
}

function makeLogger(logLines) {
  return (message = "") => {
    const line = `[${new Date().toISOString()}] ${message}`;
    logLines.push(line);
    console.log(message);
  };
}

async function runCommand({
  command,
  args = [],
  cwd = REPO_ROOT,
  env = process.env,
  allowFailure = false,
  log
}) {
  const startedAt = Date.now();
  log(`$ ${command} ${args.join(" ")}`.trim());
  return await new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(command, args, {
      cwd,
      env: {
        ...env,
        FORCE_COLOR: "0"
      },
      stdio: ["ignore", "pipe", "pipe"]
    });

    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", (error) => {
      rejectPromise(error);
    });
    child.on("close", (code) => {
      const result = {
        command,
        args,
        cwd,
        exitCode: code ?? 1,
        stdout: stripAnsi(stdout),
        stderr: stripAnsi(stderr),
        durationMs: Date.now() - startedAt
      };
      if (result.stdout.trim()) {
        log(result.stdout.trimEnd());
      }
      if (result.stderr.trim()) {
        log(result.stderr.trimEnd());
      }
      if (!allowFailure && result.exitCode !== 0) {
        const error = new Error(`${command} exited with code ${result.exitCode}`);
        error.result = result;
        rejectPromise(error);
        return;
      }
      resolvePromise(result);
    });
  });
}

async function findAvailablePort(start = 11236, attempts = 50) {
  for (let port = start; port < start + attempts; port += 1) {
    const isAvailable = await new Promise((resolvePromise) => {
      const server = createServer();
      server.once("error", () => resolvePromise(false));
      server.listen(port, "127.0.0.1", () => {
        server.close(() => resolvePromise(true));
      });
    });
    if (isAvailable) {
      return port;
    }
  }
  throw new Error(`Could not find an available localhost port starting from ${start}.`);
}

function isLoopbackProxyServer(proxyServer) {
  try {
    const url = new URL(proxyServer);
    return ["127.0.0.1", "localhost"].includes(url.hostname);
  } catch {
    return false;
  }
}

function extractJsonObject(text) {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) {
    throw new Error("Could not find a JSON object in command output.");
  }
  return JSON.parse(text.slice(start, end + 1));
}

async function configureIsolatedState({ configPath, containerName, hostPort, baseUrl, proxyConfig }) {
  const raw = await readFile(configPath, "utf8");
  const config = raw.trim() ? JSON.parse(raw) : {};
  const dockerConfig = {
    ...(config.plugins?.entries?.crawl4ai?.config?.docker ?? {}),
    containerName,
    hostPort
  };

  if (proxyConfig?.enabled) {
    dockerConfig.proxy = {
      enabled: true,
      server: proxyConfig.server,
      noProxy: proxyConfig.noProxy
    };
  } else {
    dockerConfig.proxy = {
      enabled: false
    };
  }

  const pluginEntry = {
    ...(config.plugins?.entries?.crawl4ai ?? {}),
    enabled: true,
    config: {
      ...(config.plugins?.entries?.crawl4ai?.config ?? {}),
      baseUrl,
      docker: dockerConfig
    }
  };

  config.plugins = {
    ...(config.plugins ?? {}),
    entries: {
      ...(config.plugins?.entries ?? {}),
      crawl4ai: pluginEntry
    }
  };

  await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
}

async function callBridgeTools({ bridgePath, baseUrl, bridgeVersion, log }) {
  const clientModuleUrl = new URL(
    "../node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js",
    import.meta.url
  );
  const stdioModuleUrl = new URL(
    "../node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js",
    import.meta.url
  );
  const { Client } = await import(clientModuleUrl.href);
  const { StdioClientTransport } = await import(stdioModuleUrl.href);

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [bridgePath, "--base-url", baseUrl, "--bridge-version", bridgeVersion],
    env: process.env
  });

  const client = new Client({ name: "release-verify", version: bridgeVersion }, { capabilities: {} });
  await client.connect(transport);
  try {
    const checks = [
      ["md", { url: "https://example.com", f: "fit", c: "1" }],
      ["html", { url: GITHUB_REPO_URL }],
      [
        "crawl",
        {
          urls: [GITHUB_REPO_URL],
          browser_config: { headless: true },
          crawler_config: { stream: false }
        }
      ]
    ];

    const results = [];
    for (const [name, arguments_] of checks) {
      const result = await client.callTool({ name, arguments: arguments_ });
      const summary = {
        name,
        isError: result.isError === true,
        contentLength: JSON.stringify(result.content ?? []).length
      };
      log(`tool:${name} ${JSON.stringify(summary)}`);
      if (summary.isError) {
        throw new Error(`Bridge tool ${name} reported an error.`);
      }
      results.push(summary);
    }
    return results;
  } finally {
    await client.close();
  }
}

async function readJsonFile(path) {
  const raw = await readFile(path, "utf8");
  return raw.trim() ? JSON.parse(raw) : {};
}

async function removeResidualCrawl4aiConfig(configPath) {
  const config = await readJsonFile(configPath);
  let changed = false;

  if (config.plugins?.entries?.crawl4ai !== undefined) {
    delete config.plugins.entries.crawl4ai;
    changed = true;
  }

  if (config.mcp?.servers?.crawl4ai !== undefined) {
    delete config.mcp.servers.crawl4ai;
    changed = true;
  }

  if (changed) {
    await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  }
}

async function listManagedTmpDirs() {
  const entries = await readdir(tmpdir(), { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(TMP_PREFIX))
    .map((entry) => join(tmpdir(), entry.name))
    .sort();
}

async function removePathIfExists(path) {
  await rm(path, { recursive: true, force: true });
}

async function cleanupTmpDirs({ preserve = new Set() } = {}) {
  const tmpDirs = await listManagedTmpDirs();
  for (const path of tmpDirs) {
    if (!preserve.has(path)) {
      await removePathIfExists(path);
    }
  }
}

async function verifyContainerAbsent(containerName) {
  const result = await runCommand({
    command: "docker",
    args: ["ps", "-aq", "--filter", `name=^/${containerName}$`],
    allowFailure: false,
    log: () => {}
  });
  return result.stdout.trim() === "";
}

async function containerIsRunning(containerName) {
  const result = await runCommand({
    command: "docker",
    args: ["ps", "--filter", `name=^/${containerName}$`, "--format", "{{.Names}}"],
    allowFailure: false,
    log: () => {}
  });
  return result.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .includes(containerName);
}

async function fileExists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const logLines = [];
  const log = makeLogger(logLines);
  const runId = timestampForFile();
  const summaryPath = join(ARTIFACT_ROOT, `${runId}.json`);
  const logPath = join(ARTIFACT_ROOT, `${runId}.log`);
  const stateDir = join(tmpdir(), `${TMP_PREFIX}release-verify-${runId}`);
  const configPath = join(stateDir, "openclaw.json");
  const summary = {
    runId,
    keepEvidence: args.keepEvidence,
    steps: {},
    cleanup: {},
    retainedArtifacts: [],
    failed: false,
    runtimeMode: null
  };

  await mkdir(ARTIFACT_ROOT, { recursive: true });

  let tgzPath;
  let containerName;
  let isolatedEnv;
  let usingSharedRuntime = false;
  const proxyConfig = resolveReleaseProxyConfig(process.env);
  try {
    printStep("Installing dependencies");
    summary.steps.npmCi = await runCommand({
      command: "npm",
      args: ["ci"],
      log
    });

    printStep("Running test suite");
    summary.steps.npmTest = await runCommand({
      command: "npm",
      args: ["test"],
      log
    });

    printStep("Packing release tgz");
    const packResult = await runCommand({
      command: "npm",
      args: ["pack", "--json"],
      log
    });
    summary.steps.npmPack = packResult;
    const packJson = JSON.parse(packResult.stdout.trim());
    tgzPath = join(REPO_ROOT, packJson[0].filename);
    summary.retainedArtifacts.push(tgzPath);

    printStep("Preparing isolated OpenClaw state");
    await removePathIfExists(stateDir);
    await mkdir(stateDir, { recursive: true });

    isolatedEnv = {
      ...process.env,
      OPENCLAW_STATE_DIR: stateDir,
      OPENCLAW_CONFIG_PATH: configPath
    };

    const hasRunningDefaultContainer = await containerIsRunning("crawl4ai");
    usingSharedRuntime = shouldUseSharedRuntime({
      proxyServer: proxyConfig.enabled ? proxyConfig.server : undefined,
      hasRunningDefaultContainer
    });
    summary.runtimeMode = usingSharedRuntime ? "shared-runtime" : "isolated-runtime";

    const usesLoopbackProxy = proxyConfig.enabled && isLoopbackProxyServer(proxyConfig.server);
    const hostPort = usesLoopbackProxy ? 11235 : await findAvailablePort();
    containerName = usingSharedRuntime
      ? "crawl4ai"
      : `crawl4ai-release-verify-${usesLoopbackProxy ? runId : hostPort}`;
    const baseUrl = `http://127.0.0.1:${hostPort}`;

    printStep("Installing tgz into isolated state");
    summary.steps.install = await runCommand({
      command: "openclaw",
      args: ["plugins", "install", "--dangerously-force-unsafe-install", tgzPath],
      env: isolatedEnv,
      log
    });

    await configureIsolatedState({
      configPath,
      containerName,
      hostPort,
      baseUrl,
      proxyConfig
    });

    printStep(
      usingSharedRuntime
        ? "Syncing isolated config against the shared runtime"
        : "Starting isolated runtime"
    );
    summary.steps.up = await runCommand({
      command: "openclaw",
      args: ["crawl4ai", "up", "--json"],
      env: isolatedEnv,
      log
    });

    printStep("Checking status");
    const statusResult = await runCommand({
      command: "openclaw",
      args: ["crawl4ai", "status", "--json"],
      env: isolatedEnv,
      log
    });
    summary.steps.status = extractJsonObject(statusResult.stdout || statusResult.stderr);

    printStep("Running doctor");
    const doctorResult = await runCommand({
      command: "openclaw",
      args: ["crawl4ai", "doctor", "--json"],
      env: isolatedEnv,
      log
    });
    summary.steps.doctor = extractJsonObject(doctorResult.stdout || doctorResult.stderr);

    printStep("Verifying live MCP tool calls");
    const installedBridgePath = join(stateDir, "extensions", "crawl4ai", "src", "mcp-bridge.js");
    summary.steps.bridgeCalls = await callBridgeTools({
      bridgePath: installedBridgePath,
      baseUrl,
      bridgeVersion: JSON.parse(await readFile(join(REPO_ROOT, "package.json"), "utf8")).version,
      log
    });

    if (usingSharedRuntime) {
      printStep("Skipping destructive down because a shared runtime was already active");
      summary.steps.down = {
        skipped: true,
        reason: "shared-runtime"
      };
    } else {
      printStep("Stopping isolated runtime");
      summary.steps.down = await runCommand({
        command: "openclaw",
        args: ["crawl4ai", "down", "--json"],
        env: isolatedEnv,
        log
      });
    }

    printStep("Uninstalling plugin from isolated state");
    summary.steps.uninstall = await runCommand({
      command: "openclaw",
      args: ["plugins", "uninstall", "crawl4ai", "--force"],
      env: isolatedEnv,
      log
    });
    await removeResidualCrawl4aiConfig(configPath);

    printStep("Rechecking cleanup state");
    const isolatedConfig = await readJsonFile(configPath);
    const extensionPath = join(stateDir, "extensions", "crawl4ai");
    summary.cleanup.configEntryRemoved = isolatedConfig.plugins?.entries?.crawl4ai === undefined;
    summary.cleanup.mcpEntryRemoved = isolatedConfig.mcp?.servers?.crawl4ai === undefined;
    summary.cleanup.extensionRemoved = !(await fileExists(extensionPath));
    if (usingSharedRuntime) {
      summary.cleanup.sharedRuntimeStillRunning = await containerIsRunning(containerName);
    } else {
      summary.cleanup.containerRemoved = await verifyContainerAbsent(containerName);
    }

    const retentionPolicy = buildRetentionPolicy({ keepEvidence: args.keepEvidence, failed: false });
    await writeFile(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
    await writeFile(logPath, `${logLines.join("\n")}\n`, "utf8");
    summary.retainedArtifacts.push(summaryPath, logPath);

    if (retentionPolicy.keepTempState) {
      summary.cleanup.stateDirRetained = true;
    } else {
      await removePathIfExists(stateDir);
      summary.cleanup.stateDirRetained = false;
    }

    if (retentionPolicy.cleanupTmpDirs) {
      await cleanupTmpDirs();
    }

    const remainingTmpDirs = await listManagedTmpDirs();
    summary.cleanup.remainingTmpDirs = remainingTmpDirs;

    const cleanupChecks = [
      summary.cleanup.configEntryRemoved,
      summary.cleanup.mcpEntryRemoved,
      summary.cleanup.extensionRemoved,
      usingSharedRuntime
        ? summary.cleanup.sharedRuntimeStillRunning
        : summary.cleanup.containerRemoved,
      remainingTmpDirs.length === 0
    ];
    if (cleanupChecks.includes(false)) {
      throw new Error("Cleanup recheck failed.");
    }

    await writeFile(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
    printStep(`Release verification passed. Summary: ${summaryPath}`);
  } catch (error) {
    summary.failed = true;
    summary.error = {
      message: error.message,
      result: error.result ?? null
    };

    if (isolatedEnv) {
      if (!usingSharedRuntime) {
        await runCommand({
          command: "openclaw",
          args: ["crawl4ai", "down", "--json"],
          env: isolatedEnv,
          allowFailure: true,
          log
        });
      }
      await runCommand({
        command: "openclaw",
        args: ["plugins", "uninstall", "crawl4ai", "--force"],
        env: isolatedEnv,
        allowFailure: true,
        log
      });
    }

    const retentionPolicy = buildRetentionPolicy({ keepEvidence: args.keepEvidence, failed: true });
    await writeFile(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
    await writeFile(logPath, `${logLines.join("\n")}\n`, "utf8");
    summary.retainedArtifacts = [...new Set([...(summary.retainedArtifacts ?? []), summaryPath, logPath].filter(Boolean))];

    if (retentionPolicy.cleanupTmpDirs) {
      const preserve = retentionPolicy.keepTempState && stateDir ? new Set([stateDir]) : new Set();
      await cleanupTmpDirs({ preserve });
    }

    if (!retentionPolicy.keepTempState && stateDir) {
      await removePathIfExists(stateDir);
    }

    printStep(`Release verification failed. Summary: ${summaryPath}`);
    printStep(`Failure log: ${logPath}`);
    process.exitCode = 1;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await main();
}
