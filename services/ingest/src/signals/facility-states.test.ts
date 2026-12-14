import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseFacilities } from "../db-apis/fasta.ts";
import {
  FacilityBook,
  MISSING_AFTER_MS,
  parseFacilityList,
  resumeDate,
} from "./facility-states.ts";

const FIXTURES = new URL("../../test/fixtures/signals/", import.meta.url);

/** Two consecutive real FaSta answers of 2026-11-11, cut to three equipment (test/fixtures/signals). */
const ANSWERS = [
  { file: "fasta-20261111T023731Z.json", at: Date.parse("2026-11-11T02:37:31.180Z") },
  { file: "fasta-20261111T025230Z.json", at: Date.parse("2026-11-11T02:52:30.158Z") },
];

function fold(answers = ANSWERS) {
  const book = new FacilityBook();
  const changes = answers.map(({ file, at }) =>
    book.add(parseFacilities(readFileSync(new URL(file, FIXTURES))), at, `raw-${file}`),
  );
  return { book, changes };
}

describe("lift and escalator states", () => {
  it("gives each equipment its first known state, then one row per change", () => {
    const { book, changes } = fold();
    expect(changes).toEqual([0, 2]);
    expect(book.equipment).toBe(3);
    const rows = book.rows();
    expect(rows).toHaveLength(5);
    expect(rows.slice(3)).toEqual([
      expect.objectContaining({
        equipmentNumber: 10148561,
        type: "ESCALATOR",
        state: "INACTIVE",
        stateExplanation: "not available",
        previousState: "ACTIVE",
        stationNumber: 554,
        observedAt: ANSWERS[1]?.at,
        rawObjectId: "raw-fasta-20261111T025230Z.json",
      }),
      expect.objectContaining({
        equipmentNumber: 10472095,
        type: "ELEVATOR",
        state: "INACTIVE",
        stateExplanation: "not available",
        resumeOn: "2026-11-13",
        previousState: "INACTIVE",
      }),
    ]);
  });

  it("keeps an unchanged equipment at its first row", () => {
    const rows = fold()
      .book.rows()
      .filter((row) => row.equipmentNumber === 10906606);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      state: "ACTIVE",
      previousState: null,
      observedAt: ANSWERS[0]?.at,
    });
  });

  it("adds nothing when the same answer comes again", () => {
    const { changes } = fold([...ANSWERS, ANSWERS[1] as (typeof ANSWERS)[number]]);
    expect(changes).toEqual([0, 2, 0]);
  });

  it("marks an equipment missing after an hour without a sighting, and takes it back when it returns", () => {
    const book = new FacilityBook();
    const all = parseFacilities(readFileSync(new URL(ANSWERS[0]?.file ?? "", FIXTURES)));
    const without = all.filter((facility) => facility.equipmentNumber !== 10906606);
    const start = ANSWERS[0]?.at ?? 0;
    const poll = (minutes: number) => start + minutes * 60_000;
    book.add(all, poll(0), "a");
    for (const minutes of [15, 30, 45]) book.add(without, poll(minutes), "b");
    expect(book.rows().filter((row) => row.missing)).toEqual([]);
    book.add(without, poll(MISSING_AFTER_MS / 60_000), "c");
    book.add(without, poll(75), "d");
    book.add(all, poll(90), "e");
    const rows = book.rows().filter((row) => row.equipmentNumber === 10906606);
    expect(rows.map((row) => [row.observedAt, row.state, row.missing, row.previousState])).toEqual([
      [poll(0), "ACTIVE", false, null],
      [poll(60), "UNKNOWN", true, "ACTIVE"],
      [poll(90), "ACTIVE", false, "UNKNOWN"],
    ]);
    expect(rows[1]).toMatchObject({ stateExplanation: null, resumeOn: null, stationNumber: 2060 });
    expect(book.seenInRun().find((seen) => seen.equipmentNumber === 10906606)).toMatchObject({
      firstSeenAt: poll(0),
      lastSeenAt: poll(90),
    });
  });

  it("rejects a bad entry alone and keeps the rest of the answer", () => {
    const text = readFileSync(new URL(ANSWERS[0]?.file ?? "", FIXTURES), "utf8");
    const entries = JSON.parse(text) as Record<string, unknown>[];
    entries[1] = { ...entries[1], state: "BROKEN" };
    const { facilities, rejected } = parseFacilityList(JSON.stringify([...entries, 7]));
    expect(rejected).toBe(2);
    expect(facilities.map((facility) => facility.equipmentNumber)).toEqual([
      entries[0]?.equipmentnumber,
      entries[2]?.equipmentnumber,
    ]);
  });

  it("reads the planned return as a date", () => {
    expect(resumeDate("2026-11-13")).toBe("2026-11-13");
    expect(resumeDate("2026-11-13T10:00:00")).toBe("2026-11-13");
    expect(resumeDate("bald")).toBeNull();
    expect(resumeDate(null)).toBeNull();
  });
});
