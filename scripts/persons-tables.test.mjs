import assert from "node:assert/strict";
import { dirname } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  ALERT_TABLES,
  filesNaming,
  NOTICE_TABLES,
  sourceTexts,
} from "../packages/config/src/persons-tables.ts";

// Rule 1 of docs/signals.md for the repository's scripts: none reads a table that holds an alert text or a notice as
// stored. The migration lint names the notice table only in the list of guarded tables and reads no row.
const SCRIPTS = dirname(fileURLToPath(import.meta.url));

describe("tables behind the persons rule", () => {
  it("are read by no script", () => {
    assert.ok(sourceTexts(SCRIPTS).length > 20);
    assert.deepEqual(filesNaming(SCRIPTS, ALERT_TABLES), []);
    assert.deepEqual(filesNaming(SCRIPTS, NOTICE_TABLES, ["lint-migrations.mjs"]), []);
  });
});
