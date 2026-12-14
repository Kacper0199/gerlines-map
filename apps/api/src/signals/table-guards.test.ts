import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Rule 1 of docs/signals.md for the tables no view guards. `alert_message` keeps every alert text as the feed gave
 * it, persons texts included, and `alert_scope` its trains and places: nothing in the API may read them until a view
 * exists that shows a text only for an alert classified as harmless. The notice tables are read in this folder only,
 * where the rule-2 tests read every query.
 */
const SOURCE_ROOT = new URL("../", import.meta.url);
const ALERT_TABLES = /\balert_(?:message|scope)\b|\bAlert(?:Message|Scope)\b/;
const NOTICE_TABLES = /\btrain_notice\w*|\bnotice_link\w*/;

function sourceFiles(folder: URL, prefix = ""): { path: string; text: string }[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = `${prefix}${entry.name}`;
    if (entry.isDirectory()) return sourceFiles(new URL(`${entry.name}/`, folder), `${path}/`);
    if (!/\.(?:ts|sql)$/.test(entry.name) || /\.test\.ts$/.test(entry.name)) return [];
    return [{ path, text: readFileSync(new URL(entry.name, folder), "utf8") }];
  });
}

const naming = (pattern: RegExp, files: readonly { path: string; text: string }[]) =>
  files.filter((file) => pattern.test(file.text)).map((file) => file.path);

describe("tables the API may not read", () => {
  const files = sourceFiles(SOURCE_ROOT);

  it("reads the whole source tree of the API", () => {
    expect(files.length).toBeGreaterThan(150);
    expect(files.map((file) => file.path)).toEqual(
      expect.arrayContaining(["signals/store.ts", "boards/service.ts", "server.ts"]),
    );
  });

  it("names the alert tables nowhere: alert texts are read only through a view that shows harmless ones", () => {
    expect(naming(ALERT_TABLES, files)).toEqual([]);
  });

  it("sees a query, a typed table read and a type that name an alert table", () => {
    for (const text of [
      "sql`SELECT header_text FROM alert_message WHERE source_id = $1`",
      'db.selectFrom("alert_scope").select("stop_place_id")',
      "sql`SELECT 1 FROM public.alert_scope s JOIN alert_message m USING (alert_key)`",
      'type Row = Selectable<DB["alert_message"]>;',
      "import type { AlertMessage } from '@gerlines/db';",
    ]) {
      expect(naming(ALERT_TABLES, [{ path: "probe.ts", text }]), text).toEqual(["probe.ts"]);
    }
    for (const text of [
      "const alert_messages = 1;",
      "// the alert scopes of a feed",
      "alertMessage",
    ]) {
      expect(naming(ALERT_TABLES, [{ path: "probe.ts", text }]), text).toEqual([]);
    }
  });

  it("names the notice tables and the link table in the signals folder only", () => {
    const outside = naming(NOTICE_TABLES, files).filter((path) => !path.startsWith("signals/"));
    expect(outside).toEqual([]);
    expect(naming(NOTICE_TABLES, files)).toEqual(expect.arrayContaining(["signals/store.ts"]));
  });
});
