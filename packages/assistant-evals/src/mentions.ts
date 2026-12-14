import {
  approximate,
  type Builder,
  Claims,
  comparison,
  eachMatch,
  emit,
  type Mention,
  previousWords,
  quantity,
  type Reading,
  type Token,
  tokenIndexAt,
  tokenize,
  unitAfter,
  wordAt,
} from "./builder.ts";
import {
  AM_PM,
  CATEGORY_TOKENS,
  JOINERS,
  LINE_WORDS,
  monthOf,
  numberWord,
  ONE_NEEDS_UNIT,
  PLATFORM_WORDS,
  TIME_AFTER,
  TIME_BEFORE,
  TRAIN_WORDS,
  type Unit,
  UTC_MARKERS,
} from "./lexicon.ts";
import { fold, type Language, type Span, sentences } from "./text.ts";
import { unreadWords, wordPasses } from "./words.ts";

export type { Exemption, Mention, Reading } from "./builder.ts";

const LICENCE =
  /\b(?:(?:CC|Creative Commons)[- ](?:BY|Attribution)(?:[- ](?:SA|ND|NC|ShareAlike))*[- ]\d\.\d|ODbL[- ]1\.0|DL-DE[- ]BY[- ]2\.0|GPL-?\d\.\d|AGPL-?\d\.\d)\b/gi;
const URL = /\bhttps?:\/\/\S+/g;

interface NumberLiteral {
  readonly start: number;
  readonly end: number;
  readonly values: readonly { value: number; decimals: number }[];
}

const GROUP_SPACE = "[ \\u00a0\\u202f]";

function literalPattern(language: Language): RegExp {
  const common = `\\d+(?:[.,]\\d+)?`;
  const grouped =
    language === "en"
      ? `\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d{1,3}(?:[\\u00a0\\u202f]\\d{3})+(?:\\.\\d+)?`
      : `\\d{1,3}(?:\\.\\d{3})+(?:,\\d+)?|\\d{1,3}(?:${GROUP_SPACE}\\d{3})+(?:,\\d+)?`;
  return new RegExp(`(?<![\\d.,])(?:${grouped}|${common})(?![\\d])`, "g");
}

function readLiteral(raw: string, language: Language): { value: number; decimals: number }[] {
  const compact = raw.replace(/[   ]/g, "");
  const readings: { value: number; decimals: number }[] = [];
  const add = (integer: string, fraction: string) => {
    readings.push({ value: Number(`${integer}.${fraction || "0"}`), decimals: fraction.length });
  };
  const thousands = language === "en" ? "," : ".";
  const decimal = language === "en" ? "." : ",";
  const other = language === "en" ? "," : ".";
  if (new RegExp(`^\\d{1,3}(\\${thousands}\\d{3})+(\\${decimal}\\d+)?$`).test(compact)) {
    const [integer = "", fraction = ""] = compact.split(decimal);
    add(integer.split(thousands).join(""), fraction);
    if (language === "pl" && !compact.includes(",") && compact.split(".").length === 2) {
      const [whole = "", part = ""] = compact.split(".");
      add(whole, part);
    }
    return readings;
  }
  const separator = compact.includes(decimal) ? decimal : compact.includes(other) ? other : null;
  const [integer = "", fraction = ""] = separator === null ? [compact] : compact.split(separator);
  add(integer, fraction);
  return readings;
}

/**
 * Number literals of the text outside every claimed span: a claimed train number never groups
 * with the number after it (ICE 104 100 % stays 104 and 100 %).
 */
function literals(builder: Builder): NumberLiteral[] {
  const chars = [...builder.text];
  let offset = 0;
  const visible = chars
    .map((char) => {
      const start = offset;
      offset += char.length;
      return builder.claims.free(start, start + char.length) ? char : "#".repeat(char.length);
    })
    .join("");
  const found: NumberLiteral[] = [];
  for (const match of visible.matchAll(literalPattern(builder.language))) {
    const start = match.index ?? 0;
    found.push({
      start,
      end: start + match[0].length,
      values: readLiteral(match[0], builder.language),
    });
  }
  return found;
}

function maskSpans(builder: Builder, masks: readonly Span[]): void {
  for (const span of masks) {
    if (/\d/.test(builder.text.slice(span.start, span.end))) {
      emit(builder, span.start, span.end, [], "masked");
    } else {
      builder.claims.add(span.start, span.end);
    }
  }
  for (const pattern of [URL, LICENCE]) {
    eachMatch(builder, pattern, (match) => {
      const start = match.index;
      emit(builder, start, start + match[0].length, [], "masked");
    });
  }
}

function listPositions(builder: Builder): void {
  eachMatch(builder, /(^|\n)([ \t]*[-*•]?[ \t]*)(\d{1,2})([.)])(?=[ \t])/g, (match) => {
    const start = match.index + (match[1]?.length ?? 0) + (match[2]?.length ?? 0);
    emit(builder, start, start + (match[3]?.length ?? 0) + 1, [], "list_position");
  });
}

function isoDates(builder: Builder): void {
  eachMatch(
    builder,
    /\b(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2})?(Z|[+-]\d{2}:?\d{2})?)?\b/g,
    (match) => {
      const readings: Reading[] = [
        { kind: "date", year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) },
      ];
      if (match[4] !== undefined) {
        readings.push({
          kind: "time",
          hour: Number(match[4]),
          minute: Number(match[5]),
          utc: match[6] === "Z",
        });
      }
      emit(builder, match.index, match.index + match[0].length, readings);
    },
  );
}

/**
 * Dates as 25.10.2026 or 25.10. (German and Polish only without a year: in English "the average
 * 17.9." is a decimal at a sentence end, not 17 September), and 10/25/2026 read both ways.
 */
function numericDates(builder: Builder): void {
  eachMatch(builder, /(?<![\d.])(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2}(?!\d))?/g, (match) => {
    const day = Number(match[1]);
    const month = Number(match[2]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return;
    const year = match[3] === undefined ? null : Number(match[3].padStart(4, "20"));
    const timeMarked = TIME_BEFORE.test(previousWords(builder.tokens, match.index, 1));
    if (year === null && (timeMarked || builder.language === "en")) return;
    emit(builder, match.index, match.index + match[0].length, [{ kind: "date", year, month, day }]);
  });
  eachMatch(builder, /\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g, (match) => {
    const a = Number(match[1]);
    const b = Number(match[2]);
    const year = Number(match[3]);
    const readings: Reading[] = [];
    if (b >= 1 && b <= 12) readings.push({ kind: "date", year, month: b, day: a });
    if (a >= 1 && a <= 12) readings.push({ kind: "date", year, month: a, day: b });
    if (readings.length > 0) emit(builder, match.index, match.index + match[0].length, readings);
  });
}

const MONTH_WORD = "([\\p{L}]{3,}\\.?)";

/** An English date with the month first (October 25, 2026); a capital month and no unit after the day. */
function monthFirstDate(builder: Builder, match: RegExpExecArray): Reading | null {
  const name = match[1] ?? "";
  const month = monthOf(name);
  const day = Number(match[2]);
  if (month === null || day < 1 || day > 31 || !/^\p{Lu}/u.test(name)) return null;
  const offset = match.index + match[0].indexOf(match[2] ?? "");
  if (unitAfter(builder.text, builder.tokens, offset + (match[2]?.length ?? 0)) !== null)
    return null;
  return { kind: "date", year: match[3] === undefined ? null : Number(match[3]), month, day };
}

function textDates(builder: Builder): void {
  const dayFirst = new RegExp(
    `\\b(\\d{1,2})(?:\\.|st|nd|rd|th)?(?:\\s+of)?\\s+${MONTH_WORD}(?:,?\\s+(\\d{4}))?`,
    "gu",
  );
  eachMatch(builder, dayFirst, (match) => {
    const month = monthOf(match[2] ?? "");
    const day = Number(match[1]);
    if (month === null || day < 1 || day > 31) return;
    if (fold(match[2] ?? "") === "may" && !/^May/.test(match[2] ?? "")) return;
    const year = match[3] === undefined ? null : Number(match[3]);
    emit(builder, match.index, match.index + match[0].length, [{ kind: "date", year, month, day }]);
  });
  if (builder.language === "en") {
    const monthFirst = new RegExp(
      `${MONTH_WORD}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?(?![\\d:.,])`,
      "gu",
    );
    eachMatch(builder, monthFirst, (match) => {
      const reading = monthFirstDate(builder, match);
      if (reading) emit(builder, match.index, match.index + match[0].length, [reading]);
    });
  }
  eachMatch(builder, new RegExp(`${MONTH_WORD}\\s+(\\d{4})\\b`, "gu"), (match) => {
    const month = monthOf(match[1] ?? "");
    if (month === null) return;
    emit(builder, match.index, match.index + match[0].length, [
      { kind: "date", year: Number(match[2]), month, day: null },
    ]);
  });
}

function hasWordAfter(builder: Builder, end: number, pattern: RegExp): Token | null {
  const index = tokenIndexAt(builder.tokens, end);
  const token = builder.tokens[index];
  if (!token || builder.text.slice(end, token.start).length > 1) return null;
  return pattern.test(fold(token.text).replace(/\.$/, "")) ? token : null;
}

function utcAfter(builder: Builder, end: number): Token | null {
  const index = tokenIndexAt(builder.tokens, end);
  const token = builder.tokens[index];
  if (!token || builder.text.slice(end, token.start).length > 1) return null;
  if (token.text === "(" && builder.tokens[index + 1]) {
    const inner = builder.tokens[index + 1] as Token;
    if (UTC_MARKERS.test(fold(inner.text)) && builder.tokens[index + 2]?.text === ")") {
      return builder.tokens[index + 2] as Token;
    }
  }
  return UTC_MARKERS.test(fold(token.text).replace(/\.$/, "")) && !/^z\.?$/.test(token.text)
    ? token
    : null;
}

function to24(hour: number, marker: string | null): number {
  if (marker === null) return hour;
  const pm = marker.startsWith("p");
  if (hour === 12) return pm ? 12 : 0;
  return pm ? hour + 12 : hour;
}

const HOUR_WORDS = /^(std|stunden|godz|godzin|godziny|hours|hrs)$/;

/**
 * A time written with a colon: a time of day (17:09, 5:09 pm, 17:09 Uhr, 16:09 UTC), or a
 * duration when an hour word follows (1:47 Std.); 1:47 h may be either.
 */
function colonTime(
  builder: Builder,
  match: RegExpExecArray,
): { end: number; readings: Reading[] } | null {
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 24 || minute > 59) return null;
  const duration: Reading = { kind: "duration", minutes: hour * 60 + minute };
  let end = match.index + match[0].length;
  const marker = hasWordAfter(builder, end, AM_PM);
  if (marker) end = marker.end;
  const hourWord = hasWordAfter(builder, end, HOUR_WORDS);
  if (hourWord) return { end: hourWord.end, readings: [duration] };
  const after = hasWordAfter(builder, end, TIME_AFTER);
  if (after) end = after.end;
  const utc = utcAfter(builder, end);
  if (utc) end = utc.end;
  const clock: Reading = {
    kind: "time",
    hour: to24(hour, marker ? fold(marker.text) : null),
    minute,
    utc: utc !== null,
  };
  return { end, readings: after && fold(after.text) === "h" ? [clock, duration] : [clock] };
}

function times(builder: Builder): void {
  eachMatch(builder, /\b(\d{1,2}):(\d{2})(?::(\d{2}))?\b/g, (match) => {
    const time = colonTime(builder, match);
    if (time) emit(builder, match.index, time.end, time.readings);
  });
  eachMatch(builder, /(?<![\d.,])(\d{1,2})\.(\d{2})(?!\d|[.,]\d)/g, (match) => {
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    if (hour > 24 || minute > 59) return;
    let end = match.index + match[0].length;
    const after = hasWordAfter(builder, end, TIME_AFTER);
    const before = TIME_BEFORE.test(previousWords(builder.tokens, match.index, 1));
    if (!after && !before) return;
    if (after) end = after.end;
    const utc = utcAfter(builder, end);
    if (utc) end = utc.end;
    emit(builder, match.index, end, [{ kind: "time", hour, minute, utc: utc !== null }]);
  });
  const clockWords =
    builder.language === "en" ? "\\s?(a\\.m\\.|p\\.m\\.|am|pm)\\b" : "\\s+(Uhr)\\b";
  eachMatch(builder, new RegExp(`\\b(\\d{1,2})(?:${clockWords})`, "gi"), (match) => {
    const hour = Number(match[1]);
    if (hour > 24) return;
    let end = match.index + match[0].length;
    const utc = utcAfter(builder, end);
    if (utc) end = utc.end;
    const marker = builder.language === "en" && match[2] ? fold(match[2]).replace(/\./g, "") : null;
    emit(builder, match.index, end, [
      { kind: "time", hour: to24(hour, marker), minute: 0, utc: utc !== null },
    ]);
  });
}

/** Platforms after Gleis, platform, track, peron or tor, with an optional Nr. (z toru nr 102). */
function platforms(builder: Builder): void {
  eachMatch(
    builder,
    /(?<![\p{L}])([\p{L}]+)\.?\s+(?:(?:nr|no|number|numer|nummer)\.?\s+)?(\d{1,3}(?:\s?[a-hA-H](?:-[a-hA-H])?)?)(?![\d\p{L}])/giu,
    (match) => {
      if (!PLATFORM_WORDS.test(fold(match[1] ?? ""))) return;
      const start = match.index + match[0].lastIndexOf(match[2] ?? "");
      emit(builder, start, start + (match[2]?.length ?? 0), [
        { kind: "platform", value: fold(match[2] ?? "").replace(/\s/g, "") },
      ]);
    },
  );
}

function identifiers(builder: Builder): void {
  eachMatch(builder, /(?<![\p{L}\d])([A-Z]{1,5})\s?(\d{1,6})(?![\d\p{L}]|[.,:]\d)/gu, (match) => {
    const token = (match[1] ?? "").toLowerCase();
    const digits = match[2] ?? "";
    const glued = !/\s/.test(match[0]);
    if (!CATEGORY_TOKENS.test(token) && !glued) return;
    emit(builder, match.index, match.index + match[0].length, [{ kind: "ident", token, digits }]);
  });
  eachMatch(builder, /(?<![\p{L}\d])(\d{1,4}[A-Z]{1,2})(?![\p{L}\d])/gu, (match) => {
    emit(builder, match.index, match.index + match[0].length, [
      { kind: "ident", token: null, digits: match[1] ?? "" },
    ]);
  });
  eachMatch(builder, /(?<![\p{L}])([\p{L}]+)\.?\s+(\d{1,8})(?![\d\p{L}]|[.,:]\d)/gu, (match) => {
    const word = fold(match[1] ?? "");
    if (!TRAIN_WORDS.test(word) && !LINE_WORDS.test(word)) return;
    const digits = match[2] ?? "";
    const start = match.index + match[0].lastIndexOf(digits);
    emit(builder, start, start + digits.length, [{ kind: "ident", token: null, digits }]);
  });
}

function ordinals(builder: Builder): void {
  eachMatch(builder, /\b(\d{1,2})(st|nd|rd|th)\b/g, (match) => {
    emit(builder, match.index, match.index + match[0].length, [], "ordinal");
  });
  if (builder.language !== "en") {
    eachMatch(
      builder,
      /\b(der|die|das|den|dem|des|im|zur|beim|w|na|po)\s+(\d{1,2})\.(?=\s+\p{L})/giu,
      (match) => {
        const start = match.index + match[0].length - (match[2]?.length ?? 0) - 1;
        emit(builder, start, start + (match[2]?.length ?? 0) + 1, [], "ordinal");
      },
    );
  }
}

interface Pending {
  start: number;
  end: number;
  values: { value: number; decimals: number }[];
  unit: Unit | null;
  signed: boolean;
  word: boolean;
  range: boolean;
}

function literalPending(builder: Builder, literal: NumberLiteral): Pending {
  const signed =
    builder.text[literal.start - 1] === "+" && !/\d/.test(builder.text[literal.start - 2] ?? "");
  const after = unitAfter(builder.text, builder.tokens, literal.end);
  return {
    start: signed ? literal.start - 1 : literal.start,
    end: after?.end ?? literal.end,
    values: [...literal.values],
    unit: after?.unit ?? null,
    signed,
    word: false,
    range: false,
  };
}

function wordPending(start: number, end: number, value: number, unit: Unit | null): Pending {
  return {
    start,
    end,
    values: [{ value, decimals: 0 }],
    unit,
    signed: false,
    word: true,
    range: false,
  };
}

/** Polish units alone stand for one of them: godzinę is an hour, minutę a minute. */
function bareUnit(builder: Builder, index: number, folded: string): Pending | null {
  const token = builder.tokens[index] as Token;
  const previous = builder.tokens[index - 1];
  const counted =
    previous && (/\d/.test(previous.text) || numberWord(previous.text.replace(/\.$/, "")) !== null);
  if (counted) return null;
  return wordPending(token.start, token.end, 1, folded === "godzine" ? "hours" : "minutes");
}

function numberWordPending(builder: Builder, index: number): Pending | null {
  const token = builder.tokens[index] as Token;
  const word = wordAt(builder.tokens, index);
  if (word === null || !builder.claims.free(token.start, token.end)) return null;
  const folded = fold(word).replace(/\.$/, "");
  if (builder.language === "pl" && /^(godzine|minute)$/.test(folded))
    return bareUnit(builder, index, folded);
  const value = numberWord(folded);
  if (value === null) return null;
  const end = token.text.endsWith(".") ? token.end - 1 : token.end;
  const after = unitAfter(builder.text, builder.tokens, end);
  if (after === null && (ONE_NEEDS_UNIT.has(folded) || value === 0)) return null;
  return wordPending(token.start, after?.end ?? end, value, after?.unit ?? null);
}

function pendingQuantities(builder: Builder): Pending[] {
  const fromLiterals = literals(builder).map((literal) => literalPending(builder, literal));
  const fromWords = builder.tokens
    .map((_, index) => numberWordPending(builder, index))
    .filter((item): item is Pending => item !== null);
  return [...fromLiterals, ...fromWords].sort((a, b) => a.start - b.start);
}

function joinerBetween(builder: Builder, a: Pending, b: Pending): "range" | "list" | null {
  const between = builder.text.slice(a.end, b.start).trim();
  if (between === "–" || between === "-" || between === "—") return "range";
  const folded = fold(between).replace(/\.$/, "");
  if (folded === "," || folded === "/") return "list";
  if (/^(to|bis|do)$/.test(folded)) return "range";
  if (JOINERS.test(folded)) return "list";
  return null;
}

/** A bare number before a joined number with a unit takes that unit: 62 bzw. 63 Minuten, 5–6 min. */
function shareUnits(builder: Builder, pending: Pending[]): void {
  for (let index = pending.length - 2; index >= 0; index -= 1) {
    const current = pending[index] as Pending;
    const next = pending[index + 1] as Pending;
    if (current.unit !== null || next.unit === null) continue;
    const joiner = joinerBetween(builder, current, next);
    if (joiner === null) continue;
    current.unit = next.unit;
    current.range = joiner === "range";
    next.range = next.range || joiner === "range";
  }
}

/** Hours followed by minutes are one duration: 1 h 47 min, 2 godziny i 14 minut. */
function compoundDuration(
  builder: Builder,
  item: Pending,
  next: Pending | undefined,
): Reading[] | null {
  if (item.unit !== "hours" || next?.unit !== "minutes" || item.values.length !== 1) return null;
  const hours = item.values[0]?.value ?? 0;
  if (!Number.isInteger(hours)) return null;
  const between = fold(builder.text.slice(item.end, next.start).trim());
  if (between !== "" && between !== "," && !/^(and|und|i|a)$/.test(between)) return null;
  return next.values.map((minutes) => ({
    kind: "duration" as const,
    minutes: hours * 60 + minutes.value,
  }));
}

/** A bare number joined to a time with Uhr is an hour too: zwischen 7 und 8 Uhr. */
function hourBeforeTime(builder: Builder, item: Pending): Reading | null {
  const hour = item.values[0]?.value ?? -1;
  if (item.unit !== null || !Number.isInteger(hour) || hour > 24) return null;
  const joined = builder.mentions.some(
    (mention) =>
      mention.start > item.end &&
      mention.start - item.end <= 6 &&
      /^(–|-|bis|and|und|i|do|to|a)$/.test(
        fold(builder.text.slice(item.end, mention.start).trim()),
      ) &&
      mention.readings.some((reading) => reading.kind === "time"),
  );
  return joined ? { kind: "time", hour, minute: 0, utc: false } : null;
}

/**
 * A bare number right after a category and line (RE7 17420, S1 35155) is that train's number; any
 * other bare number is a quantity, never an identifier, so a train, line or station number cannot
 * pass as a count (ICE 104 ran 104 times).
 */
function afterCategoryIdent(builder: Builder, start: number): boolean {
  return builder.mentions.some(
    (mention) =>
      /^\s{1,2}$/.test(builder.text.slice(mention.end, start)) &&
      mention.readings.some(
        (reading) =>
          reading.kind === "ident" && reading.token !== null && CATEGORY_TOKENS.test(reading.token),
      ),
  );
}

function quantityReadings(builder: Builder, item: Pending): Reading[] {
  const unit: Unit = item.signed && item.unit === null ? "minutes" : (item.unit ?? "none");
  const extra = {
    signed: item.signed,
    bound: comparison(builder.tokens, item.start),
    approx: approximate(builder.tokens, item.start),
    range: item.range,
  };
  const readings = item.values.map((reading) =>
    quantity(reading.value, reading.decimals, unit, extra),
  );
  const raw = builder.text.slice(item.start, item.end);
  if (unit !== "none" || item.values.length !== 1 || !/^\d+$/.test(raw)) return readings;
  const value = item.values[0]?.value ?? 0;
  if (raw.length === 4 && value >= 1900 && value <= 2099) readings.push({ kind: "year", value });
  if (afterCategoryIdent(builder, item.start)) return [{ kind: "ident", token: null, digits: raw }];
  return readings;
}

function quantities(builder: Builder): void {
  const pending = pendingQuantities(builder);
  shareUnits(builder, pending);
  for (let index = 0; index < pending.length; index += 1) {
    const item = pending[index] as Pending;
    const next = pending[index + 1];
    const duration = compoundDuration(builder, item, next);
    if (duration && next) {
      emit(builder, item.start, next.end, duration);
      index += 1;
      continue;
    }
    const hour = hourBeforeTime(builder, item);
    emit(builder, item.start, item.end, hour ? [hour] : quantityReadings(builder, item));
  }
}

function unitOfReading(reading: Reading): Unit | null {
  if (reading.kind === "quantity") return reading.unit === "none" ? null : reading.unit;
  if (reading.kind === "duration" || reading.kind === "quarters") return "minutes";
  return null;
}

/**
 * A bare number that no word follows takes the units of the numbers before it in its sentence:
 * "62 minutes … at or below 65.", "six and a half minutes (6.6)". A number a word follows counts
 * that word ("of 74 observed arrivals") and keeps no unit. The bare reading stays either way.
 */
function carryUnits(builder: Builder): Mention[] {
  const spans = sentences(builder.text);
  const ordered = [...builder.mentions].sort((a, b) => a.start - b.start);
  return ordered.map((mention, index) => {
    const bare = mention.readings.filter(
      (reading) => reading.kind === "quantity" && reading.unit === "none",
    );
    const wordFollows = /^[\s)\]]*\p{L}/u.test(builder.text.slice(mention.end));
    if (bare.length === 0 || mention.exemption !== null || wordFollows) return mention;
    const sentence = spans.find((span) => mention.start >= span.start && mention.start < span.end);
    const units = new Set(
      ordered
        .slice(0, index)
        .filter((other) => sentence !== undefined && other.start >= sentence.start)
        .flatMap((other) => other.readings.map(unitOfReading))
        .filter((unit): unit is Unit => unit !== null),
    );
    const carried = [...units].flatMap((unit) =>
      bare.map((reading) => (reading.kind === "quantity" ? { ...reading, unit } : reading)),
    );
    return carried.length === 0
      ? mention
      : { ...mention, readings: [...mention.readings, ...carried] };
  });
}

/**
 * Every number of an answer, with the ways it can be read. `masks` are spans that stand for names
 * from the tool results (a station called Frankfurt (Main) Hbf tief, an operator); a number inside
 * one is part of the name, not a value. The order of the passes is the order of precedence: links
 * and licences, list positions, dates, numbers in words, times, platforms, train and line numbers,
 * ordinals, the quantities with their units, and last every number word left unread.
 */
export function extractMentions(
  text: string,
  language: Language,
  masks: readonly Span[] = [],
): Mention[] {
  const builder: Builder = {
    text,
    language,
    tokens: tokenize(text),
    claims: new Claims(),
    mentions: [],
  };
  maskSpans(builder, masks);
  listPositions(builder);
  isoDates(builder);
  numericDates(builder);
  textDates(builder);
  wordPasses(builder);
  times(builder);
  platforms(builder);
  identifiers(builder);
  ordinals(builder);
  quantities(builder);
  unreadWords(builder);
  return carryUnits(builder)
    .filter((mention) => mention.exemption !== "masked" || /\d/.test(mention.surface))
    .sort((a, b) => a.start - b.start);
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function clock(minutes: number): string {
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

export function describeReading(reading: Reading): string {
  switch (reading.kind) {
    case "quantity":
      return `${reading.value} ${reading.unit}`;
    case "duration":
      return `${reading.minutes} minutes`;
    case "time":
      return `${pad(reading.hour)}:${pad(reading.minute)}${reading.utc ? " UTC" : ""}`;
    case "window":
      return `${clock(reading.from)} to ${clock(reading.to)}`;
    case "date":
      return `${reading.year ?? "????"}-${reading.month ?? "?"}-${reading.day ?? "?"}`;
    case "year":
      return `year ${reading.value}`;
    case "platform":
      return `platform ${reading.value}`;
    case "ident":
      return `${reading.token ?? ""}${reading.digits}`;
    case "share":
      return `${Math.round(reading.value * 10) / 10} percent as a fraction`;
    case "quarters":
      return `${reading.minutes} minutes in quarter hours`;
    case "unread":
      return `unread number "${reading.word}"`;
  }
}
