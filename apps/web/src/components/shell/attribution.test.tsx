// @vitest-environment happy-dom
import { changeLocale } from "@gerlines/i18n";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initialState, useAppStore } from "../../state/store.ts";
import { Attribution } from "./Attribution.tsx";

beforeEach(async () => {
  await changeLocale("en", { persist: false });
  useAppStore.setState(initialState());
});
afterEach(cleanup);

const line = () => document.querySelector("[data-slot=attribution]") as HTMLElement;
const hiddenBelowWide = (element: Element | null) =>
  element?.closest(".hidden")?.className.includes("min-[1536px]:inline") ?? false;

describe("Attribution", () => {
  it("is one line of credits that is always there: no button folds it away", () => {
    render(<Attribution />);
    expect(screen.getByRole("complementary", { name: "Data sources" })).toBe(line());
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("always names OpenStreetMap, as its attribution guidelines ask, with a link that opens safely", () => {
    render(<Attribution />);
    const link = screen.getByRole("link", { name: "OpenStreetMap contributors" });
    expect(link.getAttribute("href")).toBe("https://www.openstreetmap.org/copyright");
    expect(link.getAttribute("rel")).toContain("noopener");
    expect(link.className).toContain("whitespace-nowrap");
    expect(hiddenBelowWide(link)).toBe(false);
    expect(line().textContent).toContain("© OpenStreetMap contributors");
  });

  it("keeps the BKG note in the line itself at every width, as the BKG asks", () => {
    render(<Attribution />);
    expect(line().textContent).toContain("© BKG (2026) dl-de/by-2-0 (Daten verändert)");
    expect(hiddenBelowWide(screen.getByRole("link", { name: "© BKG (2026)" }))).toBe(false);
    expect(screen.getByRole("link", { name: "dl-de/by-2-0" }).getAttribute("href")).toBe(
      "https://www.govdata.de/dl-de/by-2-0",
    );
  });

  it("names the tile sources at every width and the train sources from 1536 px wide", () => {
    render(<Attribution />);
    for (const name of ["OpenMapTiles", "OpenFreeMap"]) {
      expect(screen.getByRole("link", { name }).closest(".hidden"), name).toBeNull();
    }
    for (const name of ["DELFI", "gtfs.de"]) {
      expect(hiddenBelowWide(screen.getByRole("link", { name })), name).toBe(true);
    }
  });

  it("ends with the links to every source and licence, the privacy page and the Impressum", () => {
    render(<Attribution />);
    const links = screen.getAllByRole("link").map((link) => link.textContent);
    expect(links.slice(-3)).toEqual(["Sources and licences", "Privacy", "Impressum"]);
    for (const name of ["Sources and licences", "Privacy", "Impressum"]) {
      expect(screen.getByRole("link", { name }).getAttribute("rel")).toBeNull();
    }
  });

  it.each(["light", "dark", "terrain"] as const)(
    "credits the elevation source of the relief in the %s style",
    (style) => {
      act(() => useAppStore.getState().setMapStyle(style));
      render(<Attribution />);
      const link = screen.getByRole("link", { name: "© Mapterhorn" });
      expect(link.getAttribute("href")).toBe("https://mapterhorn.com/attribution/");
      expect(hiddenBelowWide(link)).toBe(false);
    },
  );

  it("credits the imagery sources in place of the elevation in the satellite style", () => {
    act(() => useAppStore.getState().setMapStyle("satellite"));
    render(<Attribution />);
    expect(screen.getByRole("link", { name: "VersaTiles" }).getAttribute("href")).toBe(
      "https://versatiles.org/sources/",
    );
    expect(
      screen.getByText(/Land survey offices and modified Copernicus Sentinel data/),
    ).toBeTruthy();
    expect(screen.queryByRole("link", { name: "© Mapterhorn" })).toBeNull();
  });

  it("names the imagery providers in Polish", async () => {
    act(() => useAppStore.getState().setMapStyle("satellite"));
    await act(() => changeLocale("pl", { persist: false }));
    render(<Attribution />);
    expect(screen.getByText(/zmodyfikowane dane Copernicus Sentinel/)).toBeTruthy();
  });

  it("shows OpenStreetMap, the BKG note, the elevation credit and the Sources link on the phone", () => {
    render(<Attribution phone />);
    expect(line().textContent).toContain("© OpenStreetMap contributors");
    expect(line().textContent).toContain("© BKG (2026) dl-de/by-2-0 (Daten verändert)");
    expect(screen.getByRole("link", { name: "© Mapterhorn" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Sources and licences" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Privacy" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Impressum" })).toBeNull();
    expect(screen.getByRole("link", { name: "DELFI" }).closest(".hidden")).not.toBeNull();
  });
});
