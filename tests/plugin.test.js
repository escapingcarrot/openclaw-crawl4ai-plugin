import test from "node:test";
import assert from "node:assert/strict";

import plugin from "../index.js";

test("plugin config schema exposes docker proxy fields in the runtime metadata", () => {
  const dockerSchema = plugin.configSchema?.jsonSchema?.properties?.docker;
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
