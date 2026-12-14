import { MODEL_REGISTRY } from "@gerlines/schema/model-registry-file";
import { describe, expect, it } from "vitest";
import { byState, checkLines, checkOf } from "./record-model.ts";

const gate = (id: string, result: "passed" | "failed" | "not_run") => ({ id, result, rule: "r" });

describe("the track record", () => {
  it("gives one check the worst result of its gates", () => {
    expect(
      checkLines([
        gate("beats_feed_late6", "passed"),
        gate("beats_bucket_table_late6", "failed"),
        gate("shadow", "not_run"),
      ]),
    ).toEqual([
      { check: "reference", result: "failed", passed: 1, total: 2 },
      { check: "live", result: "not_run", passed: 0, total: 1 },
    ]);
  });

  it("has plain words for every gate of the committed registry", () => {
    const gates = MODEL_REGISTRY.entries.flatMap((entry) => entry.gates.map(({ id }) => id));
    expect([...new Set(gates)].filter((id) => checkOf(id) === "other")).toEqual([]);
  });

  it("puts what is shown first and what failed last, without empty groups", () => {
    const models = [{ state: "not_shown" }, { state: "may_be_shown" }] as never;
    expect(byState(models).map(({ state }) => state)).toEqual(["may_be_shown", "not_shown"]);
  });
});
