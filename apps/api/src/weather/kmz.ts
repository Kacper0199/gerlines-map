import { inflateRawSync } from "node:zlib";

const END_OF_DIRECTORY = 0x06054b50;
const DIRECTORY_ENTRY = 0x02014b50;
const LOCAL_HEADER = 0x04034b50;
const STORED = 0;
const DEFLATED = 8;
/** A MOSMIX_L single-station KML is about 345 KB; anything far beyond is not one. */
export const KML_MAX_BYTES = 4 * 1024 * 1024;

export class KmzError extends Error {
  override readonly name = "KmzError";
}

function endOfDirectory(zip: Buffer): number {
  const earliest = Math.max(0, zip.length - 22 - 0xffff);
  for (let at = zip.length - 22; at >= earliest; at -= 1) {
    if (zip.readUInt32LE(at) === END_OF_DIRECTORY) return at;
  }
  throw new KmzError("no end of central directory");
}

/**
 * The one `.kml` entry of a KMZ, read through the central directory (DWD writes the sizes in a data descriptor after
 * the data, so the local header holds none). Refuses more than one entry, other methods and oversize content.
 */
export function kmlOfKmz(zip: Buffer): Buffer {
  if (zip.length < 22) throw new KmzError("too short for a zip");
  const end = endOfDirectory(zip);
  const entries = zip.readUInt16LE(end + 10);
  const directory = zip.readUInt32LE(end + 16);
  if (entries !== 1) throw new KmzError(`expected one entry, found ${entries}`);
  if (directory + 46 > zip.length || zip.readUInt32LE(directory) !== DIRECTORY_ENTRY) {
    throw new KmzError("no central directory entry");
  }
  const method = zip.readUInt16LE(directory + 10);
  const compressed = zip.readUInt32LE(directory + 20);
  const size = zip.readUInt32LE(directory + 24);
  const nameLength = zip.readUInt16LE(directory + 28);
  const local = zip.readUInt32LE(directory + 42);
  const name = zip.toString("latin1", directory + 46, directory + 46 + nameLength);
  if (!name.toLowerCase().endsWith(".kml")) throw new KmzError("the entry is not a .kml");
  if (size > KML_MAX_BYTES) throw new KmzError("the entry is too large");
  if (local + 30 > zip.length || zip.readUInt32LE(local) !== LOCAL_HEADER) {
    throw new KmzError("no local header");
  }
  const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
  if (start + compressed > zip.length) throw new KmzError("the entry runs past the end");
  const data = zip.subarray(start, start + compressed);
  let kml: Buffer;
  if (method === STORED) kml = Buffer.from(data);
  else if (method === DEFLATED) kml = inflateRawSync(data, { maxOutputLength: KML_MAX_BYTES });
  else throw new KmzError(`compression method ${method}`);
  if (kml.length !== size) throw new KmzError("the entry's size does not match its directory");
  return kml;
}
