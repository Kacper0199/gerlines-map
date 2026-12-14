export type HistoryMode = "pushState" | "replaceState";

/**
 * One click is one step of the browser history, even when several address syncs answer it: the first push of a task
 * makes the entry and every later push of the same task rewrites it.
 */
export function createStepGate(
  nextTask: (callback: () => void) => void = (callback) => setTimeout(callback, 0),
) {
  let pushed = false;
  return (wanted: HistoryMode): HistoryMode => {
    if (wanted === "replaceState") return wanted;
    if (pushed) return "replaceState";
    pushed = true;
    nextTask(() => {
      pushed = false;
    });
    return wanted;
  };
}

export const browserStep = createStepGate();
