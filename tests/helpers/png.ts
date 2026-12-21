import { crc32 } from "node:zlib";
import { PNG } from "pngjs";

export function pngOf(width = 4, height = 4): Buffer {
  const png = new PNG({ width, height });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = (i / 4) % 256;
    png.data[i + 1] = 120;
    png.data[i + 2] = 200;
    png.data[i + 3] = 255;
  }
  return PNG.sync.write(png, { deflateLevel: 1, filterType: 0 });
}

export function headerOnlyPng(width: number, height: number): Buffer {
  const header = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header);
  header.writeUInt32BE(13, 8);
  header.write("IHDR", 12, "latin1");
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return header;
}

const FIRST_CHUNK_END = 33;

function chunkOf(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const chunk = Buffer.alloc(body.length + 8);
  chunk.writeUInt32BE(data.length, 0);
  body.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(body), body.length + 4);
  return chunk;
}

export function withTextChunk(png: Buffer, text: string): Buffer {
  const chunk = chunkOf("tEXt", Buffer.from(text, "latin1"));
  const iend = png.length - 12;
  return Buffer.concat([png.subarray(0, iend), chunk, png.subarray(iend)]);
}

export function withSecondHeader(
  png: Buffer,
  width: number,
  height: number,
): Buffer {
  const data = Buffer.from(png.subarray(16, 29));
  data.writeUInt32BE(width, 0);
  data.writeUInt32BE(height, 4);
  return Buffer.concat([
    png.subarray(0, FIRST_CHUNK_END),
    chunkOf("IHDR", data),
    png.subarray(FIRST_CHUNK_END),
  ]);
}

export function withInterlace(png: Buffer): Buffer {
  const data = Buffer.from(png.subarray(16, 29));
  data[12] = 1;
  return Buffer.concat([
    png.subarray(0, 8),
    chunkOf("IHDR", data),
    png.subarray(FIRST_CHUNK_END),
  ]);
}
