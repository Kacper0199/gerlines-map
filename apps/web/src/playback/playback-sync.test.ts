import { describe, expect, it } from "vitest";
import type { PlaybackState } from "../live/playback/driver.ts";
import { INSTANT_WAIT_MS, POSITION_WRITE_MS, startPlaybackUrlSync } from "./playback-sync.ts";
import { formatAt } from "./playback-url.ts";

const AT = 1_762_000_000;

function state(overrides: Partial<PlaybackState> = {}): PlaybackState {
  return {
    phase: "playing",
    playing: true,
    position: AT,
    speed: 1,
    windowStart: AT - (AT % 3600),
    windowEnd: AT - (AT % 3600) + 3600,
    error: null,
    notice: null,
    ...overrides,
  };
}

function setup(search = "", ready = true, instant: number | null = AT) {
  let current: PlaybackState | null = null;
  let mapInstant = instant;
  const refused: string[] = [];
  const timers = new Set<{ callback: () => void; ms: number }>();
  const armed: number[] = [];
  let wall = 0;
  let canSend = ready;
  let lastPick: { count: number; at: number } | null = null;
  const picked = (at: number) => {
    lastPick = { count: (lastPick?.count ?? 0) + 1, at };
  };
  const listeners = new Set<() => void>();
  const pops = new Set<() => void>();
  const location = { pathname: "/", search, hash: "" };
  const calls: [string, string][] = [];
  const history = {
    pushState: (_: unknown, __: string, url?: string | URL | null) => {
      calls.push(["push", String(url)]);
      location.search = String(url).replace("/", "");
    },
    replaceState: (_: unknown, __: string, url?: string | URL | null) => {
      calls.push(["replace", String(url)]);
      location.search = String(url).replace("/", "");
    },
  };
  const commands: string[] = [];
  const sync = startPlaybackUrlSync(
    {
      location,
      history,
      addPopListener: (listener) => {
        pops.add(listener);
        return () => pops.delete(listener);
      },
      now: () => wall,
      later: (callback, ms) => {
        armed.push(wall);
        const timer = { callback, ms };
        timers.add(timer);
        return () => timers.delete(timer);
      },
    },
    {
      state: () => current,
      ready: () => canSend,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      start: (at) => commands.push(`start ${at}`),
      seek: (at) => {
        picked(at);
        commands.push(`seek ${at}`);
      },
      lastPick: () => lastPick,
      stop: () => commands.push("stop"),
      mapInstant: () => mapInstant,
      refuse: (code) => {
        refused.push(code);
        for (const listener of listeners) listener();
      },
    },
  );
  return {
    sync,
    calls,
    commands,
    refused,
    armed,
    elapse: (ms: number) => {
      for (const timer of [...timers]) {
        if (timer.ms <= ms) {
          timers.delete(timer);
          timer.callback();
        }
      }
    },
    timers,
    knowInstant: (at: number) => {
      mapInstant = at;
      for (const listener of listeners) listener();
    },
    location,
    set: (next: PlaybackState | null, advance = 0) => {
      wall += advance;
      current = next;
      for (const listener of listeners) listener();
    },
    pick: (at: number) => {
      picked(at);
      for (const listener of listeners) listener();
    },
    ready: () => {
      canSend = true;
      for (const listener of listeners) listener();
    },
    pop: (search: string) => {
      location.search = search;
      for (const listener of pops) listener();
    },
  };
}

describe("playback url sync", () => {
  it("starts a playback from a link that carries a moment", () => {
    const t = setup("?at=2025-11-01T12:00:00Z");
    expect(t.commands).toEqual([`start ${Date.UTC(2025, 10, 1, 12) / 1000}`]);
  });

  it("waits until the worker can take the command", () => {
    const t = setup("?at=2025-11-01T12:00:00Z", false);
    expect(t.commands).toEqual([]);
    t.ready();
    expect(t.commands).toHaveLength(1);
  });

  it("ignores a moment that is not one", () => {
    const t = setup("?at=yesterday");
    expect(t.commands).toEqual([]);
  });

  it("writes a new entry when a playback begins and one when it ends", () => {
    const t = setup("?map=7.00,51.00000,10.00000");
    t.set(state());
    expect(t.calls[0]?.[0]).toBe("push");
    expect(t.calls[0]?.[1]).toContain("map=7.00");
    expect(t.calls[0]?.[1]).toContain("at=2025-11-01T");
    t.set(null);
    expect(t.calls[1]?.[0]).toBe("push");
    expect(t.calls[1]?.[1]).not.toContain("at=");
    expect(t.calls[1]?.[1]).toContain("map=7.00");
  });

  it("replaces the entry with the position at most every few seconds while playing", () => {
    const t = setup();
    t.set(state());
    t.calls.length = 0;
    t.set(state({ position: AT + 1 }), 1000);
    expect(t.calls).toEqual([]);
    t.set(state({ position: AT + 10 }), POSITION_WRITE_MS);
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]?.[0]).toBe("replace");
  });

  it("writes the moment of a pause and of a seek at once, not while seeking", () => {
    const t = setup();
    t.set(state());
    t.calls.length = 0;
    t.set(state({ phase: "seeking", position: AT + 900 }), 10);
    expect(t.calls).toEqual([]);
    t.set(state({ phase: "paused", position: AT + 900 }), 10);
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]?.[0]).toBe("replace");
  });

  it("makes each picked moment a new entry, so Back returns to the moment before", () => {
    const t = setup();
    t.set(state());
    t.calls.length = 0;
    t.pick(AT + 900);
    t.set(state({ phase: "seeking", position: AT + 900 }), 10);
    t.set(state({ position: AT + 900 }), 10);
    expect(t.calls.map(([mode]) => mode)).toEqual(["push"]);
    t.set(state({ position: AT + 990 }), POSITION_WRITE_MS);
    expect(t.calls.map(([mode]) => mode)).toEqual(["push", "replace"]);
  });

  it("does not add an entry for a seek that Back or Forward asked for", () => {
    const t = setup();
    t.set(state());
    t.calls.length = 0;
    t.pop("?at=2025-11-01T12:30:00Z");
    t.set(state({ position: Date.UTC(2025, 10, 1, 12, 30) / 1000 }), 10);
    expect(t.calls.every(([mode]) => mode === "replace")).toBe(true);
  });

  it("follows Back and Forward: stop without a moment, seek to another, start from a moment", () => {
    const t = setup();
    t.set(state());
    t.calls.length = 0;
    t.pop("");
    expect(t.commands.at(-1)).toBe("stop");
    t.pop("?at=2025-11-01T12:30:00Z");
    expect(t.commands.at(-1)).toMatch(/^(seek|start) /);
  });

  it("does not add an entry for what the address already says", () => {
    const t = setup();
    t.set(state());
    t.pop("");
    t.calls.length = 0;
    t.set(null);
    expect(t.calls).toEqual([]);
    t.pop("?at=2025-11-01T12:00:00Z");
    t.set(state({ position: Date.UTC(2025, 10, 1, 12) / 1000 }));
    expect(t.calls.every(([mode]) => mode === "replace")).toBe(true);
  });

  describe("a moment the playback cannot reach", () => {
    it("is refused without asking for it and leaves the address", () => {
      const t = setup("?lang=pl&at=2020-01-01T10:00:00Z&map=7.00,51.00000,10.00000");
      expect(t.commands).toEqual([]);
      expect(t.refused).toEqual(["too_old"]);
      expect(t.location.search).toBe("?lang=pl&map=7.00,51.00000,10.00000");
      expect(t.calls).toEqual([["replace", "/?lang=pl&map=7.00,51.00000,10.00000"]]);
    });

    it("is asked of the playback service when it lies after the present, which refuses it on its own clock", () => {
      const t = setup(`?at=${formatAt(AT + 4 * 3600)}`);
      expect(t.refused).toEqual([]);
      expect(t.commands).toEqual([`start ${AT + 4 * 3600}`]);
    });

    it("waits for the map's instant before judging a moment older than a week of the wall clock", () => {
      const t = setup("?at=2020-01-01T10:00:00Z", true, null);
      expect(t.commands).toEqual([]);
      expect(t.refused).toEqual([]);
      t.knowInstant(AT);
      expect(t.commands).toEqual([]);
      expect(t.refused).toEqual(["too_old"]);
    });

    it("starts a moment of the map's last week once its instant is known, also when the wall clock is later", () => {
      const t = setup(`?at=${formatAt(AT - 3 * 86_400)}`, true, null);
      t.knowInstant(AT);
      expect(t.commands).toEqual([`start ${AT - 3 * 86_400}`]);
    });

    it("starts a recent moment once the map's instant is known, never judging it by the device's clock", () => {
      const t = setup(`?at=${formatAt(AT - 3600)}`, true, null);
      expect(t.commands).toEqual([]);
      t.knowInstant(AT);
      expect(t.commands).toEqual([`start ${AT - 3600}`]);
    });

    it("asks the service when the map's instant does not come, so its answer says why", () => {
      const t = setup("?at=2020-01-01T10:00:00Z", true, null);
      t.elapse(INSTANT_WAIT_MS - 1);
      expect(t.commands).toEqual([]);
      t.elapse(INSTANT_WAIT_MS);
      expect(t.commands).toEqual([`start ${Date.UTC(2020, 0, 1, 10) / 1000}`]);
    });

    it("arms the wait once while the playback changes, so the service is asked 20 s after the link", () => {
      const t = setup("?at=2020-01-01T10:00:00Z", true, null);
      t.set(null, 5_000);
      t.set(null, 5_000);
      t.ready();
      expect(t.armed).toEqual([0]);
      expect(t.timers.size).toBe(1);
      t.elapse(INSTANT_WAIT_MS);
      expect(t.commands).toEqual([`start ${Date.UTC(2020, 0, 1, 10) / 1000}`]);
    });

    it("waits again from the start for a moment Back brings", () => {
      const t = setup("?at=2020-01-01T10:00:00Z", true, null);
      t.set(null, 5_000);
      t.pop("?at=2020-01-02T10:00:00Z");
      expect(t.armed).toEqual([0, 5_000]);
      expect(t.timers.size).toBe(1);
    });

    it("drops the wait once the instant comes", () => {
      const t = setup("?at=2020-01-01T10:00:00Z", true, null);
      t.knowInstant(AT);
      expect(t.timers.size).toBe(0);
      expect(t.refused).toEqual(["too_old"]);
    });
  });
});
