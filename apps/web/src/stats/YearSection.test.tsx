// @vitest-environment happy-dom
import { changeLocale } from "@gerlines/i18n";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import network from "./fixtures/network-2025-11.json" with { type: "json" };
import { YearSection } from "./YearSection.tsx";

type Callback = (entries: { isIntersecting: boolean }[]) => void;

let observed: Callback | null = null;

beforeEach(async () => {
  await changeLocale("en");
  observed = null;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: Callback) {
        observed = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("YearSection", () => {
  it("asks for the year only once the section comes near the view", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify(network), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    render(
      <YearSection
        area={{ kind: "station", id: "8000105", name: "X" }}
        last="2025-11-30"
        tables={false}
      />,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetch).not.toHaveBeenCalled();
    act(() => observed?.([{ isIntersecting: true }]));
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(String(fetch.mock.calls[0]?.at(0))).toContain("from=2024-11-30&to=2025-11-30");
  });
});
