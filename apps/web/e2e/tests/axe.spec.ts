import type { Page } from "@playwright/test";
import axe from "axe-core";
import { expect, test } from "../support/test.ts";
import { settled, VIEWS } from "../support/views.ts";

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"];

/** One line per violation in the rendered page, the rules that need a layout (contrast, target size) included. */
async function violations(page: Page): Promise<string[]> {
  await page.evaluate(axe.source);
  return page.evaluate(async (tags) => {
    const engine = (window as unknown as { axe: typeof axe }).axe;
    const results = await engine.run(document, { runOnly: { type: "tag", values: tags } });
    return results.violations.flatMap((rule) =>
      rule.nodes.map(
        (node) =>
          `${rule.id}: ${node.target.join(" ")} ${node.failureSummary?.split("\n")[1]?.trim() ?? ""}`,
      ),
    );
  }, TAGS);
}

for (const style of ["dark", "light"] as const) {
  for (const view of VIEWS) {
    test(`axe finds nothing: ${view.name}, ${style}`, async ({ app, page }, testInfo) => {
      test.skip(view.wideOnly === true && testInfo.project.name === "phone", "not on the phone");
      await app.open({ style, ...(view.query ? { query: view.query } : {}) });
      await view.show(page);
      await settled(page);
      expect(await violations(page)).toEqual([]);
    });
  }
}

/** The experimental rule that a name holds the visible text in reading order (2.5.3), on the views with named rows. */
for (const name of ["time dock with the day ruler", "lines explorer", "line"]) {
  test(`every visible label is in its name: ${name}`, async ({ app, page }, testInfo) => {
    const view = VIEWS.find((candidate) => candidate.name === name);
    if (view === undefined) throw new Error(`no view ${name}`);
    test.skip(view.wideOnly === true && testInfo.project.name === "phone", "not on the phone");
    await app.open(view.query ? { query: view.query } : {});
    await view.show(page);
    await settled(page);
    await page.evaluate(axe.source);
    const found = await page.evaluate(async () => {
      const engine = (window as unknown as { axe: typeof axe }).axe;
      const results = await engine.run(document, {
        runOnly: { type: "rule", values: ["label-content-name-mismatch"] },
      });
      return results.violations.flatMap((rule) => rule.nodes.map((node) => node.target.join(" ")));
    });
    expect(found).toEqual([]);
  });
}
