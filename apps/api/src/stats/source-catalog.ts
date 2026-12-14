import type { DB } from "@gerlines/db";
import {
  ANSWER_VERSIONS_LISTED,
  type AnswerSource,
  type AnswerSourceRole,
} from "@gerlines/schema/sources";
import { type Kysely, sql } from "kysely";
import { z } from "zod";
import { monotonicNow } from "../monotonic.ts";

/** One row of the `source` table: what every loader writes from docs/data-sources.md. */
export interface SourceRow {
  readonly id: string;
  readonly name: string;
  readonly homepage: string | null;
  readonly licence: string;
  readonly licenceUrl: string | null;
  readonly attribution: string;
}

/** A source an answer read, by id, with what the answer knows of its data time. */
export interface SourceUse {
  readonly id: string;
  readonly role: AnswerSourceRole;
  readonly version?: string | null;
  readonly from?: string | null;
  readonly to?: string | null;
}

const LINK = z.url({ protocol: /^https$/, hostname: z.regexes.domain });

/** The link over https, or null: a licence page served over http (dcat-ap.de) is not linked. */
export function httpsLink(url: string | null | undefined): string | null {
  return url && LINK.safeParse(url).success ? url : null;
}

/**
 * Sources an answer may name that no row of its database need hold: the places file of search
 * (`apps/api/scripts/build_places.py`: BKG VG250 edition 2026-01-01, the English and Polish town names of Natural Earth
 * populated places 5.1.2, and the Land names of Natural Earth 10m admin 1 5.1.1 by way of the Länder file of
 * `pipelines/geo_base`), and the DELFI
 * timetable the journey router was built from (services/router/config) when the API runs without the search
 * database. Named with the wording of docs/data-sources.md; a row of the `source` table always wins over these.
 */
export const FILE_SOURCES: Readonly<Record<string, SourceRow>> = {
  "delfi-gtfs": {
    id: "delfi-gtfs",
    name: "DELFI national GTFS timetable",
    homepage: "https://www.opendata-oepnv.de/ht/de/organisation/delfi/startseite",
    licence: "CC-BY-4.0",
    licenceUrl: "https://creativecommons.org/licenses/by/4.0/",
    attribution: "DELFI e.V.",
  },
  "bkg-vg250": {
    id: "bkg-vg250",
    name: "BKG VG250 municipalities (Verwaltungsgebiete 1:250 000)",
    homepage:
      "https://gdz.bkg.bund.de/index.php/default/verwaltungsgebiete-1-250-000-stand-01-01-vg250-01-01.html",
    licence: "DL-DE-BY-2.0",
    licenceUrl: "https://www.govdata.de/dl-de/by-2-0",
    attribution: "© GeoBasis-DE / BKG (2026), changed",
  },
  "natural-earth-populated-places": {
    id: "natural-earth-populated-places",
    name: "Natural Earth populated places",
    homepage: "https://www.naturalearthdata.com/",
    licence: "LicenseRef-NaturalEarth-PublicDomain",
    licenceUrl: "https://www.naturalearthdata.com/about/terms-of-use/",
    attribution: "Natural Earth",
  },
  "natural-earth-admin-1": {
    id: "natural-earth-admin-1",
    name: "Natural Earth 10m admin 1",
    homepage: "https://www.naturalearthdata.com/",
    licence: "LicenseRef-NaturalEarth-PublicDomain",
    licenceUrl: "https://www.naturalearthdata.com/about/terms-of-use/",
    attribution: "Natural Earth",
  },
};

/** The edition of the places file's inputs, as `build_places.py` pins them. */
export const PLACES_EDITIONS = {
  "bkg-vg250": "2026-01-01",
  "natural-earth-populated-places": "5.1.2",
  "natural-earth-admin-1": "5.1.1",
} as const;

export function answerSource(row: SourceRow, use: SourceUse): AnswerSource {
  return {
    id: row.id,
    role: use.role,
    name: row.name,
    attribution: row.attribution,
    licence: { id: row.licence, url: httpsLink(row.licenceUrl) },
    link: httpsLink(row.homepage),
    version: use.version ?? null,
    from: use.from ?? null,
    to: use.to ?? null,
  };
}

export class UnknownSourceError extends Error {
  override readonly name = "UnknownSourceError";
}

const ROLE_ORDER: Readonly<Record<AnswerSourceRole, number>> = {
  timetable: 0,
  router: 1,
  observations: 2,
  names: 3,
  places: 4,
  aliases: 5,
};

/**
 * The block of an answer from the sources it read: one entry per source and role, in a stable order (role, then
 * the first day, then id). A source with neither a row nor a file entry cannot be named with its licence, so the
 * whole block is refused (UnknownSourceError) rather than sent without it.
 */
export function sourcesBlock(
  uses: readonly SourceUse[],
  rows: ReadonlyMap<string, SourceRow>,
): AnswerSource[] {
  const resolved = uses.map((use) => {
    const row = rows.get(use.id) ?? FILE_SOURCES[use.id];
    if (!row) throw new UnknownSourceError(`no source row for ${use.id}`);
    return answerSource(row, use);
  });
  return mergeSources([resolved]) ?? [];
}

/**
 * One block from the blocks of several answers (the trains behind a reliability answer), or of one answer's uses: each
 * source and version once per role, from its first to its last day. A source read in more than
 * `ANSWER_VERSIONS_LISTED` versions (a year of statistics spans some fifty weekly timetables) has one entry instead,
 * its `versions` naming how many and the first and last. Undefined when any answer came without a block, since the
 * sources of that one are not known.
 */
export function mergeSources(
  blocks: readonly (readonly AnswerSource[] | undefined)[],
): AnswerSource[] | undefined {
  if (blocks.some((block) => block === undefined)) return undefined;
  const bySource = new Map<string, Map<string, AnswerSource>>();
  for (const source of blocks.flatMap((block) => block ?? [])) {
    const key = `${source.role}\u0000${source.id}`;
    const byVersion = bySource.get(key) ?? new Map<string, AnswerSource>();
    bySource.set(key, byVersion);
    const version = source.versions ? `\u0000${source.versions.first}` : (source.version ?? "");
    const held = byVersion.get(version);
    byVersion.set(
      version,
      held
        ? { ...held, from: earlier(held.from, source.from), to: later(held.to, source.to) }
        : source,
    );
  }
  return [...bySource.values()]
    .flatMap((byVersion) => listed([...byVersion.values()]))
    .sort(
      (a, b) =>
        ROLE_ORDER[a.role] - ROLE_ORDER[b.role] ||
        (a.from ?? "").localeCompare(b.from ?? "") ||
        a.id.localeCompare(b.id) ||
        (a.version ?? "").localeCompare(b.version ?? ""),
    );
}

/** The entries of one source: each version on its own up to the listed number, else one entry for them all. */
function listed(entries: AnswerSource[]): AnswerSource[] {
  const count = entries.reduce((sum, entry) => sum + (entry.versions?.count ?? 1), 0);
  if (entries.length <= ANSWER_VERSIONS_LISTED && entries.every((entry) => !entry.versions)) {
    return entries;
  }
  const ordered = [...entries].sort(
    (a, b) => (a.from ?? "").localeCompare(b.from ?? "") || (a.to ?? "").localeCompare(b.to ?? ""),
  );
  const first = ordered[0] as AnswerSource;
  const last = ordered.at(-1) as AnswerSource;
  return [
    {
      ...first,
      version: null,
      from: ordered.reduce<string | null>((day, entry) => earlier(day, entry.from), null),
      to: ordered.reduce<string | null>((day, entry) => later(day, entry.to), null),
      versions: {
        count,
        first: first.versions?.first ?? first.version ?? "",
        last: last.versions?.last ?? last.version ?? "",
      },
    },
  ];
}

function earlier(a: string | null | undefined, b: string | null | undefined): string | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return a < b ? a : b;
}

function later(a: string | null | undefined, b: string | null | undefined): string | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return a > b ? a : b;
}

export const SOURCE_CATALOG_TTL_MS = 10 * 60_000;

/**
 * The `source` table, read once per ten minutes and shared by every request; a failed read is not kept, so the
 * next request reads again. It holds a few hundred rows at most.
 */
export class SourceCatalog {
  private readonly read: () => Promise<readonly SourceRow[]>;
  private readonly now: () => number;
  private held: { at: number; rows: Promise<ReadonlyMap<string, SourceRow>> } | null = null;

  constructor(read: () => Promise<readonly SourceRow[]>, now: () => number = monotonicNow) {
    this.read = read;
    this.now = now;
  }

  rows(): Promise<ReadonlyMap<string, SourceRow>> {
    const at = this.now();
    if (!this.held || at - this.held.at >= SOURCE_CATALOG_TTL_MS) {
      const rows = this.read().then((list) => new Map(list.map((row) => [row.id, row])));
      rows.catch(() => {
        if (this.held?.rows === rows) this.held = null;
      });
      this.held = { at, rows };
    }
    return this.held.rows;
  }

  async block(uses: readonly SourceUse[]): Promise<AnswerSource[]> {
    return sourcesBlock(uses, await this.rows());
  }
}

/** The rows of the `source` table. */
export function databaseSourceRows(db: Kysely<DB>): () => Promise<SourceRow[]> {
  return async () => {
    const result = await sql<SourceRow>`
      SELECT source_id AS id, name, homepage_url AS homepage, licence, licence_url AS "licenceUrl", attribution
        FROM source ORDER BY source_id`.execute(db);
    return result.rows;
  };
}
