import { beforeEach, describe, expect, it } from "vitest";
import {
  INTRO_FADE_MS,
  INTRO_MS,
  INTRO_ORDER,
  introDone,
  introFade,
  introHidden,
  introWanted,
  markIntroPlayed,
  resetIntro,
} from "./intro.ts";

beforeEach(resetIntro);

describe("introWanted", () => {
  it("plays once per visit: asking twice before it began is fine, after it began it is over", () => {
    expect(introWanted("?replay=1&theme=dark", false)).toBe(true);
    expect(introWanted("?replay=1&theme=dark", false)).toBe(true);
    markIntroPlayed();
    expect(introWanted("?replay=1&theme=dark", false)).toBe(false);
  });

  it("never plays under reduced motion", () => {
    expect(introWanted("", true)).toBe(false);
    expect(introWanted("", false)).toBe(true);
  });

  it.each([
    "?map=11.5,50.7,7.5",
    "?train=abc",
    "?station=8000207",
    "?land=DE-BY",
    "?at=1",
    "?plan=1",
    "?line=re1.ostdeutsche-eisenbahn-gmbh",
    "?lines=1",
  ])("leaves a link with its own view alone: %s", (search) => {
    expect(introWanted(search, false)).toBe(false);
    expect(introWanted("", false)).toBe(true);
  });
});

describe("the entrance of the trains", () => {
  it("stays under 1.6 seconds", () => {
    expect(INTRO_MS).toBeLessThan(1600);
    expect(INTRO_FADE_MS).toBeLessThan(INTRO_MS);
  });

  it("shows the first category at once and one more every step, each category exactly once", () => {
    expect(introHidden(0)).toEqual(INTRO_ORDER.slice(1));
    expect(introHidden(120)).toEqual(INTRO_ORDER.slice(2));
    expect(introHidden(5000)).toEqual([]);
    expect(new Set(INTRO_ORDER).size).toBe(7);
  });

  it("fades from nothing to full opacity without ever stepping back", () => {
    expect(introFade(0)).toBe(0);
    expect(introFade(INTRO_FADE_MS)).toBe(1);
    let last = 0;
    for (let elapsed = 0; elapsed <= INTRO_FADE_MS; elapsed += 30) {
      expect(introFade(elapsed)).toBeGreaterThanOrEqual(last);
      last = introFade(elapsed);
    }
  });

  it("is done once every category shows at full opacity", () => {
    expect(introDone(500)).toBe(false);
    expect(introDone(INTRO_FADE_MS)).toBe(true);
  });
});
