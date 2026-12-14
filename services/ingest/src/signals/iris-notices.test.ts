import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseIrisTimetable } from "../db-apis/iris.ts";
import { NEUTRAL_CAUSE } from "./causes.ts";
import { NoticeBook, type NoticeRow, neutralKey } from "./iris-notices.ts";

const FIXTURES = new URL("../../test/fixtures/signals/", import.meta.url);
const EVA = 8000105;

interface Answer {
  readonly endpoint: "plan" | "fchg";
  readonly file: string;
  readonly at: string;
}

/** Real answers of Frankfurt(Main)Hbf on 2026-11-11, cut to a few stops; the stop with a persons code is invented. */
const PLAN_0101: Answer = {
  endpoint: "plan",
  file: "iris-plan-8000105-20261111T010105Z.xml",
  at: "2026-11-11T01:01:05.875Z",
};
const PLAN_0401: Answer = {
  endpoint: "plan",
  file: "iris-plan-8000105-20261111T040107Z.xml",
  at: "2026-11-11T04:01:07.089Z",
};
const PLAN_1901: Answer = {
  endpoint: "plan",
  file: "iris-plan-8000105-20261111T190107Z.xml",
  at: "2026-11-11T19:01:07.484Z",
};
const FCHG_0000: Answer = {
  endpoint: "fchg",
  file: "iris-fchg-8000105-20261111T000004Z.xml",
  at: "2026-11-11T00:00:04.621Z",
};
const FCHG_0700: Answer = {
  endpoint: "fchg",
  file: "iris-fchg-8000105-20261111T070004Z.xml",
  at: "2026-11-11T07:00:04.697Z",
};
const FCHG_0703: Answer = {
  endpoint: "fchg",
  file: "iris-fchg-8000105-20261111T070304Z.xml",
  at: "2026-11-11T07:03:04.836Z",
};

/** A fixed test key for the keyed hash of neutral notices (SIGNALS_NOTICE_KEY in production). */
const KEY = Buffer.from("wp-12.4 test key, not used anywhere else", "utf8");

function fold(
  answers: readonly Answer[],
  neutralKey: Buffer | null = KEY,
): { book: NoticeBook; rows: NoticeRow[] } {
  const book = new NoticeBook({ neutralKey });
  for (const answer of answers) {
    const at = Date.parse(answer.at);
    const payload = readFileSync(new URL(answer.file, FIXTURES));
    book.add(
      answer.endpoint,
      parseIrisTimetable(payload, EVA, at).stops,
      EVA,
      at,
      `raw-${answer.file}`,
    );
  }
  const rows = [...book.rows()].sort(
    (a, b) => a.stopKey.localeCompare(b.stopKey) || a.noticeKey.localeCompare(b.noticeKey),
  );
  return { book, rows };
}

const find = (rows: readonly NoticeRow[], stopKey: string, noticeKey: string) =>
  rows.find((row) => row.stopKey === stopKey && row.noticeKey === noticeKey);

const ICE_9558 = "-740193782669832940-2611110554-1";
const RB67 = "-3780156030550027616-2611110639-22";
const EC_AMSTERDAM = "7134750937782579863-2611111001-8";
const RB40 = "7677711505024571572-2611112232-11";
const HIM_STOP = "7545576513225867998-2611111113-4";
const INVENTED_ICE = "-9999000000000000008-2611101848-17";

describe("IRIS notices from real answers", () => {
  const ordered = [PLAN_0101, PLAN_0401, FCHG_0700, FCHG_0703, PLAN_1901];

  it("keeps a platform change, and withdraws it when the answer goes back to the planned platform", () => {
    const { rows } = fold(ordered);
    expect(find(rows, ICE_9558, "platform:departure:1")).toMatchObject({
      kind: "platform_change",
      trainCategory: "ICE",
      trainNumber: "9558",
      trainFilter: "F",
      scheduledAt: Date.parse("2026-11-11T04:54:00Z"),
      detail: { platform: "1", planned: "3", side: "departure" },
      firstObservedAt: Date.parse(FCHG_0700.at),
      lastObservedAt: Date.parse(FCHG_0700.at),
      withdrawnAt: Date.parse(FCHG_0703.at),
    });
    expect(find(rows, ICE_9558, "platform:departure:3")).toBeUndefined();
  });

  it("takes another sector of the planned track for no platform change (edited real answer: cp 1 to 3 D-G)", () => {
    const book = new NoticeBook({ neutralKey: KEY });
    for (const answer of ordered) {
      const at = Date.parse(answer.at);
      const text = readFileSync(new URL(answer.file, FIXTURES), "utf8").replace(
        'cp="1" pp="3" ct="2611110709"',
        'cp="3 D-G" pp="3" ct="2611110709"',
      );
      book.add(answer.endpoint, parseIrisTimetable(text, EVA, at).stops, EVA, at, answer.file);
    }
    const rows = [...book.rows()].filter((row) => row.stopKey === ICE_9558);
    expect(rows.some((row) => row.kind === "platform_change")).toBe(false);
  });

  it("maps delay causes and quality notes through the cause map, and keeps free messages without a cause", () => {
    const { rows } = fold(ordered);
    expect(find(rows, ICE_9558, "-6779858250635568723--1951245977473832581")).toMatchObject({
      kind: "delay_cause",
      code: 36,
      causeCode: "operational.rolling_stock",
      issuedAt: Date.parse("2026-11-11T04:45:00Z"),
      lastObservedAt: Date.parse(FCHG_0703.at),
      withdrawnAt: null,
    });
    expect(find(rows, RB67, "-4979455215809432392-4937287548107318534")).toMatchObject({
      kind: "quality",
      code: 82,
      causeCode: "quality.missing_coach",
      trainLine: "RB67",
    });
    expect(find(rows, ICE_9558, "5721916425729573636-")).toBeUndefined();
    expect(find(rows, ICE_9558, "free")).toMatchObject({
      kind: "free",
      messageCount: 4,
      code: null,
      causeCode: null,
    });
  });

  it("labels a train from a plan that arrived after its changes", () => {
    const early = fold([PLAN_1901, PLAN_0101, PLAN_0401, FCHG_0700, FCHG_0703]).rows;
    const late = fold(ordered).rows;
    expect(find(late, RB40, "cancelled:arrival")).toMatchObject({
      kind: "cancelled",
      trainCategory: "HLB",
      trainNumber: "48331",
      trainFilter: "D",
      trainLine: "RB40",
      issuedAt: Date.parse("2026-11-11T01:30:00Z"),
    });
    expect(late).toEqual(early);
  });

  it("keeps a HIM category with its validity and the time the source deleted it", () => {
    const { rows } = fold(ordered);
    expect(find(rows, HIM_STOP, "1b1a8499-d60a-4e7c-ba31-e6383a42f39f")).toMatchObject({
      kind: "him",
      category: "URSACHE_UNSPEZIFIZIERT",
      causeCode: "unknown",
      priority: 1,
      validFrom: Date.parse("2026-11-11T06:17:00Z"),
      validTo: Date.parse("2026-11-11T14:00:00Z"),
      deletedAt: Date.parse(FCHG_0700.at),
    });
  });

  it.each([
    ["an invented HIM category", `t="h" cat="ERFUNDENE_KATEGORIE"`],
    ["the medical emergency category", `t="h" cat="MEDIZINISCHER_NOTFALL"`],
    ["an invented delay code", `t="d" c="777"`],
    ["an invented quality code", `t="q" c="777"`],
    [
      "a HIM message of a harmless category that carries a persons code",
      `t="h" cat="BAUARBEITEN" c="7"`,
    ],
    ["a HIM message that carries the police code 67", `t="h" cat="URSACHE_UNSPEZIFIZIERT" c="67"`],
  ])("stores %s in the neutral class under the keyed hash, deny by default", (_, attributes) => {
    const book = new NoticeBook({ neutralKey: KEY });
    const id = "invented-message-903";
    const at = Date.parse("2026-11-12T17:18:04Z");
    const answer = `<timetable station="Frankfurt(Main)Hbf" eva="8000105">
<s id="9999000000000000101-2611121113-4" eva="8000105"><m id="${id}" ${attributes} from="2611121700" to="2611122300" ts="2611121717" ts-tts="26-11-12 17:17:00.000" pr="1"/></s>
</timetable>`;
    book.add("fchg", parseIrisTimetable(answer, EVA, at).stops, EVA, at, "raw-invented");
    const rows = [...book.rows()];
    expect(
      rows.map((row) => [row.kind, row.causeCode, row.code, row.category, row.validFrom]),
    ).toEqual([["neutral", NEUTRAL_CAUSE, null, null, null]]);
    expect(rows[0]?.noticeKey).toBe(createHmac("sha256", KEY).update(id).digest("hex"));
    expect(JSON.stringify(rows)).not.toContain(id);
    expect(JSON.stringify(rows)).not.toMatch(/ERFUNDENE|MEDIZINISCHER|777/);
  });

  it.each([
    ["a delay cause", "d", "67"],
    ["a delay cause", "d", "13"],
    ["a quality note", "q", "67"],
    ["a free message", "f", "13"],
  ])(
    "stores %s with the police code %s %s in the neutral class under the keyed hash (D-103)",
    (_, type, code) => {
      const book = new NoticeBook({ neutralKey: KEY });
      const id = `invented-message-${type.charCodeAt(0)}${code}`;
      const at = Date.parse("2026-11-12T17:18:04Z");
      const answer = `<timetable station="Frankfurt(Main)Hbf" eva="8000105">
<s id="9999000000000000101-2611121113-4" eva="8000105"><ar ct="2611121720"><m id="${id}" t="${type}" c="${code}" from="2611121700" to="2611122300" ts="2611121717" ts-tts="26-11-12 17:17:00.000" pr="1"/></ar></s>
</timetable>`;
      book.add("fchg", parseIrisTimetable(answer, EVA, at).stops, EVA, at, "raw-invented");
      const rows = [...book.rows()];
      expect(
        rows.map((row) => [
          row.kind,
          row.causeCode,
          row.code,
          row.category,
          row.priority,
          row.validFrom,
        ]),
      ).toEqual([["neutral", NEUTRAL_CAUSE, null, null, null, null]]);
      expect(rows[0]?.noticeKey).toBe(createHmac("sha256", KEY).update(id).digest("hex"));
      expect(rows[0]?.variant).toBe("");
      expect(rows[0]?.detail).toEqual({});
      expect(JSON.stringify(rows)).not.toContain(id);
      expect(book.unmapped()).toEqual({});
    },
  );

  it("hashes the harmless earlier version of a HIM message that turns into a medical emergency", () => {
    const book = new NoticeBook({ neutralKey: KEY });
    const id = "invented-message-902";
    const answer = (category: string) => `<timetable station="Frankfurt(Main)Hbf" eva="8000105">
<s id="9999000000000000101-2611121113-4" eva="8000105"><m id="${id}" t="h" cat="${category}" from="2611122000" to="2611122300" ts="2611122030" ts-tts="26-11-12 20:30:00.000" pr="1"/></s>
</timetable>`;
    const first = Date.parse("2026-11-12T20:31:00Z");
    const second = Date.parse("2026-11-12T20:48:45Z");
    book.add(
      "fchg",
      parseIrisTimetable(answer("URSACHE_UNSPEZIFIZIERT"), EVA, first).stops,
      EVA,
      first,
      "a",
    );
    book.add(
      "fchg",
      parseIrisTimetable(answer("MEDIZINISCHER_NOTFALL"), EVA, second).stops,
      EVA,
      second,
      "b",
    );
    const rows = [...book.rows()];
    expect(JSON.stringify(rows)).not.toContain(id);
    expect(new Set(rows.map((row) => row.noticeKey))).toEqual(
      new Set([createHmac("sha256", KEY).update(id).digest("hex")]),
    );
  });

  it("versions a message when its validity changes and closes the old version at the change", () => {
    const book = new NoticeBook({ neutralKey: KEY });
    const answer = (to: string) => `<timetable station="Frankfurt(Main)Hbf" eva="8000105">
<s id="7545576513225867998-2611111113-4" eva="8000105"><m id="1b1a8499-d60a-4e7c-ba31-e6383a42f39f" t="h" from="2611110717" to="${to}" cat="URSACHE_UNSPEZIFIZIERT" ts="2611110759" pr="1"/></s>
</timetable>`;
    const first = Date.parse("2026-11-11T07:00:04Z");
    const second = Date.parse("2026-11-11T07:03:04Z");
    const third = Date.parse("2026-11-11T07:06:04Z");
    book.add("fchg", parseIrisTimetable(answer("2611111500"), EVA, first).stops, EVA, first, "a");
    book.add("fchg", parseIrisTimetable(answer("2611112359"), EVA, second).stops, EVA, second, "b");
    book.add("fchg", parseIrisTimetable(answer("2611112359"), EVA, third).stops, EVA, third, "c");
    const rows = [...book.rows()].sort((a, b) => a.firstObservedAt - b.firstObservedAt);
    expect(
      rows.map((row) => [row.validTo, row.firstObservedAt, row.lastObservedAt, row.supersededAt]),
    ).toEqual([
      [Date.parse("2026-11-11T14:00:00Z"), first, first, second],
      [Date.parse("2026-11-11T22:59:00Z"), second, third, null],
    ]);
    expect(new Set(rows.map((row) => row.noticeKey)).size).toBe(1);
    expect(rows[0]?.variant).not.toBe(rows[1]?.variant);
  });

  it.each([
    ["43, then 7, then 43", [43, 7, 43]],
    ["7, then 43, then 7", [7, 43, 7]],
  ])(
    "never shows the plain id beside the hash of a message that is neutral at its stop: %s",
    (_, codes) => {
      const book = new NoticeBook({ neutralKey: KEY });
      const id = "invented-message-901";
      const hashed = createHmac("sha256", KEY).update(id).digest("hex");
      const times = codes.map((_, index) => Date.parse("2026-11-11T07:00:04Z") + index * 180_000);
      codes.forEach((code, index) => {
        const answer = `<timetable station="Frankfurt(Main)Hbf" eva="8000105">
<s id="9999000000000000102-2611110601-3" eva="8000105"><ar ct="2611110704"><m id="${id}" t="d" c="${code}" ts="2611110650" ts-tts="26-11-11 06:50:00.000"/></ar></s>
</timetable>`;
        const at = times[index] as number;
        book.add("fchg", parseIrisTimetable(answer, EVA, at).stops, EVA, at, `raw-${index}`);
      });
      const rows = [...book.rows()].sort((a, b) => a.firstObservedAt - b.firstObservedAt);
      expect(JSON.stringify(rows)).not.toContain(id);
      expect(rows.map((row) => row.noticeKey)).toEqual([hashed, hashed]);
      const [t0, t1, t2] = times;
      const neutralFirst = codes[0] === 7;
      expect(
        rows.map((row) => [
          row.kind,
          row.code,
          row.firstObservedAt,
          row.lastObservedAt,
          row.supersededAt,
        ]),
      ).toEqual(
        neutralFirst
          ? [
              ["neutral", null, t0, t2, null],
              ["delay_cause", 43, t1, t1, t2],
            ]
          : [
              ["delay_cause", 43, t0, t2, null],
              ["neutral", null, t1, t1, t2],
            ],
      );
      expect(book.rewrites()).toEqual([
        {
          serviceDate: "2026-11-11",
          stopKey: "9999000000000000102-2611110601-3",
          plainKey: id,
          hashedKey: hashed,
        },
      ]);
    },
  );

  it("keeps an added event and a planned cancellation as their own kinds", () => {
    const book = new NoticeBook({ neutralKey: KEY });
    const at = Date.parse("2026-11-11T09:00:00Z");
    const answer = `<timetable station="Frankfurt(Main)Hbf" eva="8000105">
<s id="1234567890123456789-2611111000-3" eva="8000105"><ar ct="2611111012" cs="a" l="RE60"/></s>
<s id="9876543210987654321-2611111005-4" eva="8000105"><dp pt="2611111030" ps="c" l="RB58"/></s>
</timetable>`;
    book.add("fchg", parseIrisTimetable(answer, EVA, at).stops, EVA, at, "raw");
    expect([...book.rows()].map((row) => [row.noticeKey, row.kind])).toEqual([
      ["added:arrival", "added"],
      ["planned_cancelled:departure", "planned_cancelled"],
    ]);
    expect(book.rawCounts()).toMatchObject({ addedEvents: 1, plannedCancelledEvents: 1 });
  });

  it("takes an empty changed path on a cancelled event for the cancellation, not a path change", () => {
    const { rows } = fold(ordered);
    expect(rows.filter((row) => row.stopKey === RB40).map((row) => row.kind)).toEqual([
      "cancelled",
    ]);
  });

  it("keeps a changed path without a known plan as a change with the plan missing", () => {
    const { rows } = fold(ordered);
    const path = rows.find((row) => row.stopKey === EC_AMSTERDAM && row.kind === "path_change");
    expect(path?.detail).toMatchObject({ side: "arrival", planned: null });
    expect(path?.detail.path).toContain("Amsterdam Centraal");
    expect(path?.trainNumber).toBeNull();
  });

  it("stores a cause that involves persons under a keyed hash, as one neutral kind, with nothing from the source", () => {
    const { rows } = fold([FCHG_0000]);
    const id = "invented-message-25";
    const key = createHmac("sha256", KEY).update(id).digest("hex");
    expect(find(rows, INVENTED_ICE, id)).toBeUndefined();
    const cause = find(rows, INVENTED_ICE, key);
    expect(cause).toMatchObject({
      kind: "neutral",
      causeCode: NEUTRAL_CAUSE,
      code: null,
      category: null,
      priority: null,
      validFrom: null,
      validTo: null,
      issuedAt: null,
      detail: {},
      trainNumber: "997467",
    });
    expect(JSON.stringify(rows)).not.toContain(id);
  });

  it("writes no neutral notice without a key, and counts what it left out", () => {
    const { book, rows } = fold([FCHG_0000], null);
    expect(rows.some((row) => row.causeCode === NEUTRAL_CAUSE)).toBe(false);
    expect(book.neutralSkipped).toBe(1);
    expect(neutralKey("too short")).toBeNull();
    expect(neutralKey("x".repeat(32))).toEqual(Buffer.from("x".repeat(32)));
  });

  it("compares a changed path with the planned path the same answer names", () => {
    const { rows } = fold([FCHG_0000]);
    const paths = rows.filter((row) => row.stopKey === INVENTED_ICE && row.kind === "path_change");
    expect(paths).toHaveLength(1);
    expect(paths[0]?.detail).toMatchObject({
      side: "departure",
      path: "Exempelhafen Ost|Musterberg Ost|Exempelhafen Süd",
      planned: "Exempelhafen Ost|Musterberg Ost|Exempelhafen Süd|Erfundenau Mitte",
    });
  });

  it("counts what the answers hold before any plan comparison", () => {
    const { book } = fold(ordered);
    expect(book.rawCounts()).toEqual({
      messageIdsByType: { d: 1, f: 4, h: 1, q: 1 },
      stopMessages: 7,
      platformEvents: 1,
      pathEvents: 1,
      nonEmptyPathEvents: 1,
      cancelledEvents: 1,
      addedEvents: 0,
      plannedCancelledEvents: 0,
    });
    expect(book.unmapped()).toEqual({});
  });

  it("gives the same rows for the same answers folded twice", () => {
    expect(fold(ordered).rows).toEqual(fold(ordered).rows);
  });
});
