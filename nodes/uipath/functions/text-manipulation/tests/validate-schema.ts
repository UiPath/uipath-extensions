export type Schema = {
  type?: string;
  enum?: unknown[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  maxItems?: number;
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean;
};

export function problems(schema: Schema, value: unknown, path = "$"): string[] {
  const found: string[] = [];
  if (schema.enum !== undefined && !schema.enum.includes(value)) {
    found.push(`${path} must be one of ${schema.enum.join(", ")}`);
  }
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
      if (schema.maxItems !== undefined && value.length > schema.maxItems) found.push(`${path} has more than ${schema.maxItems} items`);
      const item = schema.items;
      if (item) value.forEach((entry, index) => found.push(...problems(item, entry, `${path}[${index}]`)));
      return found;
    }
    case "string": {
      if (typeof value !== "string") return [`${path} must be a string`];
      const length = Array.from(value).length;
      if (schema.minLength !== undefined && length < schema.minLength) found.push(`${path} is too short`);
      if (schema.maxLength !== undefined && length > schema.maxLength) found.push(`${path} is too long`);
      return found;
    }
    case "integer":
    case "number": {
      if (typeof value !== "number" || (schema.type === "integer" && !Number.isInteger(value))) return [`${path} must be ${schema.type === "integer" ? "an integer" : "a number"}`];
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
