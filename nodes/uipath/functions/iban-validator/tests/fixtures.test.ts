import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import node from "../functions/ibanValidator.ts";

const dir = new URL("../fixtures/", import.meta.url);

for (const name of readdirSync(dir).filter((file) => file.endsWith(".json") && !file.endsWith(".fault.json"))) {
  test(`${name} gives the recorded output`, async () => {
    const fixture = JSON.parse(readFileSync(new URL(name, dir), "utf8"));
    assert.equal(fixture.operation, node.name);
    assert.deepEqual(await node.handler(fixture.input, {} as never), fixture.output);
  });
}
