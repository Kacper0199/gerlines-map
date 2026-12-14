// @vitest-environment happy-dom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initialState, useAppStore } from "../../../state/store.ts";
import { NoticesRow } from "./NoticesRow.tsx";

const TRAIN = "267eb487-1400-54c2-bb4b-97f4d56d9392";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function shownAt(ms: number) {
  useAppStore.setState({
    status: { ...initialState().status, state: "live", dataTimeMs: ms },
  });
}

describe("NoticesRow", () => {
  it("drops the row of a train the notices do not know and does not ask for it again as time goes on", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn(async () => Response.json({ error: "not_found" }, { status: 404 }));
    vi.stubGlobal("fetch", fetch);
    useAppStore.setState(initialState());
    shownAt(Date.parse("2026-11-13T11:00:00Z"));
    render(<NoticesRow trainId={TRAIN} />);
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect(fetch).toHaveBeenCalledTimes(1);
    for (let minute = 1; minute <= 3; minute += 1) {
      act(() => shownAt(Date.parse("2026-11-13T11:00:00Z") + minute * 60_000));
      await act(() => vi.advanceTimersByTimeAsync(60_000));
    }
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Delay reasons")).toBeNull();
  });
});
