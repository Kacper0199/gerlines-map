/** A text as pieces of up to three words, each with the white space around it, in order. */
export function wordPieces(text: string): string[] {
  return text.match(/\s*\S+(?:\s+\S+){0,2}\s*/g) ?? (text === "" ? [] : [text]);
}

/** Waits `ms`, or until the signal aborts. */
export function pause(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

/**
 * Gives text out a few words at a time. The provider holds the text of a turn that offers tools
 * until the turn has ended, so an answer reaches the service whole; without this it would reach
 * the viewer whole too. Nothing is given out before the first wait, so text that is refused in
 * the same burst is cancelled before any of it shows.
 */
export class Pacer {
  private readonly out: (piece: string) => void;
  private readonly delayMs: number;
  private readonly signal: AbortSignal;
  private readonly queue: string[] = [];
  private draining: Promise<void> | null = null;

  constructor(out: (piece: string) => void, delayMs: number, signal: AbortSignal) {
    this.out = out;
    this.delayMs = delayMs;
    this.signal = signal;
  }

  add(text: string): void {
    this.queue.push(...wordPieces(text));
    this.draining ??= this.drain();
  }

  /** Drops what has not been given out yet. */
  cancel(): void {
    this.queue.length = 0;
  }

  /** Resolves once everything added has been given out or cancelled. */
  async settled(): Promise<void> {
    while (this.draining !== null) await this.draining;
  }

  private async drain(): Promise<void> {
    await Promise.resolve();
    while (this.queue.length > 0) {
      await pause(this.delayMs, this.signal);
      const piece = this.queue.shift();
      if (piece !== undefined) this.out(piece);
    }
    this.draining = null;
  }
}
