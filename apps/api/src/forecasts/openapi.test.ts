import { TRACK_RECORD_PATH, WEATHER_DELAY_PATH } from "@gerlines/schema/forecasts";
import { MODEL_REGISTRY } from "@gerlines/schema/model-registry-file";
import { describe, expect, it } from "vitest";
import { forecastsOpenApiPaths } from "./openapi.ts";

const paths = forecastsOpenApiPaths();
const weather = paths[WEATHER_DELAY_PATH].get.description;
const trackRecord = paths[TRACK_RECORD_PATH].get.description;

describe("the OpenAPI text of the forecast routes", () => {
  it("says which answer a missing variable and a missing file give", () => {
    expect(weather).toContain(
      "Without FORECAST_ARTEFACTS_DIR the route answers 503 not_configured",
    );
    expect(weather).toContain("missing, invalid, or differs from the registry's entry");
    expect(weather).toContain("available false");
  });

  it("calls only the estimates differences and names no weather it does not serve", () => {
    expect(weather).not.toMatch(/each number is a difference/i);
    expect(weather).toContain("counts and referenceCounts are counts");
    expect(weather).not.toMatch(/temperature, rain or snow depth/);
  });

  it("repeats none of a producer's claims and points at its sentence", () => {
    expect(trackRecord).toContain("producers[].sentence");
    for (const entry of MODEL_REGISTRY.entries.filter((item) => item.kind === "error_table")) {
      for (const claim of entry.sentence.split(/(?<=\.) /)) {
        expect(trackRecord).not.toContain(claim);
      }
    }
    expect(trackRecord).not.toMatch(/IRIS|service days|Brier|bound/);
  });
});
