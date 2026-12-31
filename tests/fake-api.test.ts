import { describe, expect, it } from "vitest";
import { fakeApi, type Routes } from "./fake-api.ts";

const asks = (routes: Routes) => {
  const { api } = fakeApi(routes);
  return [
    () => api.get("a"),
    () => api.getAll("a"),
    () => api.raw("a"),
    () => api.send("POST", "a"),
  ];
};

describe("fakeApi in strict mode", () => {
  it("says that an unstubbed route has no stub, not that it is absent", async () => {
    for (const ask of asks({ strict: true })) {
      await expect(ask()).rejects.toThrow("has no stub");
    }
  });

  it("answers 404 for a route declared absent", async () => {
    for (const ask of asks({ strict: true, absent: ["a", "POST a"] })) {
      await expect(ask()).rejects.toThrow("HTTP 404");
    }
  });

  it("changes nothing when strict is off", async () => {
    const [get, getAll, raw, send] = asks({});
    for (const ask of [get, getAll, raw]) {
      await expect(ask?.()).rejects.toThrow("HTTP 404");
    }
    await expect(send?.()).resolves.toEqual({});
  });
});
