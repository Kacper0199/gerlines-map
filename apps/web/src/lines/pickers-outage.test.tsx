// @vitest-environment happy-dom
import { changeLocale } from "@gerlines/i18n";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import trainsExample from "../../../../packages/schema/examples/running-trains.json" with {
  type: "json",
};
import { initialState, useAppStore } from "../state/store.ts";
import { TrainPicker } from "./Pickers.tsx";
import { resetLinesStore } from "./store.ts";

vi.mock("./world-clock.ts", () => ({
  worldClock: { observe: () => undefined, read: () => Date.parse("2026-11-07T10:00:00Z") },
  clockPinned: true,
  followMapClock: () => undefined,
}));

const frameTimeMs = Date.parse("2026-11-07T09:58:00Z");

beforeEach(async () => {
  await changeLocale("en");
  useAppStore.setState(initialState());
  resetLinesStore();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(trainsExample), { status: 200 })),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function outage(frame: boolean, state: "error" | "stale" = "error") {
  useAppStore.setState({
    status: {
      ...initialState().status,
      state,
      ...(state === "error" ? { error: "upstream_unavailable" as const } : {}),
      ...(frame ? { trips: 2996, dataTimeMs: frameTimeMs, frameTimeMs } : { framed: false }),
    },
  });
}

function spokenText(root: HTMLElement): string {
  const labels = [...root.querySelectorAll("[aria-label]")].map((element) =>
    element.getAttribute("aria-label"),
  );
  return [root.textContent, ...labels].join(" ");
}

it("names its search after running trains while the map is live", async () => {
  useAppStore.setState({
    status: { ...initialState().status, state: "live", trips: 2996, frameTimeMs },
  });
  render(<TrainPicker />);
  expect(await screen.findByRole("searchbox", { name: "Search running trains" })).toBeTruthy();
});

it.each([
  ["after a first frame", true],
  ["since the page loaded", false],
])("does not say running while the live data is out %s", async (_when, frame) => {
  outage(frame);
  const { container } = render(<TrainPicker />);
  await screen.findAllByRole("button", { name: /^Open / });
  expect(screen.getByRole("searchbox", { name: "Search trains" })).toBeTruthy();
  expect(spokenText(container)).not.toMatch(/running/i);
});

it("does not say running while the live data is stale", async () => {
  outage(true, "stale");
  const { container } = render(<TrainPicker />);
  await screen.findAllByRole("button", { name: /^Open / });
  expect(screen.getByRole("searchbox", { name: "Search trains" })).toBeTruthy();
  expect(spokenText(container)).not.toMatch(/running/i);
});
