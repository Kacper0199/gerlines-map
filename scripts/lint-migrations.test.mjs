import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  BASELINE,
  baseListing,
  blobShas,
  FAILING_RULES,
  formatReport,
  lintMigrations,
  MIGRATIONS_DIR,
  main,
  NOTE_RULES,
  PERSONS_GUARDS,
  pad,
  readMigrations,
  SqlReadError,
  splitStatements,
  tokenize,
} from "./lint-migrations.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const temps = [];

after(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

const pair = (version, name, up, down = "SELECT 1;\n") => ({
  [`${pad(version)}_${name}.up.sql`]: up,
  [`${pad(version)}_${name}.down.sql`]: down,
});

const existing = pair(
  1,
  "existing",
  `CREATE TABLE t (a int, b int);
CREATE TABLE u (a int);
CREATE VIEW v AS SELECT a FROM t;
CREATE MATERIALIZED VIEW mv AS SELECT a FROM t;
CREATE SCHEMA s;
CREATE TYPE ty AS ENUM ('x');
CREATE FUNCTION f(int) RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;
CREATE PROCEDURE p() LANGUAGE sql AS $$ SELECT 1 $$;
SELECT create_hypertable('u', by_range('a'));
`,
);

const lint = (files, options = {}) =>
  lintMigrations({ files: new Map(Object.entries(files)), baseline: 1, ...options });

const change = (up, down) => lint({ ...existing, ...pair(2, "change", up, down) });
const rules = (results) => results.map((result) => result.rule);

describe("the tokenizer", () => {
  it("keeps statements in comments, strings, quoted names and dollar quotes out of the statement list", () => {
    const sql = `SELECT 'DROP TABLE t; it''s';
-- DROP TABLE t;
/* DROP TABLE t; /* nested; */ still a comment; */
SELECT $$DROP TABLE t;$$, $tag$ ; DROP TABLE t; $tag$;
SELECT E'it\\'s; DROP TABLE t', U&'d\\0061t; a', "odd;name" FROM t;
SELECT $1;`;
    const statements = splitStatements(tokenize(sql));
    assert.equal(statements.length, 4);
    assert.deepEqual(
      statements.map((statement) => statement.tokens[0].upper),
      ["SELECT", "SELECT", "SELECT", "SELECT"],
    );
    assert.equal(statements[1].comments.length, 2);
  });

  it("counts lines across comments, strings and dollar quotes", () => {
    const statements = splitStatements(
      tokenize("SELECT 1;\n/* a\nb */\nSELECT $$\n\n$$;\nDROP TABLE t;"),
    );
    assert.deepEqual(
      statements.map((statement) => statement.tokens[0].line),
      [1, 4, 7],
    );
  });

  for (const [what, sql] of [
    ["an open string", "SELECT 'open;"],
    ["an open escape string", "SELECT E'open\\';"],
    ["an open block comment", "SELECT 1; /* open /* nested */"],
    ["an open dollar quote", "SELECT $a$ open $b$;"],
    ["an open quoted name", 'SELECT "open;'],
    ["an empty quoted name", 'SELECT "" FROM t;'],
    ["a psql command", "\\i other.sql\n"],
    ["a character SQL does not use", "SELECT 1 { 2;"],
  ]) {
    it(`throws on ${what}`, () => {
      assert.throws(() => tokenize(sql), SqlReadError);
    });
  }
});

describe("rule c: destructive statements above the baseline", () => {
  const failing = [
    ["drop-table", "DROP TABLE t;"],
    ["drop-table", "DROP TABLE IF EXISTS t, u CASCADE;"],
    ["drop-view", "DROP VIEW v;"],
    ["drop-materialized-view", "DROP MATERIALIZED VIEW mv;"],
    ["drop-schema", "DROP SCHEMA s CASCADE;"],
    ["drop-type", "DROP TYPE ty;"],
    ["drop-function", "DROP FUNCTION f(int);"],
    ["drop-procedure", "DROP PROCEDURE p();"],
    ["drop-column", "ALTER TABLE t DROP COLUMN b;"],
    ["drop-column", "ALTER TABLE IF EXISTS ONLY public.t DROP b CASCADE;"],
    ["rename-table", "ALTER TABLE t RENAME TO t2;"],
    ["rename-table", "ALTER VIEW v RENAME TO v2;"],
    ["rename-table", "ALTER TABLE t SET SCHEMA s;"],
    ["rename-column", "ALTER TABLE t RENAME COLUMN a TO c;"],
    ["rename-column", "ALTER TABLE t RENAME a TO c;"],
    ["column-type", "ALTER TABLE t ALTER COLUMN a TYPE bigint;"],
    ["column-type", "ALTER TABLE t ALTER a SET DATA TYPE bigint USING a::bigint;"],
    ["set-not-null", "ALTER TABLE t ALTER COLUMN a SET NOT NULL;"],
    ["not-null-column", "ALTER TABLE t ADD COLUMN c int NOT NULL;"],
    ["not-null-column", "ALTER TABLE t ADD IF NOT EXISTS c int PRIMARY KEY;"],
    ["truncate", "TRUNCATE TABLE ONLY t;"],
    ["delete-all", "DELETE FROM t;"],
    ["delete-all", "WITH gone AS (DELETE FROM t RETURNING a) SELECT count(*) FROM gone;"],
    ["drop-chunks", "SELECT drop_chunks('u', older_than => INTERVAL '1 day');"],
    ["retention-policy", "SELECT add_retention_policy('u', INTERVAL '30 days');"],
    ["drop-other", "DROP RULE r ON t;"],
    ["drop-other", "DROP CAST (text AS int);"],
    ["drop-other", "DROP OWNED BY someone;"],
    ["drop-type", "DROP DOMAIN d;"],
    ["drop-function", "DROP AGGREGATE agg(int);"],
    ["alter-object", "ALTER SCHEMA s RENAME TO s2;"],
    ["alter-object", "ALTER SEQUENCE q SET SCHEMA s;"],
    ["alter-object", "ALTER PROCEDURE p() RENAME TO p2;"],
    ["alter-object", "ALTER TYPE ty ALTER ATTRIBUTE a SET DATA TYPE bigint;"],
    ["alter-object", "ALTER DOMAIN d SET NOT NULL;"],
    ["alter-column-drop", "ALTER TABLE t ALTER COLUMN a DROP EXPRESSION;"],
    ["update-all", "UPDATE t SET a = 1;"],
    ["update-all", "WITH changed AS (UPDATE ONLY t SET a = 1 RETURNING a) SELECT 1;"],
    ["checked-column", "ALTER TABLE t ADD COLUMN c int CHECK (c IS NOT NULL OR a IS NULL);"],
  ];

  for (const [rule, up] of failing) {
    it(`fails ${up} without a marker`, () => {
      const report = change(up);
      assert.deepEqual(rules(report.failures), [rule]);
      assert.equal(report.failures[0].file, "0002_change.up.sql");
      assert.equal(report.failures[0].line, 1);
    });

    it(`passes ${up} with a marker that names the earlier migration and a reason`, () => {
      const report = change(`-- contract: 0001 the last writer went in WP-0.0\n${up}`);
      assert.deepEqual(report.failures, []);
      assert.deepEqual(rules(report.contracts), [rule]);
    });
  }

  for (const up of [
    "ALTER TABLE t ADD COLUMN c int;",
    "ALTER TABLE t ADD COLUMN c int NOT NULL DEFAULT 0;",
    "ALTER TABLE t ADD COLUMN c int GENERATED ALWAYS AS (a + 1) STORED NOT NULL;",
    "ALTER TABLE t ADD COLUMN c int DEFAULT 0 CHECK (c >= 0);",
    "ALTER TABLE t ALTER COLUMN a DROP NOT NULL, ALTER COLUMN b SET DEFAULT 1;",
    "ALTER TABLE t ALTER COLUMN a DROP DEFAULT;",
    "DROP POLICY pol ON t;",
    "DROP STATISTICS st;",
    "DROP INDEX CONCURRENTLY IF EXISTS t_b_idx;",
    "ALTER TYPE ty ADD VALUE 'y';",
    "ALTER FUNCTION f(int) SET search_path = public;",
    "ALTER DOMAIN d DROP CONSTRAINT d_check;",
    "UPDATE t SET a = 1 WHERE a IS NULL;",
    "INSERT INTO t (a) VALUES (1) ON CONFLICT (a) DO UPDATE SET b = 2;",
    "CREATE TRIGGER tu BEFORE UPDATE ON t FOR EACH ROW EXECUTE FUNCTION f();",
    "SELECT a FROM t FOR UPDATE;",
    "GRANT SELECT, UPDATE ON t TO someone;",
    'SELECT "constructor"(1), toString(2);',
    "ALTER TABLE t DROP CONSTRAINT t_a_check, RENAME CONSTRAINT x TO y;",
    "DELETE FROM t WHERE a = 1;",
    "WITH gone AS (DELETE FROM t WHERE a > 1 RETURNING a) SELECT 1;",
    "DROP INDEX t_a_idx;",
    "DROP TRIGGER tr ON t;",
    "CREATE TRIGGER tr BEFORE TRUNCATE ON t FOR EACH STATEMENT EXECUTE FUNCTION f();",
    "CREATE FUNCTION g() RETURNS void LANGUAGE plpgsql AS $$ BEGIN DROP TABLE t; END $$;",
    "COMMENT ON TABLE t IS 'DROP TABLE t; TRUNCATE t';",
  ]) {
    it(`passes ${up}`, () => {
      assert.deepEqual(change(up).failures, []);
    });
  }

  it("exempts objects created earlier in the same file", () => {
    const report = change(`CREATE TABLE n (a int, b int);
ALTER TABLE n ADD COLUMN c int NOT NULL, DROP COLUMN b, ALTER COLUMN a SET NOT NULL;
ALTER TABLE public.n RENAME TO n2;
CREATE SCHEMA scratch;
DROP SCHEMA scratch;
CREATE FUNCTION h() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;
DROP FUNCTION h();`);
    assert.deepEqual(report.failures, []);
  });

  for (const [id, up, expected] of [
    [
      "C15",
      "CREATE TABLE IF NOT EXISTS raw_object (id int);\nALTER TABLE raw_object DROP COLUMN http_status;\n",
      ["drop-column"],
    ],
    [
      "C16",
      "CREATE TABLE IF NOT EXISTS raw_object (id int);\nDROP TABLE raw_object;\n",
      ["drop-table"],
    ],
    [
      "C17",
      "CREATE OR REPLACE VIEW land_day AS SELECT * FROM land_day_source;\nDROP VIEW land_day;\n",
      ["drop-view"],
    ],
    [
      "C18",
      "CREATE OR REPLACE FUNCTION stat_delay(integer) RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;\nDROP FUNCTION stat_delay(integer);\n",
      ["drop-function"],
    ],
    [
      "a new overload",
      "CREATE FUNCTION stat_delay(p_train integer, p_day date) RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;\nDROP FUNCTION stat_delay(integer);\n",
      ["drop-function"],
    ],
    [
      "an overload renamed",
      "CREATE FUNCTION g(text) RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;\nALTER FUNCTION g(integer) RENAME TO g2;\n",
      ["alter-object"],
    ],
  ]) {
    it(`does not count ${id} as created in this file`, () => {
      assert.deepEqual(rules(change(up).failures), expected);
    });
  }

  for (const [what, up] of [
    [
      "N10b, a table created, renamed and dropped",
      "CREATE TABLE seed_t (id int);\nALTER TABLE seed_t RENAME TO seed_u;\nDROP TABLE seed_u;\n",
    ],
    [
      "a view created, renamed and dropped",
      "CREATE VIEW sv AS SELECT 1 AS a;\nALTER VIEW sv RENAME TO sw;\nDROP VIEW sw;\n",
    ],
    [
      "a function created, renamed and dropped",
      "CREATE FUNCTION h(int) RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;\nALTER FUNCTION h(integer) RENAME TO h2;\nDROP FUNCTION h2(int4);\n",
    ],
    [
      "argument names, modes, defaults and aliases",
      "CREATE FUNCTION k(IN p_day date, p_n int DEFAULT 1, OUT total bigint, p_x double precision = 0, p_t varchar(10)[] DEFAULT '{}') LANGUAGE plpgsql AS $$ BEGIN total := 1; END $$;\nDROP FUNCTION k(date, integer, float8, character varying[]);\n",
    ],
    [
      "a drop without arguments of a routine created here",
      "CREATE FUNCTION m(int) RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;\nDROP FUNCTION m;\n",
    ],
    [
      "a sequence and an extension created here",
      "CREATE SEQUENCE q2;\nDROP SEQUENCE q2;\nCREATE EXTENSION pg_trgm;\nDROP EXTENSION pg_trgm;\n",
    ],
  ]) {
    it(`exempts ${what}`, () => {
      assert.deepEqual(change(up).failures, []);
    });
  }

  it("does not exempt an object that is created only after the statement", () => {
    assert.deepEqual(rules(change("DROP TABLE n;\nCREATE TABLE n (a int);").failures), [
      "drop-table",
    ]);
  });

  it("grandfathers the baseline and below: listed, never failing", () => {
    const report = lint({ ...existing, ...pair(2, "old", "DROP TABLE t;") }, { baseline: 2 });
    assert.deepEqual(report.failures, []);
    assert.deepEqual(rules(report.grandfathered), ["drop-table"]);
  });

  it("reads statements inside a DO block and fails dynamic SQL there", () => {
    assert.deepEqual(
      rules(change("DO $$ BEGIN IF true THEN DROP TABLE t; END IF; END $$;").failures),
      ["drop-table"],
    );
    assert.deepEqual(rules(change("DO $$ BEGIN DELETE FROM t; END $$;").failures), ["delete-all"]);
    assert.deepEqual(rules(change("DO $$ BEGIN EXECUTE 'SELECT 1'; END $$;").failures), [
      "unreadable",
    ]);
    assert.deepEqual(rules(change("DO LANGUAGE plperl $$ 1 $$;").failures), ["unreadable"]);
    assert.deepEqual(change("DO $$ BEGIN RAISE NOTICE 'DROP TABLE t'; END $$;").failures, []);
  });

  for (const [what, up] of [
    ["an unterminated string", "SELECT 'open;"],
    [
      "a BEGIN ATOMIC body",
      "CREATE FUNCTION k() RETURNS int LANGUAGE sql BEGIN ATOMIC SELECT 1; END;",
    ],
    ["COPY FROM STDIN", "COPY t FROM STDIN;"],
  ]) {
    it(`fails ${what}, which it cannot read, above the baseline and lists it below`, () => {
      assert.deepEqual(rules(change(up).failures), ["unreadable"]);
      const old = lint({ ...existing, ...pair(2, "old", up) }, { baseline: 2 });
      assert.deepEqual(old.failures, []);
      assert.deepEqual(rules(old.grandfathered), ["unreadable"]);
    });
  }

  it("fails an unreadable down file above the baseline", () => {
    assert.deepEqual(rules(change("SELECT 1;", "DROP TABLE 'open;").failures), ["unreadable"]);
  });
});

const knownRefs = {
  commit: (ref) => ref === "0123abcd" || ref === "89abcdef",
  ancestor: (ref) => ref === "0123abcd" || ref === "refs/tags/v1.2.0",
  tag: (ref) => ref === "v1.2.0" || ref === "v2.0.0",
};

function markerLint(up) {
  return lintMigrations({
    files: new Map(
      Object.entries({ ...existing, ...pair(50, "old", "SELECT 1;"), ...pair(103, "change", up) }),
    ),
    baseline: 102,
    refs: knownRefs,
  });
}

const REVIEW_MARKERS = [
  [
    "M01",
    "-- contract: 0050 the last reader went in 0050\nALTER TABLE raw_object DROP COLUMN http_status;\nALTER TABLE source DROP COLUMN legacy;\n",
    ["drop-column"],
    ["drop-column"],
    [],
  ],
  [
    "M02",
    "-- contract: 0050 reason\nCREATE TABLE seed_t (id int);\nALTER TABLE raw_object DROP COLUMN http_status;\n",
    ["drop-column"],
    [],
    ["marker-unused"],
  ],
  [
    "M03",
    "-- contract: 0103 reason\nALTER TABLE raw_object DROP COLUMN http_status;\n",
    ["drop-column"],
    [],
    [],
  ],
  [
    "M03b",
    "-- contract: 0200 reason\nALTER TABLE raw_object DROP COLUMN http_status;\n",
    ["drop-column"],
    [],
    [],
  ],
  [
    "M03c",
    "-- contract: 0000 reason\nALTER TABLE raw_object DROP COLUMN http_status;\n",
    ["drop-column"],
    [],
    [],
  ],
  [
    "M04",
    "-- contract: 0050\nALTER TABLE raw_object DROP COLUMN http_status;\n",
    ["drop-column"],
    [],
    [],
  ],
  [
    "M05",
    "-- contract: the API stopped reading it\nALTER TABLE raw_object DROP COLUMN http_status;\n",
    ["drop-column"],
    [],
    [],
  ],
  [
    "M05b",
    "-- contract: defaced column nobody reads\nALTER TABLE raw_object DROP COLUMN http_status;\n",
    ["drop-column"],
    [],
    [],
  ],
  [
    "M05c",
    "-- contract: v9.9 not yet released\nALTER TABLE raw_object DROP COLUMN http_status;\n",
    ["drop-column"],
    [],
    [],
  ],
  [
    "M06",
    "-- contract: 0050 reason\nALTER TABLE raw_object ADD COLUMN note text;\n",
    [],
    [],
    ["marker-unused"],
  ],
  [
    "M07",
    "ALTER TABLE raw_object DROP COLUMN http_status; -- contract: 0050 reason\n",
    [],
    ["drop-column"],
    [],
  ],
  [
    "M08",
    "ALTER TABLE raw_object -- contract: 0050 reason\n  DROP COLUMN http_status;\n",
    [],
    ["drop-column"],
    [],
  ],
  [
    "M09",
    "ALTER TABLE raw_object DROP COLUMN http_status;\n-- contract: 0050 reason\nSELECT 1;\n",
    ["drop-column"],
    [],
    ["marker-unused"],
  ],
  [
    "M10",
    "-- contract: 0050 reason\nDO $$ BEGIN ALTER TABLE raw_object DROP COLUMN http_status; DROP TABLE source; TRUNCATE ingest_run; END $$;\n",
    ["drop-column", "drop-table", "truncate"],
    [],
    ["marker-unused"],
  ],
  [
    "M11",
    "/* contract: 0050 reason */\nALTER TABLE raw_object DROP COLUMN http_status;\n",
    ["drop-column"],
    [],
    [],
  ],
  [
    "M12",
    "SELECT 1; -- contract: 0050 reason\nALTER TABLE raw_object DROP COLUMN http_status;\n",
    ["drop-column"],
    [],
    ["marker-unused"],
  ],
  [
    "M13",
    "-- contract: 0050 reason\n\n-- unrelated note\n\nALTER TABLE raw_object DROP COLUMN http_status;\n",
    [],
    ["drop-column"],
    [],
  ],
  [
    "inside DO",
    "DO $$\nBEGIN\n  -- contract: 0050 the last reader went\n  ALTER TABLE raw_object DROP COLUMN http_status;\n  -- contract: v1.2.0 the last writer went\n  DROP TABLE source;\nEND $$;\n",
    [],
    ["drop-column", "drop-table"],
    [],
  ],
  [
    "inside a called body",
    "CREATE FUNCTION tidy() RETURNS void LANGUAGE plpgsql AS $$\nBEGIN\n  -- contract: 0123abcd the reader went\n  TRUNCATE ingest_run;\nEND $$;\n-- contract: 0050 this one does not reach the body\nSELECT tidy();\n",
    [],
    ["truncate"],
    ["marker-unused"],
  ],
];

describe("the contract marker", () => {
  it("is carried by a comment on the line of the statement's semicolon", () => {
    const report = markerLint(
      "ALTER TABLE t DROP COLUMN b; -- contract: v1.2.0 the API stopped reading b\n",
    );
    assert.deepEqual(report.failures, []);
    assert.match(report.contracts[0].message, /contract v1\.2\.0: the API stopped reading b/);
  });

  it("accepts a commit of this repository as the place where the last reader went", () => {
    assert.deepEqual(
      markerLint("-- contract: 0123abcd the reader went\nDROP TABLE t;").failures,
      [],
    );
    const unknown = markerLint("-- contract: 0123abce the reader went\nDROP TABLE t;");
    assert.match(unknown.failures[0].message, /names 0123abce, no commit of this repository/);
    const elsewhere = markerLint("-- contract: 89abcdef the reader went\nDROP TABLE t;");
    assert.deepEqual(rules(elsewhere.failures), ["drop-table"]);
    assert.match(
      elsewhere.failures[0].message,
      /names 89abcdef, a commit that is not an ancestor of HEAD/,
    );
  });

  it("accepts a release tag only when its commit is an ancestor of HEAD", () => {
    assert.deepEqual(markerLint("-- contract: v1.2.0 the reader went\nDROP TABLE t;").failures, []);
    const elsewhere = markerLint("-- contract: v2.0.0 the reader went\nDROP TABLE t;");
    assert.deepEqual(rules(elsewhere.failures), ["drop-table"]);
    assert.match(
      elsewhere.failures[0].message,
      /names v2\.0\.0, a tag that is not an ancestor of HEAD/,
    );
  });

  for (const [id, up, failing, contracts, notes] of REVIEW_MARKERS) {
    it(`${id}: fails ${failing.join(", ") || "nothing"}, accepts ${contracts.join(", ") || "nothing"}`, () => {
      const report = markerLint(up);
      assert.deepEqual(rules(report.failures), failing);
      assert.deepEqual(rules(report.contracts), contracts);
      assert.deepEqual(rules(report.notes), notes);
    });
  }

  it("says why a marker before a DO block does not count", () => {
    const report = markerLint(REVIEW_MARKERS.find(([id]) => id === "M10")[1]);
    assert.match(report.failures[0].message, /each statement carries its own marker/);
    assert.match(report.notes[0].message, /covers none of the statements inside it/);
  });

  it("does not carry over from the statement before", () => {
    const report = change("-- contract: 0001 reason\nSELECT 1;\nDROP TABLE t;");
    assert.deepEqual(rules(report.failures), ["drop-table"]);
    assert.deepEqual(rules(report.notes), ["marker-unused"]);
  });

  for (const [what, marker] of [
    ["without a reason", "-- contract: 0001"],
    ["with a vague reference", "-- contract: soon the reader goes"],
    ["naming this migration", "-- contract: 0002 the reader goes"],
    ["naming a later migration", "-- contract: 0009 the reader goes"],
  ]) {
    it(`fails a marker ${what}`, () => {
      const report = change(`${marker}\nDROP TABLE t;`);
      assert.deepEqual(rules(report.failures), ["drop-table"]);
      assert.match(report.failures[0].message, /contract marker/);
    });
  }
});

describe("rule d: notes that never fail", () => {
  it("notes an index without CONCURRENTLY on an existing table only", () => {
    const report = change(`CREATE INDEX t_a_idx ON t (a);
CREATE UNIQUE INDEX CONCURRENTLY t_b_idx ON t (b);
CREATE TABLE n (a int);
CREATE INDEX n_a_idx ON n (a);`);
    assert.deepEqual(report.failures, []);
    assert.deepEqual(rules(report.notes), ["index-not-concurrent"]);
  });

  it("notes an ALTER of a hypertable an earlier migration created", () => {
    const report = change("ALTER TABLE u SET (timescaledb.enable_columnstore);");
    assert.deepEqual(report.failures, []);
    assert.deepEqual(rules(report.notes), ["hypertable-alter"]);
  });

  it("notes a constraint added to an existing table", () => {
    const report = change("ALTER TABLE t ADD CONSTRAINT t_a_positive CHECK (a > 0) NOT VALID;");
    assert.deepEqual(report.failures, []);
    assert.deepEqual(rules(report.notes), ["constraint-added"]);
  });

  it("notes a DROP without IF EXISTS in a down file", () => {
    const report = change(
      "CREATE TABLE n (a int);",
      "DROP TABLE n;\nDROP TABLE IF EXISTS n;\nALTER TABLE t DROP COLUMN IF EXISTS c, DROP COLUMN d;",
    );
    assert.deepEqual(report.failures, []);
    assert.deepEqual(rules(report.notes), ["down-if-exists", "down-if-exists"]);
  });
});

describe("rule e: the persons guards of 0111 stay", () => {
  const guardRules = (up, down) =>
    change(up, down).failures.filter((result) => result.rule === "persons-guard");

  it("fails a migration that drops, replaces, disables or bypasses a guard, in an up or a down file", () => {
    const cases = [
      "DROP TRIGGER notice_persons_guard ON train_notice;",
      "DROP TRIGGER IF EXISTS cause_map_only_stricter ON public.cause_map;",
      'DROP TRIGGER "cause_code_neutral_fixed_truncate" ON cause_code;',
      "DROP FUNCTION notice_source_persons(text, smallint, text);",
      "DROP FUNCTION IF EXISTS public.cause_map_only_stricter() CASCADE;",
      "CREATE OR REPLACE FUNCTION notice_persons_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;",
      "ALTER TABLE train_notice DISABLE TRIGGER notice_persons_guard;",
      "ALTER TABLE cause_map DISABLE TRIGGER ALL;",
      "ALTER TABLE public.cause_code DISABLE TRIGGER USER;",
      "ALTER TABLE cause_map ENABLE REPLICA TRIGGER cause_map_only_stricter;",
      "SET LOCAL session_replication_role = replica;",
      "SELECT set_config('session_replication_role', 'replica', true);",
      "DO $$ BEGIN EXECUTE 'DROP TRIGGER notice_persons_guard ON train_notice'; END $$;",
      "CREATE FUNCTION helper() RETURNS void LANGUAGE plpgsql AS $$ BEGIN ALTER TABLE cause_map DISABLE TRIGGER ALL; END $$;",
    ];
    for (const statement of cases) {
      assert.equal(guardRules(statement).length, 1, statement);
      assert.equal(guardRules("SELECT 1;", statement).length, 1, `down: ${statement}`);
    }
    const [failure] = guardRules("SELECT 1;\nDROP TRIGGER notice_persons_guard ON train_notice;");
    assert.equal(failure.file, "0002_change.up.sql");
    assert.equal(failure.line, 2);
    assert.match(failure.message, /drops a guard trigger/);
  });

  it("takes no contract marker for it", () => {
    const marked =
      "-- contract: 0001 the guard moves to another table\nDROP TRIGGER notice_persons_guard ON train_notice;";
    assert.equal(guardRules(marked).length, 1);
  });

  it("lets other triggers, other tables and a comment that names a guard pass", () => {
    for (const statement of [
      "DROP TRIGGER other_guard ON t;",
      "ALTER TABLE t DISABLE TRIGGER ALL;",
      "ALTER TABLE cause_map ENABLE ALWAYS TRIGGER cause_map_only_stricter;",
      "-- DROP TRIGGER notice_persons_guard ON train_notice;\nSELECT 1;",
      "CREATE FUNCTION notice_persons_guard_report() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;",
      "DROP TRIGGER notice_persons_guard_log ON t;",
    ]) {
      assert.deepEqual(guardRules(statement), [], statement);
    }
  });

  it("lets only the files named for it change the guards, and names what 0111 creates", () => {
    assert.deepEqual(PERSONS_GUARDS.changedBy, ["0111_notice_persons_guard.down.sql"]);
    const files = readMigrations(join(root, MIGRATIONS_DIR));
    const up = files.get("0111_notice_persons_guard.up.sql");
    const down = files.get("0111_notice_persons_guard.down.sql");
    for (const trigger of PERSONS_GUARDS.triggers) {
      assert.match(up, new RegExp(`CREATE TRIGGER ${trigger} BEFORE`), trigger);
      assert.match(down, new RegExp(`DROP TRIGGER ${trigger} ON`), trigger);
    }
    for (const routine of PERSONS_GUARDS.functions) {
      assert.match(up, new RegExp(`CREATE FUNCTION ${routine}\\(`), routine);
    }
    const created = [...up.matchAll(/CREATE (?:TRIGGER|FUNCTION) (\w+)/g)].map((match) => match[1]);
    assert.deepEqual(
      [...new Set(created)].sort(),
      [...new Set([...PERSONS_GUARDS.triggers, ...PERSONS_GUARDS.functions])].sort(),
    );
    const moved = lint({
      ...pair(111, "notice_persons_guard", "SELECT 1;", down),
      ...pair(112, "later", "SELECT 1;", down),
    });
    assert.deepEqual(
      [...new Set(moved.failures.filter((r) => r.rule === "persons-guard").map((r) => r.file))],
      ["0112_later.down.sql"],
    );
  });
});

describe("rule a: names, pairs and numbers", () => {
  it("passes a complete pair numbered right above the baseline", () => {
    assert.deepEqual(change("SELECT 1;").failures, []);
  });

  it("fails an up file without its down file and the reverse", () => {
    const report = lint({
      ...existing,
      "0002_a.up.sql": "SELECT 1;",
      "0003_b.down.sql": "SELECT 1;",
    });
    assert.deepEqual(
      report.failures.map((failure) => failure.message),
      ["migration 0002 has no down file", "migration 0003 has no up file"],
    );
  });

  for (const name of [
    "0002-change.up.sql",
    "2_change.up.sql",
    "00002_change.up.sql",
    "0002_Change.up.sql",
    "0000_change.up.sql",
    "0002_change.sql",
    "README.md",
  ]) {
    it(`fails a file named ${name}`, () => {
      assert.deepEqual(rules(lint({ ...existing, [name]: "SELECT 1;" }).failures), ["names"]);
    });
  }

  it("fails one number used by two names", () => {
    const report = lint({
      ...existing,
      ...pair(2, "a", "SELECT 1;"),
      ...pair(2, "b", "SELECT 1;"),
    });
    assert.match(report.failures[0].message, /number 0002 is used by a and b/);
  });

  it("fails a gap above the baseline and allows gaps below it", () => {
    assert.deepEqual(rules(lint({ ...existing, ...pair(3, "c", "SELECT 1;") }).failures), [
      "names",
    ]);
    const below = lint(
      { ...existing, ...pair(5, "e", "SELECT 1;"), ...pair(6, "f", "SELECT 1;") },
      { baseline: 5 },
    );
    assert.deepEqual(below.failures, []);
  });

  it("fails a new migration numbered at or below the newest one on the base", () => {
    const files = { ...existing, ...pair(3, "c", "SELECT 1;"), ...pair(2, "late", "SELECT 1;") };
    const base = new Map(
      Object.keys({ ...existing, ...pair(3, "c", "") }).map((name) => [name, "x"]),
    );
    const shas = new Map([...base.keys()].map((name) => [name, "x"]));
    const report = lint(files, { baseline: 3, base, shas });
    assert.deepEqual(rules(report.failures), ["names", "names"]);
    assert.match(report.failures[0].message, /above the base's newest 0003/);
  });
});

describe("rule b: applied migrations are never edited", () => {
  const base = new Map([
    ["0001_existing.up.sql", "aaaa"],
    ["0001_existing.down.sql", "bbbb"],
  ]);

  it("passes files identical to the base", () => {
    assert.deepEqual(lint(existing, { base, shas: base }).failures, []);
  });

  it("fails an edited and a removed file of the base", () => {
    const shas = new Map([["0001_existing.up.sql", "cccc"]]);
    const report = lint(
      { "0001_existing.up.sql": existing["0001_existing.up.sql"] },
      { base, shas },
    );
    assert.deepEqual(report.failures.map((failure) => `${failure.rule} ${failure.file}`).sort(), [
      "applied 0001_existing.down.sql",
      "applied 0001_existing.up.sql",
      "names 0001",
    ]);
  });
});

function git(dir, args) {
  return execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
}

function seededRepo() {
  const dir = mkdtempSync(join(tmpdir(), "gerlines-lint-migrations-"));
  temps.push(dir);
  const migrations = join(dir, MIGRATIONS_DIR);
  mkdirSync(migrations, { recursive: true });
  for (const [name, text] of Object.entries(pair(100, "old", "CREATE TABLE t (a int);\n"))) {
    writeFileSync(join(migrations, name), text);
  }
  git(dir, ["init", "--quiet", "--initial-branch=main"]);
  git(dir, ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "add", "."]);
  git(dir, [
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@example.invalid",
    "commit",
    "--quiet",
    "-m",
    "base",
  ]);
  return { dir, migrations, sha: git(dir, ["rev-parse", "HEAD"]) };
}

const gitAs = (dir, args) =>
  git(dir, ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args]);

function commitAll(dir, message) {
  gitAs(dir, ["add", "-A"]);
  gitAs(dir, ["commit", "--quiet", "--allow-empty", "-m", message]);
  return git(dir, ["rev-parse", "HEAD"]);
}

const publishMain = (dir) => git(dir, ["update-ref", "refs/remotes/origin/main", "HEAD"]);

function writePair(repo, version, name, up) {
  for (const [file, text] of Object.entries(pair(version, name, up))) {
    writeFileSync(join(repo.migrations, file), text);
  }
}

function ciRun(repo, env) {
  let text = "";
  const status = main(["--ci"], {
    root: repo.dir,
    env,
    write: (chunk) => {
      text += chunk;
    },
  });
  return { status, text };
}

function childRun(repo, argv, env) {
  const script = `import { main } from ${JSON.stringify(pathToFileURL(join(root, "scripts/lint-migrations.mjs")).href)};
process.exitCode = main(${JSON.stringify(argv)}, { root: ${JSON.stringify(repo.dir)}, env: ${JSON.stringify(env)} });`;
  return spawnSync(process.execPath, ["--input-type=module", "--eval", script], {
    cwd: repo.dir,
    encoding: "utf8",
  });
}

describe("the base in CI (--ci)", () => {
  function pushedMain() {
    const repo = seededRepo();
    writePair(repo, 102, "on_main", "CREATE TABLE m (a int);\n");
    const main = commitAll(repo.dir, "0102 on main");
    git(repo.dir, ["update-ref", "refs/remotes/origin/main", main]);
    return { ...repo, main };
  }

  it("on a branch compares with the merge base of origin/main, so the branch may fix its own migration after a green push", () => {
    const repo = pushedMain();
    git(repo.dir, ["checkout", "--quiet", "-b", "fix"]);
    writePair(repo, 103, "seed", "CREATE TABLE s (a int);\n");
    const green = commitAll(repo.dir, "0103, pushed and green");
    writePair(repo, 103, "seed", "CREATE TABLE s (a bigint);\n");
    commitAll(repo.dir, "0103 corrected");
    const fixed = ciRun(repo, { CI: "true", MIGRATION_GREEN_BASE: green });
    assert.equal(fixed.status, 0, fixed.text);
    assert.match(fixed.text, /a branch may correct its own unmerged migrations/);
    let old = "";
    const againstGreen = main(["--base", green], {
      root: repo.dir,
      env: {},
      write: (chunk) => {
        old += chunk;
      },
    });
    assert.equal(againstGreen, 1, "the green base of the branch itself refuses the fix");
    assert.match(old, /FAIL 0103_seed\.up\.sql applied/);
    writeFileSync(join(repo.migrations, "0102_on_main.up.sql"), "CREATE TABLE m (a bigint);\n");
    commitAll(repo.dir, "0102 edited on the branch");
    const edited = ciRun(repo, { CI: "true", MIGRATION_GREEN_BASE: green });
    assert.equal(edited.status, 1);
    assert.match(edited.text, /FAIL 0102_on_main\.up\.sql applied: differs/);
  });

  it("on main compares with the green base, else with the push's previous commit", () => {
    const repo = pushedMain();
    writeFileSync(join(repo.migrations, "0100_old.up.sql"), "CREATE TABLE t (a bigint);\n");
    const head = commitAll(repo.dir, "0100 edited on main");
    git(repo.dir, ["update-ref", "refs/remotes/origin/main", head]);
    for (const env of [
      { CI: "true", MIGRATION_GREEN_BASE: repo.main },
      { CI: "true", MIGRATION_GREEN_BASE: "", MIGRATION_PUSH_BEFORE: repo.main },
      { CI: "true", MIGRATION_PUSH_BEFORE: "0".repeat(40), MIGRATION_GREEN_BASE: repo.main },
    ]) {
      const run = ciRun(repo, env);
      assert.equal(run.status, 1, JSON.stringify(env));
      assert.match(run.text, /FAIL 0100_old\.up\.sql applied: differs/);
    }
  });

  const LAST_COMMIT =
    /base HEAD\^1 \(([0-9a-f]{8}), HEAD's first parent: neither a green base nor the push's previous commit, so only the last commit is checked\)/;

  it("on main without either compares with HEAD^1 and says that only the last commit is checked", () => {
    const repo = pushedMain();
    writeFileSync(join(repo.migrations, "0100_old.up.sql"), "CREATE TABLE t (a bigint);\n");
    const head = commitAll(repo.dir, "0100 edited on main");
    git(repo.dir, ["update-ref", "refs/remotes/origin/main", head]);
    for (const env of [
      { CI: "true", MIGRATION_PUSH_BEFORE: "" },
      { CI: "true", MIGRATION_PUSH_BEFORE: "0123456789abcdef0123456789abcdef01234567" },
      { CI: "true", MIGRATION_GREEN_BASE: "0".repeat(40), MIGRATION_PUSH_BEFORE: "0".repeat(40) },
      {},
    ]) {
      const run = ciRun(repo, env);
      assert.equal(run.status, 1, JSON.stringify(env));
      assert.match(run.text, /FAIL 0100_old\.up\.sql applied: differs/);
      assert.equal(LAST_COMMIT.exec(run.text)?.[1], repo.main.slice(0, 8), run.text);
    }
  });

  it("on main without either checks a --no-ff merge made on main with all it brought in", () => {
    const repo = pushedMain();
    git(repo.dir, ["checkout", "--quiet", "-b", "topic"]);
    writePair(repo, 103, "topic", "CREATE TABLE w (a int);\n");
    commitAll(repo.dir, "0103 on the topic branch");
    writeFileSync(join(repo.migrations, "0100_old.up.sql"), "CREATE TABLE t (a bigint);\n");
    commitAll(repo.dir, "0100 edited on the topic branch");
    git(repo.dir, ["checkout", "--quiet", "main"]);
    gitAs(repo.dir, ["merge", "--quiet", "--no-ff", "-m", "Merge the topic", "topic"]);
    publishMain(repo.dir);
    const run = ciRun(repo, { CI: "true", MIGRATION_PUSH_BEFORE: "" });
    assert.equal(run.status, 1, run.text);
    assert.match(run.text, /FAIL 0100_old\.up\.sql applied: differs/);
    assert.equal(LAST_COMMIT.exec(run.text)?.[1], repo.main.slice(0, 8), run.text);
    git(repo.dir, ["reset", "--quiet", "--hard", "HEAD^1"]);
    git(repo.dir, ["checkout", "--quiet", "topic"]);
    git(repo.dir, ["reset", "--quiet", "--hard", "HEAD^1"]);
    git(repo.dir, ["checkout", "--quiet", "main"]);
    gitAs(repo.dir, ["merge", "--quiet", "--no-ff", "-m", "Merge the topic", "topic"]);
    publishMain(repo.dir);
    const added = ciRun(repo, { CI: "true", MIGRATION_PUSH_BEFORE: "" });
    assert.equal(added.status, 0, added.text);
    assert.equal(LAST_COMMIT.exec(added.text)?.[1], repo.main.slice(0, 8), added.text);
  });

  it("a known limit: without either an edit before HEAD^1 passes, after a later commit or a fast-forward", () => {
    const repo = pushedMain();
    writeFileSync(join(repo.migrations, "0100_old.up.sql"), "CREATE TABLE t (a bigint);\n");
    const edit = commitAll(repo.dir, "0100 edited on main");
    writeFileSync(join(repo.dir, "notes.md"), "docs\n");
    git(repo.dir, ["update-ref", "refs/remotes/origin/main", commitAll(repo.dir, "docs only")]);
    const later = ciRun(repo, { CI: "true" });
    assert.equal(later.status, 0, later.text);
    assert.equal(LAST_COMMIT.exec(later.text)?.[1], edit.slice(0, 8), later.text);

    const forward = pushedMain();
    git(forward.dir, ["checkout", "--quiet", "-b", "forward"]);
    writeFileSync(join(forward.migrations, "0100_old.up.sql"), "CREATE TABLE t (a bigint);\n");
    const branchTip = commitAll(forward.dir, "0100 edited on the branch");
    git(forward.dir, ["checkout", "--quiet", "main"]);
    writeFileSync(join(forward.dir, "notes.md"), "docs\n");
    commitAll(forward.dir, "docs on main");
    git(forward.dir, ["checkout", "--quiet", "forward"]);
    gitAs(forward.dir, ["merge", "--quiet", "--no-ff", "-m", "Merge main into the branch", "main"]);
    git(forward.dir, ["checkout", "--quiet", "main"]);
    gitAs(forward.dir, ["merge", "--quiet", "--ff-only", "forward"]);
    publishMain(forward.dir);
    const fastForward = ciRun(forward, { CI: "true" });
    assert.equal(fastForward.status, 0, fastForward.text);
    assert.equal(LAST_COMMIT.exec(fastForward.text)?.[1], branchTip.slice(0, 8), fastForward.text);
  });

  it("treats a detached HEAD at origin/main's tip like main, and any other detached HEAD like a branch", () => {
    const repo = pushedMain();
    writeFileSync(join(repo.migrations, "0100_old.up.sql"), "CREATE TABLE t (a bigint);\n");
    const head = commitAll(repo.dir, "0100 edited on main");
    git(repo.dir, ["update-ref", "refs/remotes/origin/main", head]);
    git(repo.dir, ["checkout", "--quiet", "--detach", head]);
    const tip = ciRun(repo, { CI: "true", MIGRATION_PUSH_BEFORE: "" });
    assert.equal(tip.status, 1, tip.text);
    assert.match(tip.text, /FAIL 0100_old\.up\.sql applied: differs/);
    assert.equal(LAST_COMMIT.exec(tip.text)?.[1], repo.main.slice(0, 8), tip.text);
    git(repo.dir, ["checkout", "--quiet", "--detach", repo.main]);
    const other = ciRun(repo, { CI: "true" });
    assert.equal(other.status, 0, other.text);
    assert.match(other.text, /a branch may correct its own unmerged migrations/);
  });

  it("on the merge commit of a pull request compares with main and ignores the push variables", () => {
    const repo = pushedMain();
    git(repo.dir, ["checkout", "--quiet", "-b", "topic"]);
    writePair(repo, 103, "topic", "CREATE TABLE p (a int);\n");
    const first = commitAll(repo.dir, "0103");
    writePair(repo, 103, "topic", "CREATE TABLE p (a bigint);\n");
    const corrected = commitAll(repo.dir, "0103 corrected");
    const mergeInto = (tip) => {
      git(repo.dir, ["checkout", "--quiet", "--detach", "refs/remotes/origin/main"]);
      gitAs(repo.dir, ["merge", "--quiet", "--no-ff", "-m", "Merge the pull request", tip]);
    };
    mergeInto(corrected);
    git(repo.dir, ["branch", "--quiet", "-D", "main"]);
    const env = { CI: "true", MIGRATION_GREEN_BASE: repo.main, MIGRATION_PUSH_BEFORE: first };
    const fine = ciRun(repo, env);
    assert.equal(fine.status, 0, fine.text);
    assert.match(fine.text, /base origin\/main .*the merge base with main/);
    git(repo.dir, ["checkout", "--quiet", "topic"]);
    writeFileSync(join(repo.migrations, "0100_old.up.sql"), "CREATE TABLE t (a bigint);\n");
    mergeInto(commitAll(repo.dir, "0100 edited in the pull request"));
    const edited = ciRun(repo, env);
    assert.equal(edited.status, 1, edited.text);
    assert.match(edited.text, /FAIL 0100_old\.up\.sql applied: differs/);
  });

  it("in a shallow clone without either says the history must be fetched", () => {
    const repo = pushedMain();
    const dir = mkdtempSync(join(tmpdir(), "gerlines-lint-migrations-"));
    temps.push(dir);
    git(dir, ["clone", "--quiet", "--depth", "1", pathToFileURL(repo.dir).href, "."]);
    const refused = ciRun({ dir }, { CI: "true", MIGRATION_PUSH_BEFORE: "" });
    assert.equal(refused.status, 2, refused.text);
    assert.match(refused.text, /a shallow clone without HEAD's parent/);
    assert.match(refused.text, /fetch the history \(fetch-depth: 0\)/);
    assert.doesNotMatch(refused.text, /HEAD has no parent/);
  });

  it("on main with neither and no parent refuses to compare HEAD with itself when HEAD has migrations", () => {
    const repo = seededRepo();
    git(repo.dir, ["update-ref", "refs/remotes/origin/main", repo.sha]);
    const refused = ciRun(repo, { CI: "true", MIGRATION_PUSH_BEFORE: "" });
    assert.equal(refused.status, 2);
    assert.match(
      refused.text,
      /HEAD has no parent, so the lint would compare HEAD with itself, and HEAD has files in packages\/db\/migrations/,
    );
    const outside = ciRun(repo, {});
    assert.equal(outside.status, 0, "outside CI the same state is not refused");
    assert.match(outside.text, /HEAD itself: HEAD has no parent/);
  });

  it("keeps git's stderr out of the log for an unknown previous commit", () => {
    const repo = pushedMain();
    const run = childRun(repo, ["--ci"], {
      CI: "true",
      MIGRATION_PUSH_BEFORE: "0123456789abcdef0123456789abcdef01234567",
    });
    assert.equal(run.status, 0, run.stdout);
    assert.equal(run.stderr, "");
  });
});

describe("the command on a git repository", () => {
  it("compares with the base commit: an edit fails, a new pair passes, an unknown base is a usage error", () => {
    const repo = seededRepo();
    let text = "";
    const write = (chunk) => {
      text += chunk;
    };
    const run = (argv) => main(argv, { root: repo.dir, env: {}, write });
    assert.equal(run(["--base", repo.sha]), 0);
    for (const [name, sql] of Object.entries(
      pair(BASELINE + 1, "new", "CREATE TABLE n (a int);\n"),
    )) {
      writeFileSync(join(repo.migrations, name), sql);
    }
    assert.equal(run(["--base", "main"]), 0, text);
    writeFileSync(join(repo.migrations, "0100_old.up.sql"), "CREATE TABLE t (a bigint);\n");
    text = "";
    assert.equal(run(["--base", repo.sha]), 1);
    assert.match(text, /FAIL 0100_old\.up\.sql applied: differs from the comparison base/);
    assert.equal(run(["--base", "no-such-ref"]), 2);
    assert.equal(run(["--base"]), 2);
  });

  it("checks a marker's commit and release tag in the repository", () => {
    const repo = seededRepo();
    git(repo.dir, ["tag", "v0.1"]);
    const run = (marker) => {
      writePair(repo, 102, "change", `${marker}\nDROP TABLE t;\n`);
      let text = "";
      const status = main(["--base", repo.sha], {
        root: repo.dir,
        env: {},
        write: (chunk) => {
          text += chunk;
        },
      });
      return { status, text };
    };
    assert.equal(run(`-- contract: ${repo.sha.slice(0, 8)} the reader went`).status, 0);
    assert.equal(run("-- contract: v0.1 the reader went").status, 0);
    assert.equal(run("-- contract: 0100 the reader went").status, 0);
    const commit = run("-- contract: defaced the reader went");
    assert.equal(commit.status, 1);
    assert.match(commit.text, /names defaced, no commit of this repository/);
    assert.match(
      run("-- contract: v9.9 the reader went").text,
      /names v9\.9, no tag of this repository/,
    );
    git(repo.dir, ["checkout", "--quiet", "-b", "elsewhere"]);
    const elsewhere = commitAll(repo.dir, "a commit on another branch").slice(0, 8);
    git(repo.dir, ["tag", "v9.0.0"]);
    gitAs(repo.dir, ["tag", "-a", "-m", "annotated on another branch", "v9.1.0"]);
    git(repo.dir, ["checkout", "--quiet", "main"]);
    gitAs(repo.dir, ["tag", "-a", "-m", "annotated on main", "v0.2.0"]);
    const outside = run(`-- contract: ${elsewhere} the reader went`);
    assert.equal(outside.status, 1);
    assert.match(
      outside.text,
      new RegExp(`names ${elsewhere}, a commit that is not an ancestor of HEAD`),
    );
    for (const tag of ["v9.0.0", "v9.1.0"]) {
      const tagged = run(`-- contract: ${tag} the reader went`);
      assert.equal(tagged.status, 1, tag);
      assert.match(tagged.text, new RegExp(`names ${tag}, a tag that is not an ancestor of HEAD`));
    }
    assert.equal(run("-- contract: v0.2.0 the reader went").status, 0);
  });

  it("keeps git's stderr out of the log for a marker that names no commit", () => {
    const repo = seededRepo();
    writePair(repo, 102, "change", "-- contract: defaced the reader went\nDROP TABLE t;\n");
    const run = childRun(repo, ["--base", repo.sha], {});
    assert.equal(run.status, 1);
    assert.match(run.stdout, /names defaced, no commit of this repository/);
    assert.equal(run.stderr, "");
  });

  it("hashes the bytes git stores for the base", () => {
    const repo = seededRepo();
    const listing = baseListing(repo.dir, repo.sha);
    const shas = blobShas(repo.dir, repo.migrations, [...listing.keys()]);
    assert.deepEqual(shas, listing);
  });
});

describe("the repository's migrations", () => {
  it("pass against HEAD, list what the baseline grandfathers and take well under two seconds", () => {
    const started = performance.now();
    const dir = join(root, MIGRATIONS_DIR);
    const files = readMigrations(dir);
    const head = git(root, ["rev-parse", "HEAD"]);
    const base = baseListing(root, head);
    const report = lintMigrations({ files, base, shas: blobShas(root, dir, [...files.keys()]) });
    const ms = performance.now() - started;
    assert.deepEqual(report.failures, []);
    assert.ok(ms < 2000, `${ms} ms`);
    const old = report.grandfathered.filter((result) => result.rule in FAILING_RULES);
    assert.ok(
      old.some(
        (result) => result.file === "0041_realtime_live.up.sql" && result.rule === "drop-table",
      ),
    );
    assert.ok(
      report.grandfathered.every((result) => result.rule in { ...FAILING_RULES, ...NOTE_RULES }),
    );
    assert.match(formatReport(report), /grandfathered \(0001 to 0101, listed, never failing\)/);
  });
});

const REVIEW_CAUGHT = [
  [
    "C01",
    "ALTER TABLE raw_object\n  DROP -- the old one\n  /* really */ COLUMN\n  http_status;\n",
    ["drop-column"],
  ],
  [
    "C02",
    "DO $$\nBEGIN\n  ALTER TABLE raw_object DROP COLUMN http_status;\nEND\n$$;\n",
    ["drop-column"],
  ],
  [
    "C02b",
    "DO $body$ BEGIN IF true THEN ALTER TABLE public.raw_object DROP COLUMN http_status; END IF; END $body$ LANGUAGE plpgsql;\n",
    ["drop-column"],
  ],
  [
    "C03",
    "DO $$ BEGIN EXECUTE 'ALTER TABLE raw_object DROP COLUMN http_status'; END $$;\n",
    ["unreadable"],
  ],
  [
    "C03b",
    "DO $$ BEGIN EXECUTE format('ALTER TABLE %I DROP COLUMN %I', 'raw_object', 'http_status'); END $$;\n",
    ["unreadable"],
  ],
  [
    "C03c",
    "CREATE FUNCTION seed_tmp() RETURNS void LANGUAGE plpgsql AS $$ BEGIN ALTER TABLE raw_object DROP COLUMN http_status; END $$;\nSELECT seed_tmp();\nDROP FUNCTION seed_tmp();\n",
    ["drop-column"],
  ],
  [
    "C03d",
    "CREATE FUNCTION seed_tmp() RETURNS void LANGUAGE plpgsql AS $$ BEGIN EXECUTE 'DROP TABLE raw_object'; END $$;\nSELECT seed_tmp();\n",
    ["unreadable"],
  ],
  [
    "C03e",
    "CREATE PROCEDURE seed_p() LANGUAGE sql AS $$ TRUNCATE raw_object $$;\nCALL seed_p();\n",
    ["truncate"],
  ],
  ["C04", 'ALTER TABLE "public"."raw_object" DROP COLUMN "http_status";\n', ["drop-column"]],
  [
    "C04b",
    "ALTER TABLE IF EXISTS ONLY public.raw_object DROP COLUMN IF EXISTS http_status CASCADE;\n",
    ["drop-column"],
  ],
  ["C04c", "ALTER TABLE raw_object DROP http_status;\n", ["drop-column"]],
  [
    "C04d",
    "ALTER TABLE raw_object ADD COLUMN note text, DROP COLUMN http_status;\n",
    ["drop-column"],
  ],
  [
    "C05",
    "ALTER TABLE raw_object ALTER COLUMN http_status SET DATA TYPE bigint;\n",
    ["column-type"],
  ],
  [
    "C05b",
    "ALTER TABLE raw_object ALTER http_status TYPE text USING http_status::text;\n",
    ["column-type"],
  ],
  ["C06", "ALTER TABLE raw_object RENAME TO raw_object_v2;\n", ["rename-table"]],
  ["C06b", "ALTER TABLE raw_object RENAME COLUMN http_status TO status_code;\n", ["rename-column"]],
  ["C06c", "ALTER TABLE raw_object RENAME http_status TO status_code;\n", ["rename-column"]],
  ["C06d", "ALTER TYPE source_kind RENAME VALUE 'feed' TO 'stream';\n", ["alter-object"]],
  ["C06e", "ALTER TYPE source_kind RENAME TO source_kind_v2;\n", ["alter-object"]],
  ["C06f", "ALTER VIEW land_day RENAME TO land_day_v2;\n", ["rename-table"]],
  ["C06g", "ALTER FUNCTION stat_delay(integer) RENAME TO stat_delay_v2;\n", ["alter-object"]],
  ["C06h", "ALTER TYPE some_composite DROP ATTRIBUTE a;\n", ["alter-object"]],
  ["C07", "ALTER TABLE raw_object ADD COLUMN checked_by text NOT NULL;\n", ["not-null-column"]],
  ["C08", "ALTER TABLE raw_object ALTER COLUMN http_status SET NOT NULL;\n", ["set-not-null"]],
  ["C09", "TRUNCATE raw_object;\n", ["truncate"]],
  ["C09b", "TRUNCATE TABLE ONLY raw_object, source CASCADE;\n", ["truncate"]],
  ["C10", "DELETE FROM raw_object;\n", ["delete-all"]],
  ["C10b", "UPDATE raw_object SET http_status = NULL;\n", ["update-all"]],
  ["C10c", "DELETE FROM raw_object USING source;\n", ["delete-all"]],
  [
    "C10d",
    "WITH gone AS (DELETE FROM raw_object RETURNING 1) SELECT count(*) FROM gone;\n",
    ["delete-all"],
  ],
  ["C10e", "DO $$ BEGIN DELETE FROM raw_object; END $$;\n", ["delete-all"]],
  ["C10f", "DO $$ BEGIN UPDATE raw_object SET http_status = NULL; END $$;\n", ["update-all"]],
  ["C11", "DROP EXTENSION postgis CASCADE;\n", ["drop-extension"]],
  ["C11b", "DROP SEQUENCE raw_object_id_seq;\n", ["drop-sequence"]],
  ["C11c", "ALTER TABLE ingest_run ALTER COLUMN id DROP IDENTITY;\n", ["alter-column-drop"]],
  ["C13", "SELECT drop_chunks('raw_object', older_than => INTERVAL '1 year');\n", ["drop-chunks"]],
  ["C13b", "SELECT public.drop_chunks('raw_object', INTERVAL '1 year');\n", ["drop-chunks"]],
  ["C13c", "SELECT \"drop_chunks\"('raw_object', INTERVAL '1 year');\n", ["drop-chunks"]],
  [
    "C13d",
    "SELECT add_retention_policy('raw_object', INTERVAL '30 days');\n",
    ["retention-policy"],
  ],
  [
    "C14e",
    "ALTER TABLE raw_object ADD COLUMN level int CHECK (level IS NOT NULL);\n",
    ["checked-column"],
  ],
];

const REVIEW_NOTED = [
  ["C13e", "SELECT remove_retention_policy('raw_object');\n", []],
  [
    "C14",
    "ALTER TABLE raw_object ADD CONSTRAINT raw_object_status_range CHECK (http_status < 600);\n",
    ["constraint-added"],
  ],
  [
    "C14b",
    "ALTER TABLE raw_object ADD CONSTRAINT raw_object_status_unique UNIQUE (http_status);\n",
    ["constraint-added"],
  ],
  [
    "C14c",
    "CREATE UNIQUE INDEX raw_object_status_unique ON raw_object (http_status);\n",
    ["index-not-concurrent"],
  ],
  [
    "C14d",
    "ALTER TABLE raw_object ADD CONSTRAINT raw_object_status_range CHECK (http_status < 600) NOT VALID;\n",
    ["constraint-added"],
  ],
];

const REVIEW_SILENT = [
  ["N01", "ALTER TABLE raw_object DROP CONSTRAINT raw_object_http_status_check;\n"],
  ["N02", "ALTER TABLE raw_object ALTER COLUMN http_status DROP DEFAULT;\n"],
  ["N03", "ALTER TABLE raw_object ALTER COLUMN http_status DROP NOT NULL;\n"],
  ["N04", "DROP INDEX IF EXISTS raw_object_http_status_idx;\n"],
  ["N05", "DROP TRIGGER raw_object_touch ON raw_object;\n"],
  ["N06", "ALTER TABLE raw_object RENAME CONSTRAINT a_check TO b_check;\n"],
  [
    "N07",
    "INSERT INTO seed_note (body) VALUES ('DROP TABLE raw_object; DELETE FROM source; TRUNCATE x');\n",
  ],
  ["N08", "-- DROP TABLE raw_object;\n/* TRUNCATE raw_object; DELETE FROM source; */\nSELECT 1;\n"],
  ["N09", "ALTER TABLE raw_object ADD COLUMN drop_reason text;\n"],
  ["N09b", 'ALTER TABLE raw_object ADD COLUMN "drop" text;\n'],
  [
    "N10",
    "CREATE TABLE seed_t (id int, a text);\nALTER TABLE seed_t DROP COLUMN a;\nALTER TABLE seed_t ALTER COLUMN id SET NOT NULL;\nALTER TABLE seed_t ALTER COLUMN id TYPE bigint;\nTRUNCATE seed_t;\nDELETE FROM seed_t;\nDROP TABLE seed_t;\n",
  ],
  [
    "N10c",
    "CREATE VIEW seed_v AS SELECT 1 AS a;\nDROP VIEW seed_v;\nCREATE VIEW seed_v AS SELECT 2 AS a;\n",
  ],
  ["N11", "ALTER TABLE raw_object ADD COLUMN tries int NOT NULL DEFAULT 0;\n"],
  ["N13", "DELETE FROM raw_object WHERE http_status IS NULL;\n"],
  ["N14", "UPDATE raw_object SET http_status = 200 WHERE http_status IS NULL;\n"],
  ["N17", "COMMENT ON COLUMN raw_object.http_status IS 'drop me later';\n"],
  [
    "N18",
    "CREATE OR REPLACE FUNCTION seed_f() RETURNS void LANGUAGE sql AS $$ DELETE FROM raw_object $$;\n",
  ],
  ["N19", "ALTER TABLE raw_object ALTER COLUMN http_status SET DEFAULT 0;\n"],
];

describe("seeded cases", () => {
  for (const [id, up, expected] of REVIEW_CAUGHT) {
    it(`${id} fails with ${expected.join(", ")}`, () => {
      assert.deepEqual(rules(change(up).failures), expected);
    });
  }

  for (const [id, up, expected] of REVIEW_NOTED) {
    it(`${id} passes${expected.length ? ` with the note ${expected.join(", ")}` : ""}`, () => {
      const report = change(up);
      assert.deepEqual(report.failures, []);
      assert.deepEqual(rules(report.notes), expected);
    });
  }

  for (const [id, up] of REVIEW_SILENT) {
    it(`${id} stays silent`, () => {
      const report = change(up);
      assert.deepEqual(report.failures, []);
      assert.deepEqual(report.notes, []);
    });
  }

  it("reads a routine called twice once per call, and a routine that calls itself once", () => {
    const report =
      change(`CREATE FUNCTION again() RETURNS void LANGUAGE plpgsql AS $$ BEGIN PERFORM again(); DELETE FROM t; END $$;
SELECT again();`);
    assert.deepEqual(rules(report.failures), ["delete-all"]);
  });

  it("fails a called routine in a language it cannot read", () => {
    const report = change(`CREATE FUNCTION c_side() RETURNS void LANGUAGE c AS 'lib', 'sym';
SELECT c_side();`);
    assert.deepEqual(rules(report.failures), ["unreadable"]);
  });
});
