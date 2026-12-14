// @vitest-environment happy-dom
import { act, cleanup, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSeen } from "./use-seen.ts";

type Callback = (entries: { isIntersecting: boolean }[]) => void;

function stubObserver() {
  const made: {
    callback: Callback;
    disconnect: ReturnType<typeof vi.fn>;
    margin: string | undefined;
    root: Element | null | undefined;
  }[] = [];
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      readonly disconnect = vi.fn();
      constructor(callback: Callback, options?: { rootMargin?: string; root?: Element | null }) {
        made.push({
          callback,
          disconnect: this.disconnect,
          margin: options?.rootMargin,
          root: options?.root,
        });
      }
      observe() {}
      unobserve() {}
    },
  );
  return made;
}

function Probe() {
  const ref = useRef<HTMLDivElement>(null);
  const seen = useSeen(ref);
  return <div ref={ref}>{seen ? "seen" : "waiting"}</div>;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("useSeen", () => {
  it("waits until the element comes near the view, then stays seen", () => {
    const made = stubObserver();
    render(<Probe />);
    expect(screen.getByText("waiting")).toBeTruthy();
    expect(made[0]?.margin).toBe("400px 0px");
    act(() => made[0]?.callback([{ isIntersecting: false }]));
    expect(screen.getByText("waiting")).toBeTruthy();
    act(() => made[0]?.callback([{ isIntersecting: true }]));
    expect(screen.getByText("seen")).toBeTruthy();
    expect(made[0]?.disconnect).toHaveBeenCalled();
  });

  it("watches against the box the element scrolls in, not the page", () => {
    const made = stubObserver();
    render(
      <div data-testid="scroller" style={{ overflowY: "auto" }}>
        <Probe />
      </div>,
    );
    expect(made[0]?.root).toBe(screen.getByTestId("scroller"));
  });

  it("counts as seen once the focus enters the box it scrolls in, so Tab reaches what it holds", () => {
    stubObserver();
    render(
      <div style={{ overflowY: "auto" }}>
        <button type="button">Before</button>
        <Probe />
      </div>,
    );
    expect(screen.getByText("waiting")).toBeTruthy();
    act(() => screen.getByRole("button", { name: "Before" }).focus());
    expect(screen.getByText("seen")).toBeTruthy();
  });

  it("counts as seen at once where the browser has no IntersectionObserver", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    render(<Probe />);
    expect(screen.getByText("seen")).toBeTruthy();
  });
});
