import { rm, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FakeValkey } from "./engine/fake-valkey.test-support.ts";
import { INSTANCE_PREFIX, KEY_COUNTER, KEY_PREFIX, KEY_TTL_S } from "./engine/keys.ts";
import { heldSink, LOCK_FILE, LockLost, OutputLocked } from "./publish/lock.ts";
import { newChainStart, SEQUENCE_EPOCH } from "./publish/restore.ts";
import {
  expectRestartWithLostKeys,
  liveRun,
  Published,
  restartRuns,
  T,
  TRAINS,
  trainsByKey,
} from "./restart.test-support.ts";
import { openChain } from "./run.ts";

describe("live run restarts on its published chain", () => {
  it("writes frames again when trip keys lived in memory (--memory-keys)", async () => {
    await expectRestartWithLostKeys(null, () => {});
  });

  it("writes frames again when Valkey lost every key (FLUSHDB) between the runs", async () => {
    const valkey = new FakeValkey();
    await expectRestartWithLostKeys(valkey.asValkey(), () => valkey.flush());
  });

  it("writes frames again when Valkey came back with a counter older than the chain", async () => {
    const valkey = new FakeValkey();
    await expectRestartWithLostKeys(valkey.asValkey(), () => {
      valkey.flush();
      valkey.values.set(KEY_COUNTER, String(T - SEQUENCE_EPOCH - 10));
    });
  });

  it("starts a new chain above every key it published when the chain cannot be continued", async () => {
    const out = await Published.create();
    try {
      const first = await liveRun(out, null, T, T + 20);
      const highestBefore = Math.max(...first.engine.currentState.keys());
      await rm(join(out.root, "head"));
      const second = await liveRun(out, null, T + 21, T + 40);
      expect(second.opened.restored).toMatchObject({ kind: "none", reason: "no head" });
      expect(second.engine.currentState.size).toBe(TRAINS);
      for (const key of second.engine.currentState.keys()) {
        expect(key).toBeGreaterThan(highestBefore);
      }
    } finally {
      await out.remove();
    }
  });

  describe("never continues a key as another train, whatever the store maps", () => {
    const keyAt = (offset: number) => T - SEQUENCE_EPOCH + offset;

    function seed(
      valkey: FakeValkey,
      pairs: readonly (readonly [string, number])[],
      counter: number,
    ) {
      valkey.flush();
      for (const [instance, key] of pairs) {
        valkey.values.set(`${KEY_PREFIX}${instance}`, String(key));
        valkey.values.set(`${INSTANCE_PREFIX}${key}`, instance);
      }
      valkey.values.set(KEY_COUNTER, String(counter));
    }

    async function keysThatChangeTrain(pairs: (ids: readonly string[]) => [string, number][]) {
      const out = await Published.create();
      try {
        const valkey = new FakeValkey();
        const first = await liveRun(out, valkey.asValkey(), T, T + 20);
        const before = trainsByKey(first.engine.currentState);
        const seeded = pairs(restartRuns.map((run) => run.instanceId).sort());
        seed(valkey, seeded, Math.max(...seeded.map(([, key]) => key)));
        const second = await liveRun(out, valkey.asValkey(), T + 21, T + 40);
        const after = trainsByKey(second.engine.currentState);
        expect(after.size).toBe(TRAINS);
        return [...after].filter(([key, train]) => before.has(key) && before.get(key) !== train)
          .length;
      } finally {
        await out.remove();
      }
    }

    it("after the mappings a stuck engine left (keys counted up again from the clock floor)", async () => {
      const changed = await keysThatChangeTrain((ids) =>
        ids.map((id, i) => [id, keyAt(21 + i)] as [string, number]),
      );
      expect(changed).toBe(0);
    });

    it("after mappings that swap every key between trains", async () => {
      const changed = await keysThatChangeTrain((ids) =>
        ids.map((id, i) => [id, keyAt(ids.length - 1 - i)] as [string, number]),
      );
      expect(changed).toBe(0);
    });
  });

  it("refuses a stale store key from before the start that no frame holds, keeping the listed one", async () => {
    const out = await Published.create();
    try {
      const valkey = new FakeValkey();
      const first = await liveRun(out, valkey.asValkey(), T, T + 20);
      const instance = restartRuns[4]?.instanceId as string;
      const own = Number(valkey.values.get(`${KEY_PREFIX}${instance}`));
      const stale = T - SEQUENCE_EPOCH - 100;
      valkey.values.delete(`${INSTANCE_PREFIX}${own}`);
      valkey.values.set(`${KEY_PREFIX}${instance}`, String(stale));
      valkey.values.set(`${INSTANCE_PREFIX}${stale}`, instance);
      const second = await liveRun(out, valkey.asValkey(), T + 21, T + 40);
      const keyOf = [...second.engine.currentState].find(
        ([, trip]) => trip.trainNumber === restartRuns[4]?.trainNumber,
      )?.[0];
      expect(keyOf).toBe(own);
      expect(second.engine.currentState.has(stale)).toBe(false);
      expect(trainsByKey(second.engine.currentState)).toEqual(
        trainsByKey(first.engine.currentState),
      );
    } finally {
      await out.remove();
    }
  });

  it("keys new trips above the clock floor when Valkey came back with an older counter", async () => {
    const out = await Published.create();
    try {
      const valkey = new FakeValkey();
      const first = await liveRun(out, valkey.asValkey(), T, T + 20);
      const before = trainsByKey(first.engine.currentState);
      valkey.flush();
      valkey.values.set(KEY_COUNTER, String(T - SEQUENCE_EPOCH + 5));
      await rm(join(out.root, "ids"), { recursive: true });
      const second = await liveRun(out, valkey.asValkey(), T + 600, T + 620);
      expect(second.opened.keyFloor).toBe(newChainStart(T + 600, 0));
      for (const [key, train] of trainsByKey(second.engine.currentState)) {
        if (before.has(key)) expect(train).toBe(before.get(key));
        else expect(key).toBeGreaterThanOrEqual(second.opened.keyFloor);
      }
    } finally {
      await out.remove();
    }
  });

  describe("keeps every published key when the key store was lost (instance ids beside the frames)", () => {
    async function keptAfterLoss(valkey: FakeValkey | null, lose: () => void) {
      const out = await Published.create();
      try {
        const first = await liveRun(out, valkey?.asValkey() ?? null, T, T + 20);
        const before = trainsByKey(first.engine.currentState);
        lose();
        const second = await liveRun(out, valkey?.asValkey() ?? null, T + 21, T + 80);
        return { before, after: trainsByKey(second.engine.currentState), second };
      } finally {
        await out.remove();
      }
    }

    it("with memory keys (--memory-keys)", async () => {
      const { before, after, second } = await keptAfterLoss(null, () => {});
      expect(before.size).toBe(TRAINS);
      expect(after).toEqual(before);
      expect(second.engine.counters.keysRefused).toBe(0);
    });

    it("with a flushed Valkey", async () => {
      const valkey = new FakeValkey();
      const { before, after } = await keptAfterLoss(valkey, () => valkey.flush());
      expect(after).toEqual(before);
    });

    it("with a Valkey whose mappings swap every key between trains", async () => {
      const valkey = new FakeValkey();
      const { before, after } = await keptAfterLoss(valkey, () => {
        const pairs = [...valkey.values].filter(([name]) => name.startsWith(INSTANCE_PREFIX));
        const keys = pairs.map(([name]) => name.slice(INSTANCE_PREFIX.length));
        const ids = pairs.map(([, id]) => id).reverse();
        keys.forEach((key, i) => {
          valkey.values.set(`${INSTANCE_PREFIX}${key}`, ids[i] as string);
          valkey.values.set(`${KEY_PREFIX}${ids[i]}`, key);
        });
      });
      expect(after).toEqual(before);
    });

    it("and writes the claimed keys back to a flushed Valkey, so the API resolves them", async () => {
      const valkey = new FakeValkey();
      const { after } = await keptAfterLoss(valkey, () => valkey.flush());
      const instanceOf = new Map(restartRuns.map((run) => [run.trainNumber, run.instanceId]));
      expect(after.size).toBe(TRAINS);
      for (const [key, train] of after) {
        const id = instanceOf.get(train as number) as string;
        expect(valkey.values.get(`${INSTANCE_PREFIX}${key}`)).toBe(id);
        expect(valkey.values.get(`${KEY_PREFIX}${id}`)).toBe(String(key));
        expect(valkey.ttls.get(`${INSTANCE_PREFIX}${key}`)).toBe(KEY_TTL_S);
      }
    });

    it("and publishes the same trips as a restart that kept the store", async () => {
      const runs = async (lose: boolean) => {
        const out = await Published.create();
        try {
          const valkey = new FakeValkey();
          await liveRun(out, valkey.asValkey(), T, T + 20);
          if (lose) valkey.flush();
          const second = await liveRun(out, valkey.asValkey(), T + 21, T + 80);
          return second.engine.currentState;
        } finally {
          await out.remove();
        }
      };
      expect(await runs(true)).toEqual(await runs(false));
    });
  });

  describe("one engine per output folder", () => {
    it("refuses a second openChain on a held folder with a named error, and opens again after release", async () => {
      const out = await Published.create();
      try {
        const clock = { now: () => T };
        const first = await openChain({ store: out.store, shapeEpoch: 1, clock, valkey: null });
        const second = openChain({ store: out.store, shapeEpoch: 1, clock, valkey: null });
        await expect(second).rejects.toBeInstanceOf(OutputLocked);
        await first.lock.release();
        const third = await openChain({ store: out.store, shapeEpoch: 1, clock, valkey: null });
        await third.lock.release();
      } finally {
        await out.remove();
      }
    });

    it("stops publishing once the lock is lost, with a named error", async () => {
      const out = await Published.create();
      try {
        const lost: LockLost[] = [];
        const opened = await openChain({
          store: out.store,
          shapeEpoch: 1,
          clock: { now: () => T },
          valkey: null,
          onLockLost: (error) => lost.push(error),
        });
        const writes: string[] = [];
        const sink = heldSink(opened.lock, {
          object: async (kind, sequence) => {
            writes.push(`${kind}${sequence}`);
          },
          head: async () => {
            writes.push("head");
          },
        });
        await sink.object("d", 1, new Uint8Array());
        const owner = { pid: 4242, host: "elsewhere", startedAt: "", heartbeatAt: "" };
        await writeFile(join(out.root, LOCK_FILE), JSON.stringify(owner));
        await opened.lock.beat();
        expect(lost).toHaveLength(1);
        expect(lost[0]).toBeInstanceOf(LockLost);
        await expect(sink.object("d", 2, new Uint8Array())).rejects.toBeInstanceOf(LockLost);
        await expect(sink.head(new Uint8Array(), {} as never)).rejects.toMatchObject({
          name: "LockLost",
        });
        expect(writes).toEqual(["d1"]);
        await opened.lock.release();
      } finally {
        await out.remove();
      }
    });

    it("takes the lock a dead process left", async () => {
      const out = await Published.create();
      try {
        const dead = 2_147_483_000;
        const owner = { pid: dead, host: hostname(), startedAt: "", heartbeatAt: "" };
        await writeFile(join(out.root, LOCK_FILE), JSON.stringify(owner));
        const opened = await openChain({
          store: out.store,
          shapeEpoch: 1,
          clock: { now: () => T },
          valkey: null,
        });
        await opened.lock.release();
      } finally {
        await out.remove();
      }
    });
  });

  it("keeps every trip key when Valkey kept them", async () => {
    const out = await Published.create();
    try {
      const valkey = new FakeValkey().asValkey();
      const first = await liveRun(out, valkey, T, T + 20);
      const before = trainsByKey(first.engine.currentState);
      const second = await liveRun(out, valkey, T + 21, T + 80);
      expect(trainsByKey(second.engine.currentState)).toEqual(before);
    } finally {
      await out.remove();
    }
  });
});
