import { describe, expect, it } from "vitest";
import { resultText } from "../src/result.ts";
import { TOOLS } from "../src/tools/index.ts";
import { CONVERSATIONS, type Step } from "./cases.ts";
import { replay } from "./conversation.ts";

interface Measured {
  readonly conversation: string;
  readonly step: number;
  readonly role: Step["role"];
  readonly chars: number;
}

async function measureAll(): Promise<Map<string, Measured[]>> {
  const byTool = new Map<string, Measured[]>();
  for (const conversation of CONVERSATIONS) {
    const run = await replay(conversation);
    conversation.steps.forEach((step, i) => {
      const result = run.results[i];
      if (!result) return;
      const list = byTool.get(step.tool) ?? [];
      list.push({
        conversation: conversation.id,
        step: i,
        role: step.role,
        chars: resultText(result).length,
      });
      byTool.set(step.tool, list);
    });
  }
  return byTool;
}

const measured = await measureAll();

describe.each(TOOLS.map((tool) => ({ name: tool.name, tool })))(
  "size budget of $name",
  ({ name, tool }) => {
    const sizes = measured.get(name) ?? [];
    const typical = sizes.filter((size) => size.role === "typical" || size.role === "both");
    const worst = sizes.filter((size) => size.role === "worst" || size.role === "both");

    it("has a recorded typical and a recorded worst case", () => {
      expect(typical.length).toBeGreaterThan(0);
      expect(worst.length).toBeGreaterThan(0);
    });

    it(`stays within ${tool.budget.typicalChars} characters on its typical answer`, () => {
      for (const size of typical) expect(size.chars).toBeLessThanOrEqual(tool.budget.typicalChars);
    });

    it(`stays within ${tool.budget.worstChars} characters on every recorded answer`, () => {
      for (const size of sizes) expect(size.chars).toBeLessThanOrEqual(tool.budget.worstChars);
    });

    it("states its budgets as the measured size plus 15 %, rounded up to a hundred", () => {
      const budgetOf = (chars: number) => Math.ceil((chars * 1.15) / 100) * 100;
      expect(tool.budget.typicalChars).toBe(budgetOf(Math.max(...typical.map((s) => s.chars))));
      expect(tool.budget.worstChars).toBe(budgetOf(Math.max(...sizes.map((s) => s.chars))));
    });

    it("is largest on the case marked worst", () => {
      const largest = Math.max(...sizes.map((size) => size.chars));
      expect(Math.max(...worst.map((size) => size.chars))).toBe(largest);
    });
  },
);

it("keeps the measured sizes in a file, so a change shows in review", async () => {
  const table = Object.fromEntries(
    TOOLS.map((tool) => [
      tool.name,
      {
        budget: tool.budget,
        recorded: (measured.get(tool.name) ?? []).map(
          (size) =>
            `${size.conversation}#${size.step}${size.role ? ` ${size.role}` : ""}: ${size.chars}`,
        ),
      },
    ]),
  );
  await expect(`${JSON.stringify(table, null, 2)}\n`).toMatchFileSnapshot("../schemas/sizes.json");
});
