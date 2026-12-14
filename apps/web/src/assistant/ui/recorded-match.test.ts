import { describe, expect, it } from "vitest";
import type { Suggestion } from "../chat/suggestions.ts";
import { recordedFor } from "./recorded-match.ts";

const question = (id: string, text: string): Suggestion => ({
  id,
  text,
  needs: null,
  recorded: true,
});

const PREPARED = [
  question("board-koeln", "What is leaving Köln Hbf right now?"),
  question("delayed-ice", "Which ICE is the most delayed right now, and where is it?"),
  question("most-delayed", "Which trains are the most delayed right now?"),
  question("show-station", "Show me Berlin Hbf on the map."),
  question("warnings-land", "Are there weather warnings in Schleswig-Holstein right now?"),
  question("network", "Wie pünktlich waren die Züge?"),
];

describe("recordedFor", () => {
  it("finds the prepared question asked word for word, case, accents and marks aside", () => {
    expect(recordedFor(PREPARED, "what is leaving koln hbf right now")?.id).toBe("board-koeln");
    expect(recordedFor(PREPARED, "  Show me Berlin Hbf on the map  ")?.id).toBe("show-station");
    expect(recordedFor(PREPARED, "wie PUNKTLICH waren die zuge")?.id).toBe("network");
  });

  it("finds it asked in fewer words, when every typed word is in it", () => {
    expect(recordedFor(PREPARED, "What is leaving Köln Hbf now?")?.id).toBe("board-koeln");
    expect(recordedFor(PREPARED, "Which trains are the most delayed")?.id).toBe("most-delayed");
    expect(recordedFor(PREPARED, "Show me Berlin Hbf")?.id).toBe("show-station");
  });

  it("never answers another place, train or subject than the one typed", () => {
    expect(recordedFor(PREPARED, "Show me Hamburg Hbf on the map")).toBeNull();
    expect(recordedFor(PREPARED, "What is leaving Bonn Hbf right now?")).toBeNull();
    expect(recordedFor(PREPARED, "Which RE is the most delayed right now?")).toBeNull();
    expect(recordedFor(PREPARED, "How much is a ticket to Munich?")).toBeNull();
  });

  it("asks for more than a word or two of the prepared question", () => {
    expect(recordedFor(PREPARED, "delayed")).toBeNull();
    expect(recordedFor(PREPARED, "Köln Hbf")).toBeNull();
    expect(recordedFor(PREPARED, "")).toBeNull();
  });

  it("refuses a question that fits two prepared ones equally", () => {
    const twins = [
      question("a", "Which trains are late?"),
      question("b", "Which trains are late?"),
    ];
    expect(recordedFor(twins, "Which trains are late?")).toBeNull();
  });

  it("prefers the closest of two that hold every typed word", () => {
    expect(recordedFor(PREPARED, "which the most delayed right now")?.id).toBe("most-delayed");
  });
});
