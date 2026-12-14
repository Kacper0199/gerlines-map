import { describe, expect, it } from "vitest";
import type { IdLedger, LedgerEntry } from "../src/ledger.ts";
import { ErrorResult, Provenance } from "../src/result.ts";
import { CONVERSATIONS } from "./cases.ts";
import { replay, toolNamed } from "./conversation.ts";

function entriesOf(ledger: IdLedger): LedgerEntry[] {
  const taken = ledger.snapshot();
  if (!taken.ok) throw new Error(taken.code);
  return taken.snapshot.entries;
}

const BERLIN_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+0[12]:00$/;

describe.each(CONVERSATIONS)("$id: $note", (conversation) => {
  it("gives each step's recorded outcome, from recorded answers only", async () => {
    const run = await replay(conversation);
    expect(run.asked.length).toBe(run.fixture.exchanges.length);
    conversation.steps.forEach((step, i) => {
      const result = run.results[i];
      if (!result) throw new Error(`step ${i} gave no result`);
      expect(result.tool).toBe(step.tool);
      if (step.error) {
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.error.code).toBe(step.error);
          expect(ErrorResult.safeParse(result).success).toBe(true);
          expect(result.fetchedAt).toMatch(BERLIN_ISO);
        }
        return;
      }
      if (!result.ok) throw new Error(`step ${i} failed: ${result.error.code}`);
      expect(toolNamed(step.tool).output.safeParse(result).success).toBe(true);
      expect(Provenance.safeParse(result.provenance).success).toBe(true);
      expect(result.provenance.fetchedAt).toMatch(BERLIN_ISO);
      expect(result.provenance.routes.length).toBeGreaterThan(0);
    });
  });

  it("holds no handle the model was not shown, besides what the viewer had open", async () => {
    const run = await replay(conversation);
    const text = JSON.stringify(run.results);
    const seeded = new Set(run.fixture.seed.map((entry) => entry.id));
    for (const entry of entriesOf(run.ledger)) {
      if (seeded.has(entry.id)) continue;
      expect(text, entry.handle).toMatch(new RegExp(`"${entry.handle}"`));
    }
  });

  it("names no id in a result, only handles", async () => {
    const run = await replay(conversation);
    const text = JSON.stringify(run.results);
    for (const entry of entriesOf(run.ledger)) {
      expect(text).not.toContain(entry.id);
    }
  });
});
