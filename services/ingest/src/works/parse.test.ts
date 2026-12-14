import { describe, expect, it } from "vitest";
import {
  berlinInstant,
  parseStreckenDisruptions,
  parseStreckenWorks,
  parseVrrNotices,
} from "./parse.ts";

const work = {
  baustellenID: "SYN.1",
  streckennummern: [9901],
  wirkung: "TOTALSPERRUNG",
  gleisEinschraenkung: "SCHWER",
  arbeiten: "Brückenarbeiten",
  zeitraum: { beginn: "2026-07-01T05:00:00", ende: "2026-12-12T23:59:00" },
  gueltigkeiten: [
    {
      vonDatum: "2026-07-01",
      bisDatum: "2026-12-12",
      wochentage: ["MONTAG", "SONNTAG"],
      vonUhrzeit: "22:00:00",
      bisUhrzeit: "05:00:00",
    },
  ],
  langnameVon: "Musterstadt",
  langnameBis: "Beispielheim",
  ril100Von: "XMUS",
  ril100Bis: "XBEI",
  koordinaten: { von: { x: 1_000_000, y: 6_600_000 }, bis: { x: 1_010_000, y: 6_610_000 } },
};

const disruption = {
  key: "SYN_1",
  cause: "Störung am Fahrweg",
  subcause: "Weichenstörung",
  text: "Ein erfundener freier Text.",
  wirkungenMitVerkehrsarten: [{ wirkung: "UMLEITUNG", verkehrsarten: ["SPNV"] }],
  gleisEinschraenkung: "LEICHT",
  zeitraum: { beginn: "2026-12-01T10:00:00", ende: "2026-12-03T10:00:00" },
  abschnitte: [{ von: { ril100: "XMUS" }, bis: { ril100: "XBEI" }, streckennummer: 9901 }],
  koordinaten: [{ x: "NaN", y: "NaN" }],
  abgelaufen: false,
};

describe("parseStreckenWorks", () => {
  it("keeps the term, effect, period, windows and section, and places the operating points", () => {
    const { notices, places } = parseStreckenWorks([work]);
    expect(notices).toEqual([
      expect.objectContaining({
        term: "Brückenarbeiten",
        effects: ["closure"],
        severe: true,
        startsAt: "2026-07-01T03:00:00.000Z",
        endsAt: "2026-12-12T22:59:00.000Z",
        windows: [
          {
            fromDate: "2026-07-01",
            toDate: "2026-12-12",
            weekdays: [1, 7],
            fromTime: "22:00",
            toTime: "05:00",
          },
        ],
        sections: [{ from: "XMUS", to: "XBEI", line: 9901 }],
      }),
    ]);
    expect(places).toHaveLength(2);
    expect(places[0]).toMatchObject({ ril100: "XMUS", name: "Musterstadt", lon: 8.98315 });
  });

  it("drops a term it does not know and withholds one that names a person event", () => {
    expect(parseStreckenWorks([{ ...work, arbeiten: "IH_Container" }]).notices[0]?.term).toBeNull();
    expect(parseStreckenWorks([{ ...work, arbeiten: "Notarzteinsatz" }])).toMatchObject({
      notices: [],
      withheld: ["SYN.1"],
    });
    expect(parseStreckenWorks([{}, { ...work, zeitraum: null }]).unreadable).toBe(2);
  });
});

describe("parseStreckenDisruptions", () => {
  it("keeps closed fields and never the free text", () => {
    const answer = parseStreckenDisruptions([disruption]);
    expect(answer.notices[0]).toMatchObject({
      category: "switch",
      term: "Weichenstörung",
      effects: ["diversion"],
      points: [],
    });
    expect(JSON.stringify(answer)).not.toContain("erfundener");
  });

  it.each([
    ["Gefährliches Ereignis", "Personenunfall", ""],
    ["Gefährliches Ereignis", "Zugkollision", ""],
    ["Behördliche Maßnahme", "Polizeieinsatz", ""],
    ["Störung am Fahrweg", "Hindernis im/am Gleis", ""],
    ["Eine neue Ursache", "", ""],
    ["Störung am Fahrweg", "Weichenstörung", "Danach ein Notarzteinsatz."],
  ])(
    "withholds %s, %s with the text %j, its key apart from everything else",
    (cause, subcause, note) => {
      const answer = parseStreckenDisruptions([{ ...disruption, cause, subcause, text: note }]);
      expect(answer).toEqual({ notices: [], withheld: ["SYN_1"], places: [], unreadable: 0 });
    },
  );
});

describe("parseVrrNotices", () => {
  const notice = (reason: string | undefined, productClass: number, title = "Ein Titel") => ({
    infos: {
      current: [
        {
          id: "syn-1",
          timestamps: {
            validity: [{ from: "2026-12-01T00:00:00Z", to: "2026-12-05T00:00:00Z" }],
          },
          infoLinks: [{ title, content: "<b>Ein erfundener Text</b>" }],
          properties: reason ? { EquipmentReason: reason } : {},
          affected: {
            lines: [{ product: { class: productClass } }],
            stops: [{ id: "de:99999:1:2:3" }],
          },
        },
      ],
    },
  });

  it("keeps a rail notice its own fields call construction work, without its text", () => {
    const answer = parseVrrNotices(notice("constructionWork", 1));
    expect(answer.notices[0]).toMatchObject({
      kind: "works",
      stopDhids: ["de:99999:1"],
      endsAt: "2026-12-05T00:00:00.000Z",
    });
    expect(JSON.stringify(answer)).not.toContain("erfundener");
  });

  it("withholds rail notices without that field or with a person event, and skips buses", () => {
    expect(parseVrrNotices(notice(undefined, 1)).withheld).toEqual(["syn-1"]);
    expect(
      parseVrrNotices(notice("constructionWork", 0, "Not<i>arzt</i>einsatz")).withheld,
    ).toEqual(["syn-1"]);
    expect(parseVrrNotices(notice("constructionWork", 5))).toMatchObject({
      notices: [],
      withheld: [],
    });
  });
});

describe("berlinInstant", () => {
  it("reads summer and winter time and refuses anything else", () => {
    expect(berlinInstant("2026-07-01T00:00:00")).toBe("2026-06-30T22:00:00.000Z");
    expect(berlinInstant("2026-12-01T00:00:00")).toBe("2026-11-30T23:00:00.000Z");
    expect(berlinInstant("soon")).toBeNull();
    expect(berlinInstant("2026-02-30T00:00:00")).toBeNull();
  });
});
