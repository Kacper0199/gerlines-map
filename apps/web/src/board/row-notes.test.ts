import { boardCopyFor } from "@gerlines/i18n/board";
import { describe, expect, it } from "vitest";
import { boardRow } from "./fixtures.ts";
import { noteTone, rowNotes } from "./row-notes.ts";

const copy = boardCopyFor("en");

describe("the notes of a board row", () => {
  it("is empty for a train without changes or causes", () => {
    expect(rowNotes(boardRow(), "departures", copy, "en")).toEqual([]);
  });

  it("puts a change to the service before the reported causes, each one whole", () => {
    const notes = rowNotes(
      boardRow({
        state: "added",
        plannedEnd: { stopPlaceId: "00000000-0000-4000-8000-0000000000bb", name: "Bonn Hbf" },
        causes: ["infrastructure.signal", "infrastructure.track"],
      }),
      "departures",
      copy,
      "en",
    );
    expect(notes.map((note) => note.kind)).toEqual(["changed", "changed", "cause", "cause"]);
    expect(notes[0]?.text).toBe("Extra train");
    expect(notes[1]?.text).toBe("Ends early, planned to Bonn Hbf");
    expect(notes.every((note) => !note.text.endsWith(",") && !note.text.includes("…"))).toBe(true);
  });

  it("leaves out a cause code it has no words for", () => {
    expect(rowNotes(boardRow({ causes: ["made.up"] }), "arrivals", copy, "en")).toEqual([]);
  });
});

describe("the tone of a note", () => {
  it("keeps causes muted unless the train is cancelled or 15 or more minutes late", () => {
    expect(noteTone(boardRow({ delay: 1 }), "cause")).toBe("text-ink-muted");
    expect(noteTone(boardRow({ delay: 9 }), "cause")).toBe("text-ink-muted");
    expect(noteTone(boardRow({ delay: null }), "cause")).toBe("text-ink-muted");
    expect(noteTone(boardRow({ delay: 20 }), "cause")).toBe("text-delay-major-text");
    expect(noteTone(boardRow({ state: "cancelled", delay: 0 }), "cause")).toBe(
      "text-delay-major-text",
    );
  });

  it("marks a change to the service in the major red whatever the delay", () => {
    expect(noteTone(boardRow({ delay: 0 }), "changed")).toBe("text-delay-major-text");
  });
});
