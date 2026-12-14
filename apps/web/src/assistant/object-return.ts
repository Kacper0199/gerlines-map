import { create } from "zustand";
import { useSideStore } from "../state/side-store.ts";

/**
 * Set when the reader took an object of an answer on to Explore: Explore then offers the way back to the
 * conversation on the view that object opened, at the stack depth it first showed at. Views opened above it keep their
 * own Back. Kept small and apart from the assistant panel, since the Explore navigation of the first load reads it.
 */
export const useAssistantReturn = create<{
  readonly waiting: boolean;
  readonly depth: number | null;
}>()(() => ({ waiting: false, depth: null }));

export function leaveForExplore(): void {
  useAssistantReturn.setState({ waiting: true, depth: null });
}

/** The Explore stack showed the view that came from the assistant at this depth: the way back belongs to it. */
export function anchorAssistantReturn(depth: number): void {
  const { waiting, depth: anchored } = useAssistantReturn.getState();
  if (waiting && anchored === null) useAssistantReturn.setState({ depth });
}

/** Whether the view at this stack depth offers the way back to the assistant instead of Back. */
export function returnsToAssistantAt(
  state: { readonly waiting: boolean; readonly depth: number | null },
  depth: number,
): boolean {
  return state.waiting && (state.depth === null || state.depth === depth);
}

/** The Explore stack went home: the view that came from the assistant is gone, and so is the way back. */
export function forgetAssistantReturn(): void {
  if (useAssistantReturn.getState().waiting) {
    useAssistantReturn.setState({ waiting: false, depth: null });
  }
}

export function returnToAssistant(): void {
  useAssistantReturn.setState({ waiting: false, depth: null });
  useSideStore.getState().setSide("assistant");
}

useSideStore.subscribe((next) => {
  if (next.side === "assistant" && useAssistantReturn.getState().waiting) {
    useAssistantReturn.setState({ waiting: false, depth: null });
  }
});
