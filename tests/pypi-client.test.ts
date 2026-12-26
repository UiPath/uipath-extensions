import { describe, expect, it } from "vitest";
import { createPypiClient, releaseUrl } from "../scripts/pypi-client.ts";

const FILE = {
  digests: { sha256: "a".repeat(64) },
  upload_time_iso_8601: "2026-10-01T12:00:00.000000Z",
  yanked: false,
};

describe("releaseUrl", () => {
  it("builds the PyPI JSON URL of one release", () => {
    expect(releaseUrl("httpx", "0.28.1")).toBe(
      "https://pypi.org/pypi/httpx/0.28.1/json",
    );
    expect(releaseUrl("uipath-langchain", "0.20.0rc1")).toBe(
      "https://pypi.org/pypi/uipath-langchain/0.20.0rc1/json",
    );
  });

  it.each([
    ["../x", "1.0"],
    ["x/y", "1.0"],
    ["", "1.0"],
    ["x", "1.0/../../y"],
    ["x", ""],
  ])("refuses the name %j with version %j", (name, version) => {
    expect(() => releaseUrl(name, version)).toThrow(
      /^invalid (PyPI name|version) /,
    );
  });
});

describe("createPypiClient", () => {
  it("maps each release file to its sha256, upload time and yanked flag", async () => {
    const urls: string[] = [];
    const client = createPypiClient(async (url) => {
      urls.push(url);
      return { urls: [FILE, { ...FILE, yanked: true }] };
    });
    expect(client.kind).toBe("pypi");
    expect(await client.release("httpx", "0.28.1")).toEqual({
      files: [
        {
          sha256: "a".repeat(64),
          uploadedAt: FILE.upload_time_iso_8601,
          yanked: false,
        },
        {
          sha256: "a".repeat(64),
          uploadedAt: FILE.upload_time_iso_8601,
          yanked: true,
        },
      ],
    });
    expect(urls).toEqual(["https://pypi.org/pypi/httpx/0.28.1/json"]);
  });

  it("returns undefined for a release PyPI does not have", async () => {
    const client = createPypiClient(async () => undefined);
    expect(await client.release("httpx", "9.9.9")).toBeUndefined();
  });

  it.each([
    ["no urls list", {}],
    ["a file without a digest", { urls: [{ ...FILE, digests: {} }] }],
    [
      "a file without an upload time",
      { urls: [{ ...FILE, upload_time_iso_8601: null }] },
    ],
    ["a file without a yanked flag", { urls: [{ ...FILE, yanked: "no" }] }],
  ])("throws on %s", async (_label, doc) => {
    const client = createPypiClient(async () => doc);
    await expect(client.release("httpx", "0.28.1")).rejects.toThrow(
      /has (no urls list|a file entry with missing fields)$/,
    );
  });

  it("keeps at most eight lookups in flight", async () => {
    let inFlight = 0;
    let peak = 0;
    const client = createPypiClient(async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight -= 1;
      return { urls: [FILE] };
    });
    await Promise.all(
      Array.from({ length: 40 }, (_, i) => client.release(`p${i}`, "1.0")),
    );
    expect(peak).toBe(8);
  });

  it("frees the slot when a lookup fails", async () => {
    let calls = 0;
    const client = createPypiClient(async () => {
      calls += 1;
      throw new Error("network down");
    });
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, (_, i) => client.release(`p${i}`, "1.0")),
    );
    expect(results.every((r) => r.status === "rejected")).toBe(true);
    expect(calls).toBe(20);
  });
});
