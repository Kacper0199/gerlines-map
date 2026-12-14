import { JourneyReliabilityResponse } from "@gerlines/schema/journeys";
import type { StatsTrain } from "@gerlines/schema/stats";
import { describe, expect, it } from "vitest";
import type { SourcesOutcome, SourcesPolicy } from "../stats/service.ts";
import { sourcesBlock } from "../stats/source-catalog.ts";
import { TEST_SOURCE_ROWS } from "../stats/test-data.ts";
import { type ReliabilitySource, trainReliability } from "./reliability.ts";

const NOW = Date.parse("2026-11-08T09:00:00Z");

function reader(outcome: SourcesOutcome | null) {
  const trainPolicies: (SourcesPolicy | undefined)[] = [];
  const blockCalls: { numbers: readonly string[]; policy: SourcesPolicy | undefined }[] = [];
  const source: ReliabilitySource = {
    async train(number, _operator, range, options): Promise<StatsTrain> {
      trainPolicies.push(options?.policy);
      return {
        kind: "train",
        period: { from: range.from, to: range.to, days: 30 },
        freshness: { refreshedAt: null, maxLagMinutes: 40, note: "lag" },
        generatedAt: new Date(NOW).toISOString(),
        number,
        operatorId: null,
        groups: [],
      };
    },
    ...(outcome
      ? {
          async trainsSources(numbers, _range, figures, policy) {
            blockCalls.push({ numbers, policy });
            await figures;
            return outcome;
          },
        }
      : {}),
  };
  return { source, trainPolicies, blockCalls };
}

const keys = ["597", "1234", "00597"].map((number) => ({
  category: "hsr" as const,
  number,
  operator: null,
}));

const BLOCK = sourcesBlock(
  [{ id: "delfi-gtfs-rt", role: "observations", from: "2026-10-09", to: "2026-11-01" }],
  TEST_SOURCE_ROWS,
);

describe("the sources block of a reliability answer", () => {
  it("reads the trains' figures without blocks and one block for every number at once", async () => {
    const { source, trainPolicies, blockCalls } = reader({ sources: BLOCK, stale: false });
    const answer = await trainReliability(keys, { source, now: () => NOW });
    expect(JourneyReliabilityResponse.parse(answer)).toEqual(answer);
    expect(trainPolicies).toEqual(["none", "none"]);
    expect(blockCalls).toEqual([{ numbers: ["597", "1234"], policy: "grace" }]);
    expect(answer.sources).toEqual(BLOCK);
  });

  it("waits for the block as the answer's policy says", async () => {
    const { source, blockCalls } = reader({ sources: BLOCK, stale: false });
    await trainReliability(keys, { source, now: () => NOW, policy: "deadline" });
    expect(blockCalls.map((call) => call.policy)).toEqual(["deadline"]);
  });

  it("answers without the block when it was not read in time", async () => {
    const { source } = reader({ stale: false });
    const answer = await trainReliability(keys, { source, now: () => NOW });
    expect(answer).not.toHaveProperty("sources");
  });

  it("answers without the block from a source that cannot tell its sources", async () => {
    const { source } = reader(null);
    const answer = await trainReliability(keys, { source, now: () => NOW });
    expect(answer).not.toHaveProperty("sources");
  });
});
