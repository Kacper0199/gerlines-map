import { describe, expect, it } from "vitest";
import { ground } from "../src/index.ts";
import { turnOf } from "./frozen.ts";

describe("a handle in a list of several row kinds", () => {
  const calls = turnOf("find-line");

  it("finds a train row and a line row by their own schema branch in the recorded find for RE1", () => {
    const grounded = ground(
      "RE1 {{0:results.T1.trainNumber}} leaves at {{0:results.T1.departure}}, the first RE1 line has {{0:results.L1.trainsToday}} trains today.",
      { language: "en", calls },
    );
    expect(grounded.refusals).toEqual([]);
    expect(grounded.answer).toBe(
      "RE1 4148 leaves at 13:06, the first RE1 line has 163 trains today.",
    );
  });

  it("matches a handle in the fields its row's branch declares, and finds two rows for S1", () => {
    const grounded = ground("{{0:results.L3.trainsToday}} and {{0:results.S1.trainNumber}}", {
      language: "en",
      calls,
    });
    expect(grounded.answer).toBe("47 and ?");
    expect(grounded.refusals).toMatchObject([{ kind: "reference", reason: "ambiguous_row" }]);
  });

  it("finds a station row by its handle", () => {
    const grounded = ground("{{0:results.S2.trainsToday}} and {{0:results.S1.trainsToday}}", {
      language: "de",
      calls: turnOf("find-typo"),
    });
    expect(grounded.refusals).toEqual([]);
  });
});
