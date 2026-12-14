import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeKeyframe } from "@gerlines/live-frame";
import { afterEach, describe, expect, it } from "vitest";
import { ListedKeyStore, MemoryKeyStore } from "../engine/keys.ts";
import { listingIds } from "./id-list.ts";
import { FileStore } from "./storage.ts";

let root = "";

afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
  root = "";
});

const keyframe = encodeKeyframe({
  kind: "keyframe",
  sequence: 5,
  timetableVersion: 1,
  shapeEpoch: 1,
  timeBase: 1_792_922_400,
  trips: [],
});

describe("listingIds", () => {
  it("lists the ids only after the frame object is written, so a failed write leaves no list", async () => {
    root = await mkdtemp(join(tmpdir(), "live-ids-"));
    const store = new FileStore(root);
    const order: string[] = [];
    const sink = listingIds(
      {
        object: async () => {
          order.push("object");
          throw new Error("disk full");
        },
        head: async () => {},
      },
      new FileStore(root),
      new ListedKeyStore(new MemoryKeyStore(1)),
    );
    await expect(sink.object("k", 5, keyframe)).rejects.toThrow("disk full");
    expect(order).toEqual(["object"]);
    expect(await readdir(root)).toEqual([]);
    const written = listingIds(
      {
        object: (kind, sequence, bytes) => store.object(kind, sequence, bytes),
        head: async () => {},
      },
      store,
      new ListedKeyStore(new MemoryKeyStore(1)),
    );
    await written.object("k", 5, keyframe);
    expect((await readdir(root)).sort()).toEqual(["ids", "k"]);
  });
});
