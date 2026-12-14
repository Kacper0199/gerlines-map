import {
  type ScreenAction,
  ScreenAction as ScreenActionSchema,
} from "@gerlines/assistant-contract";
import { create, type StoreApi, type UseBoundStore } from "zustand";
import { reportScreenChange } from "./changes.ts";
import { type ActionFailure, type ActionResult, runAction } from "./run.ts";
import { readScreen, type ScreenSnapshot, undoAction } from "./snapshot.ts";

export type ActionTrace =
  | { readonly status: "running" }
  | { readonly status: "done"; readonly before: ScreenSnapshot }
  | { readonly status: "undone" }
  | { readonly status: "failed"; readonly reason: ActionFailure };

export interface ScreenActionState {
  /** What became of each action of this visit, by message and part; an action of a reloaded conversation has none. */
  readonly traces: Readonly<Record<string, ActionTrace>>;
  /** Runs an action the answer applies by itself, once. */
  apply(key: string, action: unknown): void;
  run(key: string, action: ScreenAction): Promise<void>;
  undo(key: string, action: ScreenAction): void;
}

export interface ScreenActionDependencies {
  readonly run: (action: ScreenAction) => Promise<ActionResult>;
  readonly read: () => ScreenSnapshot;
  readonly undo: (action: ScreenAction, before: ScreenSnapshot) => void;
}

export function createScreenActions({
  run,
  read,
  undo,
}: ScreenActionDependencies): UseBoundStore<StoreApi<ScreenActionState>> {
  let queue: Promise<void> = Promise.resolve();
  return create<ScreenActionState>()((set, get) => {
    const write = (key: string, trace: ActionTrace) =>
      set(({ traces }) => ({ traces: { ...traces, [key]: trace } }));
    const perform = async (key: string, action: ScreenAction) => {
      const before = read();
      const result = await run(action);
      if (result !== "done") {
        write(key, { status: "failed", reason: result === "dropped" ? "error" : result });
        return;
      }
      write(key, { status: "done", before });
      reportScreenChange();
    };
    return {
      traces: {},
      apply: (key, action) => {
        const parsed = ScreenActionSchema.safeParse(action);
        if (!parsed.success || get().traces[key] !== undefined) return;
        void get().run(key, parsed.data);
      },
      run: (key, action) => {
        if (get().traces[key]?.status !== "running") {
          write(key, { status: "running" });
          queue = queue.then(() => perform(key, action));
        }
        return queue;
      },
      undo: (key, action) => {
        const trace = get().traces[key];
        if (trace?.status !== "done") return;
        undo(action, trace.before);
        write(key, { status: "undone" });
      },
    };
  });
}

export const useScreenActions = createScreenActions({
  run: (action) => runAction(action),
  read: readScreen,
  undo: undoAction,
});
