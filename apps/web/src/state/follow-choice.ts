import type { FollowView } from "../map/follow-controller.ts";
import { storeFollowView } from "../signature/follow-policy.ts";
import { useAppStore } from "./store.ts";

/** The reader picked a view of Follow by its name (the card, the O key, the switch): it is shown and kept for next time. */
export function chooseFollowView(view: FollowView): void {
  useAppStore.getState().setFollowView(view, true);
  storeFollowView(window.localStorage, view);
}
