import { roundHalfAway } from "@gerlines/assistant-grounding";
import { LESS_THAN, MORE_THAN, type Unit, unitOf } from "./lexicon.ts";
import { fold, type Language, type Span } from "./text.ts";

type Bound = "gt" | "lt" | null;

/** One way to read a number of an answer; a mention with several readings passes when one traces. */
export type Reading =
  | {
      readonly kind: "quantity";
      readonly value: number;
      readonly decimals: number;
      readonly unit: Unit;
      readonly signed: boolean;
      readonly bound: Bound;
      readonly approx: boolean;
      readonly range: boolean;
      /** Halves stated in words (sechseinhalb Minuten): the value is compared at this step. */
      readonly step?: number;
    }
  | { readonly kind: "duration"; readonly minutes: number }
  | { readonly kind: "time"; readonly hour: number; readonly minute: number; readonly utc: boolean }
  /** A time of day in words (kurz nach fünf): minutes of the day, both ends included. */
  | { readonly kind: "window"; readonly from: number; readonly to: number }
  | {
      readonly kind: "date";
      readonly year: number | null;
      readonly month: number | null;
      readonly day: number | null;
    }
  | { readonly kind: "year"; readonly value: number }
  | { readonly kind: "platform"; readonly value: string }
  | { readonly kind: "ident"; readonly token: string | null; readonly digits: string }
  /** A share as a fraction (4 in 10, drei Viertel, połowa), in percent. */
  | { readonly kind: "share"; readonly value: number; readonly bound: Bound }
  /** A duration in quarter hours (half an hour, Viertelstunde, kwadrans), in minutes. */
  | { readonly kind: "quarters"; readonly minutes: number; readonly bound: Bound }
  /** A number word the extractor cannot read: it fails closed. */
  | { readonly kind: "unread"; readonly word: string };

/** Why a number needs no source: its place in a list, an ordinal, a part of a name or a link. */
export type Exemption = "list_position" | "ordinal" | "masked";

export interface Mention {
  readonly start: number;
  readonly end: number;
  readonly surface: string;
  readonly readings: readonly Reading[];
  readonly exemption: Exemption | null;
}

export interface Token {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

const TOKEN = /(\d+)|([\p{L}][\p{L}'’]*\.?)|(km\/h|%|[+\-–—−:/,.()]|\S)/gu;

export function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  for (const match of text.matchAll(TOKEN)) {
    const start = match.index ?? 0;
    tokens.push({ text: match[0], start, end: start + match[0].length });
  }
  return tokens;
}

export class Claims {
  readonly spans: Span[] = [];

  add(start: number, end: number): void {
    this.spans.push({ start, end });
  }

  free(start: number, end: number): boolean {
    return !this.spans.some((span) => start < span.end && end > span.start);
  }
}

export interface Builder {
  readonly text: string;
  readonly language: Language;
  readonly tokens: readonly Token[];
  readonly claims: Claims;
  readonly mentions: Mention[];
}

export function emit(
  builder: Builder,
  start: number,
  end: number,
  readings: Reading[],
  exemption: Exemption | null = null,
): void {
  builder.claims.add(start, end);
  builder.mentions.push({
    start,
    end,
    surface: builder.text.slice(start, end),
    readings,
    exemption,
  });
}

export function eachMatch(
  builder: Builder,
  pattern: RegExp,
  handle: (match: RegExpExecArray) => void,
): void {
  for (const match of builder.text.matchAll(pattern)) {
    const start = match.index ?? 0;
    if (!builder.claims.free(start, start + match[0].length)) continue;
    handle(match as RegExpExecArray);
  }
}

export function quantity(
  value: number,
  decimals: number,
  unit: Unit,
  extra: Partial<Extract<Reading, { kind: "quantity" }>> = {},
): Reading {
  return {
    kind: "quantity",
    value,
    decimals,
    unit,
    signed: false,
    bound: null,
    approx: false,
    range: false,
    ...extra,
  };
}

export function tokenIndexAt(tokens: readonly Token[], offset: number): number {
  return tokens.findIndex((token) => token.start >= offset);
}

export function tokenIndexBefore(tokens: readonly Token[], offset: number): number {
  let found = -1;
  tokens.forEach((token, index) => {
    if (token.end <= offset) found = index;
  });
  return found;
}

export function wordAt(tokens: readonly Token[], index: number): string | null {
  const token = tokens[index];
  return token && /\p{L}/u.test(token.text) ? token.text : null;
}

/** The token a unit would be: the next one, across at most two spaces or one hyphen. */
function unitTokenIndex(text: string, tokens: readonly Token[], end: number): number {
  const index = tokenIndexAt(tokens, end);
  if (index < 0) return -1;
  const between = text.slice(end, tokens[index]?.start ?? end);
  if (between.length > 2 || /\n/.test(between)) return -1;
  return tokens[index]?.text === "-" && tokens[index + 1] ? index + 1 : index;
}

/** Two-token units: km/h and per cent. */
function compoundUnit(tokens: readonly Token[], index: number): { unit: Unit; end: number } | null {
  const token = tokens[index] as Token;
  if (token.text === "km" && tokens[index + 1]?.text === "/" && tokens[index + 2]?.text === "h") {
    return { unit: "kmh", end: tokens[index + 2]?.end ?? token.end };
  }
  if (fold(token.text) === "per" && fold(tokens[index + 1]?.text ?? "") === "cent") {
    return { unit: "percent", end: tokens[index + 1]?.end ?? token.end };
  }
  return null;
}

/** The unit right after a number, across a space or a hyphen (62 min, 62-minütige, 62 %). */
export function unitAfter(
  text: string,
  tokens: readonly Token[],
  end: number,
): { unit: Unit; end: number } | null {
  const index = unitTokenIndex(text, tokens, end);
  const token = tokens[index];
  if (index < 0 || !token) return null;
  const compound = compoundUnit(tokens, index);
  if (compound) return compound;
  const letterOnly = /^[sh]$/i.test(token.text);
  if (letterOnly && (token.text !== token.text.toLowerCase() || text[token.end] === "-"))
    return null;
  const unit = unitOf(token.text);
  return unit === null ? null : { unit, end: token.end };
}

/** Up to `count` words right before an offset, folded, without dots. */
export function previousWords(tokens: readonly Token[], offset: number, count: number): string {
  const index = tokenIndexBefore(tokens, offset);
  const parts: string[] = [];
  for (let i = index; i >= 0 && parts.length < count; i -= 1) {
    const token = tokens[i] as Token;
    if (!/\p{L}/u.test(token.text)) break;
    parts.unshift(token.text);
  }
  return fold(parts.join(" ")).replace(/\./g, "");
}

const APPROX =
  /(?:^| )(about|around|approximately|roughly|circa|ca|etwa|rund|ungefahr|gegen|okolo|ok|mniej wiecej|jakies|jakos)$/;

/** A comparison word before a number: more than, über, ponad (gt); under, knapp, prawie (lt). */
export function comparison(tokens: readonly Token[], offset: number): Bound {
  for (const count of [3, 2, 1]) {
    const words = previousWords(tokens, offset, count);
    if (words.split(" ").length < count) continue;
    if (MORE_THAN.test(words)) return "gt";
    if (LESS_THAN.test(words)) return "lt";
  }
  return null;
}

export function approximate(tokens: readonly Token[], offset: number): boolean {
  return APPROX.test(previousWords(tokens, offset, 2));
}

/** The rounding of every shortened or derived value, shared with the renderer of `@gerlines/assistant-grounding`. */
export { roundHalfAway };

/** A stated value equals an exact one rounded half away from zero to the stated decimals. */
export function sameAt(stated: number, decimals: number, exact: number): boolean {
  return Math.abs(roundHalfAway(Math.abs(exact), decimals) - Math.abs(stated)) < 1e-6;
}
