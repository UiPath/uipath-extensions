import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { verify } from "../functions/_verify.ts";
import { labeledSet } from "./labeled-set.ts";
import { recordedVerdicts, responses } from "./replay-data.ts";

const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: string | URL) => {
  const recorded = responses[String(url)];
  if (!recorded) throw new Error(`no recorded response for ${String(url)}`);
  const body =
    typeof recorded.body === "string"
      ? recorded.body
      : JSON.stringify(recorded.body);
  return new Response(body, { status: recorded.status });
}) as typeof fetch;

after(() => {
  globalThis.fetch = realFetch;
});

describe("replay of the recorded labeled-set responses", () => {
  for (const { id, label, ...reference } of labeledSet) {
    it(`${id} (${label})`, async () => {
      const output = await verify(reference);
      assert.ok(
        output.sourcesChecked.every((call) => call.status !== "error"),
        JSON.stringify(output.sourcesChecked),
      );
      assert.equal(output.verdict, recordedVerdicts[id]);
      if (label === "real") assert.equal(output.verdict, "verified");
      else assert.notEqual(output.verdict, "verified");
    });
  }
});
