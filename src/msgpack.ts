/**
 * Minimal MessagePack codec covering everything GitHub puts in a node ID:
 * integers, strings, and null.
 */

/** A value that can appear in a node ID payload. */
export type MsgpackValue = number | bigint | string | boolean | null;

/** Thrown on malformed or unsupported MessagePack data. */
export class MsgpackError extends Error {
  override readonly name = 'MsgpackError';
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE = BigInt(Number.MIN_SAFE_INTEGER);

/** Prefer `number`, falling back to `bigint` past the safe-integer range. */
const narrow = (value: bigint): number | bigint =>
  value <= MAX_SAFE && value >= MIN_SAFE ? Number(value) : value;

// --- encoding ---

const encodeUint = (value: bigint): Uint8Array => {
  if (value <= 0x7fn) return Uint8Array.of(Number(value));
  if (value <= 0xffn) return Uint8Array.of(0xcc, Number(value));
  if (value <= 0xffffn) {
    const n = Number(value);
    return Uint8Array.of(0xcd, (n >> 8) & 0xff, n & 0xff);
  }
  if (value <= 0xffffffffn) {
    const n = Number(value);
    return Uint8Array.of(0xce, (n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);
  }
  if (value <= 0xffffffffffffffffn) {
    const bytes = new Uint8Array(9);
    bytes[0] = 0xcf;
    for (let i = 8; i >= 1; i--) {
      bytes[i] = Number((value >> BigInt((8 - i) * 8)) & 0xffn);
    }
    return bytes;
  }
  throw new MsgpackError(`Integer out of range for MessagePack: ${value}`);
};

const encodeInt = (value: bigint): Uint8Array => {
  if (value >= 0n) return encodeUint(value);
  if (value >= -0x20n) return Uint8Array.of(Number(value) & 0xff);
  if (value >= -0x80n) return Uint8Array.of(0xd0, Number(value) & 0xff);
  if (value >= -0x8000n) {
    const n = Number(value);
    return Uint8Array.of(0xd1, (n >> 8) & 0xff, n & 0xff);
  }
  if (value >= -0x80000000n) {
    const n = Number(value);
    return Uint8Array.of(0xd2, (n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);
  }
  if (value >= -0x8000000000000000n) {
    const twos = value + 0x10000000000000000n;
    const bytes = new Uint8Array(9);
    bytes[0] = 0xd3;
    for (let i = 8; i >= 1; i--) {
      bytes[i] = Number((twos >> BigInt((8 - i) * 8)) & 0xffn);
    }
    return bytes;
  }
  throw new MsgpackError(`Integer out of range for MessagePack: ${value}`);
};

const encodeStr = (value: string): Uint8Array => {
  const body = textEncoder.encode(value);
  const length = body.length;
  let header: Uint8Array;
  // GitHub packs with Ruby's msgpack, which skips str8 and goes straight to str16.
  if (length < 32) {
    header = Uint8Array.of(0xa0 | length);
  } else if (length <= 0xffff) {
    header = Uint8Array.of(0xda, (length >> 8) & 0xff, length & 0xff);
  } else {
    header = Uint8Array.of(
      0xdb,
      (length >>> 24) & 0xff,
      (length >>> 16) & 0xff,
      (length >>> 8) & 0xff,
      length & 0xff,
    );
  }
  const out = new Uint8Array(header.length + length);
  out.set(header, 0);
  out.set(body, header.length);
  return out;
};

const encodeValue = (value: MsgpackValue): Uint8Array => {
  if (value === null) return Uint8Array.of(0xc0);
  if (value === true) return Uint8Array.of(0xc3);
  if (value === false) return Uint8Array.of(0xc2);
  if (typeof value === 'string') return encodeStr(value);
  if (typeof value === 'bigint') return encodeInt(value);
  if (typeof value === 'number') {
    if (!Number.isInteger(value)) {
      throw new MsgpackError(`Global ID values must be integers, got ${value}`);
    }
    return encodeInt(BigInt(value));
  }
  throw new MsgpackError(`Unsupported global ID value: ${String(value)}`);
};

const concat = (chunks: ReadonlyArray<Uint8Array>): Uint8Array => {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
};

/** Packs an array of values. */
export const packArray = (items: ReadonlyArray<MsgpackValue>): Uint8Array => {
  const length = items.length;
  let header: Uint8Array;
  if (length < 16) {
    header = Uint8Array.of(0x90 | length);
  } else if (length <= 0xffff) {
    header = Uint8Array.of(0xdc, (length >> 8) & 0xff, length & 0xff);
  } else {
    header = Uint8Array.of(
      0xdd,
      (length >>> 24) & 0xff,
      (length >>> 16) & 0xff,
      (length >>> 8) & 0xff,
      length & 0xff,
    );
  }
  return concat([header, ...items.map(encodeValue)]);
};

// --- decoding ---

interface Cursor {
  readonly buf: Uint8Array;
  offset: number;
}

const need = (cursor: Cursor, count: number): number => {
  const start = cursor.offset;
  if (start + count > cursor.buf.length) {
    throw new MsgpackError('Unexpected end of MessagePack data');
  }
  cursor.offset += count;
  return start;
};

const readUint = (cursor: Cursor, width: number): bigint => {
  const start = need(cursor, width);
  let value = 0n;
  for (let i = 0; i < width; i++) {
    value = (value << 8n) | BigInt(cursor.buf[start + i]!);
  }
  return value;
};

const readInt = (cursor: Cursor, width: number): bigint => {
  const unsigned = readUint(cursor, width);
  const bits = BigInt(width * 8);
  return unsigned >= 1n << (bits - 1n) ? unsigned - (1n << bits) : unsigned;
};

const readBytes = (cursor: Cursor, length: number): Uint8Array => {
  const start = need(cursor, length);
  return cursor.buf.subarray(start, start + length);
};

const readValue = (cursor: Cursor): MsgpackValue => {
  const start = need(cursor, 1);
  const byte = cursor.buf[start]!;

  if (byte <= 0x7f) return byte; // positive fixint
  if (byte >= 0xe0) return byte - 0x100; // negative fixint
  if ((byte & 0xe0) === 0xa0) return textDecoder.decode(readBytes(cursor, byte & 0x1f)); // fixstr

  switch (byte) {
    case 0xc0:
      return null;
    case 0xc2:
      return false;
    case 0xc3:
      return true;
    case 0xcc:
      return Number(readUint(cursor, 1));
    case 0xcd:
      return Number(readUint(cursor, 2));
    case 0xce:
      return Number(readUint(cursor, 4));
    case 0xcf:
      return narrow(readUint(cursor, 8));
    case 0xd0:
      return Number(readInt(cursor, 1));
    case 0xd1:
      return Number(readInt(cursor, 2));
    case 0xd2:
      return Number(readInt(cursor, 4));
    case 0xd3:
      return narrow(readInt(cursor, 8));
    case 0xd9: // str8
    case 0xda: // str16
    case 0xdb: // str32
    case 0xc4: // bin8
    case 0xc5: // bin16
    case 0xc6: {
      // bin32
      const widths: Readonly<Record<number, number>> = { 0xd9: 1, 0xda: 2, 0xdb: 4, 0xc4: 1, 0xc5: 2, 0xc6: 4 };
      const length = Number(readUint(cursor, widths[byte]!));
      return textDecoder.decode(readBytes(cursor, length));
    }
    default:
      throw new MsgpackError(`Unsupported MessagePack type: 0x${byte.toString(16).padStart(2, '0')}`);
  }
};

/** Unpacks a MessagePack array, rejecting any other top-level type. */
export const unpackArray = (buf: Uint8Array): ReadonlyArray<MsgpackValue> => {
  const cursor: Cursor = { buf, offset: 0 };
  const start = need(cursor, 1);
  const byte = buf[start]!;

  let length: number;
  if ((byte & 0xf0) === 0x90) length = byte & 0x0f;
  else if (byte === 0xdc) length = Number(readUint(cursor, 2));
  else if (byte === 0xdd) length = Number(readUint(cursor, 4));
  else throw new MsgpackError('Expected a MessagePack array');

  const items: Array<MsgpackValue> = [];
  for (let i = 0; i < length; i++) {
    items.push(readValue(cursor));
  }
  if (cursor.offset !== buf.length) {
    throw new MsgpackError('Trailing bytes after MessagePack array');
  }
  return items;
};
