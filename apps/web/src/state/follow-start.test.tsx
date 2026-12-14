// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useFollowStart } from "./follow-start.ts";
import { initialState, useAppStore } from "./store.ts";

function Probe({ onStart }: { onStart: () => void }) {
  useFollowStart(onStart);
  return null;
}

beforeEach(() => {
  useAppStore.setState(initialState());
});

afterEach(cleanup);

describe("useFollowStart", () => {
  it("fires once each time the reader starts Follow, and not when it ends", () => {
    const onStart = vi.fn();
    render(<Probe onStart={onStart} />);
    const store = useAppStore.getState();
    store.select("live:5");
    expect(onStart).not.toHaveBeenCalled();
    store.setFollowing(true);
    expect(onStart).toHaveBeenCalledTimes(1);
    store.setFollowView("around", true);
    expect(onStart).toHaveBeenCalledTimes(1);
    store.setFollowing(false);
    expect(onStart).toHaveBeenCalledTimes(1);
    store.setFollowing(true, { view: "north" });
    expect(onStart).toHaveBeenCalledTimes(2);
  });

  it("stays quiet for a Follow that started by itself: nothing on the page moves for it", () => {
    const onStart = vi.fn();
    render(<Probe onStart={onStart} />);
    const store = useAppStore.getState();
    store.select("live:5");
    store.setFollowing(true, { view: "north", auto: true });
    expect(useAppStore.getState()).toMatchObject({ following: true, followAuto: true });
    expect(onStart).not.toHaveBeenCalled();
    store.setFollowView("behind", true);
    expect(onStart).not.toHaveBeenCalled();
  });

  it("calls the handler of the latest render and lets go when it unmounts", () => {
    const first = vi.fn();
    const second = vi.fn();
    const view = render(<Probe onStart={first} />);
    view.rerender(<Probe onStart={second} />);
    useAppStore.getState().select("live:5");
    useAppStore.getState().setFollowing(true);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    view.unmount();
    useAppStore.getState().setFollowing(false);
    useAppStore.getState().setFollowing(true);
    expect(second).toHaveBeenCalledTimes(1);
  });
});
