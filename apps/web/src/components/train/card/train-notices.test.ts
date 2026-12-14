import type { SignalNotice, TrainNotices } from "@gerlines/schema/signals";
import { describe, expect, it } from "vitest";
import { noticesRecorded, trainCauses } from "./train-notices.ts";

type Reported = Extract<SignalNotice, { neutral: false }>;

const TRAIN = { category: "ICE", number: "693", line: "11" };

const reported = (over: Partial<Reported>): SignalNotice => ({
  neutral: false,
  kind: "delay_cause",
  causeCode: "infrastructure.signal",
  sourceCode: 41,
  category: null,
  priority: null,
  validFrom: null,
  validTo: null,
  issuedAt: null,
  platform: null,
  route: null,
  messageCount: null,
  eva: 8_010_101,
  train: TRAIN,
  scheduledAt: "2026-11-13T16:00:00Z",
  firstSeenAt: "2026-11-13T15:40:00Z",
  lastSeenAt: "2026-11-13T15:50:00Z",
  endedAt: null,
  tripInstanceId: null,
  stopIndex: 4,
  linkMethod: "train_number",
  sourceId: "db-iris",
  ...over,
});

const neutral: SignalNotice = {
  neutral: true,
  causeCode: "external.emergency",
  eva: 8_010_101,
  train: TRAIN,
  scheduledAt: "2026-11-13T16:00:00Z",
  sourceId: "db-iris",
};

describe("trainCauses", () => {
  it("joins the notices of one class over the stops and orders the classes by when they were known", () => {
    const causes = trainCauses([
      reported({ endedAt: "2026-11-13T16:10:00Z" }),
      reported({ firstSeenAt: "2026-11-13T15:20:00Z", endedAt: "2026-11-13T16:30:00Z" }),
      reported({ causeCode: "construction", firstSeenAt: "2026-11-13T15:00:00Z" }),
    ]);
    expect(causes).toEqual([
      {
        code: "construction",
        neutral: false,
        knownMs: Date.parse("2026-11-13T15:00:00Z"),
        endedMs: null,
      },
      {
        code: "infrastructure.signal",
        neutral: false,
        knownMs: Date.parse("2026-11-13T15:20:00Z"),
        endedMs: Date.parse("2026-11-13T16:30:00Z"),
      },
    ]);
  });

  it("keeps a class standing while one of its notices stands", () => {
    const [cause] = trainCauses([reported({ endedAt: "2026-11-13T16:10:00Z" }), reported({})]);
    expect(cause?.endedMs).toBeNull();
  });

  it("leaves out quality notes, notices without a cause and links by stops and times", () => {
    expect(
      trainCauses([
        reported({ causeCode: "quality.wifi" }),
        reported({ causeCode: null }),
        reported({ linkMethod: "stops_and_times" }),
      ]),
    ).toEqual([]);
  });

  it("gives the neutral class once, last and without any time", () => {
    expect(trainCauses([neutral, reported({}), neutral]).at(-1)).toEqual({
      code: "external.emergency",
      neutral: true,
      knownMs: null,
      endedMs: null,
    });
    expect(trainCauses([neutral, neutral])).toHaveLength(1);
  });
});

describe("noticesRecorded", () => {
  const answer = {
    at: "2026-11-13T16:00:00Z",
    coverage: {
      filledBy: "replay",
      live: false,
      from: "2026-11-12T00:00:00Z",
      to: "2026-11-13T15:59:00Z",
      covered: true,
      reason: null,
    },
    reach: { serviceDate: "2026-11-13", computedAt: "2026-11-14T00:00:00Z", classes: [] },
  } as unknown as TrainNotices;

  it("says none only for a day whose notices are recorded and linked", () => {
    expect(noticesRecorded(answer)).toBe(true);
    expect(noticesRecorded({ ...answer, reach: null })).toBe(false);
    expect(noticesRecorded({ ...answer, coverage: { ...answer.coverage, from: null } })).toBe(
      false,
    );
  });
});
