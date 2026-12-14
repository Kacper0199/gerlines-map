// @vitest-environment happy-dom
import { cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EscapeHidden, useEscape, useEscapeFirst } from "./use-escape.ts";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function press(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  window.dispatchEvent(event);
  return event;
}

function Layer({ onEscape, enabled }: { onEscape: () => void; enabled?: boolean }) {
  useEscape(onEscape, enabled);
  return null;
}

describe("useEscape", () => {
  it("runs on Escape and on no other key", () => {
    const onEscape = vi.fn();
    renderHook(() => useEscape(onEscape));
    press("a");
    press("Enter");
    expect(onEscape).not.toHaveBeenCalled();
    press("Escape");
    expect(onEscape).toHaveBeenCalledTimes(1);
  });

  it("leaves an Escape another layer has already used alone", () => {
    const onEscape = vi.fn();
    renderHook(() => useEscape(onEscape));
    const used = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    used.preventDefault();
    window.dispatchEvent(used);
    expect(onEscape).not.toHaveBeenCalled();
  });

  it("does nothing while disabled and runs once enabled", () => {
    const onEscape = vi.fn();
    const { rerender } = renderHook(({ enabled }) => useEscape(onEscape, enabled), {
      initialProps: { enabled: false },
    });
    press("Escape");
    expect(onEscape).not.toHaveBeenCalled();
    rerender({ enabled: true });
    press("Escape");
    expect(onEscape).toHaveBeenCalledTimes(1);
  });

  it("ignores the Escape that ends an input method composition", () => {
    const onEscape = vi.fn();
    renderHook(() => useEscape(onEscape));
    press("Escape", { isComposing: true });
    press("Escape", { keyCode: 229 });
    expect(onEscape).not.toHaveBeenCalled();
  });

  it("removes its window listener on unmount", () => {
    const remove = vi.spyOn(window, "removeEventListener");
    const onEscape = vi.fn();
    const { unmount } = renderHook(() => useEscape(onEscape));
    unmount();
    expect(remove).toHaveBeenCalledWith("keydown", expect.any(Function));
    press("Escape");
    expect(onEscape).not.toHaveBeenCalled();
  });

  it("calls the latest handler without moving its layer", () => {
    const first = vi.fn();
    const second = vi.fn();
    const below = vi.fn();
    const { rerender } = render(
      <>
        <Layer onEscape={below} />
        <Layer onEscape={first} />
      </>,
    );
    rerender(
      <>
        <Layer onEscape={below} />
        <Layer onEscape={second} />
      </>,
    );
    press("Escape");
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    expect(below).not.toHaveBeenCalled();
  });

  it("gives one Escape to the layer on top only, then to the one under it once that is gone", () => {
    const under = vi.fn();
    const top = vi.fn();
    const { rerender } = render(
      <>
        <Layer onEscape={under} />
        <Layer onEscape={top} />
      </>,
    );
    press("Escape");
    expect(top).toHaveBeenCalledTimes(1);
    expect(under).not.toHaveBeenCalled();
    rerender(<Layer onEscape={under} />);
    press("Escape");
    expect(top).toHaveBeenCalledTimes(1);
    expect(under).toHaveBeenCalledTimes(1);
  });

  it("passes a disabled layer by, so the enabled one under it takes the key", () => {
    const under = vi.fn();
    const top = vi.fn();
    render(
      <>
        <Layer onEscape={under} />
        <Layer onEscape={top} enabled={false} />
      </>,
    );
    press("Escape");
    expect(top).not.toHaveBeenCalled();
    expect(under).toHaveBeenCalledTimes(1);
  });

  it("puts a layer that opens later on top", () => {
    const first = vi.fn();
    const later = vi.fn();
    const { rerender } = render(<Layer key="first" onEscape={first} />);
    rerender(
      <>
        <Layer key="later" onEscape={later} />
        <Layer key="first" onEscape={first} />
      </>,
    );
    press("Escape");
    expect(later).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
  });

  it("gives no Escape to a layer out of sight, so the one in sight takes it even when older", () => {
    const shown = vi.fn();
    const hidden = vi.fn();
    render(
      <>
        <Layer onEscape={shown} />
        <EscapeHidden value>
          <Layer onEscape={hidden} />
        </EscapeHidden>
      </>,
    );
    press("Escape");
    expect(hidden).not.toHaveBeenCalled();
    expect(shown).toHaveBeenCalledTimes(1);
  });

  it("lets a first taker keep the key from every layer, and pass it on when it does not act", () => {
    const top = vi.fn();
    let acting = true;
    function Taker() {
      useEscapeFirst(() => acting);
      return null;
    }
    render(
      <>
        <Taker />
        <Layer onEscape={top} />
      </>,
    );
    press("Escape");
    expect(top).not.toHaveBeenCalled();
    acting = false;
    press("Escape");
    expect(top).toHaveBeenCalledTimes(1);
  });
});
