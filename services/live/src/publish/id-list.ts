import { decodeDelta, decodeKeyframe, frameToObject } from "@gerlines/live-frame";
import type { FrameSink } from "../engine/engine.ts";
import type { ListedKeyStore } from "../engine/keys.ts";
import type { FileStore } from "./storage.ts";

/**
 * The sink that lists, after each keyframe object and before its head, the instance behind every key
 * it holds, and after each delta the instance behind every key no list since that keyframe named
 * (`ids/` beside the frames; a crash between object and list leaves an object above the head, which
 * starts a new chain anyway),
 * so `restoreChain` can give a restarted engine the published keys even when the key store is gone.
 * `listed` are the keys the restored chain's lists already name.
 */
export function listingIds(
  sink: FrameSink,
  store: FileStore,
  keys: ListedKeyStore,
  listed: Iterable<number> = [],
): FrameSink {
  let named = new Set(listed);
  return {
    object: async (kind, sequence, bytes) => {
      if (kind === "k") {
        const held = frameToObject(decodeKeyframe(bytes)).trips.map((trip) => trip.key);
        keys.retain(held);
        const entries = keys.idsOf(held);
        await sink.object(kind, sequence, bytes);
        await store.writeIds("k", sequence, entries);
        named = new Set(held);
        return;
      }
      const added = frameToObject(decodeDelta(bytes))
        .trips.map((trip) => trip.key)
        .filter((key) => !named.has(key));
      const entries = keys.idsOf(added);
      await sink.object(kind, sequence, bytes);
      if (entries.length > 0) await store.writeIds("d", sequence, entries);
      for (const [key] of entries) named.add(key);
    },
    head: (bytes, head) => sink.head(bytes, head),
  };
}
