const LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DISTANCE_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DISTANCE_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CODE_LENGTH_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
const MAX_BITS = 15;

export class InflateError extends Error {
  readonly overflow: boolean;
  constructor(message: string, overflow = false) {
    super(message);
    this.overflow = overflow;
  }
}

interface Huffman {
  count: Uint16Array;
  symbol: Uint16Array;
}

function build(lengths: ArrayLike<number>, n: number, allowIncomplete: boolean): Huffman {
  const count = new Uint16Array(MAX_BITS + 1);
  for (let i = 0; i < n; i++) count[lengths[i]]++;
  let left = 1;
  for (let len = 1; len <= MAX_BITS; len++) {
    left <<= 1;
    left -= count[len];
    if (left < 0) throw new InflateError("over-subscribed Huffman code");
  }
  if (left > 0 && !allowIncomplete && n - count[0] > 1) throw new InflateError("incomplete Huffman code");
  const offsets = new Uint16Array(MAX_BITS + 2);
  for (let len = 1; len <= MAX_BITS; len++) offsets[len + 1] = offsets[len] + count[len];
  const symbol = new Uint16Array(n);
  for (let i = 0; i < n; i++) if (lengths[i] !== 0) symbol[offsets[lengths[i]]++] = i;
  return { count, symbol };
}

const FIXED_LITERALS = (() => {
  const lengths = new Uint8Array(288);
  lengths.fill(8, 0, 144);
  lengths.fill(9, 144, 256);
  lengths.fill(7, 256, 280);
  lengths.fill(8, 280, 288);
  return build(lengths, 288, false);
})();
const FIXED_DISTANCES = build(new Uint8Array(32).fill(5), 32, false);

export function inflateRaw(input: Uint8Array, expectedSize: number): Buffer {
  const out = Buffer.alloc(expectedSize);
  let outPos = 0;
  let inPos = 0;
  let bitBuffer = 0;
  let bitCount = 0;

  const bits = (need: number): number => {
    while (bitCount < need) {
      if (inPos >= input.length) throw new InflateError("the compressed data ends too early");
      bitBuffer |= input[inPos++] << bitCount;
      bitCount += 8;
    }
    const value = bitBuffer & ((1 << need) - 1);
    bitBuffer >>>= need;
    bitCount -= need;
    return value;
  };

  const decode = (h: Huffman): number => {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let len = 1; len <= MAX_BITS; len++) {
      if (bitCount === 0) {
        if (inPos >= input.length) throw new InflateError("the compressed data ends too early");
        bitBuffer = input[inPos++];
        bitCount = 8;
      }
      code |= bitBuffer & 1;
      bitBuffer >>>= 1;
      bitCount--;
      const count = h.count[len];
      if (code - count < first) return h.symbol[index + (code - first)];
      index += count;
      first += count;
      first <<= 1;
      code <<= 1;
    }
    throw new InflateError("invalid Huffman code");
  };

  const codes = (literals: Huffman, distances: Huffman): void => {
    for (;;) {
      const symbol = decode(literals);
      if (symbol < 256) {
        if (outPos >= expectedSize) throw new InflateError("the data is longer than declared", true);
        out[outPos++] = symbol;
      } else if (symbol === 256) {
        return;
      } else {
        const lengthIndex = symbol - 257;
        if (lengthIndex >= 29) throw new InflateError("invalid length symbol");
        const length = LENGTH_BASE[lengthIndex] + bits(LENGTH_EXTRA[lengthIndex]);
        const distanceSymbol = decode(distances);
        if (distanceSymbol >= 30) throw new InflateError("invalid distance symbol");
        const distance = DISTANCE_BASE[distanceSymbol] + bits(DISTANCE_EXTRA[distanceSymbol]);
        if (distance > outPos) throw new InflateError("a match points before the start of the data");
        if (outPos + length > expectedSize) throw new InflateError("the data is longer than declared", true);
        for (let i = 0; i < length; i++) {
          out[outPos] = out[outPos - distance];
          outPos++;
        }
      }
    }
  };

  const dynamic = (): void => {
    const nlen = bits(5) + 257;
    const ndist = bits(5) + 1;
    const ncode = bits(4) + 4;
    if (nlen > 286 || ndist > 30) throw new InflateError("too many length or distance codes");
    const lengths = new Uint8Array(320);
    for (let i = 0; i < ncode; i++) lengths[CODE_LENGTH_ORDER[i]] = bits(3);
    const lengthCode = build(lengths.subarray(0, 19), 19, false);
    const all = new Uint8Array(nlen + ndist);
    let index = 0;
    while (index < nlen + ndist) {
      const symbol = decode(lengthCode);
      if (symbol < 16) {
        all[index++] = symbol;
        continue;
      }
      let previous = 0;
      let repeat: number;
      if (symbol === 16) {
        if (index === 0) throw new InflateError("a repeat has nothing to repeat");
        previous = all[index - 1];
        repeat = 3 + bits(2);
      } else if (symbol === 17) {
        repeat = 3 + bits(3);
      } else {
        repeat = 11 + bits(7);
      }
      if (index + repeat > nlen + ndist) throw new InflateError("too many code lengths");
      while (repeat--) all[index++] = previous;
    }
    if (all[256] === 0) throw new InflateError("the block has no end-of-block code");
    const literals = build(all.subarray(0, nlen), nlen, false);
    const distances = build(all.subarray(nlen), ndist, true);
    codes(literals, distances);
  };

  let last = 0;
  do {
    last = bits(1);
    const type = bits(2);
    if (type === 0) {
      bitBuffer = 0;
      bitCount = 0;
      if (inPos + 4 > input.length) throw new InflateError("the compressed data ends too early");
      const length = input[inPos] | (input[inPos + 1] << 8);
      const complement = input[inPos + 2] | (input[inPos + 3] << 8);
      inPos += 4;
      if (length !== (~complement & 0xffff)) throw new InflateError("a stored block has a bad length");
      if (inPos + length > input.length) throw new InflateError("the compressed data ends too early");
      if (outPos + length > expectedSize) throw new InflateError("the data is longer than declared", true);
      out.set(input.subarray(inPos, inPos + length), outPos);
      inPos += length;
      outPos += length;
    } else if (type === 1) {
      codes(FIXED_LITERALS, FIXED_DISTANCES);
    } else if (type === 2) {
      dynamic();
    } else {
      throw new InflateError("a block has an invalid type");
    }
  } while (!last);

  if (outPos !== expectedSize) throw new InflateError("the data is shorter than declared");
  return out;
}
