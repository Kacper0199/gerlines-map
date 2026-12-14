import { z } from "zod";
import { BLOCK_SOURCE_ROLES, type BlockSource, LICENCE_ID, LICENCE_URL } from "../result.ts";
import { asThirdParty, dataText } from "../text.ts";
import type { RunScope } from "../tool.ts";

/** Sources a result of these tools names at most. */
export const MAP_SOURCES = { kind: "block", max: 8 } as const;

/** The query of a route that depends on now: `at` is the instant the viewer's map shows. */
export function atQuery(scope: RunScope, more: Readonly<Record<string, string | undefined>> = {}) {
  const query = new URLSearchParams();
  if (scope.at !== null) query.set("at", scope.at);
  for (const [name, value] of Object.entries(more)) {
    if (value !== undefined) query.set(name, value);
  }
  return query;
}

/** A source as the newer routes name it; older fields are optional. */
export const RouteSource = z.looseObject({
  role: z.string().optional(),
  name: z.string().min(1),
  attribution: z.string().nullable().optional(),
  licence: z
    .looseObject({ id: z.string().nullable().optional(), url: z.string().nullable().optional() })
    .nullable()
    .optional(),
  version: z.string().nullable().optional(),
  from: z.string().nullable().optional(),
  to: z.string().nullable().optional(),
});

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function blockSource(source: z.infer<typeof RouteSource>): BlockSource {
  const role = BLOCK_SOURCE_ROLES.find((candidate) => candidate === source.role);
  const licence = source.licence?.id ?? null;
  const url = source.licence?.url ?? null;
  const day = (value: string | null | undefined) => (value && DAY.test(value) ? value : null);
  return {
    role: role ?? "observations",
    name: asThirdParty(dataText(source.name, 200)),
    attribution: asThirdParty(dataText(source.attribution ?? source.name, 300)),
    licence: licence !== null && LICENCE_ID.test(licence) ? licence : null,
    licenceUrl: url !== null && url.length <= 200 && LICENCE_URL.test(url) ? url : null,
    holders: [],
    version: source.version ? asThirdParty(dataText(source.version, 60)) : null,
    from: day(source.from),
    to: day(source.to),
    versions: null,
  };
}

/** The sources of a route's answer as the result names them, the first eight; nothing is filled in. */
export function routeSources(sources: readonly z.infer<typeof RouteSource>[] | undefined) {
  if (sources === undefined) return { sourcesInAnswer: false, sources: [] };
  return { sourcesInAnswer: true, sources: sources.slice(0, MAP_SOURCES.max).map(blockSource) };
}

/** A share between 0 and 1 as a percentage with one decimal; null stays null. */
export function sharePercent(share: number | null | undefined): number | null {
  return share === null || share === undefined ? null : Math.round(share * 1000) / 10;
}

/** A value with one decimal; null stays null. */
export function oneDecimal(value: number | null | undefined): number | null {
  return value === null || value === undefined ? null : Math.round(value * 10) / 10;
}

/**
 * An id of our own data as one word a reference can name a row by: `long_distance` as
 * `longDistance`, `infrastructure.signal` as `infrastructureSignal`.
 */
export const wordCode = z
  .string()
  .max(60)
  .regex(/^[a-z][A-Za-z0-9]*$/)
  .meta({ "x-own-text": true });

export function wordCodeOf(id: string): string {
  const parts = id.split(/[^A-Za-z0-9]+/).filter((part) => part !== "");
  return parts
    .map((part, index) =>
      index === 0
        ? part.toLowerCase()
        : `${part.charAt(0).toUpperCase()}${part.slice(1).toLowerCase()}`,
    )
    .join("");
}

/** A code word of our own data, such as a state or a class id. */
export const code = z
  .string()
  .max(60)
  .regex(/^[a-z0-9][a-z0-9_.-]*$/)
  .meta({ "x-own-text": true });
