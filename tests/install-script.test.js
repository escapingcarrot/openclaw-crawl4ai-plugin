import test from "node:test";
import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";

test("install-and-verify shell entrypoint exists and is executable", async () => {
  const scriptUrl = new URL("../scripts/install-and-verify.sh", import.meta.url);
  await access(scriptUrl, fsConstants.F_OK | fsConstants.X_OK);
});

test("README advertises the one-command installer", async () => {
  const raw = await readFile(new URL("../README.md", import.meta.url), "utf8");
  assert.match(raw, /bash \.\/scripts\/install-and-verify\.sh/);
  assert.match(raw, /CRAWL4AI_PROXY_SERVER=http:\/\/127\.0\.0\.1:7897 bash \.\/scripts\/install-and-verify\.sh/);
});

test("package.json exposes the install-and-verify helper script", async () => {
  const raw = await readFile(new URL("../package.json", import.meta.url), "utf8");
  const manifest = JSON.parse(raw);

  assert.equal(manifest.scripts["install:verify"], "bash ./scripts/install-and-verify.sh");
});

test("install script documents the optional proxy environment variables", async () => {
  const raw = await readFile(new URL("../scripts/install-and-verify.sh", import.meta.url), "utf8");
  assert.match(raw, /CRAWL4AI_PROXY_SERVER/);
  assert.match(raw, /CRAWL4AI_PROXY_ENABLED=false/);
});
