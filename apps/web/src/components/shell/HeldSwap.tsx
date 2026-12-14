import {
  createContext,
  type ReactNode,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

/** The longest a view is held back while the next one loads; after it the next one shows in whatever state it is. */
export const HOLD_MAX_MS = 1_200;
export const LEAVE_MS = 160;
/** The view that leaves covers the next one with the surface while it fades, so the two texts never mix. */
export const LEAVING_CLASS = "pointer-events-none absolute inset-0 z-10 overflow-hidden bg-surface";
const EASE = "cubic-bezier(.2,.7,.2,1)";

function prefersReducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

type Role = "shown" | "next" | "warm" | "leaving";

interface PaneGate {
  hold(): void;
  release(): void;
}

const PaneGateContext = createContext<PaneGate>({ hold() {}, release() {} });

/**
 * Keeps the view this component sits in hidden until `ready`, while it is the next view of a `HeldSwap`. Elsewhere it
 * does nothing. A view that reads data calls it with "has its first answer or its failure".
 */
export function useHoldPane(ready: boolean): void {
  const gate = useContext(PaneGateContext);
  useLayoutEffect(() => {
    if (ready) return undefined;
    gate.hold();
    return () => gate.release();
  }, [gate, ready]);
}

function MountedProbe({ onMounted }: { onMounted: () => void }) {
  useEffect(onMounted, [onMounted]);
  return null;
}

function Pane({
  role,
  fallback,
  children,
  onReady,
}: {
  role: Role;
  fallback: ReactNode;
  children: ReactNode;
  onReady: () => void;
}) {
  const holds = useRef(0);
  const mounted = useRef(false);
  const done = useRef(false);
  const waiting = useRef(role === "next");
  waiting.current = role === "next";
  const ready = useRef(onReady);
  ready.current = onReady;
  const finish = useCallback(() => {
    if (!waiting.current || done.current || !mounted.current || holds.current > 0) return;
    done.current = true;
    ready.current();
  }, []);
  const gate = useMemo<PaneGate>(
    () => ({
      hold() {
        holds.current += 1;
      },
      release() {
        holds.current = Math.max(0, holds.current - 1);
        queueMicrotask(finish);
      },
    }),
    [finish],
  );
  const onMounted = useCallback(() => {
    mounted.current = true;
    finish();
  }, [finish]);
  useEffect(() => {
    if (role !== "next") return undefined;
    done.current = false;
    finish();
    const timer = window.setTimeout(() => {
      if (done.current) return;
      done.current = true;
      ready.current();
    }, HOLD_MAX_MS);
    return () => window.clearTimeout(timer);
  }, [role, finish]);
  return (
    <PaneGateContext.Provider value={gate}>
      <Suspense fallback={role === "shown" ? fallback : null}>
        {children}
        <MountedProbe onMounted={onMounted} />
      </Suspense>
    </PaneGateContext.Provider>
  );
}

function fade(element: HTMLElement | null, to: number, duration: number, delay = 0): void {
  if (!element || prefersReducedMotion() || typeof element.animate !== "function") return;
  element.animate([{ opacity: 1 - to }, { opacity: to }], {
    duration,
    delay,
    easing: EASE,
    fill: to === 0 ? "forwards" : "backwards",
  });
}

const HIDDEN = "invisible pointer-events-none absolute inset-x-0 top-0 h-0 overflow-hidden";

/**
 * Shows `render(view)`. When `view` changes, the content on screen stays until the next one has loaded (its lazy
 * code, and the first answer of any part that calls `useHoldPane`), at most `HOLD_MAX_MS`; then the next is drawn
 * at once underneath and the last, on an opaque surface, fades out on top of it, so a change of tab never shows a blank, a skeleton or a jump. `warm` names a view
 * the reader is about to choose (the pointer or the focus is on its tab): it starts loading hidden, so the change is
 * ready when it comes. The first view shows at once, with `fallback` while its code loads. Under reduced motion the
 * swap is a cut, still without a blank.
 */
export function HeldSwap({
  view,
  warm = null,
  render,
  fallback = null,
}: {
  view: string;
  warm?: string | null;
  render: (view: string) => ReactNode;
  fallback?: ReactNode;
}) {
  const [shown, setShown] = useState(view);
  const [leaving, setLeaving] = useState<string | null>(null);
  const next = view === shown ? null : view;
  const panes = useRef(new Map<string, HTMLDivElement>());
  const entered = useRef<string | null>(null);
  const current = useRef(shown);
  current.current = shown;
  const requested = useRef(view);
  requested.current = view;
  const reveal = useCallback((key: string) => {
    if (requested.current !== key || current.current === key) return;
    entered.current = key;
    setLeaving(current.current);
    setShown(key);
  }, []);
  useLayoutEffect(() => {
    if (entered.current !== shown) return;
    entered.current = null;
    if (leaving !== null) fade(panes.current.get(leaving) ?? null, 0, LEAVE_MS);
  }, [shown, leaving]);
  useEffect(() => {
    if (leaving === null) return undefined;
    const timer = window.setTimeout(
      () => setLeaving((current) => (current === leaving ? null : current)),
      prefersReducedMotion() ? 0 : LEAVE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [leaving]);
  const roles = new Map<string, Role>();
  roles.set(shown, "shown");
  if (next !== null) roles.set(next, "next");
  if (warm !== null && !roles.has(warm)) roles.set(warm, "warm");
  if (leaving !== null && !roles.has(leaving)) roles.set(leaving, "leaving");
  const place = (key: string) => (element: HTMLDivElement | null) => {
    if (element) panes.current.set(key, element);
    else panes.current.delete(key);
  };
  return (
    <div data-slot="held-swap" className="relative">
      {[...roles].map(([key, role]) => (
        <div
          key={key}
          ref={place(key)}
          data-pane={role}
          aria-hidden={role === "shown" ? undefined : true}
          inert={role !== "shown"}
          className={role === "shown" ? undefined : role === "leaving" ? LEAVING_CLASS : HIDDEN}
        >
          <Pane role={role} fallback={fallback} onReady={() => reveal(key)}>
            {render(key)}
          </Pane>
        </div>
      ))}
    </div>
  );
}
