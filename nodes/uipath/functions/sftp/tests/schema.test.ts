import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import sftp from "../functions/sftp.ts";
import { ACTIONS, sftpInput, sftpOutput } from "../functions/_schema.ts";

type Schema = {
  $ref?: string;
  anyOf?: Schema[];
  type?: string;
  const?: unknown;
  enum?: unknown[];
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean | Schema;
  items?: Schema;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  description?: string;
  definitions?: Record<string, Schema>;
};

function problems(schema: Schema, value: unknown, root: Schema, path: string): string[] {
  if (schema.$ref) {
    const target = root.definitions?.[schema.$ref.replace("#/definitions/", "")];
    return target ? problems(target, value, root, path) : [`${path}: unknown ref ${schema.$ref}`];
  }
  if (schema.anyOf) {
    const all = schema.anyOf.map((option) => problems(option, value, root, path));
    if (!all.some((found) => found.length === 0)) return [`${path}: matches no option`];
  }
  if ("const" in schema && value !== schema.const) return [`${path}: must be ${String(schema.const)}`];
  if (schema.enum && !schema.enum.includes(value)) return [`${path}: not in the enum`];
  const object = typeof value === "object" && value !== null && !Array.isArray(value);
  switch (schema.type ?? (schema.properties && object ? "object" : undefined)) {
    case "null":
      return value === null ? [] : [`${path}: must be null`];
    case "boolean":
      return typeof value === "boolean" ? [] : [`${path}: must be boolean`];
    case "string": {
      if (typeof value !== "string") return [`${path}: must be string`];
      if (schema.minLength !== undefined && value.length < schema.minLength) return [`${path}: too short`];
      if (schema.maxLength !== undefined && value.length > schema.maxLength) return [`${path}: too long`];
      return [];
    }
    case "integer": {
      if (!Number.isInteger(value)) return [`${path}: must be integer`];
      if (schema.minimum !== undefined && (value as number) < schema.minimum) return [`${path}: too small`];
      if (schema.maximum !== undefined && (value as number) > schema.maximum) return [`${path}: too large`];
      return [];
    }
    case "array": {
      if (!Array.isArray(value)) return [`${path}: must be array`];
      return value.flatMap((item, index) =>
        schema.items ? problems(schema.items, item, root, `${path}[${index}]`) : [],
      );
    }
    case "object": {
      if (!object) {
        return [`${path}: must be object`];
      }
      const record = value as Record<string, unknown>;
      const found = (schema.required ?? [])
        .filter((key) => !(key in record))
        .map((key) => `${path}.${key}: required`);
      for (const [key, item] of Object.entries(record)) {
        const child = schema.properties?.[key];
        if (child) found.push(...problems(child, item, root, `${path}.${key}`));
        else if (schema.additionalProperties === false) found.push(`${path}.${key}: not allowed`);
      }
      return found;
    }
    default:
      return [];
  }
}

const input = sftpInput as unknown as Schema;
const output = sftpOutput as unknown as Schema;
const dir = new URL("../fixtures/", import.meta.url);

describe("fixtures match the schemas", () => {
  for (const name of readdirSync(dir).filter((file) => file.endsWith(".json")).sort()) {
    const fixture = JSON.parse(readFileSync(new URL(name, dir), "utf8"));
    if (name.endsWith(".fault.json")) {
      it(`${name} fails the input schema`, () => {
        assert.notEqual(problems(input, fixture.input, input, "input").length, 0);
      });
      continue;
    }
    it(`${name} passes the input schema`, () => {
      assert.deepEqual(problems(input, fixture.input, input, "input"), []);
    });
    it(`${name} passes the output schema`, () => {
      assert.deepEqual(problems(output, fixture.output, output, "output"), []);
    });
  }
});

describe("the input schema", () => {
  const upload = {
    protocol: "sftp",
    host: "files.example.com",
    credential: { name: "login" },
    insecureSkipHostKeyCheck: true,
    action: "upload",
    path: "/in/a.txt",
    text: "hi",
  };

  it("exposes name and folderPath directly to the Canvas asset picker", () => {
    const asset = sftpInput.definitions["orchestrator-asset"];
    assert.equal(asset["x-uipath-resource-kind"], "Asset");
    assert.equal(asset.properties.name.type, "string");
    assert.equal(asset.properties.folderPath.type, "string");
    assert.deepEqual(problems(input, { ...upload, privateKey: null }, input, "input"), []);
    for (const key of ["credential", "privateKey"] as const) {
      assert.equal(sftpInput.properties[key].$ref, "#/definitions/orchestrator-asset");
      const check = (value: unknown) => problems(input, { ...upload, [key]: value }, input, "input");
      assert.deepEqual(check({ name: "login", folderPath: "Shared" }), []);
      assert.notEqual(check("login").length, 0);
      assert.notEqual(check({ name: 42 }).length, 0);
      assert.notEqual(check({ folderPath: "Shared" }).length, 0);
      assert.notEqual(check({ name: "login", password: "unexpected" }).length, 0);
    }
  });

  it("keeps validation errors on the expression fields Canvas resolves at runtime", () => {
    const credential = {
      name: { type: "jsExpression", expression: "bindings.asset_login", fieldType: "string" },
      folderPath: { type: "jsExpression", expression: "bindings.asset_login_folderPath || undefined", fieldType: "string" },
    };
    assert.deepEqual(problems(input, { ...upload, credential }, input, "input"), [
      "input.credential.name: must be string",
      "input.credential.folderPath: must be string",
    ]);
  });

  it("offers no attachment action", () => {
    assert.deepEqual([...ACTIONS], ["list", "upload", "delete", "rename", "mkdir", "exists"]);
    assert.notEqual(problems(input, { ...upload, action: "download" }, input, "input").length, 0);
  });

  it("takes no file input and returns no file output", () => {
    assert.equal(input.properties?.file, undefined);
    assert.equal(output.properties?.file, undefined);
    assert.equal(input.definitions?.["job-attachment"], undefined);
    assert.equal(output.definitions?.["job-attachment"], undefined);
  });

  it("takes the new options", () => {
    const next = { ...upload, overwrite: false, filter: "*.csv", timeoutSeconds: 30 };
    assert.deepEqual(problems(input, next, input, "input"), []);
    assert.notEqual(problems(input, { ...upload, timeoutSeconds: 0 }, input, "input").length, 0);
    assert.notEqual(problems(input, { ...upload, overwrite: "no" }, input, "input").length, 0);
  });

  it("takes mkdir and exists as actions", () => {
    for (const action of ["mkdir", "exists"]) {
      assert.deepEqual(problems(input, { ...upload, action }, input, "input"), []);
    }
  });
});

describe("the descriptions", () => {
  function missing(schema: Schema, path: string): string[] {
    return Object.entries(schema.properties ?? {}).flatMap(([key, child]) => {
      const here = `${path}.${key}`;
      const own = child.description?.trim() ? [] : [here];
      return [...own, ...(child.items ? missing(child.items, `${here}[]`) : [])];
    });
  }

  it("cover every input and output property", () => {
    assert.deepEqual(missing(input, "input"), []);
    assert.deepEqual(missing(output, "output"), []);
  });

  it("name every action in the function and in the action property", () => {
    const action = input.properties?.action?.description ?? "";
    const summary = (sftp.description ?? "").toLowerCase();
    for (const name of ACTIONS) {
      assert.ok(summary.includes(name), `function: ${name}`);
      assert.ok(action.includes(name), `action: ${name}`);
    }
  });

  it("say on each of the two pins and on the skip flag that they cannot be combined", () => {
    for (const name of ["hostKeySha256", "tlsCertSha256", "insecureSkipHostKeyCheck"]) {
      assert.match(input.properties?.[name]?.description ?? "", /cannot be combined with/i, name);
    }
  });

  it("say that the certificate pin is also checked on data connections", () => {
    assert.match(input.properties?.tlsCertSha256?.description ?? "", /data connections are checked against the pin too/i);
  });
});
