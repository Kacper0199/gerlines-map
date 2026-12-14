// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { textShareMeter } from "./badge-measure.ts";

afterEach(() => vi.restoreAllMocks());

function canvasMeasuring(widthOf: (text: string, font: string) => number) {
  const context = {
    font: "",
    measureText: (text: string) => ({ width: widthOf(text, context.font) }),
  };
  vi.spyOn(document, "createElement").mockReturnValue({
    getContext: () => context,
  } as unknown as HTMLCanvasElement);
  return context;
}

describe("textShareMeter", () => {
  it("adds the letters' advances in the face at its weight, as a share of the text size", () => {
    const context = canvasMeasuring((text) => (text === " " ? 25 : 60));
    const share = textShareMeter("Overpass, sans-serif", 800);
    expect(context.font).toBe("800 100px Overpass, sans-serif");
    expect(share?.("ICE 82")).toBeCloseTo(5 * 0.6 + 0.25, 6);
  });

  it("is null where the canvas measures nothing, so the estimate stays", () => {
    canvasMeasuring(() => 0);
    expect(textShareMeter("Overpass", 800)).toBeNull();
  });
});
