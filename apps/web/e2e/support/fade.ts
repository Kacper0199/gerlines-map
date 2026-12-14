import type { Locator } from "@playwright/test";

export interface FadePicture {
  /** The frame time of the picture, ms on the page's clock. */
  readonly time: number;
  /** The computed opacity of the faded element, or null while it is not in the page. */
  readonly opacity: number | null;
  /**
   * An opacity transition of the element waited for its start at this picture. The compositor runs it from its first
   * frame and tells the page its start time later, so until then the page reads the first value while the screen fades.
   */
  readonly pending?: boolean;
}

/** An opacity transition the browser created on the faded element, read from its keyframes and timing. */
export interface FadeTransition {
  readonly from: number;
  readonly to: number;
  readonly duration: number;
  readonly easing: string;
  /** When it started on the document timeline, the clock of the pictures; null if it never started. */
  readonly start: number | null;
}

export interface FadeEvent {
  readonly type: "transitionrun" | "transitionend" | "transitioncancel";
  /** The elapsed time the event reports, ms. */
  readonly elapsed: number;
}

export interface FadeRecord {
  readonly pictures: readonly FadePicture[];
  readonly transitions: readonly FadeTransition[];
  readonly events: readonly FadeEvent[];
}

export interface FadeReading {
  readonly transition: FadeTransition | null;
  /** The transition ran to its end: a transitionend at its full duration and no transitioncancel. */
  readonly ran: boolean;
  readonly between: number;
  /**
   * The pictures that should show a value between the ends: read after the page had the transition's start time,
   * at a time where its easing puts the opacity more than 2 % from either end.
   */
  readonly expected: number;
  /** Whether enough pictures fell inside the fade to count those between the two ends. */
  readonly judged: boolean;
  /** The pictures (from 1) that move the opacity back against the fade. */
  readonly against: readonly number[];
  readonly last: number | null;
  readonly why: string;
}

/** A fade shorter than this reads as a pop. */
export const MIN_FADE_MS = 100;
/**
 * The pictures between the two ends are counted when at least three of them should show a value between (at 60 Hz a
 * 200 ms fade shows five to nine). The CI runner (two cores, SwiftShader) drew one picture every 200 ms, so a fade
 * that runs its full time there shows none or one between its ends (measured with Chromium at a twentieth of the CPU
 * rate: a picture every 80 to 360 ms, one or two inside the fade, and the transition ran its full 200 ms). The
 * compositor runs an opacity transition from its first frame and gives the page its start time a frame or two later
 * (on SwiftShader up to 900 ms later), backdated: the pictures read before show the first value
 * (`FadePicture.pending`). None of it says anything of the app.
 */
export const MIN_BETWEEN = 3;
const EDGE = 0.02;
const SAME = 0.01;
const KEYWORD_EASINGS: Record<string, readonly [number, number, number, number]> = {
  linear: [0, 0, 1, 1],
  ease: [0.25, 0.1, 0.25, 1],
  "ease-in": [0.42, 0, 1, 1],
  "ease-out": [0, 0, 0.58, 1],
  "ease-in-out": [0.42, 0, 0.58, 1],
};

/** The eased progress at `x` (0 to 1) of a cubic-bezier or keyword easing, or null for any other easing. */
export function easedProgress(easing: string, x: number): number | null {
  const bezier = /^cubic-bezier\(([^)]*)\)$/.exec(easing.trim());
  const points = bezier
    ? (bezier[1] as string).split(",").map(Number)
    : KEYWORD_EASINGS[easing.trim()];
  if (points?.length !== 4 || points.some(Number.isNaN)) return null;
  const [x1, y1, x2, y2] = points as [number, number, number, number];
  const curve = (t: number, a: number, b: number) =>
    3 * (1 - t) ** 2 * t * a + 3 * (1 - t) * t * t * b + t ** 3;
  let low = 0;
  let high = 1;
  for (let step = 0; step < 50; step += 1) {
    const t = (low + high) / 2;
    if (curve(t, x1, x2) < x) low = t;
    else high = t;
  }
  return curve((low + high) / 2, y1, y2);
}

function expectedBetween(
  pictures: readonly FadePicture[],
  transition: FadeTransition | null,
): number {
  if (!transition || transition.start === null || transition.duration <= 0) return 0;
  const { start, duration, easing } = transition;
  return pictures.filter((picture) => {
    if (picture.pending || picture.opacity === null) return false;
    const x = (picture.time - start) / duration;
    if (x <= 0 || x >= 1) return false;
    const progress = easedProgress(easing, x);
    return progress !== null && progress > EDGE && progress < 1 - EDGE;
  }).length;
}

/**
 * Reads whether the element faded from `from` to `to`. The browser's own transition is the proof that works at any
 * picture rate: an opacity transition with those ends and at least `MIN_FADE_MS`, run to its end. The pictures add
 * what a viewer sees: none moves against the fade, the last shows `to`, and, where at least three of them fell inside
 * the fade, at least three show a value between the ends.
 */
export function readFade(record: FadeRecord, from: number, to: number): FadeReading {
  const transition =
    record.transitions.find(
      (candidate) => Math.abs(candidate.from - from) < SAME && Math.abs(candidate.to - to) < SAME,
    ) ?? null;
  const duration = transition?.duration ?? 0;
  const ran =
    transition !== null &&
    record.events.some(
      (event) => event.type === "transitionend" && Math.abs(event.elapsed - duration) < 1,
    ) &&
    !record.events.some((event) => event.type === "transitioncancel");
  const shown = record.pictures.filter(
    (picture): picture is FadePicture & { opacity: number } => picture.opacity !== null,
  );
  const low = Math.min(from, to);
  const high = Math.max(from, to);
  const between = shown.filter(
    (picture) => picture.opacity > low + EDGE && picture.opacity < high - EDGE,
  ).length;
  const sign = Math.sign(to - from);
  const against: number[] = [];
  for (let i = 1; i < shown.length; i += 1) {
    const step =
      (shown[i] as FadePicture & { opacity: number }).opacity -
      (shown[i - 1] as FadePicture & { opacity: number }).opacity;
    if (step * sign < -SAME) against.push(i);
  }
  const expected = expectedBetween(record.pictures, transition);
  const judged = expected >= MIN_BETWEEN;
  const last = shown.at(-1)?.opacity ?? null;
  const why = !transition
    ? `no opacity transition from ${from} to ${to}, transitions ${JSON.stringify(record.transitions)}`
    : !ran
      ? `the ${duration} ms transition did not run to its end, events ${JSON.stringify(record.events)}`
      : judged
        ? `a ${duration} ms transition, ${between} pictures between the ends where ${expected} should be`
        : `a ${duration} ms transition ran to its end, ${expected} pictures fell inside it, too few to count those between the ends`;
  return { transition, ran, between, expected, judged, against, last, why };
}

/**
 * Sets `scrollTop` on `scroller` and records the element `target` until its opacity transition ends (at most
 * `timeout` ms): its opacity in every picture, the opacity transitions the browser created on it and their events. A
 * style change is read as soon as the page changes, so a transition that starts and ends between two pictures is
 * still recorded. The timeout is long because SwiftShader was measured to draw no picture for up to 10 s before the bar's
 * first one.
 */
export function recordFade(
  scroller: Locator,
  target: string,
  scrollTop: number,
  timeout = 20_000,
): Promise<FadeRecord> {
  return scroller.evaluate(
    async (element, { target, scrollTop, timeout }) => {
      const pictures: { time: number; opacity: number | null; pending: boolean }[] = [];
      const transitions: {
        from: number;
        to: number;
        duration: number;
        easing: string;
        start: number | null;
      }[] = [];
      const created: CSSTransition[] = [];
      const events: {
        type: "transitionrun" | "transitionend" | "transitioncancel";
        elapsed: number;
      }[] = [];
      const known = new WeakSet<Animation>();
      const read = () => {
        const node = document.querySelector(target);
        if (!node) return null;
        const opacity = Number(getComputedStyle(node).opacity);
        const fresh = node
          .getAnimations()
          .filter(
            (animation): animation is CSSTransition =>
              animation instanceof CSSTransition &&
              animation.transitionProperty === "opacity" &&
              !known.has(animation),
          );
        for (const animation of fresh) {
          known.add(animation);
          created.push(animation);
          const effect = animation.effect as KeyframeEffect;
          const frames = effect.getKeyframes();
          const timing = effect.getComputedTiming();
          transitions.push({
            from: Number(frames[0]?.opacity),
            to: Number(frames.at(-1)?.opacity),
            duration: Number(timing.duration),
            easing: String(timing.easing),
            start: null,
          });
        }
        return opacity;
      };
      const types = ["transitionrun", "transitionend", "transitioncancel"] as const;
      const listener = (event: Event) => {
        const transition = event as TransitionEvent;
        if (transition.propertyName !== "opacity" || !(event.target as Element).matches(target))
          return;
        events.push({
          type: event.type as (typeof types)[number],
          elapsed: transition.elapsedTime * 1000,
        });
      };
      for (const type of types) document.addEventListener(type, listener, true);
      const observer = new MutationObserver(() => read());
      observer.observe(element, { subtree: true, childList: true, attributes: true });
      const start = performance.now();
      const pending = () => created.some((animation) => animation.pending);
      pictures.push({ time: start, opacity: read(), pending: pending() });
      element.scrollTop = scrollTop;
      let after = 0;
      while (after < 2 && performance.now() - start < timeout) {
        const time = await new Promise<number>((done) => requestAnimationFrame(done));
        pictures.push({ time, opacity: read(), pending: pending() });
        if (events.some((event) => event.type !== "transitionrun")) after += 1;
      }
      observer.disconnect();
      for (const type of types) document.removeEventListener(type, listener, true);
      const starts = created.map((animation) =>
        animation.startTime === null ? null : Number(animation.startTime),
      );
      return {
        pictures,
        transitions: transitions.map((transition, index) => ({
          ...transition,
          start: starts[index] ?? null,
        })),
        events,
      };
    },
    { target, scrollTop, timeout },
  );
}
