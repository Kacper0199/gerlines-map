import { describe, expect, it } from "vitest";
import {
  DEFAULT_LABEL_MODE,
  isLabelMode,
  LABEL_MIN_ZOOM,
  LABEL_MODES,
  labelOf,
  readLabelMode,
  writeLabelMode,
} from "./label-mode.ts";

const trip = (overrides: Partial<Parameters<typeof labelOf>[1]> = {}) => ({
  line: "RE 1",
  trainNumber: 4711,
  delay: 0,
  realtime: true,
  foreign: false,
  ...overrides,
});

describe("labelOf", () => {
  it("shows nothing when labels are off", () => {
    expect(labelOf("off", trip())).toBe("");
  });

  it("shows the line, then the train number, then nothing", () => {
    expect(labelOf("line", trip())).toBe("RE 1");
    expect(labelOf("line", trip({ line: null }))).toBe("4711");
    expect(labelOf("line", trip({ line: null, trainNumber: null }))).toBe("");
  });

  it("names the train's own product before a line that is a bare number", () => {
    expect(labelOf("line", trip({ product: "ICE", line: "49" }))).toBe("ICE 49");
    expect(labelOf("line", trip({ product: "EC", line: "30" }))).toBe("EC 30");
    expect(labelOf("line", trip({ product: "FLX", line: "FLX10" }))).toBe("FLX10");
  });

  it("keeps the bare number where the data names no product, never guessing one from the category", () => {
    expect(labelOf("line", trip({ line: "20" }))).toBe("20");
    expect(labelOf("line", trip({ product: null, line: "49" }))).toBe("49");
    expect(labelOf("line", trip({ product: " ", line: "49" }))).toBe("49");
  });

  it("takes the train number when the line is blank", () => {
    const blank = trip({ line: " ", foreign: true, trainNumber: 3808 });
    expect(labelOf("line", blank)).toBe("3808");
  });

  it("shows the delay as whole minutes, cut off like the class boundaries, from 3 minutes on", () => {
    expect(labelOf("delay", trip({ delay: 179 }))).toBe("");
    expect(labelOf("delay", trip({ delay: 180 }))).toBe("+3");
    expect(labelOf("delay", trip({ delay: 359 }))).toBe("+5");
    expect(labelOf("delay", trip({ delay: 3600 }))).toBe("+60");
  });

  it("writes nothing for a train on time or early", () => {
    expect(labelOf("delay", trip({ delay: 0 }))).toBe("");
    expect(labelOf("delay", trip({ delay: -130 }))).toBe("");
  });

  it("shows no delay for a train without realtime data or a foreign one, never a made up value", () => {
    expect(labelOf("delay", trip({ realtime: false }))).toBe("");
    expect(labelOf("delay", trip({ delay: null }))).toBe("");
    expect(labelOf("delay", trip({ foreign: true, delay: 600 }))).toBe("");
  });
});

describe("label mode preference", () => {
  const storage = (initial: Record<string, string> = {}) => {
    const data = new Map(Object.entries(initial));
    return {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
    };
  };

  it("knows off, line and delay and shows the line when nothing is stored", () => {
    expect(LABEL_MODES).toEqual(["off", "line", "delay"]);
    expect(isLabelMode("line")).toBe(true);
    expect(isLabelMode("colour")).toBe(false);
    expect(DEFAULT_LABEL_MODE).toBe("line");
    expect(readLabelMode(storage())).toBe("line");
    expect(readLabelMode(storage({ "gerlines.labelMode": "nonsense" }))).toBe("line");
  });

  it("keeps a stored choice of no labels", () => {
    expect(readLabelMode(storage({ "gerlines.labelMode": "off" }))).toBe("off");
  });

  it("round trips and survives a failing storage", () => {
    const store = storage();
    writeLabelMode("delay", store);
    expect(readLabelMode(store)).toBe("delay");
    const broken = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(readLabelMode(broken)).toBe("line");
    expect(() => writeLabelMode("line", broken)).not.toThrow();
  });

  it("starts showing labels at a zoom where the markers are chevrons", () => {
    expect(LABEL_MIN_ZOOM).toBeGreaterThanOrEqual(10);
  });
});
