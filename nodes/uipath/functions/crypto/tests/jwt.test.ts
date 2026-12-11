import { FunctionError } from "@uipath/coded-functions-js-sdk";
import { describe, expect, it } from "vitest";
import crypto from "../functions/crypto.ts";

type Input = Parameters<typeof crypto.handler>[0];
const ctx = {} as Parameters<typeof crypto.handler>[1];
const run = (token: string) => crypto.handler({ operation: "jwtDecode", token } satisfies Input, ctx) as {
  result: string;
  valid: boolean;
  header: unknown;
  payload: unknown;
  expiresAt: string;
};

const INVALID_UTF8 = "JWT part is not valid UTF-8.";
const TIME_BUDGET_MS = 1000;
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const HEADER_PART = encode({ alg: "HS256" });
const VALID_PART = "eyJzdWIiOiIxIn0";
const INVALID_PART = "eyJhIjoi_yJ9";

const faultOf = (token: string): FunctionError => {
  try {
    run(token);
  } catch (error) {
    expect(error).toBeInstanceOf(FunctionError);
    return error as FunctionError;
  }
  throw new Error("expected a FunctionError");
};

describe("jwtDecode", () => {
  it("rejects a header that is not valid UTF-8", () => {
    const error = faultOf(`${INVALID_PART}.${VALID_PART}.sig`);
    expect(error.message).toBe(INVALID_UTF8);
    expect(error.errorCode).toBe("JWT_PART_NOT_UTF8");
  });

  it("rejects a payload that is not valid UTF-8", () => {
    const error = faultOf(`${VALID_PART}.${INVALID_PART}.sig`);
    expect(error.message).toBe(INVALID_UTF8);
    expect(error.errorCode).toBe("JWT_PART_NOT_UTF8");
  });

  const runtimeFaults = [
    {
      name: "a token with two parts",
      token: "abc.def",
      message: "A JWT has exactly three parts.",
      errorCode: "JWT_NOT_THREE_PARTS",
    },
    {
      name: "a token with four parts",
      token: "a.b.c.d",
      message: "A JWT has exactly three parts.",
      errorCode: "JWT_NOT_THREE_PARTS",
    },
    {
      name: "a part that is not base64url",
      token: `${HEADER_PART}.@@@@.sig`,
      message: "JWT part is not valid base64url.",
      errorCode: "JWT_PART_NOT_BASE64URL",
    },
    {
      name: "a part that decodes to text that is not JSON",
      token: "e30.ew.sig",
      message: "JWT part is not valid JSON.",
      errorCode: "JWT_PART_NOT_JSON",
    },
  ];

  for (const fault of runtimeFaults) {
    it(`rejects ${fault.name} with a FunctionError`, () => {
      const error = faultOf(fault.token);
      expect(error.message).toBe(fault.message);
      expect(error.errorCode).toBe(fault.errorCode);
    });
  }

  it("rejects padding that does not complete the last group", () => {
    for (const token of ["e30==.e30.sig", "e30.e30==.sig", "e30=====.e30.sig", "e30.abcd=.sig"]) {
      const error = faultOf(token);
      expect(error.message).toBe("JWT part is not valid base64url.");
      expect(error.errorCode).toBe("JWT_PART_NOT_BASE64URL");
    }
  });

  it("rejects a long run of '=' in a part in linear time", () => {
    const longRun = `${"=".repeat(200_000)}a`;
    for (const token of [`${longRun}.${VALID_PART}.sig`, `${HEADER_PART}.${longRun}.sig`]) {
      const started = performance.now();
      const error = faultOf(token);
      expect(performance.now() - started).toBeLessThan(TIME_BUDGET_MS);
      expect(error.errorCode).toBe("JWT_PART_NOT_BASE64URL");
    }
  });

  it("rejects '=' inside a part", () => {
    for (const token of ["e3=0.e30.sig", "e30.e=30.sig", "=e30.e30.sig"]) {
      expect(faultOf(token).errorCode).toBe("JWT_PART_NOT_BASE64URL");
    }
  });

  it("accepts a part with correct padding and a part with none", () => {
    const padded = run("e30=.eyJhIjoxfQ==.sig");
    expect(padded.header).toEqual({});
    expect(padded.payload).toEqual({ a: 1 });
    const unpadded = run("e30.eyJhIjoxfQ.sig");
    expect(unpadded.header).toEqual({});
    expect(unpadded.payload).toEqual({ a: 1 });
  });

  it("leaves the token shape to the handler so a malformed token gets its error code", () => {
    const token = (crypto.input as { properties: { token: Record<string, unknown> } }).properties.token;
    expect("pattern" in token).toBe(false);
  });

  it("leaves header and payload untyped in the output schema because the contract gate rejects an open object", () => {
    const output = crypto.output as { required: string[]; properties: Record<string, Record<string, unknown>> };
    for (const key of ["header", "payload"]) {
      expect("type" in output.properties[key]).toBe(false);
      expect("properties" in output.properties[key]).toBe(false);
      expect(typeof output.properties[key].description).toBe("string");
    }
    expect(output.properties.expiresAt.type).toBe("string");
    expect(output.required).toEqual(["result", "valid"]);
  });

  it("returns header and payload as objects, with an empty result and valid false", () => {
    const result = run(`${HEADER_PART}.${VALID_PART}.sig`);
    expect(result.header).toEqual({ alg: "HS256" });
    expect(result.payload).toEqual({ sub: "1" });
    expect(result.result).toBe("");
    expect(result.valid).toBe(false);
  });
});
