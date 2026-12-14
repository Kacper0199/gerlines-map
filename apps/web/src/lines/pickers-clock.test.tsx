// @vitest-environment happy-dom
import { changeLocale } from "@gerlines/i18n";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import trainsExample from "../../../../packages/schema/examples/running-trains.json" with {
  type: "json",
};
import { pickedTrainOf } from "../components/train/picked-trains.ts";
import { initialState, useAppStore } from "../state/store.ts";
import { TrainPicker } from "./Pickers.tsx";
import { resetLinesStore } from "./store.ts";

vi.mock("./world-clock.ts", () => ({
  worldClock: { observe: () => undefined, read: () => null },
  clockPinned: false,
  followMapClock: () => undefined,
}));

beforeEach(async () => {
  await changeLocale("en");
  useAppStore.setState(initialState());
  resetLinesStore();
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], shouldAdvanceTime: true });
  vi.setSystemTime(Date.parse("2026-12-11T10:00:00Z"));
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(trainsExample), { status: 200 })),
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("keeps no listed time on the device's clock for a list read while the map had no instant", async () => {
  render(<TrainPicker />);
  await vi.advanceTimersByTimeAsync(5_000);
  const row = await waitFor(() => {
    const found = document.querySelector<HTMLButtonElement>("[data-slot=pick-train-row]");
    if (!found) throw new Error("no row yet");
    return found;
  });
  fireEvent.click(row);
  const picked = useAppStore.getState().selectedId;
  expect(picked).not.toBeNull();
  expect(pickedTrainOf(picked)).toBeNull();
});
