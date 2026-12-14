// @vitest-environment happy-dom
import { act, cleanup, render, screen } from "@testing-library/react";
import { StrictMode, useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HeldSwap, HOLD_MAX_MS, LEAVE_MS, LEAVING_CLASS, useHoldPane } from "./HeldSwap.tsx";

const mounts: string[] = [];
const loaders = new Map<string, (ready: boolean) => void>();

function Loading({ name }: { name: string }) {
  const [ready, setReady] = useState(false);
  useHoldPane(ready);
  useEffect(() => {
    mounts.push(name);
    loaders.set(name, setReady);
  }, [name]);
  return <p>{ready ? `${name} rows` : `${name} loading`}</p>;
}

function Plain({ name }: { name: string }) {
  useEffect(() => {
    mounts.push(name);
  }, [name]);
  return <p>{name} rows</p>;
}

const pane = (text: string) =>
  screen.getByText(text).closest("[data-pane]")?.getAttribute("data-pane");

function swap(view: string, plain = false, warm: string | null = null) {
  return (
    <HeldSwap
      view={view}
      warm={warm}
      render={(key) => (plain ? <Plain name={key} /> : <Loading name={key} />)}
    />
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  mounts.length = 0;
  loaders.clear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("HeldSwap", () => {
  it("shows the first view at once, in whatever state it is", () => {
    render(swap("departures"));
    expect(pane("departures loading")).toBe("shown");
  });

  it("keeps the shown view until the next one has its answer, then shows the next one", async () => {
    const view = render(swap("departures"));
    act(() => loaders.get("departures")?.(true));
    view.rerender(swap("arrivals"));

    expect(pane("departures rows")).toBe("shown");
    expect(pane("arrivals loading")).toBe("next");
    expect(screen.getByText("arrivals loading").closest("[data-pane]")?.hasAttribute("inert")).toBe(
      true,
    );

    await act(async () => {
      loaders.get("arrivals")?.(true);
      await Promise.resolve();
    });
    expect(pane("arrivals rows")).toBe("shown");
    expect(pane("departures rows")).toBe("leaving");

    act(() => vi.advanceTimersByTime(LEAVE_MS));
    expect(screen.queryByText("departures rows")).toBeNull();
  });

  it("keeps the next view's instance when it is shown, so it never loads twice", () => {
    const view = render(swap("departures"));
    view.rerender(swap("arrivals"));
    act(() => loaders.get("arrivals")?.(true));
    expect(mounts).toEqual(["departures", "arrivals"]);
  });

  it("shows a view that holds nothing as soon as it has mounted", () => {
    const view = render(swap("departures", true));
    view.rerender(swap("station", true));
    expect(pane("station rows")).toBe("shown");
  });

  it("shows the next view after the longest hold even when its answer never comes", () => {
    const view = render(swap("departures"));
    view.rerender(swap("arrivals"));
    act(() => vi.advanceTimersByTime(HOLD_MAX_MS - 1));
    expect(pane("arrivals loading")).toBe("next");
    act(() => vi.advanceTimersByTime(1));
    expect(pane("arrivals loading")).toBe("shown");
  });

  it("drops the next view when the reader goes back before it loaded", () => {
    const view = render(swap("departures"));
    view.rerender(swap("arrivals"));
    view.rerender(swap("departures"));
    expect(screen.queryByText("arrivals loading")).toBeNull();
    expect(pane("departures loading")).toBe("shown");
    act(() => vi.advanceTimersByTime(HOLD_MAX_MS));
    expect(pane("departures loading")).toBe("shown");
  });

  it("keeps holding under StrictMode, whose second effect pass releases and holds again", async () => {
    const strict = (view: string) => <StrictMode>{swap(view)}</StrictMode>;
    const view = render(strict("departures"));
    view.rerender(strict("arrivals"));
    await act(async () => {
      await Promise.resolve();
    });
    expect(pane("arrivals loading")).toBe("next");
    await act(async () => {
      loaders.get("arrivals")?.(true);
      await Promise.resolve();
    });
    expect(pane("arrivals rows")).toBe("shown");
  });

  it("loads a warm view hidden, so choosing it swaps without waiting", async () => {
    const view = render(swap("departures"));
    view.rerender(swap("departures", false, "arrivals"));
    expect(pane("arrivals loading")).toBe("warm");
    await act(async () => {
      loaders.get("arrivals")?.(true);
      await Promise.resolve();
    });
    expect(pane("arrivals rows")).toBe("warm");
    expect(pane("departures loading")).toBe("shown");

    view.rerender(swap("arrivals", false, "arrivals"));
    await act(async () => {
      await Promise.resolve();
    });
    expect(pane("arrivals rows")).toBe("shown");
    expect(mounts).toEqual(["departures", "arrivals"]);
  });

  it("draws the next view at once under the last, which covers it with the surface while it fades", async () => {
    const view = render(swap("departures"));
    view.rerender(swap("arrivals"));
    await act(async () => {
      loaders.get("arrivals")?.(true);
      await Promise.resolve();
    });
    const leaving = screen.getByText("departures loading").closest("[data-pane]") as HTMLElement;
    expect(leaving.className).toBe(LEAVING_CLASS);
    expect(LEAVING_CLASS.split(" ")).toContain("bg-surface");
    const shown = screen.getByText("arrivals rows").closest("[data-pane]") as HTMLElement;
    expect(shown.getAnimations?.() ?? []).toHaveLength(0);
  });
});
