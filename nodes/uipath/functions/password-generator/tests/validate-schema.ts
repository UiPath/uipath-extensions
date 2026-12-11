export type Schema = {
  type?: string;
  minimum?: number;
  maximum?: number;
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean;
};

export function problems(schema: Schema, value: unknown, path = "$"): string[] {
  const found: string[] = [];
  switch (schema.type) {
    case "object": {
      if (typeof value !== "object" || value === null || Array.isArray(value)) return [`${path} must be an object`];
      const record = value as Record<string, unknown>;
      for (const key of schema.required ?? []) if (!(key in record)) found.push(`${path}.${key} is required`);
      for (const [key, item] of Object.entries(record)) {
        const child = schema.properties?.[key];
        if (child) found.push(...problems(child, item, `${path}.${key}`));
        else if (schema.additionalProperties === false) found.push(`${path}.${key} is not allowed`);
      }
      return found;
    }
    case "array": {
      if (!Array.isArray(value)) return [`${path} must be an array`];
      const item = schema.items;
      if (item) value.forEach((entry, index) => found.push(...problems(item, entry, `${path}[${index}]`)));
      return found;
    }
    case "string":
      return typeof value === "string" ? found : [`${path} must be a string`];
    case "integer":
    case "number": {
      if (typeof value !== "number" || (schema.type === "integer" && !Number.isInteger(value))) {
        return [`${path} must be ${schema.type === "integer" ? "an integer" : "a number"}`];
      }
      if (schema.minimum !== undefined && value < schema.minimum) found.push(`${path} must be at least ${schema.minimum}`);
      if (schema.maximum !== undefined && value > schema.maximum) found.push(`${path} must be at most ${schema.maximum}`);
      return found;
    }
    case "boolean":
      return typeof value === "boolean" ? found : [`${path} must be a boolean`];
    default:
      return schema.type === undefined ? found : [`${path} has the unsupported schema type ${schema.type}`];
  }
}
