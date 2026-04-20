import { registerCrawl4aiCli, createCrawl4aiHandlers } from "./src/cli.js";

const CONFIG_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    baseUrl: {
      type: "string"
    },
    transport: {
      type: "string",
      enum: ["sse"]
    },
    apiToken: {
      type: ["string", "object"]
    },
    docker: {
      type: "object",
      additionalProperties: false,
      properties: {
        image: {
          type: "string"
        },
        containerName: {
          type: "string"
        },
        hostPort: {
          type: "number"
        },
        proxy: {
          type: "object",
          additionalProperties: false,
          properties: {
            enabled: {
              type: "boolean"
            },
            server: {
              type: "string"
            },
            noProxy: {
              type: ["string", "array"],
              items: {
                type: "string"
              }
            }
          }
        }
      }
    }
  }
};

const CONFIG_UI_HINTS = {
  baseUrl: {
    label: "Crawl4AI Base URL",
    help: "Base URL of the local Crawl4AI self-host service."
  },
  transport: {
    label: "Crawl4AI MCP Transport",
    help: "Transport used for the Crawl4AI MCP endpoint."
  },
  apiToken: {
    label: "Crawl4AI API Token",
    help: "Optional bearer token forwarded to the Crawl4AI MCP endpoint.",
    sensitive: true
  },
  docker: {
    label: "Docker Settings",
    help: "Docker image and container details used by the crawl4ai CLI helper."
  },
  "docker.proxy": {
    label: "Proxy Settings",
    help: "Optional outbound proxy passed into the Crawl4AI Docker container when the environment requires one."
  },
  "docker.proxy.enabled": {
    label: "Enable Proxy",
    help: "Whether the Crawl4AI Docker container should use an explicit outbound proxy."
  },
  "docker.proxy.server": {
    label: "Proxy Server",
    help: "Proxy URL exposed to the container, for example http://127.0.0.1:7897."
  },
  "docker.proxy.noProxy": {
    label: "No Proxy",
    help: "Comma-separated hosts that should bypass the proxy inside the container."
  }
};

function validateConfig(value) {
  if (value === undefined) return { ok: true, value: undefined };
  if (value == null || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, errors: ["crawl4ai config must be an object"] };
  }
  return { ok: true, value };
}

export default {
  id: "crawl4ai",
  name: "Crawl4AI",
  description: "Manage a local Crawl4AI Docker runtime and wire its MCP endpoint into OpenClaw.",
  configSchema: {
    validate: validateConfig,
    jsonSchema: CONFIG_JSON_SCHEMA,
    uiHints: CONFIG_UI_HINTS
  },
  register(api) {
    api.registerCli(({ program, config, logger }) => {
      registerCrawl4aiCli(program, {
        logger,
        handlers: createCrawl4aiHandlers({
          logger,
          config
        })
      });
    }, {
      descriptors: [
        {
          name: "crawl4ai",
          description: "Manage the Crawl4AI Docker runtime and MCP wiring",
          hasSubcommands: true
        }
      ]
    });
  }
};
