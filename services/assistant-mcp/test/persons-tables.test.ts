import { fileURLToPath } from "node:url";
import {
  ALERT_TABLES,
  filesNaming,
  NOTICE_TABLES,
  sourceTexts,
} from "@gerlines/config/persons-tables";
import { describe, expect, it } from "vitest";

/**
 * Rule 1 of docs/signals.md: the assistant's MCP server reads no table that holds an alert text or a notice as stored. What it shows of a
 * cause comes from the API, which reduces a cause that involves persons to the neutral class.
 */
const SOURCES = fileURLToPath(new URL("../src/", import.meta.url));

describe("tables behind the persons rule", () => {
  it("are named nowhere in the assistant's MCP server", () => {
    expect(sourceTexts(SOURCES).length).toBeGreaterThan(5);
    expect(filesNaming(SOURCES, ALERT_TABLES)).toEqual([]);
    expect(filesNaming(SOURCES, NOTICE_TABLES)).toEqual([]);
  });
});
