import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ALERT_TABLES, filesNaming, NOTICE_TABLES, sourceTexts } from "./persons-tables.ts";

const HERE = fileURLToPath(new URL("./", import.meta.url));

describe("the scan for the tables behind the persons rule", () => {
  it("sees a table named in a query, a typed read, a type and a schema-qualified name", () => {
    for (const text of [
      "SELECT header_text FROM alert_message WHERE source_id = $1",
      'db.selectFrom("alert_scope")',
      "FROM public.alert_scope s JOIN alert_message m USING (alert_key)",
      'Selectable<DB["alert_message"]>',
      "import type { AlertScope } from '@gerlines/db';",
    ]) {
      expect(ALERT_TABLES.test(text), text).toBe(true);
    }
    for (const text of [
      "SELECT 1 FROM train_notice",
      "FROM train_notice_board b",
      "JOIN notice_link l USING (trip_instance_id)",
      "FROM notice_link_reach",
      "Selectable<TrainNoticeBoard>",
    ]) {
      expect(NOTICE_TABLES.test(text), text).toBe(true);
    }
    for (const text of [
      "const alert_messages = 1",
      "the alert scopes of a feed",
      "noticeLinks",
      "import type { TrainNotices } from '@gerlines/schema/signals'",
      "NoticeLinkMethod",
      "trainNotices",
    ]) {
      expect(ALERT_TABLES.test(text) || NOTICE_TABLES.test(text), text).toBe(false);
    }
  });

  it("reads sources and leaves tests out, so this test may name the tables and its module is found", () => {
    const names = sourceTexts(HERE).map((file) => file.path);
    expect(names).toContain("persons-tables.ts");
    expect(names).not.toContain("persons-tables.test.ts");
    expect(filesNaming(HERE, ALERT_TABLES)).toEqual(["persons-tables.ts"]);
    expect(filesNaming(HERE, ALERT_TABLES, ["persons-tables.ts"])).toEqual([]);
  });
});
