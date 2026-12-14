import type { Mention, Reading } from "./builder.ts";
import { type Fact, SUBJECT_KINDS, type Subject } from "./facts.ts";
import {
  type FoldedText,
  findFolded,
  fold,
  foldWithMap,
  type Language,
  type Span,
} from "./text.ts";

/** A place in the answer that names a subject of the results. */
export interface SubjectMention {
  readonly subject: Subject;
  readonly start: number;
  readonly end: number;
}

function overlaps(span: Span, others: readonly Span[]): boolean {
  return others.some((other) => span.start < other.end && span.end > other.start);
}

function insideLonger(span: Span, masks: readonly Span[]): boolean {
  return masks.some(
    (mask) =>
      mask.start <= span.start &&
      mask.end >= span.end &&
      mask.end - mask.start > span.end - span.start,
  );
}

const NAMED = new Set(["station", "operator", "source", "land"]);

/** Stations, operators, sources and Länder by their names and aliases, longest first, never inside a longer name. */
function namedMentions(
  answer: string,
  subjects: readonly Subject[],
  masks: readonly Span[],
  language: Language,
): SubjectMention[] {
  const forms = subjects
    .filter((subject) => NAMED.has(subject.kind))
    .flatMap((subject) =>
      [subject.label, ...(subject.aliases ?? [])].map((form) => ({ subject, form })),
    )
    .sort((a, b) => b.form.length - a.form.length);
  const found: SubjectMention[] = [];
  const claim = (subject: Subject, spans: readonly Span[]): void => {
    for (const span of spans) {
      if (overlaps(span, found) || insideLonger(span, masks) || inCompound(answer, span)) continue;
      found.push({ subject, start: span.start, end: span.end });
    }
  };
  for (const { subject, form } of forms) claim(subject, findFolded(answer, form));
  if (language === "en") return found;
  const view = foldWithMap(answer);
  for (const { subject, form } of forms) claim(subject, inflected(view, form, language));
  return found;
}

/**
 * A name with a case ending: Frankfurcie-Höchst for Frankfurt-Höchst, Dortmundzie, Hamburgs. Polish
 * words of five letters or more keep their first letters but the last two and take up to five
 * more; German words take a genitive s.
 */
function inflected(view: FoldedText, form: string, language: Language): Span[] {
  const words = fold(form).split(/[\s-]+/);
  if (words.some((word) => /\d/.test(word) || word.length === 0)) return [];
  const parts = words.map((word) => {
    const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (language === "de") return `${escaped(word)}s?`;
    if (word.length < 5) return escaped(word);
    return `${escaped(word.slice(0, Math.max(4, word.length - 2)))}\\p{L}{0,5}`;
  });
  const regex = new RegExp(`(?<![\\p{L}\\d])${parts.join("[\\s-]+")}(?![\\p{L}\\d])`, "gu");
  return [...view.text.matchAll(regex)].flatMap((match) => {
    const start = view.origin[match.index ?? 0];
    const last = view.origin[(match.index ?? 0) + match[0].length - 1];
    return start === undefined || last === undefined ? [] : [{ start, end: last + 1 }];
  });
}

/** Berlin in Berlin-Spandau is part of another name, not a name of its own. */
function inCompound(answer: string, span: Span): boolean {
  return (
    /^-\p{L}/u.test(answer.slice(span.end, span.end + 2)) ||
    /\p{L}-$/u.test(answer.slice(Math.max(0, span.start - 2), span.start))
  );
}

const SEGMENT_JOIN = /^\s*(?:to|and|towards|nach|bis|und|do|i|a|->|→|–|—|-)\s*$/;

/** A segment is named by its two stations in order, joined by to, nach, do or a dash (Hagen Hbf to Dortmund Hbf). */
function segmentMentions(
  answer: string,
  subjects: readonly Subject[],
  stations: readonly SubjectMention[],
): SubjectMention[] {
  return subjects
    .filter((subject) => subject.kind === "segment")
    .flatMap((segment) => {
      const [from, to] = segment.key.split("|");
      return stations.flatMap((first) =>
        first.subject.key !== from
          ? []
          : stations
              .filter(
                (second) =>
                  second.subject.key === to &&
                  second.start > first.end &&
                  SEGMENT_JOIN.test(fold(answer.slice(first.end, second.start))),
              )
              .map((second) => ({ subject: segment, start: first.start, end: second.end })),
      );
    });
}

const TRAIN_WORD_BEFORE = /(zug|train|poci[aą]g\w*|nr\.?|numer|nummer|number)\s*$/i;

/** The train a mention names: ICE 104, or a bare number after a word such as Zug or pociąg. */
function trainKey(answer: string, mention: Mention): string | null {
  for (const reading of mention.readings) {
    if (reading.kind !== "ident") continue;
    if (reading.token !== null) return reading.digits;
    const before = answer.slice(Math.max(0, mention.start - 12), mention.start);
    if (TRAIN_WORD_BEFORE.test(before)) return mention.surface.replace(/\D/g, "");
  }
  return null;
}

function lineKeys(reading: Reading): string[] {
  if (reading.kind !== "ident") return [];
  return [`${reading.token ?? ""}${reading.digits}`.toLowerCase(), reading.digits.toLowerCase()];
}

const CATEGORY_WORDS: readonly [string, string][] = [
  ["rfast", "regional express|regional-express|regionalexpress\\p{L}*|przyspieszon\\p{L}*"],
  ["hsr", "high[- ]speed|hochgeschwindigkeit\\p{L}*|duzych predkosci|ice"],
  ["ld", "long[- ]distance|intercity\\p{L}*|fernverkehr\\p{L}*|fernzug\\p{L}*|dalekobiezn\\p{L}*"],
  ["night", "night trains?|nachtzug\\p{L}*|nocn\\p{L}*"],
  ["sbahn", "s-bahn\\p{L}*|kolej\\p{L}* miejsk\\p{L}*|kolei miejsk\\p{L}*"],
  ["reg", "regionalbahn\\p{L}*|regionalzug\\p{L}*|regional|regionaln\\p{L}*|osobow\\p{L}*"],
];

/** Train categories by their words in the three languages (high-speed, Fernverkehr, dalekobieżne). */
function categoryMentions(
  answer: string,
  subjects: readonly Subject[],
  taken: readonly Span[],
): SubjectMention[] {
  const view = foldWithMap(answer);
  const found: SubjectMention[] = [];
  for (const [code, pattern] of CATEGORY_WORDS) {
    const subject = subjects.find((item) => item.kind === "category" && item.key === code);
    if (!subject) continue;
    const regex = new RegExp(`(?<![\\p{L}\\d])(?:${pattern})(?![\\p{L}\\d])`, "gu");
    for (const match of view.text.matchAll(regex)) {
      const start = view.origin[match.index ?? 0];
      const last = view.origin[(match.index ?? 0) + match[0].length - 1];
      if (start === undefined || last === undefined) continue;
      const span = { start, end: last + 1 };
      if (overlaps(span, taken) || overlaps(span, found)) continue;
      found.push({ subject, ...span });
    }
  }
  return found;
}

function timeOf(mention: Mention): { hour: number; minute: number }[] {
  return mention.readings.flatMap((reading) =>
    reading.kind === "time" && !reading.utc ? [{ hour: reading.hour, minute: reading.minute }] : [],
  );
}

/**
 * Hours of the hourly statistics: a full hour (7:00, 7 am, 7 Uhr), and a range of one hour
 * (7:00 to 8:00, zwischen 7 und 8 Uhr, między 7 a 8 rano) as the hour it starts.
 */
function hourMentions(
  answer: string,
  mentions: readonly Mention[],
  subjects: readonly Subject[],
): SubjectMention[] {
  const hours = new Map(
    subjects.filter((item) => item.kind === "hour").map((item) => [Number(item.key), item]),
  );
  if (hours.size === 0) return [];
  const full = mentions
    .map((mention) => ({
      mention,
      hours: timeOf(mention)
        .filter((time) => time.minute === 0)
        .map((time) => time.hour),
    }))
    .filter((item) => item.hours.length > 0);
  const found: SubjectMention[] = [];
  for (let index = 0; index < full.length; index += 1) {
    const item = full[index] as (typeof full)[number];
    const next = full[index + 1];
    const between = next ? fold(answer.slice(item.mention.end, next.mention.start)) : "";
    const joined = next && /^\s*(to|and|until|bis|und|a|do|i|-|–)\s*$/.test(between);
    const start = Math.min(...item.hours);
    const range = item.hours.length === 2 || (joined && next?.hours.includes(start + 1));
    const subject = hours.get(start);
    if (!subject) continue;
    const end = joined && next && range ? next.mention.end : item.mention.end;
    found.push({ subject, start: item.mention.start, end });
    if (joined && range) index += 1;
  }
  return found;
}

function dayKey(reading: Reading): string | null {
  if (reading.kind !== "date" || reading.day === null) return null;
  const day = String(reading.day).padStart(2, "0");
  return reading.month === null ? `*-${day}` : `${String(reading.month).padStart(2, "0")}-${day}`;
}

function dayMentions(mentions: readonly Mention[], subjects: readonly Subject[]): SubjectMention[] {
  const days = subjects.filter((item) => item.kind === "day");
  return mentions.flatMap((mention) =>
    mention.readings.flatMap((reading) => {
      const key = dayKey(reading);
      const subject =
        key === null ? undefined : days.find((day) => keyMatches(day, { ...day, key }));
      return subject
        ? [{ subject: { ...subject, key: key as string }, start: mention.start, end: mention.end }]
        : [];
    }),
  );
}

/** A journey is named by its departure time (the fastest leaves at 07:37). */
function journeyMentions(
  mentions: readonly Mention[],
  subjects: readonly Subject[],
): SubjectMention[] {
  const journeys = subjects.filter((item) => item.kind === "journey");
  return mentions.flatMap((mention) =>
    timeOf(mention).flatMap((time) => {
      const label = `${String(time.hour).padStart(2, "0")}:${String(time.minute).padStart(2, "0")}`;
      return journeys
        .filter((journey) => journey.aliases?.includes(label))
        .map((subject) => ({ subject, start: mention.start, end: mention.end }));
    }),
  );
}

function identMentions(
  answer: string,
  mentions: readonly Mention[],
  subjects: Map<string, Subject>,
): SubjectMention[] {
  return mentions.flatMap((mention) => {
    const found: SubjectMention[] = [];
    const train = trainKey(answer, mention);
    const trainSubject = train === null ? undefined : subjects.get(`train:${train}`);
    if (trainSubject) found.push({ subject: trainSubject, start: mention.start, end: mention.end });
    const line = mention.readings
      .flatMap(lineKeys)
      .map((key) => subjects.get(`line:${key}`))
      .find(Boolean);
    if (line) found.push({ subject: line, start: mention.start, end: mention.end });
    return found;
  });
}

/** Every subject the answer names, in order. */
export function subjectMentions(
  answer: string,
  mentions: readonly Mention[],
  facts: readonly Fact[],
  masks: readonly Span[],
  language: Language,
): SubjectMention[] {
  const subjects = new Map<string, Subject>();
  for (const fact of facts) {
    for (const subject of [...fact.subjects, ...(fact.row ?? [])]) {
      subjects.set(`${subject.kind}:${subject.key}`, subject);
    }
  }
  const all = [...subjects.values()];
  const named = namedMentions(answer, all, masks, language);
  const idents = identMentions(answer, mentions, subjects);
  const stations = named.filter((item) => item.subject.kind === "station");
  const taken = [
    ...masks,
    ...named,
    ...mentions.filter((mention) => mention.readings.some((reading) => reading.kind === "ident")),
  ];
  return [
    ...named,
    ...idents,
    ...segmentMentions(answer, all, stations),
    ...categoryMentions(answer, all, taken),
    ...hourMentions(answer, mentions, all),
    ...dayMentions(mentions, all),
    ...journeyMentions(mentions, all),
  ].sort((a, b) => a.start - b.start || b.end - a.end);
}

/** Two subjects are the same: equal keys, and for days a day without a month matches any month. */
export function keyMatches(a: Subject, b: Subject): boolean {
  if (a.kind !== b.kind) return false;
  if (a.key === b.key) return true;
  if (a.kind !== "day") return false;
  const [monthA, dayA] = a.key.split("-");
  const [monthB, dayB] = b.key.split("-");
  return dayA === dayB && (monthA === "*" || monthB === "*");
}

function distance(span: Span, subject: SubjectMention): number {
  return subject.end <= span.start ? span.start - subject.end : subject.start - span.end;
}

export interface BindingScope {
  readonly mention: Mention;
  readonly sentence: Span;
  readonly previous: Span | null;
  readonly clause: Span;
  /** The next clause of the sentence when it holds no number of its own (163 trains, run by ODEG). */
  readonly following: Span | null;
}

/** A subject a number is bound to; a weak one only names the row and never contradicts. */
export interface Bound extends SubjectMention {
  readonly weak: boolean;
}

function within(item: Span, span: Span): boolean {
  return item.start >= span.start && item.end <= span.end;
}

/**
 * The subjects a number is said about, one of each kind at most. The number's own subjects and,
 * for every other kind, the nearest in its clause bind fully. Kinds the clause does not name come
 * from earlier in the sentence; when the sentence names no subject before the number, from the
 * next clause if it holds no number of its own (bo 163 pociągi, kursuje u ODEG), else from the
 * previous sentence (it, er, ona). When the number or its clause names a subject, these are weak: they may name the row a value belongs to, but they do not contradict it, because the
 * clause is about its own subject (or IC 870 at 08:34 after a clause about Berlin Gesundbrunnen).
 */
export function bindSubjects(scope: BindingScope, subjects: readonly SubjectMention[]): Bound[] {
  const { mention, sentence, previous, clause, following } = scope;
  const itself = subjects.filter((item) => item.start <= mention.start && item.end >= mention.end);
  const others = subjects.filter((item) => !itself.includes(item));
  const strong: SubjectMention[] = [...itself];
  const earlier: SubjectMention[] = [];
  const namedBefore = others.some(
    (item) => item.start >= sentence.start && item.end <= mention.start,
  );
  for (const kind of SUBJECT_KINDS) {
    if (itself.some((item) => item.subject.kind === kind)) continue;
    const ofKind = others.filter((item) => item.subject.kind === kind);
    const nearest = ofKind
      .filter((item) => within(item, clause))
      .sort((a, b) => distance(mention, a) - distance(mention, b) || a.start - b.start)[0];
    if (nearest) {
      strong.push(nearest);
      continue;
    }
    const before = ofKind
      .filter((item) => item.start >= sentence.start && item.end <= mention.start)
      .at(-1);
    const carried =
      previous && !namedBefore ? ofKind.filter((item) => within(item, previous)).at(-1) : undefined;
    const ahead =
      following && !namedBefore ? ofKind.find((item) => within(item, following)) : undefined;
    const chosen = before ?? ahead ?? carried;
    if (chosen) earlier.push(chosen);
  }
  const weak = strong.length > 0;
  return [
    ...strong.map((item) => ({ ...item, weak: false })),
    ...earlier.map((item) => ({ ...item, weak })),
  ];
}

/**
 * A value may be stated about the bound subjects when none of the full ones contradicts it, and,
 * for a value of a list row (a stop, a category, an hour, a segment, a journey), when one of them
 * names that row: a value of another row of the same result is a miss.
 */
export function allowedFor(fact: Fact, bound: readonly Bound[]): boolean {
  const consistent = bound.every((item) => {
    if (item.weak) return true;
    const sameKind = fact.subjects.filter((subject) => subject.kind === item.subject.kind);
    return sameKind.length === 0 || sameKind.some((subject) => keyMatches(subject, item.subject));
  });
  if (!consistent) return false;
  if (fact.row === null || fact.row.length === 0) return true;
  return fact.row.some((subject) => bound.some((item) => keyMatches(subject, item.subject)));
}

const JOINED = /^\s*(,|and|und|i|oraz|a|or|oder|lub|bzw\.?|sowie|as well as)\s*$/i;

function runs<T extends Span>(items: readonly T[], answer: string): T[][] {
  const out: T[][] = [];
  for (const item of items) {
    const current = out.at(-1);
    const last = current?.at(-1);
    if (current && last && JOINED.test(answer.slice(last.end, item.start))) current.push(item);
    else out.push([item]);
  }
  return out;
}

/**
 * The "respectively" construction: a list of subjects of one kind followed by a list of as many
 * numbers in the same sentence pairs them in order (ICE 200 and ICE 201 just 17.6% and 18.8%).
 */
export function respectively(
  answer: string,
  sentence: Span,
  mentions: readonly Mention[],
  subjects: readonly SubjectMention[],
): Map<Mention, SubjectMention> {
  const pairs = new Map<Mention, SubjectMention>();
  const numbers = mentions.filter(
    (mention) =>
      mention.exemption === null &&
      within(mention, sentence) &&
      mention.readings.every((reading) => reading.kind !== "ident"),
  );
  for (const run of runs(numbers, answer).filter((items) => items.length >= 2)) {
    const first = run[0] as Mention;
    const candidates = subjects.filter(
      (item) =>
        item.start >= sentence.start &&
        item.end <= first.start &&
        !run.some((number) => number.start <= item.start && number.end >= item.end),
    );
    for (const kind of SUBJECT_KINDS) {
      const listed = runs(
        candidates.filter((item) => item.subject.kind === kind),
        answer,
      ).at(-1);
      if (listed?.length !== run.length) continue;
      for (const [index, number] of run.entries())
        pairs.set(number, listed[index] as SubjectMention);
      break;
    }
  }
  return pairs;
}
