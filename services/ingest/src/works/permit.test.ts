import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { takePermit } from "./permit.ts";

const permit = { key: "example", gapMs: 600_000 };
const T0 = Date.parse("2026-01-01T00:00:00Z");
let root = "";

const take = (at: number) => takePermit(root, permit, { now: () => at });

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "gerlines-permit-"));
});

describe("takePermit", () => {
  it("lets one request through per gap, whoever asks and whatever came of the first", async () => {
    expect(await take(T0)).toBe(0);
    expect(await take(T0 + 1)).toBe(599_999);
    expect(await take(T0 + 599_999)).toBe(1);
    expect(await take(T0 + 600_000)).toBe(0);
    expect(await take(T0 + 600_001)).toBe(599_999);
  });

  it("waits the whole gap when the clock stepped back", async () => {
    await take(T0);
    expect(await take(T0 - 3_600_000)).toBe(600_000);
  });

  it("refuses to send when the file cannot be read as a time", async () => {
    await take(T0);
    await writeFile(join(root, "_permits", "example.txt"), "later");
    await expect(take(T0 + 10 * 600_000)).rejects.toThrow("does not hold a time");
  });
});
