import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { deflateRawSync, gzipSync } from "node:zlib";
import {
  checkBytes,
  checkIrisXml,
  checkJson,
  checkSource,
  INVENTED_DAILY,
  run,
  selected,
  zipEntries,
} from "./check-fixture-persons.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const script = join(root, "scripts", "check-fixture-persons.mjs");
const temps = [];
after(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

const MADE_UP_STOP = "1234567890123456789-2601011200-3";
const INVENTED_STOP = "9999000000000000001-2601011200-3";
const INVENTED = {
  stop: INVENTED_STOP,
  messageId: "invented-message-1",
  second: "12:00:00.000",
  train: "991234",
  extraEvent: ' l="RE942" ppth="Beispielstadt Hbf|Musterstadt Nord"',
};

function answer({
  stop = MADE_UP_STOP,
  code = ' c="7"',
  messageId = "111-222",
  second = "12:00:31.417",
  train = "12345",
  display = "",
  extraEvent = "",
  extraMessage = "",
}) {
  const tts = second === null ? "" : ` ts-tts="26-01-01 ${second}"`;
  return [
    '<timetable station="Beispielstadt" eva="1234567">',
    `<s id="${stop}" eva="1234567">`,
    `    <ar ct="2601011210"${display}${extraEvent}>`,
    `        <m id="${messageId}" t="d"${code} ts="2601011200"${tts}/>`,
    extraMessage,
    "    </ar>",
    `    <tl c="ICE" n="${train}"/>`,
    "</s>",
    "</timetable>",
  ].join("\n");
}

const fieldsOf = (findings) => findings.map((finding) => finding.field).sort();

describe("IRIS answers, read with the project's XML parser and the notice parser's rule", () => {
  it("fails a persons code beside a real stop id, train number, message id and time", () => {
    assert.deepEqual(fieldsOf(checkIrisXml(answer({ display: ' fb="ICE 12345"' }))), [
      "message id",
      "message time (ts-tts)",
      "stop id",
      "train number (fb)",
      "train number (tl n)",
    ]);
  });

  it("passes a persons code on an invented stop", () => {
    assert.deepEqual(checkIrisXml(answer({ ...INVENTED, display: ' fb="ICE 991234"' })), []);
  });

  it("reads attributes as the parser does: spaces around =, character references", () => {
    for (const code of [' c = "7"', ' c="&#55;"', ' c = "13"', ' c="150"']) {
      assert.ok(fieldsOf(checkIrisXml(answer({ code }))).includes("stop id"), code);
    }
    const police = answer({ code: ' cat = "POLIZEIEINSATZ"' }).replace('t="d"', 't = "h"');
    assert.ok(fieldsOf(checkIrisXml(police)).includes("stop id"));
    assert.deepEqual(checkIrisXml(answer({ code: ' c="43"' })), []);
    assert.deepEqual(checkIrisXml(answer({ code: ' c="2000"' }).replace('t="d"', 't="f"')), []);
  });

  it("fails an answer it cannot read", () => {
    assert.match(checkIrisXml("<timetable><s id='1'></timetable>")[0]?.rule ?? "", /unreadable/);
  });

  it("wants the strict markers: no wrapped real id, no missing message second", () => {
    assert.deepEqual(
      fieldsOf(checkIrisXml(answer({ ...INVENTED, messageId: "invented--111-222" }))),
      ["message id"],
    );
    assert.deepEqual(fieldsOf(checkIrisXml(answer({ ...INVENTED, second: null }))), [
      "message time (ts-tts missing)",
    ]);
  });

  it("fails a real line, a display without a space, a real path and a real wing or transition", () => {
    const cases = [
      [' l="RE5"', "line (l)"],
      [' l="RE942" fb="ICE12345"', "train number (fb)"],
      [' l="RE942" ppth="Hauptstadt Hbf"', "path (ppth)"],
      [` l="RE942" wings="1234567890123456789-2601011200"`, "trip reference (wings)"],
      [` l="RE942" tra="1234567890123456789-2601011200"`, "trip reference (tra)"],
    ];
    for (const [extraEvent, field] of cases) {
      assert.deepEqual(fieldsOf(checkIrisXml(answer({ ...INVENTED, extraEvent }))), [field], field);
    }
    assert.deepEqual(
      checkIrisXml(answer({ ...INVENTED, extraEvent: ' l="RE942" fb="RE942"' })),
      [],
    );
  });

  it("wants a harmless HIM message on a persons stop invented too, and fails a plan row of an invented stop with a real train", () => {
    const him = (id, second) =>
      `        <m id="${id}" t="h" cat="BAUARBEITEN" from="2512010000" to="2602010000" ts="2512010000" ts-tts="25-12-01 ${second}"/>`;
    assert.deepEqual(
      fieldsOf(
        checkIrisXml(answer({ ...INVENTED, extraMessage: him("aaaa-bbbb", "00:00:17.123") })),
      ),
      ["message id", "message time (ts-tts)"],
    );
    assert.deepEqual(
      checkIrisXml(
        answer({ ...INVENTED, extraMessage: him("invented-message-2", "00:00:00.000") }),
      ),
      [],
    );
    const plan = `<timetable station="Beispielstadt"><s id="${INVENTED_STOP}"><tl c="IC" n="12345"/><dp pt="2601011215" fb="IC 12345"/></s></timetable>`;
    assert.deepEqual(fieldsOf(checkIrisXml(plan)), ["train number (fb)", "train number (tl n)"]);
  });

  it("keeps the invented daily id above the signed 64-bit range", () => {
    assert.ok(BigInt("9999000000000000000") > 2n ** 63n - 1n);
    assert.match("-9999000000000000012", INVENTED_DAILY);
    assert.doesNotMatch("999900000000000001", INVENTED_DAILY);
  });
});

describe("JSON", () => {
  const trip = (message, overrides = {}) => ({
    entityId: "1234567890123456789-2601011200",
    trainNumber: "12345",
    stops: [{ messages: [message] }],
    ...overrides,
  });
  const delay = { id: "111-222", kind: "d", code: 7, category: null, timestamp: 1767265200 };

  it("fails a persons message under a real trip and train, also without a timestamp field", () => {
    assert.deepEqual(fieldsOf(checkJson([trip(delay)])), ["entityId", "id", "trainNumber"]);
    const { timestamp: _, ...bare } = delay;
    assert.deepEqual(fieldsOf(checkJson([trip(bare)])), ["entityId", "id", "trainNumber"]);
  });

  it("finds the neutral code in any field, a GTFS-RT persons cause and a persons text", () => {
    for (const value of [
      { causeCode: "external.emergency", stopKey: MADE_UP_STOP },
      { cause_code: "external.emergency", stop_key: MADE_UP_STOP },
      { reasons: ["external.emergency"], stopId: MADE_UP_STOP },
      { cause: "POLICE_ACTIVITY", tripId: "1234567890123456789-2601011200" },
      { text: "Notarzteinsatz auf der Strecke", train: { number: 12345 } },
    ]) {
      assert.ok(checkJson(value).length > 0, JSON.stringify(Object.keys(value)));
    }
  });

  it("checks the persons object's own times for whole minutes", () => {
    assert.deepEqual(
      fieldsOf(checkJson({ causeCode: "external.emergency", issuedAt: "2026-01-01T12:00:31Z" })),
      ["time (issuedAt)"],
    );
    assert.deepEqual(
      checkJson({ causeCode: "external.emergency", issuedAt: "2030-01-01T12:00:00Z" }),
      [],
    );
  });

  it("reads IRIS XML held in a string", () => {
    assert.deepEqual(fieldsOf(checkJson({ payload: answer({}) })).length, 4);
  });

  it("passes an invented trip and a harmless message", () => {
    assert.deepEqual(
      checkJson([
        trip(
          { ...delay, id: "invented-message-1" },
          { entityId: "9999000000000000001-2601011200", trainNumber: "991234" },
        ),
      ]),
      [],
    );
    assert.deepEqual(checkJson([trip({ ...delay, code: 43 })]), []);
  });

  it("fails closed on a file it cannot parse, and on each bad JSON line", () => {
    assert.match(checkBytes("a/fixtures/x.json", Buffer.from("{"))[0]?.rule ?? "", /unreadable/);
    const lines = `${JSON.stringify({ ok: 1 })}\n{\n`;
    assert.deepEqual(
      checkBytes("a/fixtures/x.jsonl", Buffer.from(lines)).map((finding) => finding.line),
      [2],
    );
    assert.match(
      checkBytes("a/fixtures/x.pb", Buffer.from("not a feed"))[0]?.rule ?? "",
      /unreadable/,
    );
  });
});

describe("archives and test sources", () => {
  it("opens a gzip file and a zip archive", () => {
    assert.ok(checkBytes("a/fixtures/x.xml.gz", gzipSync(answer({}))).length > 0);
    const data = Buffer.from(answer({}));
    const deflated = deflateRawSync(data);
    const name = Buffer.from("x.xml");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(deflated.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(deflated.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    const centralAt = local.length + name.length + deflated.length;
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(1, 10);
    end.writeUInt32LE(central.length + name.length, 12);
    end.writeUInt32LE(centralAt, 16);
    const zip = Buffer.concat([local, name, deflated, central, name, end]);
    assert.equal(zipEntries(zip)[0]?.name, "x.xml");
    assert.ok(checkBytes("a/fixtures/x.zip", zip).some((f) => f.field.startsWith("x.xml: ")));
  });

  it("reads fixture folders of every usual name and test sources", () => {
    for (const path of [
      "a/fixtures/x.json",
      "a/fixture/x.json",
      "a/__fixtures__/x.json",
      "a/test-vectors/x.json",
      "a/testdata/x.json",
      "a/golden/x.json",
      "src/x.test.ts",
      "src/x.test-support.ts",
      "e2e/x.spec.ts",
      "apps/web/e2e/mocks/x.json",
      "a/mocks/x.ts",
      "a/data/x.json",
      "a/tests/helpers.ts",
      "pipelines/x/tests/test_x.py",
      "pipelines/x/src/x_test.py",
    ]) {
      assert.equal(selected(path), true, path);
    }
    assert.equal(selected("src/x.ts"), false);
    assert.equal(selected("scripts/check-fixture-persons.test.mjs"), false);
  });

  it("fails a persons value in a test source's object literal beside a real train, id or time", () => {
    const source = `const row = { causeCode: "external.emergency", trainNumber: "12345", stopKey: "${MADE_UP_STOP}", at: "2026-01-01T12:00:31Z" };`;
    assert.deepEqual(fieldsOf(checkSource(source)), [
      "IRIS id",
      "time off a whole minute",
      "train number",
    ]);
    assert.deepEqual(
      checkSource(`const row = { causeCode: "external.emergency", trainNumber: "991234" };`),
      [],
    );
  });

  it("reads an inline answer with templates as unknown, so a persons stop needs an invented id", () => {
    const source =
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the test source under check is a template literal
      'const answer = (code) => `<timetable><s id="1234567890123456789-2601011200-3"><ar><m id="${id}" t="d" c="${code}" ts="2601011200" ts-tts="26-01-01 12:00:00.000"/></ar></s></timetable>`;';
    assert.deepEqual(fieldsOf(checkSource(source)), ["stop id"]);
    assert.deepEqual(checkSource(source.replace("1234567890123456789", "9999000000000000001")), []);
  });
});

describe("values a first version let through", () => {
  it("reads a GTFS-RT shaped alert in JSON with the alert rule", () => {
    const alert = {
      id: "real-alert-17",
      alert: {
        cause: "POLICE_ACTIVITY",
        activePeriod: [{ start: 1767265231, end: 1767268800 }],
        informedEntity: [{ trip: { tripId: "1234567-real" }, stopId: "de:1:2" }],
      },
    };
    assert.deepEqual(fieldsOf(checkJson(alert)), [
      "id",
      "selector (stopId)",
      "selector (tripId)",
      "time (start)",
    ]);
    const invented = {
      id: "invented-alert-1",
      alert: {
        cause: "POLICE_ACTIVITY",
        activePeriod: [{ start: 1893456000, end: 1893459600 }],
        informedEntity: [{ trip: { tripId: "invented-trip-1-1" }, stopId: "invented-stop-1" }],
      },
    };
    assert.deepEqual(checkJson(invented), []);
  });

  it("fails a real messageId beside a persons cause, and a persons message outside any stop", () => {
    assert.deepEqual(
      fieldsOf(checkJson({ causeCode: "external.emergency", messageId: "111-222" })),
      ["message id (messageId)"],
    );
    const loose =
      '<timetable station="Beispielstadt"><m id="111-222" t="d" c="7" ts="2601011200" ts-tts="26-01-01 12:00:31.417"/></timetable>';
    assert.deepEqual(fieldsOf(checkIrisXml(loose)), ["message id", "message time (ts-tts)"]);
    assert.deepEqual(
      fieldsOf(checkSource('const m = `<m id="111-222" t="d" c="7" ts="2601011200"/>`;')),
      ["message id", "message time (ts-tts missing)"],
    );
  });

  it("names only the kind of error for a file it cannot read, never the input", () => {
    const [finding] = checkBytes("a/fixtures/x.json", Buffer.from('{"stop": 1234567890123456789-'));
    assert.equal(finding?.rule, "unreadable (SyntaxError)");
    const [xml] = checkIrisXml('<timetable><s id="1234567890123456789-2601011200-3"></timetable>');
    assert.equal(xml?.rule, "unreadable IRIS XML (XmlError)");
  });

  it("reads the first file named on the command line", () => {
    const dir = mkdtempSync(join(tmpdir(), "fixture-persons-named-"));
    temps.push(dir);
    const file = join(dir, "answer.xml");
    writeFileSync(file, answer({}));
    const result = spawnSync(process.execPath, [script, file], { encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.match(result.stdout, /answer\.xml:1 persons code beside a real value: stop id/);
  });
});

describe("the command", () => {
  it("passes on every tracked fixture and test source of this repository", () => {
    const { files, findings } = run(root);
    assert.ok(files > 500, `only ${files} files`);
    assert.deepEqual(findings, []);
  });

  it("fails with the file, line and field, prints none of the values, and reads a folder with --tree", () => {
    const dir = mkdtempSync(join(tmpdir(), "fixture-persons-"));
    temps.push(dir);
    mkdirSync(join(dir, "fixtures"));
    writeFileSync(join(dir, "fixtures", "answer.xml"), answer({}));
    const result = spawnSync(process.execPath, [script, "--tree", dir], { encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.match(
      result.stdout,
      /fixtures\/answer\.xml:1 persons code beside a real value: stop id/,
    );
    for (const value of ["1234567890123456789", "12345", "111-222", "12:00:31"]) {
      assert.equal(result.stdout.includes(value), false, value);
    }
  });
});
