import { createHash } from "node:crypto";
import { type FileHandle, open, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

/** A served artefact is a small JSON file; anything larger is refused, and never read past this size plus one byte. */
export const ARTEFACT_MAX_BYTES = 1024 * 1024;

export type ArtefactRead =
  | { readonly kind: "found"; readonly bytes: Buffer; readonly sha256: string }
  | { readonly kind: "missing" }
  | { readonly kind: "invalid"; readonly why: string };

interface Cached {
  readonly key: string;
  readonly read: ArtefactRead;
}

const MISSING = new Set(["ENOENT", "ENOTDIR"]);

function codeOf(error: unknown): string {
  return error instanceof Error && "code" in error ? String(error.code) : "unknown";
}

function within(root: string, full: string): boolean {
  const rest = relative(root, full);
  return !(rest === "" || rest === ".." || rest.startsWith(`..${sep}`) || isAbsolute(rest));
}

function failed(error: unknown): ArtefactRead {
  return MISSING.has(codeOf(error)) ? { kind: "missing" } : { kind: "invalid", why: codeOf(error) };
}

/** Up to `limit` bytes from the start of the open file. */
async function readUpTo(handle: FileHandle, limit: number): Promise<Buffer> {
  const buffer = Buffer.alloc(limit);
  let total = 0;
  while (total < limit) {
    const { bytesRead } = await handle.read(buffer, total, limit - total, total);
    if (bytesRead === 0) break;
    total += bytesRead;
  }
  return Buffer.from(buffer.subarray(0, total));
}

/**
 * Reads artefacts below one folder by the relative paths of the model registry. A path that would leave the folder,
 * by its name or through a symbolic link, is refused. The file is opened once; its size, modification time and inode
 * come from that open file, the bytes are read again only when one of them changed, so an artefact replaced on disk
 * is served from the next request on, and no read goes past the limit plus one byte, so a file that grows while it is
 * read is refused rather than read whole.
 */
export class ArtefactFiles {
  readonly #root: string;
  readonly #maxBytes: number;
  readonly #cache = new Map<string, Cached>();

  constructor(root: string, maxBytes = ARTEFACT_MAX_BYTES) {
    if (!isAbsolute(root)) throw new Error("the artefact folder must be an absolute path");
    this.#root = resolve(root);
    this.#maxBytes = maxBytes;
  }

  async read(path: string): Promise<ArtefactRead> {
    const named = resolve(this.#root, path);
    if (!within(this.#root, named)) return { kind: "invalid", why: "outside_folder" };
    let handle: FileHandle | undefined;
    try {
      const [root, real] = await Promise.all([realpath(this.#root), realpath(named)]);
      if (!within(root, real)) return { kind: "invalid", why: "outside_folder" };
      handle = await open(real, "r");
      const info = await handle.stat();
      if (!info.isFile()) return { kind: "invalid", why: "not_a_file" };
      if (info.size > this.#maxBytes) return { kind: "invalid", why: "too_large" };
      const key = `${info.ino}:${info.size}:${info.mtimeMs}`;
      const cached = this.#cache.get(path);
      if (cached?.key === key) return cached.read;
      const bytes = await readUpTo(handle, this.#maxBytes + 1);
      const read: ArtefactRead =
        bytes.length > this.#maxBytes
          ? { kind: "invalid", why: "too_large" }
          : { kind: "found", bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
      this.#cache.set(path, { key, read });
      return read;
    } catch (error) {
      this.#cache.delete(path);
      return failed(error);
    } finally {
      await handle?.close();
    }
  }
}
