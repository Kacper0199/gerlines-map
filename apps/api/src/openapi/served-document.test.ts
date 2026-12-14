import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { servedOpenApiDocument } from "./served-document.ts";

const SNAPSHOT = new URL("./served-document.snapshot.txt", import.meta.url);

function firstDifference(left: string, right: string): number {
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    if (left[index] !== right[index]) return index;
  }
  return -1;
}

describe("served OpenAPI document", () => {
  it("is byte-identical to the committed snapshot (refresh: node apps/api/scripts/dump-openapi.mjs)", async () => {
    const served = await servedOpenApiDocument();
    const snapshot = readFileSync(SNAPSHOT, "utf8");
    const at = firstDifference(served, snapshot);
    expect(at === -1 ? "" : served.slice(Math.max(0, at - 80), at + 80)).toBe(
      at === -1 ? "" : snapshot.slice(Math.max(0, at - 80), at + 80),
    );
  });
});
