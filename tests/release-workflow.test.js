import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import {
  buildRetentionPolicy,
  parseArgs,
  resolveReleaseProxyConfig,
  shouldUseSharedRuntime
} from "../scripts/release-verify.mjs";

test("parseArgs enables keep-evidence only when explicitly requested", () => {
  assert.deepEqual(parseArgs([]), { keepEvidence: false });
  assert.deepEqual(parseArgs(["--keep-evidence"]), { keepEvidence: true });
});

test("buildRetentionPolicy uses balanced cleanup by default", () => {
  assert.deepEqual(buildRetentionPolicy({ keepEvidence: false, failed: false }), {
    keepArtifacts: true,
    keepFailureLogs: true,
    keepTempState: false,
    cleanupTmpDirs: true
  });

  assert.deepEqual(buildRetentionPolicy({ keepEvidence: false, failed: true }), {
    keepArtifacts: true,
    keepFailureLogs: true,
    keepTempState: false,
    cleanupTmpDirs: true
  });
});

test("buildRetentionPolicy preserves temp state only for explicit failure forensics", () => {
  assert.deepEqual(buildRetentionPolicy({ keepEvidence: true, failed: true }), {
    keepArtifacts: true,
    keepFailureLogs: true,
    keepTempState: true,
    cleanupTmpDirs: false
  });
});

test("shouldUseSharedRuntime only reuses a live runtime for loopback-proxy host-network cases", () => {
  assert.equal(
    shouldUseSharedRuntime({
      proxyServer: "http://127.0.0.1:7897",
      hasRunningDefaultContainer: true
    }),
    true
  );
  assert.equal(
    shouldUseSharedRuntime({
      proxyServer: "http://127.0.0.1:7897",
      hasRunningDefaultContainer: false
    }),
    false
  );
  assert.equal(
    shouldUseSharedRuntime({
      proxyServer: "http://10.0.0.2:7897",
      hasRunningDefaultContainer: true
    }),
    false
  );
});

test("resolveReleaseProxyConfig keeps proxy disabled unless explicitly requested", () => {
  assert.deepEqual(resolveReleaseProxyConfig({}), {
    enabled: false
  });

  assert.deepEqual(resolveReleaseProxyConfig({
    CRAWL4AI_PROXY_ENABLED: "true"
  }), {
    enabled: true,
    server: "http://127.0.0.1:7897",
    noProxy: ["127.0.0.1", "localhost"]
  });

  assert.deepEqual(resolveReleaseProxyConfig({
    CRAWL4AI_PROXY_SERVER: "http://10.0.0.2:7897",
    CRAWL4AI_NO_PROXY: "127.0.0.1,localhost,.internal"
  }), {
    enabled: true,
    server: "http://10.0.0.2:7897",
    noProxy: ["127.0.0.1", "localhost", ".internal"]
  });
});

test("package.json exposes a release verification script", async () => {
  const raw = await readFile(new URL("../package.json", import.meta.url), "utf8");
  const manifest = JSON.parse(raw);

  assert.equal(manifest.scripts["release:verify"], "node ./scripts/release-verify.mjs");
  assert.equal(
    manifest.scripts["release:verify:keep-evidence"],
    "node ./scripts/release-verify.mjs --keep-evidence"
  );
});
