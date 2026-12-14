import { zipProblem } from "./contract.ts";
import { readParentPayloads } from "./follow.ts";
import type { SweepItem, SweepPlan, SweepPlanInput } from "./sweep.ts";

export const DWD_HOST = "opendata.dwd.de";
export const DIFF_FOLDER_PATH = "/weather/alerts/cap/COMMUNEUNION_DWD_DIFF/";
export const DIFF_FOLDER_URL = `https://${DWD_HOST}${DIFF_FOLDER_PATH}`;

/** A timestamped DIFF file of the municipality cells in German or English; nothing else is fetched. */
const DIFF_NAME = /^Z_CAP_C_EDZW_(\d{14})_PVW_DIFFERENCE_PREMIUMDWD_COMMUNEUNION_(DE|EN)\.zip$/;
const HREF = /href="([^"]{1,200})"/g;
const LISTING_TITLE = `<title>Index of ${DIFF_FOLDER_PATH}</title>`;

/** The folder listing nginx writes: its title names this folder and the page is complete. */
export function diffListingProblem(body: Buffer): string | null {
  const text = body.toString("utf8");
  if (!text.includes(LISTING_TITLE)) return "payload is not the listing of the DWD DIFF folder";
  return text.trimEnd().endsWith("</html>") ? null : "DWD DIFF folder listing is cut";
}

export interface DiffFile {
  readonly name: string;
  readonly language: "DE" | "EN";
  /** The time in the file name (UTC), when DWD wrote it. */
  readonly writtenAt: number;
}

function stampToMs(stamp: string): number {
  const iso = `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(8, 10)}:${stamp.slice(10, 12)}:${stamp.slice(12, 14)}Z`;
  return Date.parse(iso);
}

export interface ListedDiffs {
  readonly files: readonly DiffFile[];
  /** Links of the folder that are neither a German or English DIFF file nor another language or LATEST. */
  readonly refused: number;
}

const KNOWN_OTHER =
  /^(?:\.\.\/|Z_CAP_C_EDZW_(?:\d{14}|LATEST)_PVW_DIFFERENCE_PREMIUMDWD_COMMUNEUNION_(?:DE|EN|ES|FR|MUL)\.zip)$/;

/** The German and English DIFF files a listing links to, oldest first. */
export function listedDiffs(listing: Buffer): ListedDiffs {
  const files = new Map<string, DiffFile>();
  let refused = 0;
  for (const match of listing.toString("utf8").matchAll(HREF)) {
    const name = match[1] ?? "";
    const parts = DIFF_NAME.exec(name);
    const writtenAt = parts ? stampToMs(parts[1] ?? "") : Number.NaN;
    if (parts && Number.isFinite(writtenAt)) {
      files.set(name, { name, language: parts[2] === "EN" ? "EN" : "DE", writtenAt });
    } else if (!KNOWN_OTHER.test(name)) {
      refused += 1;
    }
  }
  const sorted = [...files.values()].sort(
    (a, b) => a.writtenAt - b.writtenAt || a.language.localeCompare(b.language),
  );
  return { files: sorted, refused };
}

export function diffUrl(name: string): string {
  if (!DIFF_NAME.test(name)) throw new Error("not a DWD DIFF file name");
  const url = new URL(name, DIFF_FOLDER_URL);
  if (url.origin !== `https://${DWD_HOST}` || url.pathname !== `${DIFF_FOLDER_PATH}${name}`) {
    throw new Error("DWD DIFF URL left its folder");
  }
  return url.toString();
}

const diffCheck = (body: Buffer) => zipProblem(body, ".xml");

/**
 * The plan of the DIFF source: every German and English file in the newest valid listing its parent
 * stored within `lookbackMs`. The folder keeps about 48 hours, so the newest listing names every file that
 * can still be fetched; each file is immutable and fetched once.
 */
export function diffPlanner(
  parent: string,
  lookbackMs: number,
): (input: SweepPlanInput) => Promise<SweepPlan> {
  return async ({ root, now }) => {
    const read = await readParentPayloads(root, parent, now - lookbackMs, true);
    const newest = read.payloads.at(-1);
    if (!newest) return { problem: null, items: [], refused: 0, notes: read.problems };
    const { files, refused } = listedDiffs(newest.payload);
    const items: SweepItem[] = files.map((file) => ({
      url: diffUrl(file.name),
      since: file.writtenAt,
      check: diffCheck,
    }));
    return { problem: null, items, refused, notes: read.problems };
  };
}
