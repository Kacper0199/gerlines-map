import { outlookCopyFor } from "@gerlines/i18n/outlook";
import type { WeatherDelayStatement } from "@gerlines/schema/forecasts";
import { describe, expect, it } from "vitest";
import { binText, pointsMax, weatherClasses } from "./weather-model.ts";

const statement = (group: string, variable: string, index: number, high: number) =>
  ({
    id: `${group}.${variable}.${index}`,
    group,
    variable,
    bin: { index, label: "30 and above" },
    difference: { estimate: 1, low: 0, high },
  }) as unknown as WeatherDelayStatement;

describe("the weather statements", () => {
  it("groups the kinds of train of one weather class and keeps the order", () => {
    const classes = weatherClasses([
      statement("regional", "temperature", 9, 8.1),
      statement("sbahn", "temperature", 9, 7.7),
      statement("sbahn", "snow", 2, 4.2),
    ]);
    expect(classes.map((entry) => [entry.key, entry.statements.length])).toEqual([
      ["temperature.9", 2],
      ["snow.2", 1],
    ]);
    expect(pointsMax(classes.flatMap((entry) => entry.statements))).toBe(10);
    expect(pointsMax([])).toBe(2);
  });

  it("says the bin labels in the reader's language and leaves an unknown one alone", () => {
    const de = outlookCopyFor("de").outlook.weather;
    expect(binText("30 and above", "°C", de, "de")).toBe("30 °C und mehr");
    expect(binText("below -10", "°C", de, "de")).toBe("unter −10 °C");
    expect(binText("5 to 14.9", "mm", de, "de")).toBe("5 bis 14,9 mm");
    expect(binText("dry", "mm", de, "de")).toBe("trockenen Stunden");
    expect(binText("about 4", "cm", de, "de")).toBe("about 4 cm");
  });
});
