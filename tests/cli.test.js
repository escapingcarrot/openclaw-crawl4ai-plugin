import test from "node:test";
import assert from "node:assert/strict";

import { registerCrawl4aiCli } from "../src/cli.js";

function createProgram() {
  const program = {
    commands: [],
    command(name) {
      const command = createCommand(name);
      this.commands.push(command);
      return command;
    }
  };
  return program;
}

function createCommand(name) {
  return {
    _name: name,
    commands: [],
    description() {
      return this;
    },
    action(handler) {
      this._action = handler;
      return this;
    },
    command(childName) {
      const child = createCommand(childName);
      this.commands.push(child);
      return child;
    },
    option() {
      return this;
    },
    requiredOption() {
      return this;
    },
    name() {
      return this._name;
    }
  };
}

test("registerCrawl4aiCli adds the crawl4ai command with up/down/status/doctor subcommands", () => {
  const program = createProgram();
  registerCrawl4aiCli(program, {
    handlers: {
      up: async () => {},
      down: async () => {},
      status: async () => {},
      doctor: async () => {}
    }
  });

  const crawl4ai = program.commands.find((command) => command.name() === "crawl4ai");
  assert.ok(crawl4ai);

  const subcommands = crawl4ai.commands.map((command) => command.name()).sort();
  assert.deepEqual(subcommands, ["doctor", "down", "status", "up"]);
});

test("registerCrawl4aiCli logs a readable error and sets a failing exit code when a handler throws", async () => {
  const program = createProgram();
  const errors = [];
  const previousExitCode = process.exitCode;
  process.exitCode = undefined;
  try {
    registerCrawl4aiCli(program, {
      logger: {
        info() {},
        error(message) {
          errors.push(message);
        }
      },
      handlers: {
        up: async () => {
          throw new Error("Docker is not available on PATH.");
        },
        down: async () => {},
        status: async () => {},
        doctor: async () => {}
      }
    });

    const crawl4ai = program.commands.find((command) => command.name() === "crawl4ai");
    const up = crawl4ai.commands.find((command) => command.name() === "up");

    await up._action({ json: false });

    assert.deepEqual(errors, ["Docker is not available on PATH."]);
    assert.equal(process.exitCode, 1);
  } finally {
    process.exitCode = previousExitCode;
  }
});
