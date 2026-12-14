import { describe, expect, it } from "vitest";
import { readableLicence } from "./licence.ts";

describe("a licence as a person reads it", () => {
  it.each([
    ["CC-BY-4.0", "CC BY 4.0"],
    ["LicenseRef-dcat-ap-de-cc-by-sa", "CC BY-SA"],
    ["CC-BY-SA-4.0", "CC BY-SA 4.0"],
    ["CC0-1.0", "CC0 1.0"],
    ["dl-de-by-2.0", "DL-DE BY 2.0"],
    ["ODbL-1.0", "ODbL 1.0"],
    ["MIT", "MIT"],
    ["LicenseRef-gtfs-de-terms", null],
    [null, null],
    ["  ", null],
  ])("reads %j as %j", (code, name) => {
    expect(readableLicence(code)).toBe(name);
  });
});
