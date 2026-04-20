import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError
} from "@modelcontextprotocol/sdk/types.js";
import packageJson from "../package.json" with { type: "json" };

export const REMOTE_CALL_TIMEOUT_MS = 5 * 60 * 1000;
export const REST_TOOL_TIMEOUT_MS = 55 * 1000;
const REST_PREFERRED_TOOLS = new Set([
  "crawl",
  "md",
  "html",
  "screenshot",
  "pdf",
  "execute_js"
]);

function mapObjectValues(record, mapper) {
  return Object.fromEntries(
    Object.entries(record).map(([key, value]) => [key, mapper(value)])
  );
}

function compactObject(value) {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined)
  );
}

export function normalizeJsonSchemaObject(schema) {
  if (Array.isArray(schema)) {
    return schema.map((entry) => normalizeJsonSchemaObject(entry));
  }

  if (!schema || typeof schema !== "object") {
    return schema;
  }

  const normalized = { ...schema };

  if (normalized.properties && typeof normalized.properties === "object" && !Array.isArray(normalized.properties)) {
    normalized.properties = mapObjectValues(normalized.properties, (value) => normalizeJsonSchemaObject(value));
  }

  for (const key of ["anyOf", "oneOf", "allOf", "prefixItems"]) {
    if (Array.isArray(normalized[key])) {
      normalized[key] = normalized[key].map((value) => normalizeJsonSchemaObject(value));
    }
  }

  for (const key of ["items", "contains", "not", "if", "then", "else", "additionalProperties"]) {
    if (normalized[key] && typeof normalized[key] === "object") {
      normalized[key] = normalizeJsonSchemaObject(normalized[key]);
    }
  }

  for (const key of ["$defs", "definitions", "patternProperties", "dependentSchemas"]) {
    if (normalized[key] && typeof normalized[key] === "object" && !Array.isArray(normalized[key])) {
      normalized[key] = mapObjectValues(normalized[key], (value) => normalizeJsonSchemaObject(value));
    }
  }

  if (normalized.type === "object" && (!normalized.properties || typeof normalized.properties !== "object" || Array.isArray(normalized.properties))) {
    normalized.properties = {};
  }

  const hasEmptyProperties =
    normalized.properties &&
    typeof normalized.properties === "object" &&
    !Array.isArray(normalized.properties) &&
    Object.keys(normalized.properties).length === 0;

  if (normalized.type === "object" && hasEmptyProperties && !Array.isArray(normalized.required)) {
    normalized.required = [];
  }

  if (normalized.type === "object" && hasEmptyProperties && !("additionalProperties" in normalized)) {
    normalized.additionalProperties = false;
  }

  return normalized;
}

export function normalizeToolDefinition(tool) {
  return compactObject({
    ...tool,
    inputSchema: normalizeJsonSchemaObject(tool.inputSchema),
    outputSchema: normalizeJsonSchemaObject(tool.outputSchema)
  });
}

function isRecoverableRemoteError(error) {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("Not connected") || message.includes("Request timed out");
}

export async function forwardToolCall({
  client,
  reconnect,
  request,
  restCall,
  logger = console
}) {
  if (REST_PREFERRED_TOOLS.has(request.params.name) && typeof restCall === "function") {
    return await restCall(request);
  }

  const params = {
    name: request.params.name,
    arguments: request.params.arguments
  };
  const options = {
    timeout: REMOTE_CALL_TIMEOUT_MS,
    maxTotalTimeout: REMOTE_CALL_TIMEOUT_MS,
    resetTimeoutOnProgress: true
  };

  try {
    return await client.callTool(params, undefined, options);
  } catch (error) {
    if (!isRecoverableRemoteError(error) || typeof reconnect !== "function") {
      throw error;
    }

    logger.warn?.(`Retrying Crawl4AI tool ${request.params.name} after transient upstream failure: ${error instanceof Error ? error.message : String(error)}`);
    const recoveredClient = await reconnect();
    return await recoveredClient.callTool(params, undefined, options);
  }
}

function tryParseJson(text) {
  if (typeof text !== "string") return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export async function callRestTool({
  baseUrl,
  apiToken,
  toolName,
  arguments: args
}) {
  const url = new URL(`${String(baseUrl).replace(/\/+$/, "")}/${toolName}`);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REST_TOOL_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(apiToken
          ? {
              Authorization: `Bearer ${apiToken}`
            }
          : {})
      },
      body: JSON.stringify(args ?? {}),
      signal: controller.signal
    });

    const text = await response.text();
    const parsed = tryParseJson(text);
    return compactObject({
      content: [
        {
          type: "text",
          text: text || JSON.stringify(parsed ?? {})
        }
      ],
      structuredContent: parsed && typeof parsed === "object" ? parsed : undefined,
      isError: response.ok ? undefined : true
    });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      return {
        content: [
          {
            type: "text",
            text: `Crawl4AI ${toolName} request exceeded ${REST_TOOL_TIMEOUT_MS}ms and was aborted by the local bridge.`
          }
        ],
        isError: true
      };
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export async function runBridge({
  baseUrl,
  apiToken,
  bridgeVersion = packageJson.version,
  logger = console
}) {
  const remoteUrl = new URL(`${String(baseUrl).replace(/\/+$/, "")}/mcp/sse`);
  async function connectRemote() {
    const client = new Client({
      name: "openclaw-crawl4ai-bridge",
      version: bridgeVersion
    });
    const remoteTransport = new SSEClientTransport(remoteUrl, {
      requestInit: apiToken
        ? {
            headers: {
              Authorization: `Bearer ${apiToken}`
            }
          }
        : undefined
    });
    await client.connect(remoteTransport);
    return {
      client,
      remoteTransport
    };
  }

  let remote = await connectRemote();
  const listResult = await remote.client.listTools();
  const tools = listResult.tools.map(normalizeToolDefinition);

  const server = new Server({
    name: "openclaw-crawl4ai-bridge",
    version: bridgeVersion
  });
  server.registerCapabilities({
    tools: {}
  });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    try {
      return await forwardToolCall({
        client: remote.client,
        reconnect: async () => {
          await remote.client.close().catch(() => {});
          remote = await connectRemote();
          return remote.client;
        },
        restCall: async (request) => {
          return await callRestTool({
            baseUrl,
            apiToken,
            toolName: request.params.name,
            arguments: request.params.arguments
          });
        },
        request,
        logger
      });
    } catch (error) {
      logger.error?.(error instanceof Error ? error.message : String(error));
      if (error instanceof McpError) throw error;
      throw new McpError(
        ErrorCode.InternalError,
        error instanceof Error ? error.message : String(error)
      );
    }
  });

  const stdioTransport = new StdioServerTransport();
  await server.connect(stdioTransport);

  return {
    client: remote.client,
    remoteTransport: remote.remoteTransport,
    server,
    stdioTransport
  };
}
