import { describe, expect, it } from "vitest";
import type { ChatObject, Fact } from "../chat/answer.ts";
import { closeOpenMarks, parseMarkdown } from "./parse.ts";
import { factPieces, markPieces } from "./pieces.ts";

function fact(text: string, start: number): Fact {
  return {
    start,
    end: start + text.length,
    text,
    status: "value",
    call: 0,
    tool: "train_status",
    field: "delay",
    path: "data.delay",
  };
}

describe("half-written Markdown", () => {
  it.each([
    ["It is **8 min", "It is **8 min**"],
    ["It is **8 min*", "It is **8 min**"],
    ["It is **8 min**", "It is **8 min**"],
    ["It is **", "It is "],
    ["See `data", "See `data`"],
    ["Stops\n\n- ", "Stops\n\n"],
    ["Stops\n\n- **Hagen", "Stops\n\n- **Hagen**"],
  ])("closes %j", (text, closed) => {
    expect(closeOpenMarks(text)).toBe(closed);
  });

  it("holds a table back until its rule is there", () => {
    expect(closeOpenMarks("Next\n\n| Stop | Time |\n|--")).toBe("Next\n\n");
    const table = "Next\n\n| Stop | Time |\n|---|---|\n| Hagen";
    expect(closeOpenMarks(table)).toBe(table);
  });

  it("only adds or leaves out at the end, at every length of a text", () => {
    const text =
      "**ICE 619** is late.\n\n1. Next `stop`\n2. *Hagen*\n\n| A | B |\n|---|---|\n| 1 | 2 |";
    for (let length = 0; length <= text.length; length += 1) {
      const closed = closeOpenMarks(text.slice(0, length));
      const kept = closed.replace(/[*`]+$/, "");
      expect(text.startsWith(kept)).toBe(true);
      expect(() => parseMarkdown(closed)).not.toThrow();
    }
  });
});

describe("facts in the text", () => {
  it("cuts a text node at its facts", () => {
    const pieces = factPieces("late by 8 min now", 10, 27, [fact("8 min", 18)]);
    expect(pieces.map((piece) => [piece.text, piece.fact !== null])).toEqual([
      ["late by ", false],
      ["8 min", true],
      [" now", false],
    ]);
  });

  it("marks nothing when the place does not hold the fact or the node was escaped", () => {
    expect(factPieces("late by 8 min", 0, 13, [fact("9 min", 8)])).toHaveLength(1);
    expect(factPieces("a & b 8", 0, 11, [fact("8", 10)])).toHaveLength(1);
  });
});

function object(text: string, start: number): ChatObject {
  return { kind: "train", id: "t1", label: text, at: { start, end: start + text.length, text } };
}

describe("objects in the text", () => {
  it("cuts a text node at its objects and keeps the facts beside them", () => {
    const text = "ICE 788 is 146 min late";
    const pieces = markPieces(text, 0, text.length, [fact("146 min", 11)], [object("ICE 788", 0)]);
    expect(
      pieces.map((piece) => [piece.text, piece.object?.id ?? null, piece.fact !== null]),
    ).toEqual([
      ["ICE 788", "t1", false],
      [" is ", null, false],
      ["146 min", null, true],
      [" late", null, false],
    ]);
  });

  it("lets an object take a fact inside it, and marks nothing that does not match its place", () => {
    const text = "ICE 788 is late";
    const pieces = markPieces(text, 0, text.length, [fact("788", 4)], [object("ICE 788", 0)]);
    expect(pieces.map((piece) => [piece.text, piece.object !== null, piece.fact !== null])).toEqual(
      [
        ["ICE 788", true, false],
        [" is late", false, false],
      ],
    );
    expect(markPieces(text, 0, text.length, [], [object("ICE 789", 0)])).toHaveLength(1);
  });
});
