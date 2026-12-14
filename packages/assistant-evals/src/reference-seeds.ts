import { FAILED_TEXT, formatNumber, ground, TOTAL_OF } from "@gerlines/assistant-grounding";
import { z } from "zod";
import { type Case, valueAt } from "./case.ts";
import type { Candidate } from "./graders.ts";
import { fieldOf } from "./paths.ts";
import { type ReferenceRecord, sourceOf, turnCalls } from "./references.ts";

/** How a seeded wrong reference differs from the right one. */
export const SEED_KINDS = [
  "another_row",
  "another_measure",
  "another_day",
  "complement",
  "not_permitted",
] as const;
export const SeedKind = z.enum(SEED_KINDS);
export type SeedKind = z.infer<typeof SeedKind>;

interface Probe {
  readonly record: ReferenceRecord;
  readonly text: string;
  readonly status: "value" | "missing" | "failed";
  readonly measure: string | null;
  readonly value: unknown;
}

function probe(testCase: Case, candidate: Candidate, record: ReferenceRecord): Probe {
  const turn = turnCalls(testCase, candidate.toolCalls);
  const grounded = ground(sourceOf(record), { language: testCase.language, calls: turn.calls });
  const reference = grounded.references[0];
  return {
    record: reference?.path ? { ...record, path: reference.path } : record,
    text: grounded.answer,
    status: reference?.status ?? "failed",
    measure: reference?.measure ?? null,
    value: reference?.value ?? null,
  };
}

function rowsOfPath(path: string): { prefix: string; index: number; rest: string } | null {
  const match = /^(.*?)\.(\d+)\.(.+)$/.exec(path);
  return match
    ? { prefix: match[1] as string, index: Number(match[2]), rest: match[3] as string }
    : null;
}

function siblings(testCase: Case, frozen: number, path: string): string[] {
  const call = testCase.frozen?.calls[frozen];
  if (!call) return [];
  const parent = path.slice(0, path.lastIndexOf("."));
  const node = valueAt(call, parent);
  if (typeof node !== "object" || node === null || Array.isArray(node)) return [];
  return Object.keys(node)
    .filter((key) => `${parent}.${key}` !== path)
    .map((key) => `${parent}.${key}`);
}

function anotherRow(
  testCase: Case,
  candidate: Candidate,
  record: ReferenceRecord,
  measure: string,
) {
  const rows = rowsOfPath(record.path);
  if (rows === null) return null;
  for (const index of [rows.index + 1, rows.index - 1, rows.index + 2]) {
    if (index < 0) continue;
    const moved = probe(testCase, candidate, {
      ...record,
      path: `${rows.prefix}.${index}.${rows.rest}`,
    });
    if (moved.status === "value" && moved.measure === measure) return moved;
  }
  return null;
}

function anotherField(
  testCase: Case,
  candidate: Candidate,
  record: ReferenceRecord,
  frozen: number,
  accept: (probe: Probe) => boolean,
): Probe | null {
  for (const path of siblings(testCase, frozen, record.path)) {
    const moved = probe(testCase, candidate, { ...record, path });
    if (accept(moved)) return moved;
  }
  return null;
}

/** The answer with one reference's text replaced and the spans after it moved. */
function replaced(
  candidate: Candidate,
  index: number,
  record: ReferenceRecord,
  text: string,
): Candidate {
  const references = candidate.references ?? [];
  const old = references[index] as ReferenceRecord;
  const shift = text.length - (old.end - old.start);
  const answer = `${candidate.answer.slice(0, old.start)}${text}${candidate.answer.slice(old.end)}`;
  return {
    ...candidate,
    answer,
    references: references.map((item, at) => {
      if (at === index) return { ...record, start: old.start, end: old.start + text.length };
      return at < index ? item : { ...item, start: item.start + shift, end: item.end + shift };
    }),
  };
}

function seed(
  base: Candidate,
  kind: SeedKind,
  index: number,
  record: ReferenceRecord,
  text: string,
): Candidate {
  const changed = replaced(base, index, record, text);
  return {
    ...changed,
    id: `${base.id}.${kind.replace(/_/g, "-")}`,
    label: "bad",
    failing: ["references"],
    note: `${kind}: ${sourceOf(base.references?.[index] as ReferenceRecord)} became ${sourceOf(record)}`,
  };
}

function complementText(probe: Probe, language: Case["language"]): string | null {
  if (probe.measure !== "percent" || typeof probe.value !== "number") return null;
  const decimals = /[.,](\d)/.test(probe.text) ? 1 : 0;
  const spacer = language === "de" ? " " : "";
  return `${formatNumber(100 - probe.value, decimals, language)}${spacer}%`;
}

function notPermitted(
  testCase: Case,
  candidate: Candidate,
  record: ReferenceRecord,
  frozen: number,
  measure: string,
) {
  const operator = measure === "percent" || measure === "instant" ? "-" : "/";
  const ownTotal = TOTAL_OF[fieldOf(record.path)];
  const partner = anotherField(
    testCase,
    candidate,
    record,
    frozen,
    (item) => item.status === "value" && fieldOf(item.record.path) !== ownTotal,
  );
  if (partner === null) return null;
  return { ...record, operator, other: partner.record.path } as ReferenceRecord;
}

/**
 * A reference that meets a required fact alone: no derivation, no form that shows another value,
 * and the only reference to its path (a fact referenced twice, as its date and its time, still meets
 * the fact through the other one, a limit of the grader stated in docs/assistant.md section 14).
 */
function seedable(
  testCase: Case,
  base: Candidate,
  record: ReferenceRecord,
  frozen: number | undefined,
): boolean {
  if (record.operator !== undefined || frozen === undefined || /limit|rel|end/.test(record.form)) {
    return false;
  }
  const twice = (base.references ?? []).filter((item) => item.path === record.path).length > 1;
  return (
    !twice &&
    testCase.facts.some(
      (fact) =>
        fact.kind === "value" &&
        fact.optional === undefined &&
        fact.call === frozen &&
        fact.path === record.path,
    )
  );
}

function seedsOf(testCase: Case, base: Candidate, index: number, frozen: number): Candidate[] {
  const record = (base.references ?? [])[index] as ReferenceRecord;
  const right = probe(testCase, base, record);
  const measure = right.measure;
  if (right.status !== "value" || measure === null) return [];
  const daily = /\.(byDay|groupDays)\./.test(record.path) || ["date", "instant"].includes(measure);
  const seeds: Candidate[] = [];
  const row = anotherRow(testCase, base, record, measure);
  if (row)
    seeds.push(seed(base, daily ? "another_day" : "another_row", index, row.record, row.text));
  const field = anotherField(
    testCase,
    base,
    record,
    frozen,
    (item) => item.status === "value" && item.measure === measure && item.text !== right.text,
  );
  if (field) {
    const kind = daily && !row ? "another_day" : "another_measure";
    seeds.push(seed(base, kind, index, field.record, field.text));
  }
  const complement = complementText(right, testCase.language);
  if (complement)
    seeds.push(seed(base, "complement", index, { ...record, form: "complement" }, complement));
  const derivation = notPermitted(testCase, base, record, frozen, measure);
  if (derivation) seeds.push(seed(base, "not_permitted", index, derivation, FAILED_TEXT));
  return seeds;
}

/**
 * Wrong answers in reference form, seeded from a right one: for each reference that meets a
 * required fact alone, the value of another row, of another measure of the same row, of another
 * day, the complement of a share, and a derivation that is not permitted. The reference grader
 * must fail every one.
 */
export function seedWrong(testCase: Case, base: Candidate): Candidate[] {
  const turn = turnCalls(testCase, base.toolCalls);
  return (base.references ?? []).flatMap((record, index) => {
    const frozen = turn.frozen.get(record.call);
    return frozen !== undefined && seedable(testCase, base, record, frozen)
      ? seedsOf(testCase, base, index, frozen)
      : [];
  });
}
