import { describe, expect, it } from "vitest";
import {
  FAR_MARK_SHARE,
  MarkShapeExtension,
  markShare,
  NEAR_MARK_SHARE,
  SCREEN_SIZED,
  screenTip,
  TRACK_ALIGNED,
} from "./mark-shape.ts";

type Shaders = { inject: Record<string, string> };

function shadersOf(extension: MarkShapeExtension): Shaders {
  return extension.getShaders.call({} as never, extension) as Shaders;
}

describe("the size of a mark on a tilted map", () => {
  it("is its own at the centre of the view", () => {
    expect(markShare(1)).toBe(1);
  });

  it("follows the perspective a little way and stops, so a far mark never falls under a pixel", () => {
    expect(markShare(1.1)).toBeCloseTo(1 / 1.1);
    expect(markShare(2.4)).toBe(FAR_MARK_SHARE);
    expect(markShare(40)).toBe(FAR_MARK_SHARE);
    expect(markShare(0.9)).toBeCloseTo(1 / 0.9);
    expect(markShare(0.3)).toBe(NEAR_MARK_SHARE);
  });

  it("never grows from near to far", () => {
    let last = Number.POSITIVE_INFINITY;
    for (let depth = 0.2; depth < 6; depth += 0.05) {
      const share = markShare(depth);
      expect(share).toBeLessThanOrEqual(last);
      last = share;
    }
  });
});

describe("the direction a mark points on screen", () => {
  const flat = (bearing: number) => (x: number, y: number) => {
    const turn = (bearing * Math.PI) / 180;
    return {
      x: x * Math.cos(turn) - y * Math.sin(turn),
      y: x * Math.sin(turn) + y * Math.cos(turn),
    };
  };

  it("is the track's own on a map with north up", () => {
    const tip = screenTip(90, flat(0));
    expect(tip.x).toBeCloseTo(1);
    expect(tip.y).toBeCloseTo(0);
  });

  it("turns with the map", () => {
    const tip = screenTip(90, flat(90));
    expect(tip.x).toBeCloseTo(0);
    expect(tip.y).toBeCloseTo(1);
  });

  it("follows the track where a tilt squeezes the ground", () => {
    const tilted = (x: number, y: number) => ({ x, y: y * 0.5 });
    const tip = screenTip(45, tilted);
    expect(Math.atan2(tip.y, tip.x)).toBeCloseTo(Math.atan2(0.5, 1));
    expect(Math.hypot(tip.x, tip.y)).toBeCloseTo(1);
  });

  it("keeps the track's direction where the ground gives none", () => {
    const tip = screenTip(180, () => ({ x: 0, y: 0 }));
    expect(tip.x).toBeCloseTo(0);
    expect(tip.y).toBeCloseTo(-1);
  });
});

describe("MarkShapeExtension", () => {
  it("sizes every mark in the size hook and turns only the aligned ones", () => {
    const sized = shadersOf(SCREEN_SIZED[0] as MarkShapeExtension);
    const aligned = shadersOf(TRACK_ALIGNED[0] as MarkShapeExtension);
    expect(sized.inject["vs:DECKGL_FILTER_SIZE"]).toContain("project.focalDistance");
    expect(sized.inject["vs:DECKGL_FILTER_SIZE"]).not.toContain("instanceTrackAngles");
    expect(sized.inject["vs:#decl"]).toBeUndefined();
    expect(aligned.inject["vs:#decl"]).toContain("in float instanceTrackAngles;");
    expect(aligned.inject["vs:DECKGL_FILTER_SIZE"]).toContain("instanceTrackAngles");
    expect(aligned.inject["vs:DECKGL_FILTER_SIZE"]).toContain("project.focalDistance");
  });

  it("writes the same limits into the shader as the page computes with", () => {
    const { inject } = shadersOf(SCREEN_SIZED[0] as MarkShapeExtension);
    expect(inject["vs:DECKGL_FILTER_SIZE"]).toContain(FAR_MARK_SHARE.toFixed(4));
    expect(inject["vs:DECKGL_FILTER_SIZE"]).toContain(NEAR_MARK_SHARE.toFixed(4));
  });

  it("is one instance per kind, so a new frame does not rebuild a layer's shader", () => {
    expect(SCREEN_SIZED[0]?.equals(new MarkShapeExtension({ aligned: false }))).toBe(true);
    expect(SCREEN_SIZED[0]?.equals(TRACK_ALIGNED[0] as MarkShapeExtension)).toBe(false);
  });
});
