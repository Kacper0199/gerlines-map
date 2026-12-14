import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { parseIrisTimetable } from "../db-apis/iris.ts";
import { IrisChanges, IrisPlans } from "./iris.ts";

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

/**
 * Answers shaped like a station's change answers over a morning: each repeats the trains before it and adds one
 * new train, and carries 200 KB of other content the books do not keep. The reader returns attribute values as
 * slices of the whole answer, so a kept slice would keep its whole answer alive (148 recorded
 * Frankfurt answers held 18.9 MB this way against 2.9 MB with copied strings).
 */
function answer(index: number): string {
  const stops = Array.from({ length: index + 1 }, (_, n) => {
    const id = `${7_000_000_000_000_000_000n + BigInt(n)}-2611110${String(600 + n).padStart(3, "0")}-4`;
    return `<s id="${id}" eva="8000105"><ar ct="2611111012" pt="2611111010" pp="7" l="RE60"><m id="-${8_000_000_000_000_000_000n + BigInt(n)}-${n}" t="d" c="43" ts="2611110900"/></ar><tl f="N" t="p" o="800337" c="RE" n="${4500 + n}"/></s>`;
  });
  return `<timetable station="Frankfurt(Main)Hbf" eva="8000105"><!-- ${"x".repeat(200_000)} -->${stops.join("")}</timetable>`;
}

describe("IRIS books keep no slice of an answer", () => {
  it("retains a small part of the answers they fold", () => {
    const answers = Array.from({ length: 40 }, (_, index) => answer(index));
    const bytes = answers.reduce((sum, text) => sum + text.length, 0);
    const plans = new IrisPlans();
    const changes = new IrisChanges();
    gc();
    const before = process.memoryUsage().heapUsed;
    answers.forEach((text, index) => {
      const at = Date.parse("2026-11-11T09:00:00Z") + index * 180_000;
      const stops = parseIrisTimetable(text, 8000105, at).stops;
      plans.add(stops, at);
      changes.add(stops, at);
    });
    answers.length = 0;
    gc();
    gc();
    const retained = process.memoryUsage().heapUsed - before;
    expect(plans.size).toBe(40);
    expect(retained).toBeLessThan(bytes / 10);
  });
});
