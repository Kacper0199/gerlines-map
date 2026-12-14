import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
/** Folders of every work tree that git never takes (`.gitignore`). */
const IGNORED_FOLDERS = ["raw", "data"];

export interface WorkTrees {
  /** Every work tree of the repository: the main checkout and each linked worktree, as real paths. */
  readonly roots: readonly string[];
  /** Whether the disk ignores case in names (macOS by default), so paths are compared without it. */
  readonly caseInsensitive: boolean;
}

/** The real path of `path`: its nearest existing ancestor resolved through links, the rest appended. */
export function realPathOf(path: string): string {
  const absolute = resolve(path);
  if (existsSync(absolute)) return realpathSync(absolute);
  const parent = dirname(absolute);
  return parent === absolute ? absolute : join(realPathOf(parent), basename(absolute));
}

/** The work trees git lists for the repository this code runs from; this checkout alone when git cannot say. */
export function workTrees(): WorkTrees {
  const caseInsensitive = process.platform === "darwin" || process.platform === "win32";
  const fallback = { roots: [realPathOf(join(HERE, "../../../../.."))], caseInsensitive };
  let listing: string;
  try {
    listing = execFileSync("git", ["-C", HERE, "worktree", "list", "--porcelain"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return fallback;
  }
  const roots = listing
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => realPathOf(line.slice("worktree ".length)));
  return roots.length > 0 ? { roots: [...roots, ...fallback.roots], caseInsensitive } : fallback;
}

/**
 * A folder for real OpenBoards answers: absolute, and outside every work tree of the repository unless under a work
 * tree's ignored `raw/` or `data/`, compared on real paths (links resolved) and without case where the disk ignores
 * it, so no real answer can be committed from any checkout.
 */
export function saveDirOf(value: string, trees: WorkTrees = workTrees()): string {
  if (!isAbsolute(value)) throw new Error("--save-dir must be an absolute path");
  const fold = (path: string) => (trees.caseInsensitive ? path.toLowerCase() : path);
  const target = fold(realPathOf(value));
  for (const root of trees.roots) {
    const inside = relative(fold(root), target);
    if (inside.startsWith("..") || isAbsolute(inside)) continue;
    if (!IGNORED_FOLDERS.includes(inside.split(sep)[0] ?? "")) {
      throw new Error("--save-dir must lie outside every checkout or under its raw/ or data/");
    }
  }
  return value;
}
