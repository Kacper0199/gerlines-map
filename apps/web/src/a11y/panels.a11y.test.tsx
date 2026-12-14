// @vitest-environment happy-dom
import { changeLocale } from "@gerlines/i18n";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { axeViolations } from "../../test/helpers/axe.ts";
import { boundForPanels } from "../../test/helpers/load.ts";
import { MapFailure } from "../components/MapErrorBoundary.tsx";
import { Attribution } from "../components/shell/Attribution.tsx";
import { DesktopShell } from "../components/shell/DesktopShell.tsx";
import { TimeDock } from "../components/shell/dock/TimeDock.tsx";
import { HomeView } from "../components/shell/home/HomeView.tsx";
import { LandChip } from "../components/shell/LandChip.tsx";
import { LocaleSwitch } from "../components/shell/LocaleSwitch.tsx";
import { LayersCard } from "../components/shell/layers/LayersCard.tsx";
import { LAYERS_AREA_ID, MapButtons } from "../components/shell/MapButtons.tsx";
import { PhoneShell } from "../components/shell/PhoneShell.tsx";
import { CreditsPage } from "../credits/CreditsPage.tsx";
import type { DataStatus } from "../motion/protocol.ts";
import { initialState, useAppStore } from "../state/store.ts";
import { SkipLink } from "./SkipLink.tsx";

boundForPanels();

const STATUS: DataStatus = {
  state: "live",
  dataTimeMs: Date.parse("2026-10-23T19:34:00Z"),
  trips: 2665,
  realtime: 2234,
  untracked: 37,
  counts: { hsr: 151, ld: 40, night: 3, rfast: 463, reg: 610, sbahn: 621, foreign: 777 },
  delayCounts: { ok: 2000, minor: 300, major: 100, severe: 20, none: 245, foreign: 777 },
  operatorCounts: {
    db: 1600,
    transdev: 140,
    kvvh: 90,
    netinera: 80,
    hlb: 60,
    sweg: 40,
    other: 550,
    unknown: 55,
  },
  error: undefined,
};

beforeEach(async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 404 })),
  );
  await changeLocale("en");
  useAppStore.setState({ ...initialState(), status: STATUS });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function clean(element: React.ReactElement) {
  const { container } = render(element);
  expect(await axeViolations(container)).toEqual([]);
}

describe("shell controls have no axe violations", () => {
  it("the home view of the panel, loading and with counts", async () => {
    useAppStore.setState({ status: initialState().status });
    await clean(<HomeView />);
    cleanup();
    useAppStore.setState({ status: STATUS });
    await clean(<HomeView />);
  });

  it("the home view in every colour mode, with a hidden category and a hidden group, in German and Polish", async () => {
    for (const colourMode of ["category", "delay", "operator"] as const) {
      useAppStore.setState({ colourMode, hiddenCategories: ["reg"], hiddenOperatorGroups: ["db"] });
      await clean(<HomeView />);
      cleanup();
    }
    for (const locale of ["de", "pl"] as const) {
      await changeLocale(locale);
      useAppStore.setState({ colourMode: "operator" });
      await clean(<HomeView phone />);
      cleanup();
    }
  });

  it("the time dock in every data state", async () => {
    for (const state of ["live", "recorded", "stale", "loading", "error"] as const) {
      useAppStore.setState({ status: { ...STATUS, state } });
      await clean(<TimeDock />);
      cleanup();
    }
  });

  it("map buttons and the language switch", async () => {
    await clean(
      <>
        <MapButtons
          onZoom={() => undefined}
          onNorth={() => undefined}
          layersOpen
          onLayers={() => undefined}
        />
        <div id={LAYERS_AREA_ID} />
      </>,
    );
    cleanup();
    await clean(<LocaleSwitch />);
  });

  it("the layers card on every style, with the terrain switches", async () => {
    for (const mapStyle of ["dark", "light", "satellite", "terrain"] as const) {
      useAppStore.setState({ mapStyle, terrain3d: mapStyle === "terrain", buildings: true });
      await clean(<LayersCard onClose={() => undefined} />);
      cleanup();
    }
  });

  it("the chip of a focused Land", async () => {
    useAppStore.setState({ focusLand: "DE-BY" });
    await clean(<LandChip />);
  });
});

describe("whole shells have no axe violations and keep their landmarks", () => {
  function page(shell: React.ReactElement) {
    return (
      <main>
        <SkipLink />
        {shell}
      </main>
    );
  }

  it("desktop shell", async () => {
    const { container } = render(page(<DesktopShell onZoom={() => undefined} />));
    expect(await axeViolations(container, { page: true })).toEqual([]);
  });

  it("phone shell", async () => {
    const { container } = render(page(<PhoneShell />));
    expect(await axeViolations(container, { page: true })).toEqual([]);
  });

  it("attribution, on desktop and on the phone", async () => {
    await clean(<Attribution />);
    cleanup();
    await clean(<Attribution phone />);
  });
});

describe("overlays and pages have no axe violations", () => {
  it("the phone sheet at each detent keeps its handle named for what a press does", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <main>
        <PhoneShell />
      </main>,
    );
    const handle = container.querySelector("[data-slot=sheet-handle]") as HTMLElement;
    expect(handle.getAttribute("aria-label")).toBe("Show more of the panel");
    await user.click(handle);
    expect(handle.getAttribute("aria-label")).toBe("Show at full height");
    expect(await axeViolations(container)).toEqual([]);
    await user.click(handle);
    expect(handle.getAttribute("aria-label")).toBe("Show less of the panel");
    expect(await axeViolations(container)).toEqual([]);
  });

  it("the map failure notice", async () => {
    await clean(<MapFailure onReload={() => undefined} />);
  });

  it("the photo credits page with photos and without", async () => {
    const photo = {
      photoId: "db-403-p1",
      seriesId: "db-403",
      seriesName: "ICE 3",
      small: { url: "/api/v1/photos/db-403-p1-330-0123456789ab.jpg", width: 330, height: 220 },
      large: { url: "/api/v1/photos/db-403-p1-960-0123456789ab.jpg", width: 960, height: 640 },
      focus: { x: 0.5, y: 0.5 },
      title: "ICE 3 in Köln.JPG",
      author: "Rail Fan",
      authorUrl: "https://commons.wikimedia.org/wiki/User:Rail_Fan",
      licence: "CC BY-SA 4.0",
      licenceUrl: "https://creativecommons.org/licenses/by-sa/4.0",
      sourceUrl: "https://commons.wikimedia.org/wiki/File:ICE_3.jpg",
    };
    const answer = (photos: unknown[]) => async () =>
      new Response(JSON.stringify({ photos }), { status: 200 });
    const full = render(<CreditsPage fetcher={answer([photo])} />);
    await screen.findByRole("heading", { name: "ICE 3" });
    expect(await axeViolations(full.container, { page: true })).toEqual([]);
    cleanup();
    const empty = render(<CreditsPage fetcher={answer([])} />);
    await waitFor(() => expect(empty.container.querySelector("h1")).toBeTruthy());
    expect(await axeViolations(empty.container, { page: true })).toEqual([]);
  });
});
