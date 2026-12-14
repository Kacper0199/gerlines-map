import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { INSTRUCTIONS } from "../src/index.ts";

/**
 * The texts whose size in tokens decides the syntax, written to one JSON file for
 * `scripts/count-tokens.py`: the instruction texts, every reference of the golden set's reference
 * forms in the three shapes compared (an inline token, a typed segment, a footnote), the text each
 * replaced, and the frozen results with and without a short handle on every value.
 * Usage: node scripts/token-texts.ts <out.json>
 */

const EVALS = new URL("../../assistant-evals/", import.meta.url);

interface Record {
  readonly call: number;
  readonly path: string;
  readonly form: string;
  readonly operator?: string;
  readonly other?: string;
  readonly start: number;
  readonly end: number;
}

interface Candidate {
  readonly answer: string;
  readonly references: readonly Record[];
}

const forms = JSON.parse(
  readFileSync(new URL("candidates/references-golden.json", EVALS), "utf8"),
) as Candidate[];

const shapes = forms.flatMap((candidate) =>
  candidate.references.map((record, index) => {
    const path = record.path.slice(5);
    const second = record.operator ? `${record.operator}${(record.other ?? "").slice(5)}` : "";
    const formText = record.form === "value" ? "" : `|${record.form}`;
    const segment = {
      ref: {
        call: record.call,
        path,
        ...(record.operator ? { op: record.operator, other: (record.other ?? "").slice(5) } : {}),
        ...(record.form === "value" ? {} : { form: record.form }),
      },
    };
    return {
      inline: `{{${record.call}:${path}${second}${formText}}}`,
      segment: `"},${JSON.stringify(segment)},{"text":"`,
      footnote: `[^${index + 1}]`,
      footnoteLine: `[^${index + 1}]: ${record.call} ${path}${second}${formText}\n`,
      rendered: candidate.answer.slice(record.start, record.end),
    };
  }),
);

const ISO = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2})?$/;

function withHandles(value: unknown, counter: { next: number }): unknown {
  if (typeof value === "number" || (typeof value === "string" && ISO.test(value))) {
    counter.next += 1;
    return `v${counter.next}=${value}`;
  }
  if (Array.isArray(value)) return value.map((item) => withHandles(item, counter));
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, withHandles(item, counter)]),
    );
  }
  return value;
}

const frozenDirectory = new URL("fixtures/frozen/", EVALS);
const results = readdirSync(frozenDirectory)
  .filter((name) => name.endsWith(".json"))
  .sort()
  .flatMap((name) => {
    const set = JSON.parse(readFileSync(new URL(name, frozenDirectory), "utf8")) as {
      calls: { result: { ok: boolean; data?: unknown } }[];
    };
    return set.calls
      .filter((call) => call.result.ok)
      .map((call) => {
        const counter = { next: 0 };
        return {
          plain: JSON.stringify(call.result),
          handled: JSON.stringify({ ...call.result, data: withHandles(call.result.data, counter) }),
          values: counter.next,
        };
      });
  });

const out = process.argv[2];
if (!out) throw new Error("usage: node scripts/token-texts.ts <out.json>");
writeFileSync(
  out,
  JSON.stringify({
    instructions: INSTRUCTIONS.map((item) => ({ id: item.id, text: item.text })),
    shapes,
    results,
  }),
);
process.stdout.write(`${shapes.length} references, ${results.length} results\n`);
