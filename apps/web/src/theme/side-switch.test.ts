import { copyFor } from "@gerlines/i18n";
import { describe, expect, it } from "vitest";
import { DEFAULT_SIDE, SIDES, sideSwitchModel } from "./side-switch.ts";

describe("sideSwitchModel", () => {
  it.each([
    ["en", "Side panel", "Explore", "AI Assistant"],
    ["de", "Seitenleiste", "Entdecken", "KI-Assistent"],
    ["pl", "Panel boczny", "Odkrywaj", "Asystent AI"],
  ] as const)("names the switch and both sides in %s", (locale, label, explore, assistant) => {
    const model = sideSwitchModel(copyFor(locale));

    expect(model.label).toBe(label);
    expect(model.segments).toEqual([
      { side: "explore", label: explore },
      { side: "assistant", label: assistant },
    ]);
  });

  it("opens on the explore side and lists the sides in switch order", () => {
    expect(DEFAULT_SIDE).toBe("explore");
    expect(SIDES).toEqual(["explore", "assistant"]);
  });
});
