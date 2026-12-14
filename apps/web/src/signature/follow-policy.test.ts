import { describe, expect, it } from "vitest";
import {
  AUTO_FOLLOW_STORAGE_KEY,
  FOLLOW_VIEW_STORAGE_KEY,
  initialAutoFollow,
  initialFollowView,
  startView,
  storeAutoFollow,
  storeFollowView,
} from "./follow-policy.ts";

function storage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
}

const broken = {
  getItem: () => {
    throw new Error("no storage");
  },
  setItem: () => {
    throw new Error("no storage");
  },
};

describe("follow view preference", () => {
  it("starts behind the train until the reader chooses another view", () => {
    expect(initialFollowView(storage())).toBe("behind");
  });

  it("keeps the view chosen by hand", () => {
    const store = storage();
    storeFollowView(store, "around");
    expect(store.getItem(FOLLOW_VIEW_STORAGE_KEY)).toBe("around");
    expect(initialFollowView(store)).toBe("around");
    storeFollowView(store, "north");
    expect(initialFollowView(store)).toBe("north");
  });

  it("takes nothing it does not know from the storage, and lives without one", () => {
    expect(initialFollowView(storage({ [FOLLOW_VIEW_STORAGE_KEY]: "sideways" }))).toBe("behind");
    expect(initialFollowView(broken)).toBe("behind");
    expect(() => storeFollowView(broken, "around")).not.toThrow();
  });

  it("starts a circling view north up under reduced motion, where nothing circles", () => {
    expect(startView("around", false)).toBe("around");
    expect(startView("around", true)).toBe("north");
    expect(startView("behind", true)).toBe("behind");
  });
});

describe("auto follow preference", () => {
  it("is on until the reader switches it off", () => {
    expect(initialAutoFollow(storage())).toBe(true);
    expect(initialAutoFollow(broken)).toBe(true);
  });

  it("keeps the stored choice", () => {
    const store = storage();
    storeAutoFollow(store, false);
    expect(store.getItem(AUTO_FOLLOW_STORAGE_KEY)).toBe("off");
    expect(initialAutoFollow(store)).toBe(false);
  });
});
