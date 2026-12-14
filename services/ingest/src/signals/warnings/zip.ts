import { crc32, inflateRawSync } from "node:zlib";

const CENTRAL_HEADER = 0x02014b50;
const LOCAL_HEADER = 0x04034b50;
const END_RECORD = 0x06054b50;
const END_RECORD_BYTES = 22;
const CENTRAL_HEADER_BYTES = 46;
const LOCAL_HEADER_BYTES = 30;
const MAX_COMMENT_BYTES = 0xffff;
const STORED = 0;
const DEFLATED = 8;

export class ZipError extends Error {}

export interface ZipLimits {
  readonly maxMembers: number;
  readonly maxMemberBytes: number;
  readonly maxTotalBytes: number;
}

/** A LATEST snapshot holds a few hundred messages of a few tens of KB; these limits leave room and stop a zip bomb. */
export const CAP_ZIP_LIMITS: ZipLimits = {
  maxMembers: 20_000,
  maxMemberBytes: 8 * 1024 * 1024,
  maxTotalBytes: 256 * 1024 * 1024,
};

export interface ZipMember {
  readonly name: string;
  readonly data: Buffer;
}

interface CentralEntry {
  readonly name: string;
  readonly flags: number;
  readonly method: number;
  readonly crc: number;
  readonly compressed: number;
  readonly size: number;
  readonly local: number;
  readonly next: number;
}

function endRecord(body: Buffer): number {
  const last = body.length - END_RECORD_BYTES;
  for (let at = last; at >= Math.max(0, last - MAX_COMMENT_BYTES); at -= 1) {
    if (body.readUInt32LE(at) === END_RECORD) return at;
  }
  throw new ZipError("zip archive has no end of central directory record");
}

function centralEntry(body: Buffer, at: number, end: number, index: number): CentralEntry {
  if (at + CENTRAL_HEADER_BYTES > end || body.readUInt32LE(at) !== CENTRAL_HEADER) {
    throw new ZipError(`zip central directory entry ${index} is missing`);
  }
  const nameBytes = body.readUInt16LE(at + 28);
  const nameStart = at + CENTRAL_HEADER_BYTES;
  return {
    name: body.toString("utf8", nameStart, nameStart + nameBytes),
    flags: body.readUInt16LE(at + 8),
    method: body.readUInt16LE(at + 10),
    crc: body.readUInt32LE(at + 16),
    compressed: body.readUInt32LE(at + 20),
    size: body.readUInt32LE(at + 24),
    local: body.readUInt32LE(at + 42),
    next: nameStart + nameBytes + body.readUInt16LE(at + 30) + body.readUInt16LE(at + 32),
  };
}

function inflate(entry: CentralEntry, raw: Buffer, limits: ZipLimits): Buffer {
  if (entry.method === STORED) return Buffer.from(raw);
  if (entry.method === DEFLATED) {
    return inflateRawSync(raw, { maxOutputLength: limits.maxMemberBytes });
  }
  throw new ZipError(`zip member ${entry.name} uses compression method ${entry.method}`);
}

function memberData(body: Buffer, entry: CentralEntry, limits: ZipLimits): Buffer {
  if (entry.flags & 1) throw new ZipError(`zip member ${entry.name} is encrypted`);
  if (entry.size > limits.maxMemberBytes) {
    throw new ZipError(`zip member ${entry.name} has ${entry.size} bytes`);
  }
  const { local } = entry;
  if (local + LOCAL_HEADER_BYTES > body.length || body.readUInt32LE(local) !== LOCAL_HEADER) {
    throw new ZipError(`zip member ${entry.name} has no local header`);
  }
  const start =
    local + LOCAL_HEADER_BYTES + body.readUInt16LE(local + 26) + body.readUInt16LE(local + 28);
  if (start + entry.compressed > body.length) throw new ZipError(`zip member ${entry.name} is cut`);
  const data = inflate(entry, body.subarray(start, start + entry.compressed), limits);
  if (data.length !== entry.size) {
    throw new ZipError(
      `zip member ${entry.name} inflates to ${data.length} of ${entry.size} bytes`,
    );
  }
  if (crc32(data) !== entry.crc) throw new ZipError(`zip member ${entry.name} fails its CRC-32`);
  return data;
}

/**
 * The members of a zip archive in central directory order, each inflated and checked against its CRC-32. Only
 * stored and deflated members are read; zip64, encryption and members past the limits are refused.
 */
export function readZip(body: Buffer, limits: ZipLimits = CAP_ZIP_LIMITS): ZipMember[] {
  if (body.length < END_RECORD_BYTES) throw new ZipError("zip archive is too short");
  const end = endRecord(body);
  const count = body.readUInt16LE(end + 10);
  const offset = body.readUInt32LE(end + 16);
  if (count === 0xffff || offset === 0xffffffff) throw new ZipError("zip64 archives are not read");
  if (count > limits.maxMembers) throw new ZipError(`zip archive has ${count} members`);
  const members: ZipMember[] = [];
  let total = 0;
  let at = offset;
  for (let index = 0; index < count; index += 1) {
    const entry = centralEntry(body, at, end, index);
    total += entry.size;
    if (total > limits.maxTotalBytes) throw new ZipError("zip archive inflates past its limit");
    members.push({ name: entry.name, data: memberData(body, entry, limits) });
    at = entry.next;
  }
  return members;
}
