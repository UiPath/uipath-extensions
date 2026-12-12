export type Bytes = Uint8Array<ArrayBuffer>;

export const MAX_INPUT_BYTES = 25 * 1024 * 1024;
export const MAX_OUTPUT_BYTES = 50 * 1024 * 1024;

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

export function tooLarge(): Error {
  return new Error(`The result is larger than ${MAX_OUTPUT_BYTES} bytes.`);
}

export function fromBase64(text: string, field: string, limit = MAX_INPUT_BYTES): Bytes {
  const clean = text.replace(/\s+/g, "");
  if (!BASE64.test(clean) || clean.length % 4 !== 0) {
    throw new Error(`${field} is not valid base64.`);
  }
  const padding = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  if ((clean.length / 4) * 3 - padding > limit) {
    throw new Error(`${field} is larger than ${limit} bytes.`);
  }
  return new Uint8Array(Buffer.from(clean, "base64"));
}

export function toBase64(data: Bytes): string {
  return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("base64");
}

export function concat(parts: Bytes[]): Bytes {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

class LimitError extends Error {}

// Runs data through a CompressionStream or DecompressionStream and stops reading once the output passes limit,
// so a small archive cannot expand without bound.
export async function transform(
  data: Bytes,
  stream: CompressionStream | DecompressionStream,
  limit: number,
  onLimit: () => Error,
  invalid: string,
): Promise<Bytes> {
  const writer = stream.writable.getWriter();
  writer.write(data).catch(() => {});
  writer.close().catch(() => {});
  const reader = stream.readable.getReader();
  const chunks: Bytes[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > limit) {
        await reader.cancel().catch(() => {});
        throw new LimitError();
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof LimitError) throw onLimit();
    throw new Error(invalid);
  }
  return concat(chunks);
}
