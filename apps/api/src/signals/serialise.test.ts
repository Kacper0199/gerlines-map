import { readdirSync, readFileSync } from "node:fs";
import { linkStopKeyFindings, sqlFragments } from "@gerlines/ingest/place-lint";
import {
  FacilityState,
  NeutralNotice,
  SignalNotice,
  SignalWarning,
} from "@gerlines/schema/signals";
import { describe, expect, it } from "vitest";
import {
  neutralNotice,
  serialiseFacilities,
  serialiseNotices,
  serialiseReach,
  serialiseWarnings,
  stationRelations,
} from "./serialise.ts";
import { displayOf, servable, sourceBlock } from "./sources.ts";
import type { FacilityRow, NoticeRow, WarningTextRow, WarningVersionRow } from "./store.ts";

/** A delay-cause notice of the Frankfurt (Main) Hbf cut of 2026-11-11 (services/ingest/test/fixtures/signals). */
function notice(overrides: Partial<NoticeRow> = {}): NoticeRow {
  return {
    neutral: false,
    cause_code: "operational.preceding_train",
    kind: "delay_cause",
    code: 43,
    category: null,
    priority: null,
    valid_from: null,
    valid_to: null,
    issued_at: "2026-11-11T06:58:00Z",
    detail: {},
    notice_key: "r2611110658-43",
    message_count: null,
    first_observed_at: "2026-11-11T07:00:04Z",
    last_observed_at: "2026-11-11T07:03:04Z",
    ended_at: null,
    station_eva: 8000105,
    train_category: "ICE",
    train_number: "9558",
    train_line: null,
    scheduled_at: "2026-11-11T07:02:00Z",
    trip_instance_id: null,
    stop_index: null,
    link_method: null,
    source_id: "db-iris",
    ...overrides,
  };
}

/**
 * A row as a broken query could hand it over: neutral, yet still carrying a source code, a HIM category, a message
 * id, validity, issue and sighting times and a detail. Rule 1 must hold in the serialiser alone (D-086 layer 2).
 * Its station, train and times are invented (Beispielstadt, 2030-01-01).
 */
const LEAKY_NEUTRAL = notice({
  neutral: true,
  cause_code: "external.emergency",
  kind: "neutral",
  code: 7,
  category: "POLIZEIEINSATZ",
  priority: 2,
  valid_from: "2030-01-01T10:40:00Z",
  valid_to: "2030-01-01T13:40:00Z",
  issued_at: "2030-01-01T10:41:00Z",
  detail: { type: "h", text: "Personen im Gleis" },
  notice_key: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  message_count: 3,
  first_observed_at: "2030-01-01T10:43:00Z",
  last_observed_at: "2030-01-01T11:58:00Z",
  ended_at: "2030-01-01T12:01:00Z",
  station_eva: 9900001,
  train_number: "991234",
  scheduled_at: "2030-01-01T11:02:00Z",
});

describe("the link of a notice to its train", () => {
  const TRAIN = "00000000-0000-5000-8000-000000000317";

  it("serves the train and stop only with the method of the link", () => {
    const [linked, bare, odd] = serialiseNotices([
      notice({ trip_instance_id: TRAIN, stop_index: 3, link_method: "stops_and_times" }),
      notice({ trip_instance_id: TRAIN, stop_index: 3, notice_key: "r2" }),
      notice({ trip_instance_id: TRAIN, stop_index: 3, link_method: "guess", notice_key: "r3" }),
    ]);
    expect(linked).toMatchObject({
      tripInstanceId: TRAIN,
      stopIndex: 3,
      linkMethod: "stops_and_times",
    });
    for (const unlinked of [bare, odd]) {
      expect(unlinked).toMatchObject({ tripInstanceId: null, stopIndex: null, linkMethod: null });
    }
  });

  it("adds nothing of the link to a notice whose cause involves persons", () => {
    const [neutral] = serialiseNotices([
      { ...LEAKY_NEUTRAL, trip_instance_id: TRAIN, stop_index: 3, link_method: "train_number" },
    ]);
    expect(Object.keys(neutral ?? {}).sort()).toEqual([
      "causeCode",
      "eva",
      "neutral",
      "scheduledAt",
      "sourceId",
      "train",
    ]);
    expect(JSON.stringify(neutral)).not.toContain(TRAIN);
  });

  it("counts the day's linked share by class only and drops a class it does not know", () => {
    const reach = serialiseReach([
      {
        service_date: "2026-11-13",
        train_class: "F",
        notices: 9,
        by_train_number: 8,
        by_stops_and_times: 0,
        contested: 1,
        unplaced: 0,
        unmatched: 0,
        not_read: 0,
        computed_at: "2026-11-15T01:00:00Z",
      },
      {
        service_date: "2026-11-13",
        train_class: "Q",
        notices: 1,
        by_train_number: 1,
        by_stops_and_times: 0,
        contested: 0,
        unplaced: 0,
        unmatched: 0,
        not_read: 0,
        computed_at: "2026-11-15T01:02:00Z",
      },
    ]);
    expect(reach).toEqual({
      serviceDate: "2026-11-13",
      computedAt: "2026-11-15T01:02:00.000Z",
      classes: [
        {
          trainClass: "F",
          notices: 9,
          byTrainNumber: 8,
          byStopsAndTimes: 0,
          contested: 1,
          unplaced: 0,
          unmatched: 0,
          notRead: 0,
        },
      ],
    });
    expect(serialiseReach([])).toBeNull();
  });
});

describe("rule 1: a notice whose cause involves persons", () => {
  it("is served as the neutral class only, whatever the row carries", () => {
    const [served] = serialiseNotices([LEAKY_NEUTRAL]);
    expect(served).toEqual({
      neutral: true,
      causeCode: "external.emergency",
      eva: 9900001,
      train: { category: "ICE", number: "991234", line: null },
      scheduledAt: "2030-01-01T11:02:00.000Z",
      sourceId: "db-iris",
    });
    expect(NeutralNotice.parse(served)).toEqual(served);
  });

  it("can never carry its code, category, text, message id or a time of the message", () => {
    const json = JSON.stringify(serialiseNotices([LEAKY_NEUTRAL]));
    for (const leaked of [
      '"sourceCode"',
      '"noticeId"',
      "POLIZEIEINSATZ",
      "Personen",
      LEAKY_NEUTRAL.notice_key ?? "",
      "06:40",
      "09:40",
      "06:41:17",
      "06:43:09",
      "07:58:02",
      "08:01:05",
      '"messageCount"',
    ]) {
      expect(json).not.toContain(leaked);
    }
  });

  it("is neutral by any sign: the flag, the neutral cause code or the neutral kind", () => {
    for (const row of [
      notice({ neutral: false, cause_code: "external.emergency" }),
      notice({ neutral: null, kind: "neutral" }),
      notice({ neutral: true, cause_code: null }),
    ]) {
      const [served] = serialiseNotices([row]);
      expect(served?.neutral).toBe(true);
      expect(Object.keys(served ?? {}).sort()).toEqual(
        ["causeCode", "eva", "neutral", "scheduledAt", "sourceId", "train"].sort(),
      );
    }
  });

  it("holds a HIM category the cause map does not know, such as a medical emergency, to the neutral class", () => {
    const medical = notice({
      kind: "him",
      cause_code: "unknown",
      code: null,
      category: "MEDIZINISCHER_NOTFALL",
      notice_key: "invented-message-910",
      scheduled_at: "2030-01-01T09:28:00Z",
      train_number: "991235",
      station_eva: 9900001,
    });
    const [served] = serialiseNotices([medical, notice({ kind: "him", category: "BAUARBEITEN" })]);
    expect(served?.neutral).toBe(true);
    expect(JSON.stringify(served)).not.toContain("MEDIZINISCHER");
    expect(JSON.stringify(served)).not.toContain("invented-message-910");
    expect(serialiseNotices([notice({ kind: "him", category: "BAUARBEITEN" })])[0]).toMatchObject({
      neutral: false,
      category: "BAUARBEITEN",
    });
  });

  it("is refused by the strict contract when any other field is added", () => {
    const extra = { ...neutralNotice(LEAKY_NEUTRAL), sourceCode: 7 };
    expect(SignalNotice.safeParse(extra).success).toBe(false);
    expect(
      NeutralNotice.safeParse({ ...neutralNotice(LEAKY_NEUTRAL), noticeId: "x" }).success,
    ).toBe(false);
  });

  it("leaves a notice with another cause whole, with its code, id and times", () => {
    const [served] = serialiseNotices([notice()]);
    expect(JSON.stringify(served)).not.toContain("r2611110658-43");
    expect(served).toMatchObject({
      neutral: false,
      kind: "delay_cause",
      causeCode: "operational.preceding_train",
      sourceCode: 43,
      firstSeenAt: "2026-11-11T07:00:04.000Z",
    });
    expect(SignalNotice.parse(served)).toEqual(served);
  });

  it("reads platform and route changes from the parser's detail", () => {
    const [platform, route] = serialiseNotices([
      notice({
        kind: "platform_change",
        cause_code: null,
        code: null,
        notice_key: "cp-departure",
        detail: { platform: "1", planned: "3", side: "departure" },
      }),
      notice({
        kind: "path_change",
        cause_code: null,
        code: null,
        notice_key: "cpth-arrival",
        detail: { path: "Mainz Hbf|Wiesbaden Hbf", planned: "Mainz Hbf", side: "arrival" },
      }),
    ]);
    expect(platform).toMatchObject({ platform: { side: "departure", planned: "3", changed: "1" } });
    expect(route).toMatchObject({
      route: { side: "arrival", planned: ["Mainz Hbf"], changed: ["Mainz Hbf", "Wiesbaden Hbf"] },
    });
  });
});

describe("the display class, in one place", () => {
  it("denies a source it does not name and takes the stricter of source and row", () => {
    expect(displayOf("strecken-info")).toBe("model_only");
    expect(displayOf("db-iris")).toBe("show");
    expect(displayOf("dwd-cap-warnings", "model_only")).toBe("model_only");
    expect(displayOf("dwd-cap-warnings", "facts_link")).toBe("facts_link");
    expect(displayOf("nina-police-map", "show")).toBe("facts_link");
    expect(displayOf("db-iris", "unknown-class")).toBe("model_only");
    expect(servable([{ s: "db-iris" }, { s: "presseportal" }], (row) => row.s)).toEqual([
      { row: { s: "db-iris" }, display: "show" },
    ]);
    expect(sourceBlock("presseportal", null)).toBeNull();
  });

  it("never serialises a notice or a lift state of a source that may not be shown", () => {
    const hidden = notice({ source_id: "test-model-only", notice_key: "hidden-1" });
    expect(serialiseNotices([hidden, notice()]).map((row) => row.sourceId)).toEqual(["db-iris"]);
    const lift: FacilityRow = {
      equipment_number: "10009567",
      type: "ESCALATOR",
      state: "INACTIVE",
      missing: false,
      state_explanation: "not available",
      resume_on: null,
      description: "zu Gleis 1/2",
      operator_name: "DB InfraGO AG",
      observed_at: "2026-11-11T12:22:30.633Z",
      previous_state: "ACTIVE",
      source_id: "db-fasta-facilities",
    };
    const served = serialiseFacilities([lift, { ...lift, equipment_number: 1, source_id: "x" }]);
    expect(served.map((row) => row.equipment)).toEqual([10009567]);
    expect(FacilityState.parse(served[0])).toEqual(served[0]);
  });

  it("serves a DWD warning with its texts unchanged beside the DWD line, and no text of a facts-only row", () => {
    const version: WarningVersionRow = {
      warning_version_id: "0b0f7a0e-3f0a-5a54-9c1e-8f3f5c0e9a11",
      feed: "dwd_cap",
      source_id: "dwd-cap-warnings",
      display: "show",
      msg_type: "Alert",
      sender: "opendata@dwd.de",
      event_code: "51",
      event_groups: ["WIND"],
      severity: "Minor",
      urgency: "Immediate",
      certainty: "Likely",
      sent_at: "2026-11-12T16:02:00Z",
      valid_from: "2026-11-12T17:00:00Z",
      expires_at: "2026-11-12T23:00:00Z",
      known_at: "2026-11-12T16:05:12Z",
      attribution: "Quelle: Deutscher Wetterdienst",
      police: false,
    };
    const german: WarningTextRow = {
      warning_version_id: version.warning_version_id,
      language: "de-DE",
      event: "WINDBÖEN",
      headline: "Amtliche WARNUNG vor WINDBÖEN",
      description: "Es treten Windböen mit Geschwindigkeiten um 55 km/h auf.",
      instruction: null,
      sender_name: "DWD / Nationales Warnzentrum Offenbach",
      web: "https://www.wettergefahren.de",
      source_line: "Quelle: Deutscher Wetterdienst",
      source_updated_at: null,
      known_at: "2026-11-12T16:05:12Z",
      text_source_id: "dwd-cap-warnings-de",
    };
    const english: WarningTextRow = {
      ...german,
      language: "en",
      headline: "Official WARNING of WIND GUSTS",
      text_source_id: "dwd-cap-warnings-en",
    };
    const AT = new Date("2026-11-12T21:00:00Z");
    const [shown, facts] = serialiseWarnings(
      [
        version,
        {
          ...version,
          warning_version_id: "1b0f7a0e-3f0a-5a54-9c1e-8f3f5c0e9a11",
          display: "facts_link",
        },
        {
          ...version,
          warning_version_id: "2b0f7a0e-3f0a-5a54-9c1e-8f3f5c0e9a11",
          display: "model_only",
        },
        { ...version, warning_version_id: "3b0f7a0e-3f0a-5a54-9c1e-8f3f5c0e9a11", police: true },
      ],
      [
        german,
        english,
        { ...english, language: "fr", text_source_id: "test-model-only", headline: "hidden" },
        { ...german, warning_version_id: "1b0f7a0e-3f0a-5a54-9c1e-8f3f5c0e9a11" },
      ],
      AT,
    );
    expect(shown?.texts).toEqual([
      expect.objectContaining({
        description: german.description,
        headline: german.headline,
        sourceLine: "Quelle: Deutscher Wetterdienst",
      }),
      expect.objectContaining({ language: "en", sourceLine: "Source: Deutscher Wetterdienst" }),
    ]);
    const lhp = serialiseWarnings(
      [version],
      [{ ...german, source_updated_at: "2026-11-12T21:00:01Z" }],
      AT,
    );
    expect(lhp[0]?.texts[0]?.sourceUpdatedAt).toBeNull();
    expect(facts).toMatchObject({ display: "facts_link", texts: [] });
    expect(SignalWarning.parse(shown)).toEqual(shown);
    expect(serialiseWarnings([version], [], AT).length).toBe(1);
  });

  it("keeps a station's closest relation per warning and counts warnings its height leaves out", () => {
    const { byWarning, outsideHeight } = stationRelations([
      {
        warning_version_id: "a",
        relation: "near",
        area_kind: "municipality",
        area_id: 809162000,
        altitude_m: null,
        ceiling_m: null,
        height_rule: "no_limit",
      },
      {
        warning_version_id: "a",
        relation: "inside",
        area_kind: "municipality",
        area_id: 809162001,
        altitude_m: null,
        ceiling_m: null,
        height_rule: "no_limit",
      },
      {
        warning_version_id: "b",
        relation: "inside",
        area_kind: "municipality",
        area_id: 809162001,
        altitude_m: 800,
        ceiling_m: 3000,
        height_rule: "outside",
      },
    ]);
    expect(byWarning.get("a")?.relation).toBe("inside");
    expect(byWarning.get("a")?.cells.map((cell) => cell.id)).toEqual([809162000, 809162001]);
    expect(byWarning.has("b")).toBe(false);
    expect(outsideHeight).toBe(1);
  });
});

/**
 * The queries of `text` that read notices and aggregate, group, deduplicate or window them. A query that names the
 * link table is a notice read too: joined to a notice view by trip and stop index it gives a neutral row's stop key
 * back. Each `sql` template is read whole, also past an interpolation that holds a template of its own.
 */
function groupedNoticeReads(text: string): string[] {
  return sqlFragments("source.ts", text)
    .filter((body) => /train_notice|notice_link/.test(body))
    .filter((body) =>
      /\b(count|sum|avg|min|max|array_agg|string_agg|bool_or|bool_and)\s*\(|GROUP BY|DISTINCT|OVER\s*\(|PARTITION BY|UNION|INTERSECT|EXCEPT|ROLLUP|CUBE|GROUPING/i.test(
        body,
      ),
    );
}

/**
 * What the queries of `text` give out of the link table's stop key. The API composes its queries from fragments, so a
 * fragment that names the link table is held to the rule whatever else it names.
 */
function linkStopKeysGiven(text: string): string[] {
  return sqlFragments("source.ts", text).flatMap((body) =>
    linkStopKeyFindings(body, "anyLinkRead").map((finding) => finding.text),
  );
}

/** A `sql` template as source text, and an interpolation in it, for the samples below. */
const template = (body: string) => `sql\`${body}\``;
const hole = (expression: string) => `$\{${expression}}`;

describe("rule 2: the notice reads of this package", () => {
  const here = new URL("./", import.meta.url);
  const sources = readdirSync(here)
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
    .map((name) => ({ name, text: readFileSync(new URL(name, here), "utf8") }));

  it("never aggregate, group, deduplicate or window notices", () => {
    for (const { name, text } of sources) {
      expect(groupedNoticeReads(text), name).toEqual([]);
    }
  });

  it("reads a join of the link table to a notice view as a notice read", () => {
    const query = template(
      `SELECT l.stop_key, count(*) FROM notice_link l JOIN board b ON true GROUP BY 1`,
    );
    expect(groupedNoticeReads(query)).toHaveLength(1);
  });

  it("reads a query whole, also the part after a fragment nested in it", () => {
    const nested = template(
      `SELECT b.eva FROM train_notice_board b WHERE ${hole(`known(${template("b.first_observed_at")})`)} GROUP BY b.eva`,
    );
    expect(groupedNoticeReads(nested)).toHaveLength(1);
    const link = template(
      `SELECT ${hole(`served(${template("l.known_at")})`)} AS at, l.stop_key FROM notice_link l WHERE ${hole("mine")}`,
    );
    expect(linkStopKeysGiven(link)).toEqual(["l.stop_key"]);
  });

  it("never give the link table's stop key out: a plain join of the link to a notice view tells a neutral row's stop", () => {
    expect(sources.some(({ text }) => /\bnotice_link\b/.test(text))).toBe(true);
    for (const { name, text } of sources) {
      expect(linkStopKeysGiven(text), name).toEqual([]);
    }
  });

  it.each([
    template(`SELECT l.stop_key FROM notice_link l WHERE ${hole("mine")}`),
    template(
      `SELECT b.scheduled_at, l.stop_key FROM ${hole("NOTICE_SOURCE")} JOIN notice_link l USING (service_date, source_id, trip_instance_id, stop_index)`,
    ),
    template(`SELECT l.* FROM notice_link l WHERE l.trip_instance_id = ${hole("id")}::uuid`),
    template(`SELECT stop_key FROM notice_link WHERE trip_instance_id = ${hole("id")}::uuid`),
    template(
      `SELECT to_jsonb(l) FROM notice_link l WHERE l.trip_instance_id = ${hole("id")}::uuid`,
    ),
    template(
      `LEFT JOIN LATERAL (SELECT (SELECT l.stop_key FROM notice_link l WHERE ${hole("mine")} LIMIT 1) AS stop) lk ON true`,
    ),
  ])("sees the link table's stop key given out by %s", (query) => {
    expect(linkStopKeysGiven(query).length).toBeGreaterThan(0);
  });

  it("lets the link's stop key stand in a condition and an order, as the train route reads it", () => {
    const query = template(
      `SELECT (SELECT l.method FROM notice_link l WHERE l.stop_key = b.stop_key ORDER BY l.method = 'train_number', l.stop_key LIMIT 1) AS method`,
    );
    expect(linkStopKeysGiven(query)).toEqual([]);
  });
});
