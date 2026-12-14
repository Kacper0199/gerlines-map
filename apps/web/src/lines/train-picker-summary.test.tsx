// @vitest-environment happy-dom
import { changeLocale } from "@gerlines/i18n";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { initialState, useAppStore } from "../state/store.ts";
import { TrainPickerSummary } from "./drawers.tsx";

beforeEach(() => changeLocale("en"));
afterEach(cleanup);

it("calls the trains running only while the count is the present of the map", () => {
  const frameTimeMs = Date.parse("2026-11-13T16:10:00Z");
  const status = {
    ...initialState().status,
    state: "live",
    trips: 2996,
    dataTimeMs: frameTimeMs,
    frameTimeMs,
  } as const;
  useAppStore.setState({ status });
  const { container } = render(<TrainPickerSummary />);
  expect(container.textContent).toContain("running");
  act(() =>
    useAppStore.setState({ status: { ...status, state: "error", error: "upstream_unavailable" } }),
  );
  expect(container.textContent).toBe("2,996 as of 17:10");
});

it("counts the trains still waiting for their track, as the home view does, so the two never disagree after a seek", () => {
  const frameTimeMs = Date.parse("2026-11-13T08:59:00Z");
  useAppStore.setState({
    status: {
      ...initialState().status,
      state: "live",
      trips: 2130,
      untracked: 606,
      dataTimeMs: frameTimeMs,
      frameTimeMs,
    },
  });
  const { container } = render(<TrainPickerSummary />);
  expect(container.textContent).toBe("2,736 running");
});
