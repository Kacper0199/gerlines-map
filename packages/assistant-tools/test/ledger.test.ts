import { describe, expect, it } from "vitest";
import { IdLedger, LEDGER_MAX_ENTRIES, type LedgerSnapshot } from "../src/ledger.ts";

const TRAIN = "d7700b1a-207d-5b7e-8e7d-597a4f712aa4";

function snapshotOf(ledger: IdLedger): LedgerSnapshot {
  const taken = ledger.snapshot();
  if (!taken.ok) throw new Error(taken.code);
  return taken.snapshot;
}
const STATION = "957d8773-f348-5918-a011-0a02e96fcd07";

describe("IdLedger", () => {
  it("gives short handles per kind in the order ids are first seen, and the same handle again", () => {
    const ledger = new IdLedger();
    expect(ledger.register({ kind: "train", id: TRAIN, label: "RE7" })).toBe("T1");
    expect(ledger.register({ kind: "station", id: STATION, label: "Wiesbaden Hbf" })).toBe("S1");
    expect(ledger.register({ kind: "train", id: TRAIN, label: "RE7" })).toBe("T1");
    expect(
      ledger.register({ kind: "operator", id: "db-regio-ag-nrw", label: "DB Regio NRW" }),
    ).toBe("O1");
    expect(ledger.size).toBe(3);
  });

  it("resolves a handle only to its own kind", () => {
    const ledger = new IdLedger();
    ledger.register({ kind: "train", id: TRAIN, label: "RE7" });
    const train = ledger.resolve("T1", "train");
    expect(train.ok && train.entry.id).toBe(TRAIN);
    expect(ledger.resolve("T1", "station")).toEqual({ ok: false, code: "wrong_handle_kind" });
    expect(ledger.resolve("T2", "train")).toEqual({ ok: false, code: "unknown_handle" });
    expect(ledger.resolve("__proto__", "train")).toEqual({ ok: false, code: "unknown_handle" });
  });

  it("learns a station's journey stop later, without changing its handle", () => {
    const ledger = new IdLedger();
    ledger.register({ kind: "station", id: STATION, label: "Wiesbaden Hbf" });
    ledger.register({
      kind: "station",
      id: STATION,
      label: "Wiesbaden Hbf",
      stopId: "de:06414:7000",
    });
    const station = ledger.resolve("S1", "station");
    expect(station.ok && station.entry.stopId).toBe("de:06414:7000");
  });

  it("refuses an id that does not fit its kind", () => {
    const ledger = new IdLedger();
    expect(() => ledger.register({ kind: "train", id: "not-a-uuid", label: "x" })).toThrow();
    expect(() => ledger.register({ kind: "journey", id: "abc", label: "x", trains: [] })).toThrow();
    expect(ledger.size).toBe(0);
  });

  it("stops at its limit", () => {
    const ledger = new IdLedger();
    for (let i = 0; i < LEDGER_MAX_ENTRIES; i += 1) {
      ledger.register({ kind: "place", id: `place-${i}`, label: "p", landCode: null });
    }
    expect(() => ledger.register({ kind: "train", id: TRAIN, label: "RE7" })).toThrow(/holds/);
  });

  it("drops a failed call's own handles and never gives their numbers again", () => {
    const ledger = new IdLedger();
    ledger.register({ kind: "train", id: TRAIN, label: "RE7" });
    const call = ledger.begin();
    expect(call.register({ kind: "station", id: STATION, label: "Wiesbaden Hbf" })).toBe("S1");
    expect(ledger.resolve("S1", "station").ok).toBe(false);
    call.rollback();
    expect(ledger.resolve("S1", "station").ok).toBe(false);
    expect(ledger.resolve("T1", "train").ok).toBe(true);
    expect(ledger.register({ kind: "station", id: STATION, label: "Wiesbaden Hbf" })).toBe("S2");
  });

  it("keeps a handle that a concurrent call showed when another call with it fails", () => {
    const ledger = new IdLedger();
    const failing = ledger.begin();
    const showing = ledger.begin();
    expect(failing.register({ kind: "station", id: STATION, label: "Wiesbaden Hbf" })).toBe("S1");
    expect(showing.register({ kind: "station", id: STATION, label: "Wiesbaden Hbf" })).toBe("S1");
    showing.register({ kind: "train", id: TRAIN, label: "RE7" });
    failing.rollback();
    showing.commit();
    expect(ledger.resolve("S1", "station").ok).toBe(true);
    expect(ledger.resolve("T1", "train").ok).toBe(true);
    const later = ledger.begin();
    later.register({ kind: "station", id: STATION, label: "Wiesbaden Hbf" });
    later.rollback();
    expect(ledger.resolve("S1", "station").ok).toBe(true);
  });

  it("refuses a snapshot while a call runs, and registrations after a call ended", () => {
    const ledger = new IdLedger();
    const call = ledger.begin();
    expect(ledger.snapshot()).toEqual({ ok: false, code: "calls_running", running: 1 });
    call.register({ kind: "train", id: TRAIN, label: "RE7" });
    call.commit();
    expect(snapshotOf(ledger).entries).toHaveLength(1);
    expect(() => call.register({ kind: "station", id: STATION, label: "x" })).toThrow(/ended/);
  });

  it("survives a round trip through its snapshot and refuses a forged one", () => {
    const ledger = new IdLedger();
    ledger.register({ kind: "train", id: TRAIN, label: "RE7" });
    ledger.register({ kind: "station", id: STATION, label: "Wiesbaden Hbf", stopId: null });
    const restored = IdLedger.restore(JSON.parse(JSON.stringify(snapshotOf(ledger))));
    if (!restored.ok) throw new Error("not restored");
    expect(restored.ledger.resolve("S1", "station").ok).toBe(true);
    expect(restored.ledger.register({ kind: "train", id: STATION, label: "x" })).toBe("T2");

    const counters = { train: 2, station: 1, line: 0, place: 0, operator: 0, journey: 0 };
    const forged = [
      { version: 2, counters, entries: [{ kind: "train", handle: "S1", id: TRAIN, label: "x" }] },
      { version: 2, counters, entries: [{ kind: "train", handle: "T1", id: "x", label: "x" }] },
      {
        version: 2,
        counters,
        entries: [
          { kind: "train", handle: "T1", id: TRAIN, label: "x" },
          { kind: "train", handle: "T2", id: TRAIN, label: "x" },
        ],
      },
      { version: 1, entries: [] },
      { version: 2, entries: [] },
      {
        version: 2,
        counters: { ...counters, train: 0 },
        entries: [{ kind: "train", handle: "T1", id: TRAIN, label: "x" }],
      },
      {
        version: 2,
        counters,
        entries: [{ kind: "train", handle: "T1", id: TRAIN, label: "x", extra: 1 }],
      },
      "T1",
    ];
    for (const snapshot of forged) expect(IdLedger.restore(snapshot).ok).toBe(false);
  });

  it("does not give again the numbers of a dropped call after a restore", () => {
    const ledger = new IdLedger();
    const dropped = ledger.begin();
    dropped.register({ kind: "station", id: STATION, label: "Wiesbaden Hbf" });
    dropped.rollback();
    const snapshot = snapshotOf(ledger);
    expect(snapshot.counters.station).toBe(1);
    const restored = IdLedger.restore(JSON.parse(JSON.stringify(snapshot)));
    if (!restored.ok) throw new Error("not restored");
    expect(restored.ledger.register({ kind: "station", id: STATION, label: "Wiesbaden Hbf" })).toBe(
      "S2",
    );
  });
});
