import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("openclaw.plugin.json allows docker proxy configuration", async () => {
  const raw = await readFile(new URL("../openclaw.plugin.json", import.meta.url), "utf8");
  const manifest = JSON.parse(raw);
  const dockerSchema = manifest?.configSchema?.properties?.docker;
  const proxySchema = dockerSchema?.properties?.proxy;

  assert.equal(dockerSchema?.additionalProperties, false);
  assert.equal(proxySchema?.type, "object");
  assert.equal(proxySchema?.additionalProperties, false);
  assert.deepEqual(Object.keys(proxySchema?.properties ?? {}).sort(), [
    "enabled",
    "noProxy",
    "server"
  ]);
});

test("package.json is ready for tgz installation through openclaw plugins install", async () => {
  const raw = await readFile(new URL("../package.json", import.meta.url), "utf8");
  const manifest = JSON.parse(raw);

  assert.equal(manifest.private, false);
  assert.deepEqual(manifest.openclaw?.extensions, ["./index.js"]);
  assert.match(manifest.name, /^@openclaw\/.+/);
  assert.ok(manifest.files.includes("README.md"));
  assert.ok(manifest.files.includes("docs/"));
  assert.ok(manifest.files.includes("package-lock.json"));
});
