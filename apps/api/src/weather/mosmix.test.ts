import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { zipOf } from "../../test/kmz-fixture.ts";
import { KML_MAX_BYTES, KmzError, kmlOfKmz } from "./kmz.ts";
import { MosmixError, parseMosmix, printable } from "./mosmix.ts";

const FIXTURE = readFileSync(
  new URL("../../test/fixtures/mosmix-l-K2221-trimmed.kml", import.meta.url),
).toString("latin1");

describe("kmlOfKmz", () => {
  it("reads the one KML entry of a KMZ with a data descriptor, deflated or stored", () => {
    const kml = Buffer.from(FIXTURE, "latin1");
    expect(kmlOfKmz(zipOf([{ name: "MOSMIX_L_2026111721_K2221.kml", data: kml }]))).toEqual(kml);
    expect(kmlOfKmz(zipOf([{ name: "a.kml", data: kml, method: 0 }]))).toEqual(kml);
  });

  it("refuses two entries, another file type, a size that does not match and a broken zip", () => {
    const kml = Buffer.from("<kml/>");
    expect(() =>
      kmlOfKmz(
        zipOf([
          { name: "a.kml", data: kml },
          { name: "b.kml", data: kml },
        ]),
      ),
    ).toThrow(KmzError);
    expect(() => kmlOfKmz(zipOf([{ name: "a.txt", data: kml }]))).toThrow(/not a \.kml/);
    expect(() => kmlOfKmz(zipOf([{ name: "a.kml", data: kml, claimedSize: 3 }]))).toThrow(/size/);
    expect(() => kmlOfKmz(Buffer.from("PK not a zip at all, but long enough"))).toThrow(KmzError);
  });

  it("refuses a deflate bomb whether its directory says the true size or a small one", () => {
    const zeros = Buffer.alloc(KML_MAX_BYTES * 2);
    const honest = zipOf([{ name: "a.kml", data: zeros }]);
    expect(honest.length).toBeLessThan(20_000);
    expect(() => kmlOfKmz(honest)).toThrow(/too large/);
    expect(() => kmlOfKmz(zipOf([{ name: "a.kml", data: zeros, claimedSize: 345_000 }]))).toThrow(
      RangeError,
    );
  });
});

describe("parseMosmix", () => {
  it("reads the run, the point and every step of the recorded file with units converted", () => {
    const forecast = parseMosmix(FIXTURE);
    expect(forecast).toMatchObject({
      issuedAt: "2026-11-17T21:00:00.000Z",
      pointId: "K2221",
      pointName: "KOELN (BOTAN.GART.)",
      longitude: 6.97,
      latitude: 50.97,
      heightM: 45,
    });
    expect(forecast.hours).toHaveLength(6);
    expect(forecast.hours[0]).toEqual({
      time: "2026-11-17T22:00:00.000Z",
      temperatureC: 11.6,
      precipitationMm: 1.3,
      precipitationProbabilityPct: 75,
      windMS: 7.2,
      windDirectionDeg: 211,
      gustMS: 11.8,
      cloudCoverPct: 96,
      visibilityM: 33_900,
      sunshineS: 0,
      weatherCode: 63,
    });
    expect(forecast.hours.map((hour) => hour.temperatureC)).toEqual([
      11.6, 11.3, 10.9, 10.7, 10.3, 10.2,
    ]);
    expect(forecast.hours[5]?.time).toBe("2026-11-18T03:00:00.000Z");
  });

  it("gives null for DWD's missing sign, an element the file lacks and a value out of range", () => {
    const changed = FIXTURE.replace("284.75", "-")
      .replace(/<dwd:Forecast dwd:elementName="VV">[\s\S]*?<\/dwd:Forecast>/, "")
      .replace("63.00", "130.00");
    const [first] = parseMosmix(changed).hours;
    expect(first?.temperatureC).toBeNull();
    expect(first?.visibilityM).toBeNull();
    expect(first?.weatherCode).toBeNull();
    expect(first?.precipitationMm).toBe(1.3);
  });

  it("refuses a file of another shape", () => {
    expect(() => parseMosmix(FIXTURE.replace("<dwd:ProductID>MOSMIX", "<dwd:ProductID>X"))).toThrow(
      MosmixError,
    );
    expect(() => parseMosmix(FIXTURE.replace("    284.45", ""))).toThrow(/5 values for 6 steps/);
    expect(() =>
      parseMosmix(FIXTURE.replace("2026-11-17T23:00:00.000Z", "2026-11-17T21:00:00.000Z")),
    ).toThrow(/do not increase/);
    expect(() =>
      parseMosmix(FIXTURE.replace("<kml:Placemark>", "<kml:Placemark><kml:Placemark>")),
    ).toThrow(/2 placemarks/);
    expect(() => parseMosmix(FIXTURE.replace("6.97,50.97,45.0", "6.97"))).toThrow(/coordinates/);
    expect(() => parseMosmix(FIXTURE.replace("<kml:name>K2221", "<kml:name>../x"))).toThrow(
      /point id/,
    );
    expect(() => parseMosmix(FIXTURE.replace("2026-11-17T21:00:00.000Z", "yesterday"))).toThrow(
      /IssueTime/,
    );
  });

  it("refuses a file whose elements are not found rather than serving empty hours", () => {
    expect(() => parseMosmix(FIXTURE.replaceAll("dwd:elementName", "dwd:name"))).toThrow(/no TTT/);
    expect(() =>
      parseMosmix(
        FIXTURE.replace(/<dwd:Forecast dwd:elementName="TTT">[\s\S]*?<\/dwd:Forecast>/, ""),
      ),
    ).toThrow(/no TTT/);
  });

  it("keeps DWD's text in a message short and on one line", () => {
    expect(printable(`2026\n${"x".repeat(60)}`)).toBe(`2026?${"x".repeat(35)}`);
    expect(() => parseMosmix(FIXTURE.replace("2026-11-17T21:00:00.000Z", "bad\r\nline"))).toThrow(
      "IssueTime is not an instant: bad??line",
    );
  });
});
