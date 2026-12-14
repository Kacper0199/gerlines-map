import { afterEach, describe, expect, it, vi } from "vitest";
import { recordingAge } from "./Answer.tsx";

const AT = Date.parse("2026-11-13T16:46:00Z");

describe("recordingAge", () => {
  it("tells a recording of later than the map's instant from one before it", () => {
    expect(recordingAge(AT, Date.parse("2026-11-13T16:12:00Z"))).toBe("later");
    expect(recordingAge(AT, Date.parse("2026-11-13T16:46:00Z"))).toBe("held");
    expect(recordingAge(AT, Date.parse("2026-11-13T17:30:00Z"))).toBe("held");
  });

  it("names another Berlin day first", () => {
    expect(recordingAge(AT, Date.parse("2026-11-13T23:30:00Z"))).toBe("other-day");
    expect(recordingAge(AT, Date.parse("2026-11-12T12:00:00Z"))).toBe("other-day");
  });

  describe("before the map has an instant", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("names the recording's own day whatever day the device is on", () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.parse("2026-11-13T17:00:00Z"));
      expect(recordingAge(AT, null)).toBe("other-day");
      vi.setSystemTime(Date.parse("2026-12-11T10:00:00Z"));
      expect(recordingAge(AT, null)).toBe("other-day");
    });
  });
});
