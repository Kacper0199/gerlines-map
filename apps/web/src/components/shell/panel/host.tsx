import { createContext, type ReactNode, useContext } from "react";
import { createPortal } from "react-dom";

export interface PanelHost {
  /** Where a view's own actions go: the navigation row, before Close. */
  readonly actions: HTMLElement | null;
}

const PanelHostContext = createContext<PanelHost | null>(null);

export const PanelHostProvider = PanelHostContext.Provider;

/**
 * True inside the side panel's navigation stack. There the navigation row holds Back, the view's name and Close, so
 * a card leaves out its own head label and close button.
 */
export function usePanelHosted(): boolean {
  return useContext(PanelHostContext) !== null;
}

/** Renders its children only outside the navigation stack: a card's own head label and close button. */
export function StandaloneOnly({ children }: { children: ReactNode }) {
  return usePanelHosted() ? null : children;
}

/**
 * A view's own actions (the table switch of the statistics): in the navigation row while hosted, in place otherwise.
 */
export function PanelNavActions({ children }: { children: ReactNode }) {
  const host = useContext(PanelHostContext);
  if (host === null) return children;
  return host.actions ? createPortal(children, host.actions) : null;
}
