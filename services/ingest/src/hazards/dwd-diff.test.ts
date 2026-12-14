import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { zipProblem } from "./contract.ts";
import { diffListingProblem, diffUrl, listedDiffs } from "./dwd-diff.ts";

const fixture = (name: string): Buffer =>
  readFileSync(new URL(`../../test/fixtures/hazards/${name}`, import.meta.url));
const listing = fixture("dwd-cap-diff-listing-trimmed.html");
const FOLDER = "https://opendata.dwd.de/weather/alerts/cap/COMMUNEUNION_DWD_DIFF/";
const DE = "Z_CAP_C_EDZW_20261112233735_PVW_DIFFERENCE_PREMIUMDWD_COMMUNEUNION_DE.zip";
const UP = "..";

function withLinks(...hrefs: string[]): Buffer {
  const lines = hrefs.map((href) => `<a href="${href}">x</a> 12-Nov-2026 23:59:00 22`);
  return Buffer.from(listing.toString("utf8").replace("</pre>", `${lines.join("\n")}\n</pre>`));
}

describe("the DWD DIFF folder listing", () => {
  it("accepts the recorded listing and refuses another folder, an error page and a cut page", () => {
    expect(diffListingProblem(listing)).toBeNull();
    const other = listing.toString("utf8").replaceAll("COMMUNEUNION_DWD_DIFF", "DISTRICT_DWD_DIFF");
    expect(diffListingProblem(Buffer.from(other))).toMatch(/not the listing/);
    expect(diffListingProblem(Buffer.from("<html><title>404 Not Found</title></html>"))).toMatch(
      /not the listing/,
    );
    expect(diffListingProblem(listing.subarray(0, listing.length - 40))).toMatch(/cut/);
  });

  it("lists the German and English DIFF files oldest first, leaving out LATEST and other languages", () => {
    const { files, refused } = listedDiffs(listing);
    expect(files.map((file) => [file.name.slice(13, 27), file.language])).toEqual([
      ["20261112233735", "DE"],
      ["20261112233736", "EN"],
      ["20261112235900", "DE"],
      ["20261112235901", "EN"],
    ]);
    expect(files[0]?.writtenAt).toBe(Date.parse("2026-11-12T23:37:35Z"));
    expect(refused).toBe(0);
  });

  it("refuses every link that is not a DIFF file name of this folder", () => {
    const hostile = withLinks(
      "https://evil.example/Z_CAP_C_EDZW_20261112233735_PVW_DIFFERENCE_PREMIUMDWD_COMMUNEUNION_DE.zip",
      `${UP}/COMMUNEUNION_DWD_STAT/Z_CAP_C_EDZW_LATEST_PVW_STATUS_PREMIUMDWD_COMMUNEUNION_DE.zip`,
      "Z_CAP_C_EDZW_20261112233735_PVW_DIFFERENCE_PREMIUMDWD_COMMUNEUNION_DE.zip?x=1",
      "/etc/passwd",
      "Z_CAP_C_EDZW_2026111223373_PVW_DIFFERENCE_PREMIUMDWD_COMMUNEUNION_DE.zip",
      "Z_CAP_C_EDZW_20261112233735_PVW_DIFFERENCE_PREMIUMDWD_COMMUNEUNION_PL.zip",
      "Z_CAP_C_EDZW_20261113000000_PVW_DIFFERENCE_PREMIUMDWD_COMMUNEUNION_ES.zip",
    );
    const { files, refused } = listedDiffs(hostile);
    expect(files).toHaveLength(4);
    expect(refused).toBe(6);
  });

  it("builds file URLs inside the folder only", () => {
    expect(diffUrl(DE)).toBe(`${FOLDER}${DE}`);
    expect(() => diffUrl(`${UP}/x.zip`)).toThrow(/not a DWD DIFF file name/);
    expect(() => diffUrl(`${DE}/../../x`)).toThrow(/not a DWD DIFF file name/);
  });

  it("takes the recorded DIFF files as whole zips of CAP XML, the empty one too", () => {
    expect(zipProblem(fixture("dwd-cap-diff-de-20261112233735.zip"), ".xml")).toBeNull();
    expect(zipProblem(fixture("dwd-cap-diff-en-20261112233736.zip"), ".xml")).toBeNull();
    expect(zipProblem(fixture("dwd-cap-diff-de-empty-20261112235900.zip"), ".xml")).toBeNull();
  });
});
