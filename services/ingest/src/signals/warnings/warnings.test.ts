import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ImplausibleSnapshot, WarningBook } from "./book.ts";
import { baseIdentifier, parseCapMessage, parseCapZip, referenceTriples } from "./cap.ts";
import { parseLhpAlerts, parseNinaMapData, parseWarningPayload } from "./feeds.ts";
import {
  cellKind,
  FEEDS,
  itemVariant,
  timeWithOffset,
  uuidv5,
  versionIdOf,
  type WarningItem,
} from "./model.ts";
import { readZip, ZipError } from "./zip.ts";

const FIXTURES = new URL("../../../test/fixtures/warnings/", import.meta.url);
const fixture = (name: string): Buffer => readFileSync(new URL(name, FIXTURES));
const POLICE = new URL(
  "../../../test/fixtures/hazards/nina-police-mapdata-synthetic.json",
  import.meta.url,
);

const ALERT = "2.49.0.0.276.0.DWD.PVW.1794521580000.ce382b82-9519-4cd7-874f-019039f94a11";
const UPDATE_1 = "2.49.0.0.276.0.DWD.PVW.1794522660000.8d38dbb5-da40-483d-adf2-799b2da32431";
const UPDATE_2 = "2.49.0.0.276.0.DWD.PVW.1794522660000.3695a012-7a18-4574-8ad4-a0f966bb78dd";

const ENTITIES: Readonly<Record<string, string>> = {
  lt: "<",
  gt: ">",
  amp: "&",
  quot: '"',
  apos: "'",
};

/** The text of one element cut from the XML with a regular expression, as an independent reading. */
function elementText(xml: string, name: string): string | null {
  const match = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml);
  return (
    match?.[1]?.replace(
      /&(lt|gt|amp|quot|apos);/g,
      (_, entity: string) => ENTITIES[entity] ?? "",
    ) ?? null
  );
}

const at = (iso: string): number => Date.parse(iso);

describe("zip reader", () => {
  it("reads the members of a recorded snapshot and checks their CRC", () => {
    const members = readZip(fixture("dwd-cap-de-thunderstorm-update.zip"));
    expect(members.map((member) => member.name)).toEqual([
      `${UPDATE_1}.DEU.xml`,
      `${UPDATE_2}.DEU.xml`,
    ]);
    expect(readZip(fixture("dwd-cap-empty.zip"))).toEqual([]);
  });

  it("refuses a cut or altered archive", () => {
    const body = fixture("dwd-cap-de-thunderstorm-alert.zip");
    expect(() => readZip(body.subarray(0, body.length - 30))).toThrow(ZipError);
    const altered = Buffer.from(body);
    altered[200] = (altered[200] ?? 0) ^ 0xff;
    expect(() => readZip(altered)).toThrow();
  });
});

describe("CAP messages", () => {
  const [alert] = parseCapZip(fixture("dwd-cap-de-thunderstorm-alert.zip"), "DEU");
  const [englishAlert] = parseCapZip(fixture("dwd-cap-en-thunderstorm-alert.zip"), "ENG");
  const updates = parseCapZip(fixture("dwd-cap-de-thunderstorm-update.zip"), "DEU");

  it("names the German and the English message as one version with the same fields", () => {
    expect(alert?.messageId).toBe(ALERT);
    expect(englishAlert?.messageId).toBe(ALERT);
    expect(itemVariant(alert as WarningItem)).toBe(itemVariant(englishAlert as WarningItem));
    expect(alert?.texts.map((text) => text.language)).toEqual(["de-DE"]);
    expect(englishAlert?.texts.map((text) => text.language)).toEqual(["en"]);
  });

  it("keeps every text exactly as the XML holds it, line breaks and trailing spaces included", () => {
    for (const [file, suffix] of [
      ["dwd-cap-de-thunderstorm-alert.zip", "DEU"],
      ["dwd-cap-en-thunderstorm-alert.zip", "ENG"],
      ["dwd-cap-de-thunderstorm-update.zip", "DEU"],
      ["dwd-cap-en-thunderstorm-update.zip", "ENG"],
    ] as const) {
      const members = readZip(fixture(file));
      const items = parseCapZip(fixture(file), suffix);
      members.forEach((member, index) => {
        const xml = member.data.toString("utf8");
        const text = items[index]?.texts[0];
        expect(text?.headline).toBe(elementText(xml, "headline"));
        expect(text?.description).toBe(elementText(xml, "description"));
        expect(text?.instruction).toBe(elementText(xml, "instruction"));
        expect(text?.event).toBe(elementText(xml, "event"));
      });
    }
    expect(alert?.texts[0]?.instruction).toContain(" \nHandlungsempfehlungen: \n");
  });

  it("reads type, times, cells with their altitude limits and the references of an update", () => {
    expect(alert).toMatchObject({
      msgType: "Alert",
      status: "Actual",
      sender: "opendata@dwd.de",
      eventCode: "33",
      eventGroups: ["THUNDERSTORM", "WIND"],
      severity: "Moderate",
      sentAt: at("2026-11-12T23:13:00+01:00"),
      onsetAt: at("2026-11-12T23:30:00+01:00"),
      expiresAt: at("2026-11-13T01:00:00+01:00"),
      referenceIds: [],
    });
    expect(alert?.cells).toHaveLength(10);
    expect(
      alert?.cells.every((cell) => cell.altitudeFt === 0 && cell.ceilingFt === 9842.5197),
    ).toBe(true);
    expect(
      updates.map((update) => [update.messageId, update.msgType, update.referenceIds]),
    ).toEqual([
      [UPDATE_1, "Update", [ALERT]],
      [UPDATE_2, "Update", [ALERT]],
    ]);
    expect(updates.map((update) => update.cells.length)).toEqual([3, 7]);
  });

  it("refuses what it cannot read instead of guessing", () => {
    const xml =
      readZip(fixture("dwd-cap-de-thunderstorm-alert.zip"))[0]?.data.toString("utf8") ?? "";
    expect(() =>
      parseCapMessage(xml.replace("<sent>2026-11-12T23:13:00+01:00", "<sent>2026-11-12 23:13")),
    ).toThrow(/not a CAP time/);
    expect(() =>
      parseCapMessage(xml.replace(/<value>8\d{8}<\/value>/, "<value>412345678</value>")),
    ).toThrow(/names no known cell layer/);
    expect(() => parseCapMessage(xml.replace("<msgType>Alert", "<msgType>Warning"))).toThrow(
      /not a CAP message type/,
    );
    const noLanguage = parseCapMessage(xml.replace("<language>de-DE</language>", ""));
    expect(noLanguage.texts[0]?.language).toBe("en-US");
  });

  it("splits references into triples and drops only the feed's own language part", () => {
    expect(
      referenceTriples(
        "a@b,X.1.DEU,2026-11-12T10:00:00+01:00 a@b,X.2.DEU,2026-11-12T11:00:00+01:00",
        "DEU",
      ),
    ).toEqual([
      ["a@b", "X.1", "2026-11-12T10:00:00+01:00"],
      ["a@b", "X.2", "2026-11-12T11:00:00+01:00"],
    ]);
    expect(baseIdentifier("X.1.ENG", "DEU")).toBe("X.1.ENG");
    expect(() => referenceTriples("a@b,X.1", "DEU")).toThrow(/sender,identifier,sent/);
  });
});

describe("NINA and LHP", () => {
  it("keeps every NINA field as given and each title in its language", () => {
    const body = fixture("nina-mowas-mapdata-20261112T190135Z.json");
    const raw = JSON.parse(body.toString("utf8")) as Record<string, unknown>[];
    const items = parseNinaMapData(body);
    expect(items).toHaveLength(8);
    items.forEach((item, index) => {
      const source = raw[index] as { id: string; i18nTitle: Record<string, string> };
      expect(item.messageId).toBe(source.id);
      expect(Object.fromEntries(item.texts.map((text) => [text.language, text.headline]))).toEqual(
        source.i18nTitle,
      );
      const { i18nTitle: _titles, ...rest } = source;
      expect(item.fields).toEqual(rest);
      expect(item.cells).toEqual([]);
      expect(item.sender).toBeNull();
    });
    expect(items.map((item) => item.msgType)).toEqual([
      "Update",
      "Alert",
      "Alert",
      "Update",
      "Cancel",
      "Cancel",
      "Alert",
      "Alert",
    ]);
    expect(items[0]?.startAt).toBe(at("2026-09-04T13:05:28+02:00"));
    expect(items[4]?.expiresAt).not.toBeNull();
    expect(items[0]?.expiresAt).toBeNull();
  });

  it("reads an empty LHP collection and the documented alert area with its geometry", () => {
    expect(parseLhpAlerts(fixture("lhp-alerts-20261112T223410Z.geojson"))).toEqual([]);
    const [area] = parseLhpAlerts(fixture("lhp-alerts-api-example.geojson"));
    expect(area).toMatchObject({
      messageId: "BY_577",
      msgType: "Update",
      eventCode: "4",
      severity: "Moderate",
    });
    expect(JSON.parse(area?.geometry ?? "{}").type).toBe("Polygon");
    expect(area?.texts).toEqual([
      expect.objectContaining({
        language: "de",
        headline: "Hochwasserwarnung vor Ausuferungen und Überschwemmungen",
        event: "Hochwasser",
        web: "https://www.hnd.bayern.de",
      }),
    ]);
    expect([area?.sentAt, area?.onsetAt, area?.expiresAt]).toEqual([null, null, null]);
    expect(area?.sourceUpdatedAt).toBe(at("2024-10-04T22:03:16+01:00"));
    const later = { ...(area as WarningItem), sourceUpdatedAt: at("2024-10-04T22:13:16+01:00") };
    expect(itemVariant(later)).toBe(itemVariant(area as WarningItem));
  });

  it("gives an LHP feature without a headline no text and counts it", () => {
    const collection = JSON.parse(fixture("lhp-alerts-api-example.geojson").toString("utf8"));
    delete collection.features[0].properties.alertHeadline;
    const items = parseLhpAlerts(Buffer.from(JSON.stringify(collection)));
    expect(items[0]?.texts).toEqual([]);
    const book = new WarningBook();
    const counts = book.add("lhp-flood-alerts", items, at("2026-11-12T21:00:00Z"), "o1");
    expect(counts.withoutText).toBe(1);
    expect(book.textRows()).toEqual([]);
  });

  it("states missing times as missing and never guesses an offset", () => {
    expect(timeWithOffset("2024-10-18 06:54:00")).toBeNull();
    expect(timeWithOffset("2026-11-12T19:00:44+01:00")).toBe(at("2026-11-12T18:00:44Z"));
    expect(timeWithOffset(undefined)).toBeNull();
  });

  it("refuses payloads of other sources and broken lists", () => {
    expect(() => parseWarningPayload("db-fasta-facilities", Buffer.from("[]"))).toThrow(
      /not a warning source/,
    );
    expect(() => parseNinaMapData(Buffer.from('[{"version":1}]'))).toThrow(/has no id/);
    expect(() => parseLhpAlerts(Buffer.from('{"type":"Feature"}'))).toThrow(/FeatureCollection/);
  });
});

describe("cell ids and identities", () => {
  it("tells the cell layer by the id as migration 0099 does", () => {
    expect(
      [801054168, 711000102, 103157000, 909000000, 501000002, 208100000, 312345678].map(cellKind),
    ).toEqual(["municipality", "municipality", "county", "land", "coast", "lake", null]);
  });

  it("makes a stable UUIDv5 per version", () => {
    const id = versionIdOf("dwd_cap", ALERT, "0123456789abcdef");
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(versionIdOf("dwd_cap", ALERT, "0123456789abcdef")).toBe(id);
    expect(uuidv5("a")).not.toBe(uuidv5("b"));
  });
});

describe("warning book", () => {
  const de = (file: string) => parseWarningPayload("dwd-cap-warnings-de", fixture(file));
  const en = (file: string) => parseWarningPayload("dwd-cap-warnings-en", fixture(file));

  it("folds the German and English message into one version known from the earlier payload", () => {
    const book = new WarningBook();
    book.add(
      "dwd-cap-warnings-en",
      en("dwd-cap-en-thunderstorm-alert.zip"),
      at("2026-11-12T22:16:37Z"),
      "o-en",
    );
    book.add(
      "dwd-cap-warnings-de",
      de("dwd-cap-de-thunderstorm-alert.zip"),
      at("2026-11-12T22:16:05Z"),
      "o-de",
    );
    const [version] = book.versionRows();
    expect(book.versionRows()).toHaveLength(1);
    expect(version).toMatchObject({
      knownAt: at("2026-11-12T22:16:05Z"),
      firstRawObjectId: "o-de",
    });
    expect(version?.lastSeenAt).toBe(at("2026-11-12T22:16:37Z"));
    expect(book.textRows().map((text) => [text.text.language, text.knownAt])).toEqual([
      ["en", at("2026-11-12T22:16:37Z")],
      ["de-DE", at("2026-11-12T22:16:05Z")],
    ]);
    expect(FEEDS.dwd_cap.attribution).toBe("Quelle: Deutscher Wetterdienst");
    expect(book.areaRows()).toHaveLength(10);
  });

  it("closes a message that leaves the feed at that payload, as expired once past its expiry", () => {
    const book = new WarningBook();
    book.add(
      "dwd-cap-warnings-de",
      de("dwd-cap-de-thunderstorm-alert.zip"),
      at("2026-11-12T22:16:05Z"),
      "o1",
    );
    book.add(
      "dwd-cap-warnings-de",
      de("dwd-cap-de-thunderstorm-update.zip"),
      at("2026-11-12T22:31:06Z"),
      "o2",
    );
    const alertId = book.versionRows().find((row) => row.item.messageId === ALERT)?.id;
    expect(book.closures()).toEqual([
      { versionId: alertId, at: at("2026-11-12T22:31:06Z"), reason: "vanished", by: null },
    ]);
    const counts = book.add(
      "dwd-cap-warnings-de",
      de("dwd-cap-empty.zip"),
      at("2026-11-13T00:05:00Z"),
      "o3",
    );
    expect(counts).toMatchObject({ items: 0, vanished: 2 });
    expect(book.closures().filter((c) => c.reason === "expired")).toHaveLength(2);
    expect(book.touchedMessages().get("dwd_cap")).toEqual(new Set([ALERT, UPDATE_1, UPDATE_2]));
  });

  it("starts a run from the snapshot before it without writing it", () => {
    const book = new WarningBook(at("2026-11-12T22:20:00Z"));
    book.add(
      "dwd-cap-warnings-de",
      de("dwd-cap-de-thunderstorm-alert.zip"),
      at("2026-11-12T22:16:05Z"),
      "o1",
    );
    expect(book.versionRows()).toEqual([]);
    book.add(
      "dwd-cap-warnings-de",
      de("dwd-cap-de-thunderstorm-update.zip"),
      at("2026-11-12T22:31:06Z"),
      "o2",
    );
    expect(
      book
        .versionRows()
        .map((row) => row.item.messageId)
        .sort(),
    ).toEqual([UPDATE_2, UPDATE_1].sort());
    expect(book.closures()).toEqual([
      {
        versionId: versionIdOf(
          "dwd_cap",
          ALERT,
          itemVariant(de("dwd-cap-de-thunderstorm-alert.zip")[0] as WarningItem),
        ),
        at: at("2026-11-12T22:31:06Z"),
        reason: "vanished",
        by: null,
      },
    ]);
  });

  it("closes the earlier variant when a field changes and the earlier wording when a text changes", () => {
    const [alert] = de("dwd-cap-de-thunderstorm-alert.zip") as [WarningItem];
    const severe = { ...alert, severity: "Severe" };
    const reworded = {
      ...alert,
      texts: alert.texts.map((text) => ({ ...text, headline: `${text.headline} (corrected)` })),
    };
    const book = new WarningBook();
    book.add("dwd-cap-warnings-de", [alert], at("2026-11-12T22:16:05Z"), "o1");
    book.add("dwd-cap-warnings-de", [reworded], at("2026-11-12T22:21:05Z"), "o2");
    book.add("dwd-cap-warnings-de", [severe], at("2026-11-12T22:26:05Z"), "o3");
    const original = versionIdOf("dwd_cap", ALERT, itemVariant(alert));
    expect(book.closures()).toEqual([
      {
        versionId: original,
        at: at("2026-11-12T22:26:05Z"),
        reason: "changed",
        by: itemVariant(severe),
      },
    ]);
    expect(book.textClosures()).toEqual([
      expect.objectContaining({
        versionId: original,
        language: "de-DE",
        at: at("2026-11-12T22:21:05Z"),
      }),
    ]);
    expect(book.versionRows()).toHaveLength(2);
    expect(book.textRows()).toHaveLength(3);
  });

  it("keeps one version when the languages disagree, German fields first, and counts it", () => {
    const [german] = de("dwd-cap-de-thunderstorm-alert.zip") as [WarningItem];
    const [english] = en("dwd-cap-en-thunderstorm-alert.zip") as [WarningItem];
    const differing = { ...english, severity: "Severe" };
    const book = new WarningBook();
    book.add("dwd-cap-warnings-de", [german], at("2026-11-12T22:16:05Z"), "o1");
    const counts = book.add("dwd-cap-warnings-en", [differing], at("2026-11-12T22:16:37Z"), "o2");
    expect(counts.mismatched).toBe(1);
    expect(book.languageMismatches).toBe(1);
    expect(book.versionRows().map((row) => row.item.severity)).toEqual(["Moderate"]);
    expect(book.textRows().map((text) => [text.versionId, text.text.language])).toEqual([
      [book.versionRows()[0]?.id, "de-DE"],
      [book.versionRows()[0]?.id, "en"],
    ]);
    expect(book.closures()).toEqual([]);
  });

  it("lets the German message replace one the English feed set first when they disagree", () => {
    const [german] = de("dwd-cap-de-thunderstorm-alert.zip") as [WarningItem];
    const [english] = en("dwd-cap-en-thunderstorm-alert.zip") as [WarningItem];
    const differing = { ...english, severity: "Severe" };
    const book = new WarningBook();
    book.add("dwd-cap-warnings-en", [differing], at("2026-11-12T22:16:00Z"), "o1");
    book.add("dwd-cap-warnings-de", [german], at("2026-11-12T22:16:05Z"), "o2");
    expect(book.languageMismatches).toBe(1);
    const germanId = versionIdOf("dwd_cap", ALERT, itemVariant(german));
    expect(book.closures()).toEqual([
      {
        versionId: versionIdOf("dwd_cap", ALERT, itemVariant(differing)),
        at: at("2026-11-12T22:16:05Z"),
        reason: "changed",
        by: itemVariant(german),
      },
    ]);
    book.add("dwd-cap-warnings-en", [differing], at("2026-11-12T22:16:37Z"), "o3");
    expect(
      book
        .textRows()
        .filter((t) => t.versionId === germanId)
        .map((t) => t.text.language),
    ).toEqual(["de-DE", "en"]);
  });

  it("closes a DWD message only when both languages have dropped it", () => {
    const book = new WarningBook();
    book.add(
      "dwd-cap-warnings-de",
      de("dwd-cap-de-thunderstorm-alert.zip"),
      at("2026-11-12T22:16:05Z"),
      "o1",
    );
    book.add(
      "dwd-cap-warnings-en",
      en("dwd-cap-en-thunderstorm-alert.zip"),
      at("2026-11-12T22:16:37Z"),
      "o2",
    );
    book.add(
      "dwd-cap-warnings-de",
      de("dwd-cap-de-thunderstorm-update.zip"),
      at("2026-11-12T22:31:06Z"),
      "o3",
    );
    const alertId = book.versionRows().find((row) => row.item.messageId === ALERT)?.id;
    expect(book.closures()).toEqual([]);
    book.add(
      "dwd-cap-warnings-en",
      en("dwd-cap-en-thunderstorm-update.zip"),
      at("2026-11-12T22:31:39Z"),
      "o4",
    );
    expect(book.closures()).toEqual([
      { versionId: alertId, at: at("2026-11-12T22:31:39Z"), reason: "vanished", by: null },
    ]);
  });

  it("reopens a version that comes back and records the gap, one row", () => {
    const book = new WarningBook();
    const [alert] = de("dwd-cap-de-thunderstorm-alert.zip") as [WarningItem];
    book.add("dwd-cap-warnings-de", [alert], at("2026-11-12T22:16:05Z"), "o1");
    book.add("dwd-cap-warnings-de", [], at("2026-11-12T22:21:05Z"), "o2");
    const counts = book.add("dwd-cap-warnings-de", [alert], at("2026-11-12T22:26:05Z"), "o3");
    expect(counts.returned).toBe(1);
    const id = versionIdOf("dwd_cap", ALERT, itemVariant(alert));
    expect(book.closures()).toEqual([]);
    expect(book.gaps()).toEqual([
      {
        versionId: id,
        closedAt: at("2026-11-12T22:21:05Z"),
        reopenedAt: at("2026-11-12T22:26:05Z"),
        reason: "vanished",
      },
    ]);
    expect(book.versionRows()).toHaveLength(1);
  });

  it("refuses an empty archive after six open messages and closes nothing", () => {
    const six = de("dwd-cap-de-20261112T2251-six.zip");
    const book = new WarningBook();
    book.add("dwd-cap-warnings-de", six, at("2026-11-12T22:51:09Z"), "o1");
    book.add(
      "dwd-cap-warnings-en",
      en("dwd-cap-en-20261112T2251-six.zip"),
      at("2026-11-12T22:51:39Z"),
      "o2",
    );
    expect(() => book.add("dwd-cap-warnings-de", [], at("2026-11-12T22:56:00Z"), "o3")).toThrow(
      ImplausibleSnapshot,
    );
    book.add("dwd-cap-warnings-de", six, at("2026-11-12T23:01:00Z"), "o4");
    expect(book.closures()).toEqual([]);
    expect(book.implausible).toEqual({ refused: 1, confirmed: 0, superseded: 1 });
  });

  it("believes a large drop that the next fetch confirms", () => {
    const nina = parseWarningPayload(
      "nina-mowas-map",
      fixture("nina-mowas-mapdata-20261112T190135Z.json"),
    );
    const book = new WarningBook();
    book.add("nina-mowas-map", nina, at("2026-11-12T19:01:35Z"), "o1");
    expect(() =>
      book.add("nina-mowas-map", [], at("2026-11-12T19:06:35Z"), "o2", {
        confirmAt: at("2026-11-12T19:11:35Z"),
      }),
    ).toThrow(ImplausibleSnapshot);
    expect(book.closures()).toEqual([]);
    book.confirmDue(at("2026-11-12T19:11:35Z"));
    expect(book.closures()).toHaveLength(8);
    expect(new Set(book.closures().map((c) => c.at))).toEqual(
      new Set([at("2026-11-12T19:11:35Z")]),
    );
    expect(book.implausible).toEqual({ refused: 1, confirmed: 1, superseded: 0 });
    const again = new WarningBook();
    again.add("nina-mowas-map", nina, at("2026-11-12T19:01:35Z"), "o1");
    expect(() => again.add("nina-mowas-map", [], at("2026-11-12T19:06:35Z"), "o2")).toThrow(
      ImplausibleSnapshot,
    );
    again.add("nina-mowas-map", [], at("2026-11-12T19:11:35Z"), "o3");
    expect(again.closures()).toHaveLength(8);
  });

  it("names a refused payload once a later fetch confirms it, with the instant it was confirmed", () => {
    const nina = parseWarningPayload(
      "nina-mowas-map",
      fixture("nina-mowas-mapdata-20261112T190135Z.json"),
    );
    const notModified = new WarningBook();
    notModified.add("nina-mowas-map", nina, at("2026-11-12T19:01:35Z"), "o1");
    expect(() =>
      notModified.add("nina-mowas-map", [], at("2026-11-12T19:06:35Z"), "o2", {
        confirmAt: at("2026-11-12T19:11:35Z"),
      }),
    ).toThrow(ImplausibleSnapshot);
    expect(notModified.confirmations()).toEqual(new Map());
    notModified.confirmDue(at("2026-11-12T19:11:35Z"));
    expect(notModified.confirmations()).toEqual(
      new Map([
        [
          "o2",
          {
            at: at("2026-11-12T19:11:35Z"),
            counts: expect.objectContaining({ items: 0, dropped: 8, vanished: 8 }),
          },
        ],
      ]),
    );
    const stored = new WarningBook();
    stored.add("nina-mowas-map", nina, at("2026-11-12T19:01:35Z"), "o1");
    expect(() => stored.add("nina-mowas-map", [], at("2026-11-12T19:06:35Z"), "o2")).toThrow(
      ImplausibleSnapshot,
    );
    stored.add("nina-mowas-map", [], at("2026-11-12T19:11:35Z"), "o3");
    expect(stored.confirmations()).toEqual(
      new Map([
        [
          "o2",
          {
            at: at("2026-11-12T19:11:35Z"),
            counts: expect.objectContaining({ items: 0, dropped: 8, vanished: 8 }),
          },
        ],
      ]),
    );
  });

  it("leaves a refusal unconfirmed when the next fetch carries the messages again", () => {
    const nina = parseWarningPayload(
      "nina-mowas-map",
      fixture("nina-mowas-mapdata-20261112T190135Z.json"),
    );
    const book = new WarningBook();
    book.add("nina-mowas-map", nina, at("2026-11-12T19:01:35Z"), "o1");
    expect(() => book.add("nina-mowas-map", [], at("2026-11-12T19:06:35Z"), "o2")).toThrow(
      ImplausibleSnapshot,
    );
    book.add("nina-mowas-map", nina, at("2026-11-12T19:11:35Z"), "o3");
    expect(book.confirmations()).toEqual(new Map());
    expect(book.supersessions()).toEqual(new Map([["o2", at("2026-11-12T19:11:35Z")]]));
    expect(book.implausible).toEqual({ refused: 1, confirmed: 0, superseded: 1 });
  });

  it("confirms a refused snapshot when the next one lacks every message it dropped, though it brings new ones", () => {
    const nina = parseWarningPayload(
      "nina-mowas-map",
      fixture("nina-mowas-mapdata-20261112T190135Z.json"),
    );
    const [first] = nina as [WarningItem];
    const fresh = (n: number): WarningItem => ({
      ...first,
      messageId: `mow.invented-0123456789abcdef-${n}`,
    });
    const book = new WarningBook();
    book.add("nina-mowas-map", nina, at("2026-11-12T19:01:35Z"), "o1");
    expect(() => book.add("nina-mowas-map", [], at("2026-11-12T19:06:35Z"), "o2")).toThrow(
      ImplausibleSnapshot,
    );
    book.add("nina-mowas-map", [fresh(1)], at("2026-11-12T19:11:35Z"), "o3");
    book.add("nina-mowas-map", [fresh(1), fresh(2)], at("2026-11-12T19:16:35Z"), "o4");
    book.add("nina-mowas-map", [fresh(1), fresh(2), fresh(3)], at("2026-11-12T19:21:35Z"), "o5");
    expect(book.implausible).toEqual({ refused: 1, confirmed: 1, superseded: 0 });
    expect(book.confirmations()).toEqual(
      new Map([
        [
          "o2",
          {
            at: at("2026-11-12T19:11:35Z"),
            counts: expect.objectContaining({ items: 0, dropped: 8 }),
          },
        ],
      ]),
    );
    expect(book.closures()).toHaveLength(8);
    expect(new Set(book.closures().map((c) => c.at))).toEqual(
      new Set([at("2026-11-12T19:11:35Z")]),
    );
    expect(
      book.versionRows().filter((row) => row.item.messageId.includes("invented")),
    ).toHaveLength(3);
  });

  it("supersedes a refused snapshot when the next one carries a message it dropped", () => {
    const nina = parseWarningPayload(
      "nina-mowas-map",
      fixture("nina-mowas-mapdata-20261112T190135Z.json"),
    );
    const book = new WarningBook();
    book.add("nina-mowas-map", nina, at("2026-11-12T19:01:35Z"), "o1");
    expect(() => book.add("nina-mowas-map", [], at("2026-11-12T19:06:35Z"), "o2")).toThrow(
      ImplausibleSnapshot,
    );
    expect(() =>
      book.add("nina-mowas-map", nina.slice(0, 1), at("2026-11-12T19:11:35Z"), "o3"),
    ).toThrow(ImplausibleSnapshot);
    book.add("nina-mowas-map", nina, at("2026-11-12T19:16:35Z"), "o4");
    expect(book.confirmations()).toEqual(new Map());
    expect(book.supersessions()).toEqual(
      new Map([
        ["o2", at("2026-11-12T19:11:35Z")],
        ["o3", at("2026-11-12T19:16:35Z")],
      ]),
    );
    expect(book.closures()).toEqual([]);
    expect(book.gaps()).toEqual([]);
    expect(book.implausible).toEqual({ refused: 2, confirmed: 0, superseded: 2 });
  });

  it("names only the confirmations from the run's start on, also of a payload refused before it", () => {
    const nina = parseWarningPayload(
      "nina-mowas-map",
      fixture("nina-mowas-mapdata-20261112T190135Z.json"),
    );
    const run = (emitFrom: string) => {
      const book = new WarningBook(at(emitFrom));
      book.add("nina-mowas-map", nina, at("2026-11-12T19:01:35Z"), "o1");
      try {
        book.add("nina-mowas-map", [], at("2026-11-12T19:06:35Z"), "o2", {
          confirmAt: at("2026-11-12T19:11:35Z"),
        });
      } catch (error) {
        expect(error).toBeInstanceOf(ImplausibleSnapshot);
      }
      book.confirmDue(at("2026-11-12T19:20:00Z"));
      return [...book.confirmations().keys()];
    };
    expect(run("2026-11-12T19:00:00Z")).toEqual(["o2"]);
    expect(run("2026-11-12T19:08:00Z")).toEqual(["o2"]);
    expect(run("2026-11-12T19:15:00Z")).toEqual([]);
  });

  describe("a language feed far behind the other", () => {
    const [germanAlert] = de("dwd-cap-de-thunderstorm-alert.zip") as [WarningItem];
    const [englishAlert] = en("dwd-cap-en-thunderstorm-alert.zip") as [WarningItem];
    const german = { ...germanAlert, expiresAt: null };
    const english = { ...englishAlert, expiresAt: null };
    const both = (book: WarningBook) => {
      book.add("dwd-cap-warnings-de", [german], at("2026-11-12T22:16:05Z"), "o1");
      book.add("dwd-cap-warnings-en", [english], at("2026-11-12T22:16:37Z"), "o2");
    };
    const versionId = versionIdOf("dwd_cap", ALERT, itemVariant(german));

    it("no longer holds a message open once the other language went on for an hour without it", () => {
      const book = new WarningBook();
      both(book);
      book.add("dwd-cap-warnings-de", [german], at("2026-11-12T23:16:37Z"), "o3");
      const counts = book.add("dwd-cap-warnings-de", [], at("2026-11-12T23:21:37Z"), "o4");
      expect(counts).toMatchObject({ dropped: 1, vanished: 1, staleReleased: 1 });
      expect(book.closures()).toEqual([
        { versionId, at: at("2026-11-12T23:21:37Z"), reason: "vanished", by: null },
      ]);
      const back = book.add("dwd-cap-warnings-en", [english], at("2026-11-12T23:22:07Z"), "o5");
      expect(back.returned).toBe(1);
      expect(book.gaps()).toEqual([
        {
          versionId,
          closedAt: at("2026-11-12T23:21:37Z"),
          reopenedAt: at("2026-11-12T23:22:07Z"),
          reason: "vanished",
        },
      ]);
    });

    it("keeps holding it while the other language is less than an hour behind", () => {
      const book = new WarningBook();
      both(book);
      book.add("dwd-cap-warnings-de", [german], at("2026-11-12T23:16:36.999Z"), "o3");
      const counts = book.add("dwd-cap-warnings-de", [], at("2026-11-12T23:21:37Z"), "o4");
      expect(counts).toMatchObject({ dropped: 1, vanished: 0, staleReleased: 0 });
      expect(book.closures()).toEqual([]);
    });

    it("releases a message the stale language alone still carries at the next payload of the other", () => {
      const book = new WarningBook();
      both(book);
      book.add("dwd-cap-warnings-de", [], at("2026-11-12T22:21:05Z"), "o3");
      expect(book.closures()).toEqual([]);
      book.add("dwd-cap-warnings-de", [], at("2026-11-12T23:16:37Z"), "o4");
      expect(book.closures()).toEqual([]);
      const counts = book.add("dwd-cap-warnings-de", [], at("2026-11-12T23:21:05Z"), "o5");
      expect(counts).toMatchObject({ dropped: 0, vanished: 1, staleReleased: 1 });
      expect(book.closures()).toEqual([
        { versionId, at: at("2026-11-12T23:21:05Z"), reason: "vanished", by: null },
      ]);
    });

    it("waits for the other language after a gap in which neither was recorded", () => {
      const book = new WarningBook();
      both(book);
      const counts = book.add("dwd-cap-warnings-de", [], at("2026-11-13T02:00:00Z"), "o3");
      expect(counts).toMatchObject({ dropped: 1, vanished: 0, staleReleased: 0 });
      expect(book.closures()).toEqual([]);
      book.add("dwd-cap-warnings-en", [], at("2026-11-13T02:00:30Z"), "o4");
      expect(book.closures()).toEqual([
        { versionId, at: at("2026-11-13T02:00:30Z"), reason: "vanished", by: null },
      ]);
    });

    it("rebuilds the same decision from the payloads a later run replays before its start", () => {
      const whole = new WarningBook();
      const later = new WarningBook(at("2026-11-12T23:20:00Z"));
      for (const book of [whole, later]) {
        both(book);
        book.add("dwd-cap-warnings-de", [german], at("2026-11-12T23:16:37Z"), "o3");
        book.add("dwd-cap-warnings-de", [], at("2026-11-12T23:21:37Z"), "o4");
      }
      expect(later.closures()).toEqual(whole.closures());
    });
  });

  it("refuses a snapshot that names one message twice with different content and keeps its state", () => {
    const [alert] = de("dwd-cap-de-thunderstorm-alert.zip") as [WarningItem];
    const book = new WarningBook();
    book.add("dwd-cap-warnings-de", [alert], at("2026-11-12T22:16:05Z"), "o1");
    expect(() =>
      book.add(
        "dwd-cap-warnings-de",
        [alert, { ...alert, severity: "Minor" }],
        at("2026-11-12T22:21:05Z"),
        "o2",
      ),
    ).toThrow(/twice with different content/);
    book.add("dwd-cap-warnings-de", [alert], at("2026-11-12T22:26:05Z"), "o3");
    expect(book.closures()).toEqual([]);
  });

  it("gives police texts their flag and the police display class", () => {
    const book = new WarningBook();
    const items = parseWarningPayload("nina-police-map", readFileSync(POLICE));
    book.add("nina-police-map", items, at("2026-11-12T18:00:00Z"), "o1");
    expect(book.textRows().every((text) => text.police)).toBe(true);
    expect(book.versionRows()[0]?.feed).toBe("nina_police");
  });
});
