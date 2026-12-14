// @vitest-environment happy-dom
import { changeLocale } from "@gerlines/i18n";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { initialState, useAppStore } from "../../state/store.ts";
import { useLinkNotice } from "../../url/link-notice.ts";
import { LinkNotice } from "./LinkNotice.tsx";

beforeEach(async () => {
  await changeLocale("en");
  useAppStore.setState(initialState());
  useLinkNotice.getState().dismiss();
});
afterEach(cleanup);

it("keeps its status region in the page and swaps the words in, so a screen reader reads them", () => {
  render(<LinkNotice />);
  const region = screen.getByRole("status");
  expect(region.textContent).toBe("");
  act(() => useLinkNotice.getState().show("train"));
  expect(screen.getByRole("status")).toBe(region);
  expect(region.textContent).toBe("Train not found");
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.getByRole("status").textContent).toBe("");
});

it("goes when the visitor opens a train", () => {
  render(<LinkNotice />);
  act(() => useLinkNotice.getState().show("line"));
  expect(screen.getByRole("status").textContent).toBe("Line not found");
  act(() => useAppStore.getState().select("6f1c2a7e-6c3b-5d55-9a43-2f6b8e0c1d14"));
  expect(useLinkNotice.getState().miss).toBeNull();
  expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
});
