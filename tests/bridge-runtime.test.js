import test from "node:test";
import assert from "node:assert/strict";

import {
  REMOTE_CALL_TIMEOUT_MS,
  forwardToolCall,
  normalizeJsonSchemaObject,
  normalizeToolDefinition
} from "../src/bridge-runtime.js";

test("normalizeJsonSchemaObject adds empty properties for bare object schemas", () => {
  const normalized = normalizeJsonSchemaObject({
    type: "object"
  });

  assert.deepEqual(normalized, {
    type: "object",
    properties: {},
    required: [],
    additionalProperties: false
  });
});

test("normalizeToolDefinition fixes invalid tool input schemas without changing metadata", () => {
  const normalized = normalizeToolDefinition({
    name: "ask",
    description: "Ask Crawl4AI to answer a question about a URL",
    inputSchema: {
      type: "object"
    }
  });

  assert.deepEqual(normalized, {
    name: "ask",
    description: "Ask Crawl4AI to answer a question about a URL",
    inputSchema: {
      type: "object",
      properties: {},
      required: [],
      additionalProperties: false
    }
  });
});

test("forwardToolCall uses an extended timeout for long-running Crawl4AI tools", async () => {
  const calls = [];
  const client = {
    async callTool(params, _schema, options) {
      calls.push({ params, options });
      return { content: [{ type: "text", text: "ok" }] };
    }
  };

  const result = await forwardToolCall({
    client,
    reconnect: async () => client,
    request: {
      params: {
        name: "crawl",
        arguments: {
          urls: ["https://example.com"]
        }
      }
    },
    logger: {
      error() {}
    }
  });

  assert.deepEqual(result, { content: [{ type: "text", text: "ok" }] });
  assert.deepEqual(calls, [
    {
      params: {
        name: "crawl",
        arguments: {
          urls: ["https://example.com"]
        }
      },
      options: {
        timeout: REMOTE_CALL_TIMEOUT_MS,
        maxTotalTimeout: REMOTE_CALL_TIMEOUT_MS,
        resetTimeoutOnProgress: true
      }
    }
  ]);
});

test("forwardToolCall reconnects once when the upstream client is temporarily disconnected", async () => {
  const calls = [];
  const initialClient = {
    async callTool() {
      throw new Error("Not connected");
    }
  };
  const recoveredClient = {
    async callTool(params, _schema, options) {
      calls.push({ params, options });
      return { content: [{ type: "text", text: "recovered" }] };
    }
  };

  let reconnects = 0;
  const result = await forwardToolCall({
    client: initialClient,
    reconnect: async () => {
      reconnects += 1;
      return recoveredClient;
    },
    request: {
      params: {
        name: "crawl",
        arguments: {
          urls: ["https://example.com"]
        }
      }
    },
    logger: {
      error() {}
    }
  });

  assert.equal(reconnects, 1);
  assert.deepEqual(result, { content: [{ type: "text", text: "recovered" }] });
  assert.equal(calls.length, 1);
});

test("forwardToolCall prefers the direct REST path for crawl requests when available", async () => {
  let restCalls = 0;
  let clientCalls = 0;

  const result = await forwardToolCall({
    client: {
      async callTool() {
        clientCalls += 1;
        return { content: [{ type: "text", text: "mcp" }] };
      }
    },
    reconnect: async () => {
      throw new Error("should not reconnect");
    },
    request: {
      params: {
        name: "crawl",
        arguments: {
          urls: ["https://example.com"]
        }
      }
    },
    restCall: async (request) => {
      restCalls += 1;
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(request.params.arguments)
          }
        ]
      };
    },
    logger: {
      error() {}
    }
  });

  assert.equal(restCalls, 1);
  assert.equal(clientCalls, 0);
  assert.deepEqual(result, {
    content: [
      {
        type: "text",
        text: JSON.stringify({
          urls: ["https://example.com"]
        })
      }
    ]
  });
});

test("forwardToolCall prefers the direct REST path for markdown requests when available", async () => {
  let restCalls = 0;
  let clientCalls = 0;

  const result = await forwardToolCall({
    client: {
      async callTool() {
        clientCalls += 1;
        return { content: [{ type: "text", text: "mcp" }] };
      }
    },
    reconnect: async () => {
      throw new Error("should not reconnect");
    },
    request: {
      params: {
        name: "md",
        arguments: {
          url: "https://example.com",
          f: "fit"
        }
      }
    },
    restCall: async (request) => {
      restCalls += 1;
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(request.params.arguments)
          }
        ]
      };
    },
    logger: {
      error() {}
    }
  });

  assert.equal(restCalls, 1);
  assert.equal(clientCalls, 0);
  assert.deepEqual(result, {
    content: [
      {
        type: "text",
        text: JSON.stringify({
          url: "https://example.com",
          f: "fit"
        })
      }
    ]
  });
});
