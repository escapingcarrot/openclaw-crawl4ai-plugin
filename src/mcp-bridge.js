#!/usr/bin/env node

import process from "node:process";

import { bridge } from "./core.js";
import { runBridge } from "./bridge-runtime.js";

function parseArgs(argv) {
  const args = Array.from(argv);
  let baseUrl;
  let bridgeVersion;

  for (let index = 0; index < args.length; index += 1) {
    const value = args[index];
    if (value === "--base-url") {
      baseUrl = args[index + 1];
      index += 1;
      continue;
    }
    if (value === "--bridge-version") {
      bridgeVersion = args[index + 1];
      index += 1;
    }
  }

  if (!baseUrl) {
    throw new Error("Missing required --base-url argument.");
  }

  return {
    baseUrl,
    bridgeVersion
  };
}

async function main() {
  const { baseUrl, bridgeVersion } = parseArgs(process.argv.slice(2));
  const apiToken = process.env[bridge.apiTokenEnvName];

  try {
    await runBridge({
      baseUrl,
      apiToken,
      bridgeVersion,
      logger: console
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

await main();
