import type { Layer } from "@deck.gl/core";
import { describe, expect, it } from "vitest";
import {
  BADGE_DEPTH_FAR,
  BADGE_DEPTH_SPAN,
  BADGE_ON_TOP,
  BADGE_STACKED,
  BadgeShapeExtension,
} from "./badge-shape.ts";
import { MarkShapeExtension } from "./mark-shape.ts";

const layerOf = (layerName: string) => () => ({ constructor: { layerName } });
const TextBackgroundLayer = layerOf("TextBackgroundLayer");
const MultiIconLayer = layerOf("MultiIconLayer");

function injected(extension: BadgeShapeExtension, layer: object): Record<string, string> {
  const shaders = extension.getShaders.call(layer as unknown as Layer, extension) as {
    inject: Record<string, string>;
  };
  return shaders.inject;
}

describe("BadgeShapeExtension", () => {
  const stacked = BADGE_STACKED.find(
    (e) => e instanceof BadgeShapeExtension,
  ) as BadgeShapeExtension;
  const onTop = BADGE_ON_TOP.find((e) => e instanceof BadgeShapeExtension) as BadgeShapeExtension;

  it("gives the plate its rim and keyline and leaves the letters' colour alone", () => {
    expect(injected(stacked, TextBackgroundLayer())["fs:#main-end"]).toContain("round_rect");
    expect(injected(stacked, MultiIconLayer())["fs:#main-end"]).toBeUndefined();
  });

  it("draws nothing for a badge at no opacity, keyline and picking included", () => {
    for (const extension of [stacked, onTop]) {
      expect(injected(extension, TextBackgroundLayer())["fs:#main-start"]).toContain(
        "if (vFillColor.a == 0.0) discard;",
      );
      expect(injected(extension, MultiIconLayer())["fs:#main-start"]).toContain(
        "if (vColor.a == 0.0) discard;",
      );
    }
  });

  it("leaves the picking colour alone, so a click on a plate names its own badge", () => {
    const plate = injected(stacked, TextBackgroundLayer())["fs:#main-end"] ?? "";
    expect(plate.trim().startsWith("if (picking.isActive < 0.5) {")).toBe(true);
    expect(plate.trim().endsWith("}")).toBe(true);
  });

  it("orders the stacked badges by depth, plate and letters alike, and not the selected one", () => {
    for (const layer of [TextBackgroundLayer(), MultiIconLayer()]) {
      expect(injected(stacked, layer)["vs:#main-end"]).toContain("gl_Position.z");
      expect(injected(onTop, layer)["vs:#main-end"]).toBeUndefined();
    }
  });

  it("keeps the badges in front of the rest of the depth buffer and inside the clip volume", () => {
    expect(BADGE_DEPTH_FAR - BADGE_DEPTH_SPAN).toBeGreaterThan(-1);
    expect(BADGE_DEPTH_FAR).toBeLessThan(-0.9);
  });

  it("keeps badges at a bounded size on a tilted map, as the marks", () => {
    expect(BADGE_STACKED.some((e) => e instanceof MarkShapeExtension)).toBe(true);
    expect(BADGE_ON_TOP.some((e) => e instanceof MarkShapeExtension)).toBe(true);
  });
});
