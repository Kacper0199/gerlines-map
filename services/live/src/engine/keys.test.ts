import { describe, expect, it } from "vitest";
import { FakeValkey } from "./fake-valkey.test-support.ts";
import {
  INSTANCE_PREFIX,
  KEY_COUNTER,
  KEY_PREFIX,
  KEY_TTL_S,
  ListedKeyStore,
  MemoryKeyStore,
  ValkeyKeyStore,
} from "./keys.ts";

describe("ValkeyKeyStore", () => {
  it("starts a missing counter at the floor and maps both ways with a TTL", async () => {
    const fake = new FakeValkey();
    const store = new ValkeyKeyStore(fake.asValkey(), { start: 1000 });
    const keys = await store.keysFor(["a", "b"]);
    expect([...keys]).toEqual([
      ["a", 1000],
      ["b", 1001],
    ]);
    expect(fake.values.get(KEY_COUNTER)).toBe("1001");
    expect(fake.values.get(`${KEY_PREFIX}a`)).toBe("1000");
    expect(fake.values.get(`${INSTANCE_PREFIX}1001`)).toBe("b");
    expect(fake.ttls.get(`${KEY_PREFIX}b`)).toBe(KEY_TTL_S);
    expect([...(await store.instancesOf([1000, 1001, 5]))]).toEqual([
      [1000, "a"],
      [1001, "b"],
    ]);
  });

  it("keeps existing keys and continues above the counter after a restart with a lower floor", async () => {
    const fake = new FakeValkey();
    await new ValkeyKeyStore(fake.asValkey(), { start: 1000 }).keysFor(["a"]);
    const restarted = new ValkeyKeyStore(fake.asValkey(), { start: 10 });
    const keys = await restarted.keysFor(["a", "c"]);
    expect(keys.get("a")).toBe(1000);
    expect(keys.get("c")).toBe(1001);
  });

  it("raises a counter older than the minimum before counting, and starts a missing one above it", async () => {
    const fake = new FakeValkey();
    fake.values.set(KEY_COUNTER, "500");
    const rolledBack = new ValkeyKeyStore(fake.asValkey(), { start: 100, minimum: 2000 });
    expect((await rolledBack.keysFor(["a"])).get("a")).toBe(2000);
    fake.flush();
    const lost = new ValkeyKeyStore(fake.asValkey(), { start: 100, minimum: 3000 });
    expect((await lost.keysFor(["b"])).get("b")).toBe(3000);
  });

  it("never hands out a key below one it handed out before, also when Valkey loses everything while it runs", async () => {
    const fake = new FakeValkey();
    const store = new ValkeyKeyStore(fake.asValkey(), { start: 100 });
    await store.keysFor(["a", "b", "c"]);
    fake.flush();
    expect((await store.keysFor(["d"])).get("d")).toBe(103);
  });

  it("renews a refused key: a fresh key from the counter replaces the instance's mapping", async () => {
    const fake = new FakeValkey();
    const store = new ValkeyKeyStore(fake.asValkey(), { start: 100 });
    await store.keysFor(["a", "b"]);
    const renewed = await store.renew(["a"]);
    expect(renewed.get("a")).toBe(102);
    expect((await store.keysFor(["a"])).get("a")).toBe(102);
    expect(fake.values.get(`${INSTANCE_PREFIX}102`)).toBe("a");
    expect(await store.renew([])).toEqual(new Map());
  });

  it("renew deletes the old key's instance mapping when it names the instance, and only then", async () => {
    const fake = new FakeValkey();
    const store = new ValkeyKeyStore(fake.asValkey(), { start: 100 });
    await store.keysFor(["a", "b"]);
    fake.values.set(`${KEY_PREFIX}b`, "100");
    await store.renew(["a", "b"]);
    expect(fake.values.get(`${INSTANCE_PREFIX}100`)).toBeUndefined();
    expect(fake.values.get(`${INSTANCE_PREFIX}101`)).toBe("b");
    expect([...(await store.keysFor(["a", "b"]))]).toEqual([
      ["a", 102],
      ["b", 103],
    ]);
  });

  it("counts batches whose keys outrun the clock floor", async () => {
    const fake = new FakeValkey();
    const store = new ValkeyKeyStore(fake.asValkey(), { start: 100, clockFloor: () => 101 });
    await store.keysFor(["a", "b"]);
    expect(store.aheadOfClock).toBe(0);
    await store.keysFor(["c"]);
    expect(store.aheadOfClock).toBe(1);
    expect(store.lastKey).toBe(102);
  });
});

describe("ValkeyKeyStore.adopt", () => {
  it("writes listed mappings both ways with the TTL, never replacing a mapping Valkey holds", async () => {
    const fake = new FakeValkey();
    fake.values.set(`${INSTANCE_PREFIX}8`, "held");
    const store = new ValkeyKeyStore(fake.asValkey(), { start: 1000 });
    await store.adopt([
      [7, "a"],
      [8, "b"],
    ]);
    expect(fake.values.get(`${INSTANCE_PREFIX}7`)).toBe("a");
    expect(fake.values.get(`${KEY_PREFIX}a`)).toBe("7");
    expect(fake.ttls.get(`${INSTANCE_PREFIX}7`)).toBe(KEY_TTL_S);
    expect(fake.values.get(`${INSTANCE_PREFIX}8`)).toBe("held");
    expect([...(await store.keysFor(["a"]))]).toEqual([["a", 7]]);
  });
});

describe("MemoryKeyStore", () => {
  it("never hands a key out twice", async () => {
    const store = new MemoryKeyStore(7);
    expect((await store.keysFor(["x", "y"])).get("y")).toBe(8);
    expect((await store.keysFor(["y", "z"])).get("z")).toBe(9);
  });

  it("renews a refused key and forgets the old one for that instance", async () => {
    const store = new MemoryKeyStore(7);
    await store.keysFor(["x"]);
    expect((await store.renew(["x"])).get("x")).toBe(8);
    expect((await store.keysFor(["x"])).get("x")).toBe(8);
    expect(await store.instancesOf([7, 8])).toEqual(new Map([[8, "x"]]));
  });
});

describe("ListedKeyStore", () => {
  it("answers a restored key from the id list where the store has no mapping (a lost store)", async () => {
    const store = new ListedKeyStore(
      new MemoryKeyStore(500),
      new Map([
        [7, "a"],
        [8, "b"],
      ]),
    );
    expect([...(await store.instancesOf([7, 8, 9]))]).toEqual([
      [7, "a"],
      [8, "b"],
    ]);
  });

  it("prefers the id list written with the chain over a store that maps the key to another instance", async () => {
    const inner = new MemoryKeyStore(7);
    await inner.keysFor(["x", "y"]);
    const store = new ListedKeyStore(inner, new Map([[7, "a"]]));
    expect([...(await store.instancesOf([7, 8]))]).toEqual([
      [7, "a"],
      [8, "y"],
    ]);
  });

  it("lists the instance of every key it gave out, the first instance a key stood for winning", async () => {
    const inner = new MemoryKeyStore(100);
    const store = new ListedKeyStore(inner, new Map([[7, "a"]]));
    await store.instancesOf([7]);
    await store.keysFor(["b", "c"]);
    await store.renew(["c"]);
    expect(store.idsOf([7, 100, 101, 102, 999])).toEqual([
      [7, "a"],
      [100, "b"],
      [101, "c"],
      [102, "c"],
    ]);
    const stale = new ListedKeyStore(
      {
        keysFor: async (ids) => new Map(ids.map((id) => [id, 7])),
        instancesOf: async () => new Map(),
        renew: async () => new Map(),
      },
      new Map([[7, "a"]]),
    );
    await stale.instancesOf([7]);
    await stale.keysFor(["z"]);
    expect(stale.idsOf([7])).toEqual([[7, "a"]]);
  });

  it("forgets keys a keyframe no longer holds, once they are older than the keyframe before", async () => {
    const store = new ListedKeyStore(new MemoryKeyStore(1));
    await store.keysFor(["a", "b", "c"]);
    store.retain([2]);
    expect(store.idsOf([1, 2, 3])).toEqual([
      [1, "a"],
      [2, "b"],
      [3, "c"],
    ]);
    await store.keysFor(["d"]);
    store.retain([2]);
    expect(store.idsOf([1, 2, 3, 4])).toEqual([
      [2, "b"],
      [4, "d"],
    ]);
  });
});
