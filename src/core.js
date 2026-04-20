import process from "node:process";
import { fileURLToPath } from "node:url";
import packageJson from "../package.json" with { type: "json" };

const DEFAULT_BASE_URL = "http://127.0.0.1:11235";
const DEFAULT_TRANSPORT = "sse";
const DEFAULT_IMAGE = "unclecode/crawl4ai:latest";
const DEFAULT_CONTAINER_NAME = "crawl4ai";
const DEFAULT_HOST_PORT = 11235;
const DEFAULT_PROXY_SERVER = "http://127.0.0.1:7897";
const DEFAULT_PROXY_NO_PROXY = [
  "127.0.0.1",
  "localhost"
];
const LEGACY_PROXY_SERVER = "http://host.docker.internal:7897";
const LEGACY_PROXY_NO_PROXY = [
  "127.0.0.1",
  "localhost",
  "host.docker.internal"
];
const BRIDGE_API_TOKEN_ENV = "CRAWL4AI_API_TOKEN";
const BRIDGE_PROXY_SERVER_ENV = "CRAWL4AI_PROXY_SERVER";
const BRIDGE_NO_PROXY_ENV = "CRAWL4AI_NO_PROXY";
const BRIDGE_SCRIPT_PATH = fileURLToPath(new URL("./mcp-bridge.js", import.meta.url));
const BRIDGE_CONFIG_VERSION = packageJson.version;

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function normalizeString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function compactObject(value) {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined)
  );
}

function normalizeStringArray(value, fallback = []) {
  if (Array.isArray(value)) {
    const normalized = value
      .map((entry) => normalizeString(entry))
      .filter(Boolean);
    return normalized.length ? normalized : [...fallback];
  }

  if (typeof value === "string") {
    const normalized = value
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
    return normalized.length ? normalized : [...fallback];
  }

  return [...fallback];
}

function sameStringArray(left = [], right = []) {
  return left.length === right.length && left.every((entry, index) => entry === right[index]);
}

function normalizeProxyConfig(input = {}) {
  const rawServer = normalizeString(input.server);
  const explicitEnabled = input.enabled;
  const proxyEnabled = explicitEnabled === true || (explicitEnabled !== false && Boolean(rawServer));
  if (!proxyEnabled) {
    return {
      enabled: false
    };
  }

  const rawNoProxy = normalizeStringArray(input.noProxy, DEFAULT_PROXY_NO_PROXY);
  const useLegacyServer = rawServer === LEGACY_PROXY_SERVER;
  const useLegacyNoProxy = sameStringArray(rawNoProxy, LEGACY_PROXY_NO_PROXY);

  return {
    enabled: true,
    server: useLegacyServer || !rawServer ? DEFAULT_PROXY_SERVER : rawServer,
    noProxy: useLegacyServer && useLegacyNoProxy
      ? [...DEFAULT_PROXY_NO_PROXY]
      : rawNoProxy
  };
}

function isLoopbackProxyServer(server) {
  try {
    const url = new URL(server);
    return url.hostname === "127.0.0.1" || url.hostname === "localhost";
  } catch {
    return false;
  }
}

export function resolvePluginConfig(input = {}) {
  const baseUrl = normalizeString(input.baseUrl) || DEFAULT_BASE_URL;
  const transport = normalizeString(input.transport) || DEFAULT_TRANSPORT;
  const apiToken = normalizeString(input.apiToken) || undefined;
  const dockerInput = input.docker && typeof input.docker === "object" ? input.docker : {};
  const proxyInput = dockerInput.proxy && typeof dockerInput.proxy === "object" ? dockerInput.proxy : {};
  const proxy = normalizeProxyConfig(proxyInput);
  const docker = compactObject({
    image: normalizeString(dockerInput.image) || DEFAULT_IMAGE,
    containerName: normalizeString(dockerInput.containerName) || DEFAULT_CONTAINER_NAME,
    hostPort: Number.isFinite(dockerInput.hostPort)
      ? Math.trunc(dockerInput.hostPort)
      : DEFAULT_HOST_PORT,
    proxy
  });

  return compactObject({
    baseUrl: stripTrailingSlash(baseUrl),
    transport,
    apiToken,
    docker
  });
}

export function stripTrailingSlash(value) {
  const normalized = normalizeString(value);
  return normalized.replace(/\/+$/, "") || DEFAULT_BASE_URL;
}

export function buildMcpServerConfig(input = {}) {
  const pluginConfig = resolvePluginConfig(input);
  const args = [
    BRIDGE_SCRIPT_PATH,
    "--base-url",
    pluginConfig.baseUrl,
    "--bridge-version",
    BRIDGE_CONFIG_VERSION
  ];
  const env = compactObject({
    [BRIDGE_API_TOKEN_ENV]: pluginConfig.apiToken,
    [BRIDGE_PROXY_SERVER_ENV]: pluginConfig.docker?.proxy?.enabled
      ? pluginConfig.docker.proxy.server
      : undefined,
    [BRIDGE_NO_PROXY_ENV]: pluginConfig.docker?.proxy?.enabled
      ? pluginConfig.docker.proxy.noProxy.join(",")
      : undefined
  });
  return compactObject({
    command: process.execPath,
    args,
    env: Object.keys(env).length ? env : undefined
  });
}

export function buildRemoteMcpUrl(input = {}) {
  const pluginConfig = resolvePluginConfig(input);
  return `${pluginConfig.baseUrl}/mcp/sse`;
}

export function buildDockerRunArgs(input = {}) {
  const pluginConfig = resolvePluginConfig({ docker: input });
  const args = [
    "run",
    "-d",
    "--name",
    pluginConfig.docker.containerName,
    "--shm-size=1g"
  ];

  if (pluginConfig.docker.proxy?.enabled) {
    if (isLoopbackProxyServer(pluginConfig.docker.proxy.server)) {
      args.push("--network", "host");
    } else {
      args.push("--add-host", "host.docker.internal:host-gateway");
    }
    args.push(
      "-e",
      `HTTP_PROXY=${pluginConfig.docker.proxy.server}`,
      "-e",
      `HTTPS_PROXY=${pluginConfig.docker.proxy.server}`,
      "-e",
      `ALL_PROXY=${pluginConfig.docker.proxy.server}`,
      "-e",
      `NO_PROXY=${pluginConfig.docker.proxy.noProxy.join(",")}`
    );
  }

  if (!(pluginConfig.docker.proxy?.enabled && isLoopbackProxyServer(pluginConfig.docker.proxy.server))) {
    args.push("-p", `127.0.0.1:${pluginConfig.docker.hostPort}:11235`);
  }

  args.push(pluginConfig.docker.image);

  return args;
}

export function upsertCrawl4aiConfig(config = {}, options = {}) {
  const next = clone(config) ?? {};
  const pluginConfig = resolvePluginConfig(options.pluginConfig);

  const plugins = next.plugins && typeof next.plugins === "object" ? next.plugins : {};
  const entries = plugins.entries && typeof plugins.entries === "object" ? plugins.entries : {};
  entries.crawl4ai = {
    enabled: true,
    config: pluginConfig
  };
  next.plugins = {
    ...plugins,
    entries
  };

  const mcp = next.mcp && typeof next.mcp === "object" ? next.mcp : {};
  const servers = mcp.servers && typeof mcp.servers === "object" ? mcp.servers : {};
  servers.crawl4ai = buildMcpServerConfig(pluginConfig);
  next.mcp = {
    ...mcp,
    servers
  };

  return next;
}

export function removeCrawl4aiConfig(config = {}) {
  const next = clone(config) ?? {};
  const plugins = next.plugins && typeof next.plugins === "object" ? next.plugins : undefined;
  if (plugins?.entries && typeof plugins.entries === "object") {
    delete plugins.entries.crawl4ai;
    if (Object.keys(plugins.entries).length === 0) delete plugins.entries;
  }
  if (plugins && Object.keys(plugins).length === 0) delete next.plugins;

  const mcp = next.mcp && typeof next.mcp === "object" ? next.mcp : undefined;
  if (mcp?.servers && typeof mcp.servers === "object") {
    delete mcp.servers.crawl4ai;
    if (Object.keys(mcp.servers).length === 0) delete mcp.servers;
  }
  if (mcp && Object.keys(mcp).length === 0) delete next.mcp;

  return next;
}

export const defaults = {
  DEFAULT_BASE_URL,
  DEFAULT_TRANSPORT,
  DEFAULT_IMAGE,
  DEFAULT_CONTAINER_NAME,
  DEFAULT_HOST_PORT,
  DEFAULT_PROXY_SERVER,
  DEFAULT_PROXY_NO_PROXY,
  LEGACY_PROXY_SERVER,
  LEGACY_PROXY_NO_PROXY
};

export const bridge = {
  apiTokenEnvName: BRIDGE_API_TOKEN_ENV,
  proxyServerEnvName: BRIDGE_PROXY_SERVER_ENV,
  noProxyEnvName: BRIDGE_NO_PROXY_ENV,
  scriptPath: BRIDGE_SCRIPT_PATH,
  configVersion: BRIDGE_CONFIG_VERSION
};
