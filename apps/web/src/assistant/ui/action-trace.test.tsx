// @vitest-environment happy-dom
import { changeLocale } from "@gerlines/i18n";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OfferedAction } from "../chat/answer.ts";
import type { ScreenSnapshot } from "../screen/snapshot.ts";
import { useScreenActions } from "../screen/store.ts";
import { ActionTrace } from "./ActionTrace.tsx";

const KEY = "turn-1:0";
const OFFERED = {
  key: KEY,
  label: "ICE 788",
  action: { type: "flyTo", target: { kind: "land", landCode: "DE-HE" } },
} as unknown as OfferedAction;
const DONE = { status: "done", before: {} as ScreenSnapshot } as const;

const original = useScreenActions.getState();
let scrolled: Element[] = [];

beforeEach(async () => {
  await changeLocale("en", { persist: false });
  vi.useFakeTimers();
  scrolled = [];
  vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(function (
    this: HTMLElement,
  ) {
    scrolled.push(this);
  });
  useScreenActions.setState({
    traces: {},
    run: async (key) => {
      useScreenActions.setState(({ traces }) => ({ traces: { ...traces, [key]: DONE } }));
    },
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  useScreenActions.setState({ ...original, traces: {} });
});

function inSheet() {
  render(
    <section data-slot="phone-sheet">
      <ActionTrace offered={OFFERED} />
    </section>,
  );
}

describe("ActionTrace on the phone sheet", () => {
  it("leaves the answer where it starts when the answer ran its action by itself", () => {
    inSheet();
    act(() => useScreenActions.setState({ traces: { [KEY]: DONE } }));
    act(() => vi.advanceTimersByTime(1000));
    expect(scrolled).toEqual([]);
  });

  it("brings the trace and its undo into sight once the reader pressed the action", async () => {
    inSheet();
    await act(async () => {
      screen.getByRole("button", { name: /ICE 788/ }).click();
    });
    act(() => vi.advanceTimersByTime(1000));
    expect(scrolled.map((element) => element.getAttribute("data-slot"))).toEqual(["action-trace"]);
  });
});
