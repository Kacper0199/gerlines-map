// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type AutoRetryFailure, autoRetryDelay, useAutoRetry } from "./use-auto-retry.ts";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

interface Props {
  readonly failure: AutoRetryFailure | null;
  readonly recovered: boolean;
}

function mount(failure: AutoRetryFailure) {
  const retry = vi.fn();
  const initialProps: Props = { failure, recovered: false };
  const hook = renderHook((props: Props) => useAutoRetry(props.failure, props.recovered, retry), {
    initialProps,
  });
  return { retry, ...hook };
}

describe("useAutoRetry", () => {
  it("asks again after 15 s, then after 30 s, and starts over once an answer came", () => {
    const failure = { kind: "unavailable" };
    const { retry, rerender } = mount(failure);
    act(() => vi.advanceTimersByTime(15_000));
    expect(retry).toHaveBeenCalledTimes(1);
    rerender({ failure: null, recovered: false });
    rerender({ failure, recovered: false });
    act(() => vi.advanceTimersByTime(29_000));
    expect(retry).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(1_000));
    expect(retry).toHaveBeenCalledTimes(2);
    rerender({ failure: null, recovered: true });
    rerender({ failure, recovered: false });
    act(() => vi.advanceTimersByTime(15_000));
    expect(retry).toHaveBeenCalledTimes(3);
  });

  it("never repeats a question the server has settled", () => {
    const { retry } = mount({ kind: "not-configured" });
    act(() => vi.advanceTimersByTime(600_000));
    expect(retry).not.toHaveBeenCalled();
  });

  it("waits as long as the server asks and never longer than two minutes by itself", () => {
    expect(autoRetryDelay(0, 40)).toBe(40_000);
    expect(autoRetryDelay(9)).toBe(120_000);
  });
});
