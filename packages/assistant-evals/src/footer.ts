import { BLOCK_SOURCE_ROLES, type ResultSource, type ToolResult } from "@gerlines/assistant-tools";
import type { Candidate, TurnResults } from "./graders.ts";
import type { Language } from "./text.ts";

/**
 * The roles a route's sources block names. The train detail's roles (data, forecast, vehicle) are named
 * by the footers the candidates carry, written before the other routes named any source.
 */
const BLOCK_ROLES: ReadonlySet<string> = new Set(BLOCK_SOURCE_ROLES);

const WORDS: Readonly<Record<Language, { sources: string; asOf: (time: string) => string }>> = {
  en: { sources: "Sources", asOf: (time) => `Data as of ${time}.` },
  de: { sources: "Quellen", asOf: (time) => `Stand ${time} Uhr.` },
  pl: { sources: "Źródła", asOf: (time) => `Stan na ${time}.` },
};

/**
 * The footer this package builds by code for the sources blocks of this turn's results, as docs/assistant.md section
 * 14.8 describes the service's: each source of a block once, by its name with its licence in brackets as the
 * provenance holds them, the sources joined by commas, then each data time of those results as a time of day, with
 * fixed words per language and no punctuation the copy rules forbid. It reads the blocks alone and keeps no table
 * of sources of its own; undefined when no result of the turn names a block source.
 */
export function blockFooter(turn: TurnResults, language: Language): string | undefined {
  const sources = new Map<string, ResultSource>();
  const times = new Set<string>();
  for (const { call } of turn.calls) {
    const result = call.result as ToolResult<unknown>;
    if (!result.ok || !result.provenance.sourcesInAnswer) continue;
    const named = result.provenance.sources.filter((source) => BLOCK_ROLES.has(source.role));
    for (const source of named) sources.set(`${source.name}\u0000${source.licence ?? ""}`, source);
    const blockOnly = result.provenance.sources.every((source) => BLOCK_ROLES.has(source.role));
    if (blockOnly && result.provenance.dataTime !== null) {
      times.add(result.provenance.dataTime.slice(11, 16));
    }
  }
  if (sources.size === 0 && times.size === 0) return undefined;
  const words = WORDS[language];
  const listed = [...sources.values()]
    .map((source) => (source.licence ? `${source.name} (${source.licence})` : source.name))
    .join(", ");
  return [
    ...(sources.size > 0 ? [`${words.sources}: ${listed}.`] : []),
    ...[...times].map(words.asOf),
  ].join(" ");
}

/** The candidate as the viewer sees it: its own footer, then the code-built lines for the turn's sources blocks. */
export function withBlockFooter(
  candidate: Candidate,
  turn: TurnResults,
  language: Language,
): Candidate {
  const built = blockFooter(turn, language);
  if (built === undefined) return candidate;
  return {
    ...candidate,
    footer: candidate.footer === undefined ? built : `${candidate.footer}\n${built}`,
  };
}
