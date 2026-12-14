/**
 * A message of the stepping hook (test builds only): moves the worker's clock on by `advance` ms and pins it there,
 * or lets it run with the wall again (`advance` null). The worker answers each one once the messages before it are
 * handled, so the page knows the frames it asked for have been sent.
 */
export interface SteppedClockMessage {
  readonly type: "stepped-clock";
  readonly id: number;
  readonly advance: number | null;
}

export interface SteppedClockReply {
  readonly type: "stepped-clock";
  readonly id: number;
}

export interface SteppedClock {
  now(): number;
  /** Takes a message meant for the clock and answers it; false for any other message. */
  handle(message: unknown): boolean;
}

function isSteppedClockMessage(message: unknown): message is SteppedClockMessage {
  return (
    typeof message === "object" &&
    message !== null &&
    (message as { type?: unknown }).type === "stepped-clock"
  );
}

/** The worker's clock: the wall's, until a stepping hook pins it and moves it on by whole frame times. */
export function steppedClock(
  wall: () => number,
  reply: (message: SteppedClockReply) => void,
): SteppedClock {
  let pinned: number | null = null;
  return {
    now: () => pinned ?? wall(),
    handle(message) {
      if (!isSteppedClockMessage(message)) return false;
      const { advance, id } = message;
      pinned = advance === null || !Number.isFinite(advance) ? null : (pinned ?? wall()) + advance;
      reply({ type: "stepped-clock", id });
      return true;
    },
  };
}
