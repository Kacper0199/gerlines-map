import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  linkStopKeyFindings,
  noticeReadFindings,
  placeFindings,
  reviewedCountFindings,
  sqlFragments,
} from "./place-lint.ts";

/**
 * Rule 1 of docs/signals.md: causes that involve persons are never counted or mapped per place.
 * None of this package's queries, nor its migration, may group, partition, deduplicate or filter an aggregate by
 * a place. The views of migration 0100, replaced by 0105 and 0106, keep the neutral class out of every other reader's
 * counts; each consumer of notices carries its own test (rule 2). Every migration that names the notice tables is
 * read, so a later one that adds or replaces a view over them is held to the same rules. Nor may a query give the
 * link table's stop key out of a join to the notices, which no count is needed for.
 */
const HERE = new URL("./", import.meta.url);
const MIGRATIONS = new URL("../../../../packages/db/migrations/", import.meta.url);

function sources(): { name: string; text: string }[] {
  const code = readdirSync(HERE)
    .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
    .map((name) => ({ name, text: readFileSync(new URL(name, HERE), "utf8") }));
  const migrations = readdirSync(MIGRATIONS)
    .filter((name) => name.endsWith(".sql"))
    .map((name) => ({ name, text: readFileSync(new URL(name, MIGRATIONS), "utf8") }))
    .filter((file) => /\btrain_notice/.test(file.text));
  return [...code, ...migrations];
}

/** Four ways to count the neutral class per station. */
const PER_PLACE = [
  "SELECT station_eva, service_date, count(*) FROM train_notice WHERE cause_code = 'external.emergency' GROUP BY 1, 2",
  "SELECT station_eva, count(*) FROM train_notice WHERE cause_code = 'external.emergency' GROUP BY date_trunc('day', first_observed_at), station_eva",
  "SELECT DISTINCT station_eva, count(*) OVER (PARTITION BY station_eva) FROM train_notice WHERE cause_code = 'external.emergency'",
  "SELECT count(*) FILTER (WHERE station_eva = 8000105) FROM train_notice WHERE cause_code = 'external.emergency'",
  "SELECT DISTINCT ON (stop_key) stop_key, cause_code FROM train_notice ORDER BY stop_key, first_observed_at",
  "SELECT * FROM (SELECT eva, count(*) AS n FROM train_notice GROUP BY ROLLUP (eva)) t",
  "WITH x AS (SELECT kind, eva FROM train_notice) SELECT 2, count(*) FROM x GROUP BY x.eva HAVING count(*) > 1",
];

/** Five more ways the place-column rule alone missed. */
const MISSED_BY_PLACE_RULE = [
  "WITH x AS (SELECT station_eva AS s, cause_code FROM train_notice) SELECT s, count(*) FROM x WHERE cause_code = 'external.emergency' GROUP BY s",
  "WITH x AS (SELECT station_eva AS s FROM train_notice WHERE cause_code = 'external.emergency') SELECT DISTINCT s, count(*) OVER (PARTITION BY s) FROM x",
  "SELECT sp.name, count(*) FROM train_notice n JOIN stop_place sp ON sp.eva = n.eva WHERE n.cause_code = 'external.emergency' GROUP BY sp.name",
  "SELECT sp.name, (SELECT count(*) FROM train_notice n WHERE n.eva = sp.eva AND n.cause_code = 'external.emergency') AS n FROM stop_place sp",
  "SELECT array_agg(station_eva) FROM train_notice WHERE cause_code = 'external.emergency'",
  "SELECT station_eva FROM train_notice_board WHERE neutral UNION ALL SELECT station_eva FROM train_notice_board WHERE neutral",
];

const NOT_PER_PLACE = [
  "/* place-lint reviewed: network totals by kind for the parser's own check */ SELECT kind AS key, count(*)::int AS n FROM train_notice GROUP BY kind",
  "SELECT cause_code, count(*) FROM train_notice_statistic WHERE kind = 'delay_cause' GROUP BY 1",
  "UPDATE train_notice SET withdrawn_at = $1 WHERE withdrawn_at IS NOT DISTINCT FROM NULL",
  "SELECT count(*) FILTER (WHERE previous_state IS NOT NULL) FROM facility_state",
  "SELECT row_number() OVER (PARTITION BY equipment_number ORDER BY observed_at) FROM facility_state",
  "SELECT service_date, stop_key, kind FROM train_notice_board WHERE station_eva = 8000105 AND scheduled_at > now()",
];

/**
 * A plain join of the link table to a notice view: no count, no group, yet every one gives the stop key of a neutral
 * row back through the trip and stop index its link holds.
 */
const LINK_STOP_KEYS = [
  "SELECT l.stop_key FROM train_notice_board b JOIN notice_link l USING (service_date, source_id, trip_instance_id, stop_index) WHERE b.neutral",
  "SELECT b.station_eva, b.scheduled_at, stop_key FROM train_notice_board b JOIN notice_link USING (trip_instance_id, stop_index)",
  "SELECT * FROM train_notice_board b JOIN notice_link l ON l.trip_instance_id = b.trip_instance_id AND l.stop_index = b.stop_index",
  "SELECT b.station_eva, l.* FROM train_notice_board b, notice_link AS l WHERE l.trip_instance_id = b.trip_instance_id",
  "SELECT b.scheduled_at, to_jsonb(l) FROM train_notice_board b JOIN notice_link l USING (trip_instance_id, stop_index)",
  "SELECT b.scheduled_at, l::text FROM train_notice_board b JOIN notice_link l USING (trip_instance_id, stop_index)",
  "SELECT b.scheduled_at, coalesce(l.stop_key, '') AS k FROM train_notice_board b LEFT JOIN notice_link l USING (trip_instance_id, stop_index)",
  "SELECT b.scheduled_at, (SELECT x.stop_key FROM notice_link x WHERE x.trip_instance_id = b.trip_instance_id AND x.stop_index = b.stop_index LIMIT 1) FROM train_notice_board b",
  "WITH k AS (SELECT stop_key, trip_instance_id, stop_index FROM notice_link) SELECT k.stop_key FROM train_notice_board b JOIN k USING (trip_instance_id, stop_index)",
  "SELECT notice_link.stop_key FROM train_notice n JOIN notice_link USING (trip_instance_id, stop_index)",
  "UPDATE train_notice t SET stop_index = l.stop_index FROM notice_link l WHERE l.trip_instance_id = t.trip_instance_id RETURNING t.station_eva, l.stop_key",
  "INSERT INTO probe SELECT s.cause_code, l.stop_key FROM train_notice_statistic s JOIN notice_link l USING (trip_instance_id, stop_index)",
];

/** Reads of the link table beside the notices that give no stop key of the link out. */
const NO_LINK_STOP_KEY = [
  "UPDATE train_notice t SET trip_instance_id = l.trip_instance_id, stop_index = l.stop_index FROM notice_link l WHERE l.service_date = t.service_date AND l.source_id = t.source_id AND l.stop_key = t.stop_key",
  "SELECT b.stop_key, lk.method FROM train_notice_board b LEFT JOIN LATERAL (SELECT (SELECT l.method FROM notice_link l WHERE l.trip_instance_id = b.trip_instance_id ORDER BY l.method = 'train_number', l.stop_key LIMIT 1) AS method) lk ON true",
  "SELECT b.station_eva FROM train_notice_board b WHERE EXISTS (SELECT 1 FROM notice_link l WHERE l.trip_instance_id = b.trip_instance_id AND l.stop_key = b.stop_key)",
  "SELECT l.stop_key, l.outcome FROM notice_link l WHERE l.service_date = $1",
  "SELECT stop_key, kind, notice_key FROM train_notice WHERE service_date = $1",
];

const REVIEWED = "/* place-lint reviewed: totals over the whole network for an operator's check */";

/** Counts a reviewed comment would let through, each beside the place, the train or an instant of a notice. */
const REVIEWED_BESIDE_A_NOTICE = [
  `${REVIEWED} SELECT cause_code, train_number, count(*) FROM train_notice GROUP BY cause_code, train_number`,
  `${REVIEWED} SELECT count(*) FROM train_notice WHERE cause_code = 'external.emergency' AND station_eva = 9900001`,
  `${REVIEWED} SELECT cause_code, count(*) FROM train_notice WHERE train_number = '990001' GROUP BY cause_code`,
  `${REVIEWED} SELECT cause_code, date_trunc('hour', first_observed_at) AS hour, count(*) FROM train_notice GROUP BY 1, 2`,
  `${REVIEWED} SELECT kind, min(first_observed_at), trip_instance_id FROM train_notice GROUP BY kind, trip_instance_id`,
  `${REVIEWED} SELECT notice_key, count(*) FROM train_notice GROUP BY notice_key`,
  `${REVIEWED} SELECT count(*) FILTER (WHERE train_line = 'XX9') FROM train_notice_board`,
  `${REVIEWED} SELECT cause_code, count(*) FROM train_notice WHERE scheduled_at >= $1 GROUP BY cause_code`,
];

/** The counts of the parser's own report: by kind or cause, over the whole network. */
const REVIEWED_TOTALS = [
  `${REVIEWED} SELECT kind AS key, count(*)::int AS n FROM train_notice WHERE $1 GROUP BY kind ORDER BY kind`,
  `${REVIEWED} SELECT coalesce(cause_code, 'none') AS key, count(*)::int AS n FROM train_notice WHERE kind IN ('delay_cause', 'neutral') GROUP BY 1 ORDER BY 1`,
  `${REVIEWED} SELECT kind AS key, count(DISTINCT (stop_key, detail->>'side'))::int AS n FROM train_notice GROUP BY kind`,
  `${REVIEWED} SELECT coalesce(sum(message_count), 0)::int AS n FROM train_notice WHERE notice_key = 'free'`,
  `${REVIEWED} SELECT count(*)::int AS n FROM train_notice WHERE train_number IS NOT NULL`,
  `${REVIEWED} SELECT md5(string_agg(t::text, E'\\n' ORDER BY service_date, source_id, stop_key, notice_key, variant)) AS digest FROM train_notice t`,
  `${REVIEWED} SELECT service_date, count(*) FROM train_notice WHERE kind = 'neutral' GROUP BY service_date`,
];

const findings = (query: string) => [
  ...placeFindings(query),
  ...noticeReadFindings(query),
  ...linkStopKeyFindings(query),
  ...reviewedCountFindings(query),
];

describe("no counts of causes per place in this package", () => {
  const files = sources();

  it("reads the package's queries and its migrations", () => {
    expect(files.map((file) => file.name)).toEqual(
      expect.arrayContaining([
        "report.ts",
        "store.ts",
        "0100_notices.up.sql",
        "0105_notice_cause_deny.up.sql",
        "0106_notice_police_neutral.up.sql",
      ]),
    );
    expect(
      sqlFragments("report.ts", files.find((f) => f.name === "report.ts")?.text ?? "").length,
    ).toBeGreaterThan(8);
  });

  it.each([...PER_PLACE, ...MISSED_BY_PLACE_RULE])("catches %s", (query) => {
    expect(findings(query).length).toBeGreaterThan(0);
  });

  it.each(MISSED_BY_PLACE_RULE)("catches %s by the rule for the notice tables", (query) => {
    expect(noticeReadFindings(query).length).toBeGreaterThan(0);
  });

  it("reads a join of the link table to a notice table or view as a notice read", () => {
    for (const query of [
      "SELECT l.stop_key, count(*) FROM train_notice_board b JOIN notice_link l USING (trip_instance_id, stop_index) GROUP BY 1",
      "SELECT s.service_date, count(*) FROM train_notice_statistic s JOIN notice_link l USING (stop_key) GROUP BY 1",
    ]) {
      expect(noticeReadFindings(query).length, query).toBeGreaterThan(0);
    }
    expect(noticeReadFindings("SELECT count(*) FROM notice_link WHERE outcome = 'linked'")).toEqual(
      [],
    );
  });

  it.each(NOT_PER_PLACE)("lets %s pass", (query) => {
    expect(findings(query)).toEqual([]);
  });

  it.each(LINK_STOP_KEYS)(
    "refuses the link table's stop key out of a join to the notices: %s",
    (query) => {
      expect(placeFindings(query)).toEqual([]);
      expect(noticeReadFindings(query)).toEqual([]);
      const found = linkStopKeyFindings(query);
      expect(found.length).toBeGreaterThan(0);
      expect(found.every((finding) => finding.clause === "LINK STOP KEY")).toBe(true);
    },
  );

  it.each(NO_LINK_STOP_KEY)(
    "lets the link's stop key stand in a condition or an order, and the link table alone: %s",
    (query) => {
      expect(findings(query)).toEqual([]);
    },
  );

  it.each(REVIEWED_BESIDE_A_NOTICE)(
    "refuses a reviewed count beside a place, a train or an instant: %s",
    (query) => {
      expect(noticeReadFindings(query)).toEqual([]);
      const found = reviewedCountFindings(query);
      expect(found.length).toBeGreaterThan(0);
      expect(found.every((finding) => finding.clause === "REVIEWED COUNT")).toBe(true);
    },
  );

  it.each(REVIEWED_TOTALS)(
    "lets a reviewed total by kind, cause or day of the whole network pass: %s",
    (query) => {
      expect(findings(query)).toEqual([]);
    },
  );

  it("holds every reviewed query of the operator's report to it", () => {
    const report = files.find((file) => file.name === "report.ts")?.text ?? "";
    const reviewed = sqlFragments("report.ts", report).filter((query) =>
      /place-lint reviewed:/.test(query),
    );
    expect(reviewed.length).toBeGreaterThanOrEqual(7);
    expect(reviewed.flatMap(reviewedCountFindings)).toEqual([]);
    expect(reviewedCountFindings("SELECT station_eva FROM train_notice_board")).toEqual([]);
    expect(
      reviewedCountFindings(
        `${REVIEWED} SELECT s.station_eva, count(*) FROM train_notice_statistic s GROUP BY 1`,
      ),
    ).toEqual([]);
  });

  it("takes no reviewed marker for a stop key out of the link table", () => {
    const query = `/* place-lint reviewed: one row per linked notice for the parser's own check */ ${LINK_STOP_KEYS[0]}`;
    expect(linkStopKeyFindings(query).length).toBeGreaterThan(0);
  });

  it("reads the body of a function written in quotes as SQL", () => {
    const probe = `CREATE FUNCTION probe_counts() RETURNS TABLE (eva integer, n bigint) LANGUAGE sql STABLE
      AS 'SELECT station_eva, count(*) FROM train_notice WHERE kind = ''neutral'' GROUP BY station_eva';`;
    const found = sqlFragments("0999_probe.up.sql", probe).flatMap(findings);
    expect(found.length).toBeGreaterThan(0);
    const replaced = `CREATE OR REPLACE FUNCTION probe_counts() RETURNS bigint LANGUAGE sql
      AS 'SELECT count(*) FROM train_notice_board WHERE neutral';`;
    expect(sqlFragments("0999_probe.up.sql", replaced).flatMap(findings).length).toBeGreaterThan(0);
  });

  it("takes a reviewed marker only with a reason", () => {
    const query = "SELECT count(*) FROM train_notice";
    expect(noticeReadFindings(`/* place-lint reviewed: */ ${query}`)).not.toEqual([]);
    expect(noticeReadFindings(`/* place-lint reviewed: ok */ ${query}`)).not.toEqual([]);
    expect(
      noticeReadFindings(`/* place-lint reviewed: one total for the whole network */ ${query}`),
    ).toEqual([]);
  });

  it("finds no unreviewed grouping of the notice tables, no grouping by a place and no stop key out of the link table in this package", () => {
    const offending = files.flatMap((file) =>
      sqlFragments(file.name, file.text).flatMap((query) =>
        findings(query).map((finding) => `${file.name}: ${finding.clause} ${finding.text}`),
      ),
    );
    expect(offending).toEqual([]);
  });

  it("creates no materialised view or continuous aggregate, and only the two reading views over notices", () => {
    const migration = files
      .filter((file) => file.name.endsWith(".up.sql"))
      .map((file) => file.text)
      .join("\n");
    expect(migration).not.toMatch(/\bMATERIALIZED\s+VIEW\b|timescaledb\.continuous/i);
    const views = [
      ...migration.matchAll(/\bCREATE\s+(?:OR\s+REPLACE\s+)?VIEW\s+(\w+)\s+AS\b([^;]*)/gi),
    ];
    expect([...new Set(views.map((match) => match[1]))]).toEqual([
      "train_notice_statistic",
      "train_notice_board",
      "cause_map_current",
    ]);
    for (const [, name, body] of views) {
      if (name === "cause_map_current") expect(body).not.toMatch(/\btrain_notice/);
    }
  });
});
