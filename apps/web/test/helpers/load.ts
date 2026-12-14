import { configure } from "@testing-library/react";
import { vi } from "vitest";

/**
 * How long a test of whole panels may take before it counts as hung. Such a test renders a panel tree,
 * loads its lazy chunks through Vite and runs axe: 0.1 to 0.9 s alone, but only a fraction of a core
 * while the other suites run, where the default 5 s ran out with nothing wrong.
 */
export const PANEL_TEST_TIMEOUT_MS = 30_000;

/** How long a find or waitFor waits for a lazy chunk or a streamed answer; the default is 1 s. */
export const PANEL_FIND_TIMEOUT_MS = 15_000;

/**
 * Bounds that catch a hang without failing a slow machine, for the test file that calls it. They
 * change no assertion: every wait still ends with the same check.
 */
export function boundForPanels(): void {
  vi.setConfig({ testTimeout: PANEL_TEST_TIMEOUT_MS, hookTimeout: PANEL_TEST_TIMEOUT_MS });
  configure({ asyncUtilTimeout: PANEL_FIND_TIMEOUT_MS });
}
