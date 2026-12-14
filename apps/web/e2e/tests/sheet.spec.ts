import type { Locator, Page } from "@playwright/test";
import { INVENTED_STATION as STATION } from "../server/invented.ts";
import { dwellingTrain, FIXTURE } from "../support/fixture.ts";
import { AUTO_FOLLOW_KEY, expect, test } from "../support/test.ts";

/** The rests of the sheet on a screen 844 px high: the peek at home, 56 %, and up to 68 px under the top. */
const HEIGHTS = { peek: 184, half: 473, full: 776 } as const;

async function drag(page: Page, handle: Locator, by: number): Promise<void> {
  const box = await handle.boundingBox();
  if (!box) throw new Error("the sheet has no handle");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + by, { steps: 12 });
  // rests before the release, so the drag is no flick and the sheet settles by its position
  await page.waitForTimeout(150);
  await page.mouse.move(x, y + by + 1);
  await page.mouse.up();
}

test("the sheet steps through its detents by press, arrow keys and drag", async ({ app, page }) => {
  await app.open();
  const sheet = page.locator("[data-slot=phone-sheet]");
  const handle = page.locator("[data-slot=sheet-handle]");
  const dock = page.locator("[data-slot=time-dock]");
  const rests = async (detent: keyof typeof HEIGHTS) => {
    await expect(sheet).toHaveAttribute("data-detent", detent);
    await expect
      .poll(async () => Math.round((await sheet.boundingBox())?.height ?? 0))
      .toBe(HEIGHTS[detent]);
  };
  await rests("peek");
  await handle.click();
  await rests("half");
  await handle.click();
  await rests("full");
  await expect(dock).toBeHidden();
  await handle.click();
  await rests("peek");
  await expect(dock).toBeVisible();

  await handle.press("ArrowUp");
  await rests("half");
  await handle.press("ArrowDown");
  await rests("peek");

  await drag(page, handle, -250);
  await rests("half");
  await drag(page, handle, -260);
  await rests("full");
  await drag(page, handle, 560);
  await rests("peek");
});

type Region = "top" | "sheet" | "float" | "other";

interface Stop {
  readonly region: Region;
  readonly detent: string | null;
  readonly name: string;
  /** The floating part that holds the focus: the time dock, the map buttons or the credits. */
  readonly part: string | null;
  /** Why the focused element cannot be seen, or null when it can. */
  readonly hidden: string | null;
}

interface Edge {
  readonly slot: string;
  readonly top: number;
  readonly bottom: number;
}

/** Which part of the shell holds the focus, read in the page. */
interface Focus {
  readonly slot: string | null;
  readonly detent: string | null;
  readonly name: string;
  readonly part: string | null;
}

/** Where the focused element is drawn, read in the page; `covered` names what lies over its centre. */
interface Seen {
  readonly box: { readonly top: number; readonly bottom: number; readonly height: number };
  readonly clips: readonly Edge[];
  readonly screen: number;
  readonly covered: string | null;
}

const REGIONS: Readonly<Record<string, Region>> = {
  "phone-top": "top",
  "phone-sheet": "sheet",
  "phone-float": "float",
};

function readFocus(page: Page): Promise<Focus> {
  return page.evaluate(() => {
    const active =
      document.activeElement instanceof HTMLElement ? document.activeElement : document.body;
    const sheet = document.querySelector("[data-slot=phone-sheet]");
    const label = active.getAttribute("aria-label") ?? active.textContent;
    return {
      slot:
        ["phone-top", "phone-sheet", "phone-float"].find((each) =>
          active.closest(`[data-slot=${each}]`),
        ) ?? null,
      detent: sheet?.getAttribute("data-detent") ?? null,
      name: `${active.tagName.toLowerCase()} ${label}`.slice(0, 60),
      part:
        active
          .closest("[data-slot=time-dock], [data-slot=map-buttons], [data-slot=attribution]")
          ?.getAttribute("data-slot") ?? null,
    };
  });
}

function readBox(page: Page): Promise<Seen> {
  return page.evaluate(() => {
    const active =
      document.activeElement instanceof HTMLElement ? document.activeElement : document.body;
    const shown =
      [active, active.closest("label"), active.parentElement].find(
        (each): each is HTMLElement =>
          each instanceof HTMLElement && each.getBoundingClientRect().width > 2,
      ) ?? active;
    const rect = shown.getBoundingClientRect();
    const clips: Edge[] = [];
    for (let at = shown.parentElement; at && at !== document.body; at = at.parentElement) {
      if (getComputedStyle(at).overflowY === "visible") continue;
      const edge = at.getBoundingClientRect();
      clips.push({ slot: at.dataset.slot ?? at.tagName, top: edge.top, bottom: edge.bottom });
    }
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    const over = hit && !shown.contains(hit) && !hit.contains(shown) ? hit : null;
    return {
      box: { top: rect.top, bottom: rect.bottom, height: rect.height },
      clips,
      screen: window.innerHeight,
      covered: over?.closest("[data-slot]")?.getAttribute("data-slot") ?? over?.tagName ?? null,
    };
  });
}

/** Why the focused element cannot be seen: off screen, outside a box that clips it, or under another element. */
function hiddenReason({ box, clips, screen, covered }: Seen): string | null {
  const span = `${Math.round(box.top)} to ${Math.round(box.bottom)}`;
  if (box.height === 0) return "no box";
  if (box.top < -1 || box.bottom > screen + 1) return `off screen ${span}`;
  const clip = clips.find((edge) => box.top < edge.top - 1 || box.bottom > edge.bottom + 1);
  if (clip)
    return `clipped by ${clip.slot} at ${Math.round(clip.top)} to ${Math.round(clip.bottom)}, element ${span}`;
  return covered === null ? null : `under ${covered}`;
}

/** Where the focus is, the detent, and whether the focused element is in sight: on screen, inside the sheet and every box that clips it, not under the dock or the search. */
async function where(page: Page): Promise<Stop> {
  const { slot, detent, name, part } = await readFocus(page);
  const region: Region = (slot === null ? undefined : REGIONS[slot]) ?? "other";
  const hidden = region === "other" ? null : hiddenReason(await readBox(page));
  return { region, detent, name, part, hidden };
}

/** Tabs from the search field until the focus has passed through the floating controls, or 240 steps. */
async function tabFromSearch(page: Page): Promise<Stop[]> {
  await page.getByRole("combobox", { name: "Search" }).focus();
  const stops: Stop[] = [];
  for (let step = 0; step < 240; step += 1) {
    await page.keyboard.press("Tab");
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    const stop = await where(page);
    stops.push(stop);
    const seenFloat = stops.some((each) => each.region === "float");
    if (seenFloat && stop.region !== "float") break;
  }
  return stops;
}

function regions(stops: readonly Stop[]): Region[] {
  const order: Region[] = [];
  for (const { region } of stops)
    if (region !== "other" && order.at(-1) !== region) order.push(region);
  return order;
}

/** `dock` is false where the view steps the time dock aside, as a whole-country panel above its peek does. */
async function expectSheetFirst(page: Page, dock = true): Promise<void> {
  const stops = await tabFromSearch(page);
  expect(regions(stops).slice(0, 3), JSON.stringify(stops, null, 1)).toEqual([
    "top",
    "sheet",
    "float",
  ]);
  expect(stops.filter((stop) => stop.detent === "full")).toEqual([]);
  expect(stops.filter((stop) => stop.hidden !== null)).toEqual([]);
  const parts = new Set(stops.map((stop) => stop.part));
  expect(parts.has("map-buttons"), JSON.stringify(stops, null, 1)).toBe(true);
  expect(parts.has("time-dock"), JSON.stringify(stops, null, 1)).toBe(dock);
}

test.describe("page order on the phone", () => {
  test("the keyboard goes from the search into the sheet, which rises to the half at most, then to the dock and the map buttons", async ({
    app,
    page,
  }) => {
    await app.open();
    await expectSheetFirst(page);
  });

  test("the same with a train card open", async ({ app, page }) => {
    await app.open({ query: { train: FIXTURE.tripInstanceIds.regional } });
    await expect(page.getByRole("article").first()).toContainText("24349");
    await expectSheetFirst(page);
  });

  test("the same with a board open", async ({ app, page }) => {
    await app.open({ query: { station: STATION.id } });
    await expect(page.locator("li[data-row]").first()).toBeVisible();
    await expectSheetFirst(page);
  });

  test("the same with Statistics open", async ({ app, page }) => {
    await app.open();
    await page.locator("[data-slot=stats-button]").click();
    await expect(page.getByRole("article", { name: "Statistics" })).toContainText("%");
    await expect(page.locator("[data-slot=time-dock]")).toBeHidden();
    await expectSheetFirst(page, false);
  });

  test("from a sheet dragged to the full height, Tab out of its last control lowers it to the half and reaches the dock", async ({
    app,
    page,
  }) => {
    await app.open();
    const sheet = page.locator("[data-slot=phone-sheet]");
    await page.locator("[data-slot=sheet-handle]").click();
    await page.locator("[data-slot=sheet-handle]").click();
    await expect(sheet).toHaveAttribute("data-detent", "full");
    await expect(page.locator("[data-slot=phone-float]")).toHaveAttribute("inert");
    const stops: Stop[] = [];
    await page.locator("[data-slot=sheet-handle]").focus();
    for (let step = 0; step < 240; step += 1) {
      await page.keyboard.press("Tab");
      const stop = await where(page);
      stops.push(stop);
      if (stop.region !== "sheet") break;
    }
    const last = stops.at(-1);
    expect(last?.region, JSON.stringify(stops, null, 1)).toBe("float");
    expect(last?.hidden).toBeNull();
    await expect(sheet).toHaveAttribute("data-detent", "half");
    await expect(page.locator("[data-slot=phone-float]")).not.toHaveAttribute("inert");
    expect(stops.filter((stop) => stop.region === "sheet" && stop.detent !== "full")).toEqual([]);

    await page.keyboard.press("Shift+Tab");
    expect((await where(page)).region).toBe("sheet");
    await expect(sheet).toHaveAttribute("data-detent", "half");
  });
});

test("a station raises the sheet to the half, Back lowers it again", async ({ app, page }) => {
  await app.open();
  const sheet = page.locator("[data-slot=phone-sheet]");
  await page.getByRole("combobox", { name: "Search" }).fill("Musterstadt");
  await page.getByRole("option", { name: /Musterstadt Hbf/ }).click();
  await expect(sheet.getByRole("heading", { name: STATION.name })).toBeVisible();
  await expect(sheet).toHaveAttribute("data-detent", "half");
  await page.locator("[data-slot=panel-back]").click();
  await expect(sheet).toHaveAttribute("data-detent", "peek");
  await expect(page.locator("[data-slot=panel-stack]")).toHaveAttribute("data-view", "home");
});

test.describe("the camera in motion", () => {
  test.use({ reducedMotion: "no-preference" });

  test("a Follow that starts by itself leaves the sheet where it is, the button lowers it, and a tap on a view does not scroll it", async ({
    app,
    page,
  }) => {
    app.tolerate(/\/trains\/(manifest\.json|palette\.png)$/);
    await page.addInitScript((key) => window.localStorage.setItem(key, "on"), AUTO_FOLLOW_KEY);
    const { train, lon, lat } = dwellingTrain(FIXTURE.detailedKeys.regional);
    await app.open();
    await app.view(lon, lat, 14);
    const at = await app.project(lon, lat);
    await page.mouse.click(at.x, at.y);
    await expect(page.getByText(`Train ${train.trainNumber}`)).toBeVisible();
    const sheet = page.locator("[data-slot=phone-sheet]");
    const follow = page.getByRole("button", { name: "Follow" });
    await expect(sheet).toHaveAttribute("data-detent", "half");
    await expect
      .poll(() => page.evaluate(() => window.gerlinesLive?.cameraOwner()))
      .toBe("selection");
    await page.waitForFunction(() => window.gerlinesMap?.isMoving() === false);

    await page.evaluate(
      (target) => window.gerlinesMap?.jumpTo({ center: [target.lon, target.lat], zoom: 16 }),
      { lon, lat },
    );
    await expect(follow).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => page.evaluate(() => window.gerlinesLive?.cameraOwner())).toBe("follow");
    await page.waitForTimeout(600);
    await expect(sheet).toHaveAttribute("data-detent", "half");
    await expect
      .poll(async () => Math.round((await sheet.boundingBox())?.height ?? 0))
      .toBe(HEIGHTS.half);

    await follow.click();
    await expect(follow).toHaveAttribute("aria-pressed", "false");
    await follow.click();
    await expect(follow).toHaveAttribute("aria-pressed", "true");
    await expect(sheet).toHaveAttribute("data-detent", "peek");

    const views = page.getByRole("radiogroup", { name: "Camera" });
    await expect(views).toBeInViewport({ ratio: 1 });
    const scrolled = () =>
      page.evaluate(() =>
        [...document.querySelectorAll("[data-slot=phone-sheet] *")]
          .map((node) => node.scrollTop)
          .reduce((sum, top) => sum + top, 0),
      );
    /** A tap at the place of the option: a locator click would scroll the option into view by itself. */
    const tap = async (name: string) => {
      const box = await views.getByText(name).boundingBox();
      if (!box) throw new Error(`no option ${name}`);
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    };
    expect(await scrolled()).toBe(0);
    await tap("Around");
    await expect(views.getByRole("radio", { name: "Around" })).toBeChecked();
    await page.waitForTimeout(400);
    expect(await scrolled()).toBe(0);
    await tap("North up");
    await expect(views.getByRole("radio", { name: "North up" })).toBeChecked();
    await page.waitForTimeout(400);
    expect(await scrolled()).toBe(0);
    await expect(sheet).toHaveAttribute("data-detent", "peek");
  });
});

test("Route fits the way ahead above the sheet at its half and the map does not say it cannot", async ({
  app,
  page,
}) => {
  const warnings: string[] = [];
  page.on("console", (message) => {
    if (/cannot fit/i.test(message.text())) warnings.push(message.text());
  });
  const { train, lon, lat } = dwellingTrain(FIXTURE.detailedKeys.regional);
  await app.open();
  await app.view(lon, lat, 14);
  const at = await app.project(lon, lat);
  await page.mouse.click(at.x, at.y);
  await expect(page.getByText(`Train ${train.trainNumber}`)).toBeVisible();
  await expect(page.locator("[data-slot=phone-sheet]")).toHaveAttribute("data-detent", "half");
  await page.waitForFunction(() => window.gerlinesMap?.isMoving() === false);
  const before = await page.evaluate(() => window.gerlinesMap?.getZoom() ?? Number.NaN);

  await page.getByRole("button", { name: "Route" }).click();
  await expect
    .poll(() => page.evaluate(() => window.gerlinesMap?.getZoom() ?? Number.NaN))
    .toBeLessThan(before - 0.5);
  await page.waitForFunction(() => window.gerlinesMap?.isMoving() === false);
  expect(warnings).toEqual([]);
});

test.describe("a train the map does not draw, on a short phone", () => {
  test.use({ viewport: { width: 360, height: 780 } });

  test("keeps the country above the sheet instead of flying south of it", async ({ app, page }) => {
    const trip = FIXTURE.tripInstanceIds.regional;
    await page.route(new RegExp(`/api/v1/trains/${trip}(\\?.*)?$`), async (route) => {
      const response = await route.fetch();
      const detail = (await response.json()) as Record<string, unknown>;
      await route.fulfill({ response, json: { ...detail, frameKey: null } });
    });
    await app.open({ query: { train: trip } });
    const sheet = page.locator("[data-slot=phone-sheet]");
    await expect(sheet).toHaveAttribute("data-detent", "half");
    await expect(page.getByRole("button", { name: "Share" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Follow" })).toHaveCount(0);
    await page.waitForTimeout(1200);
    await page.waitForFunction(() => window.gerlinesMap?.isMoving() === false);
    const seen = await page.evaluate(() => {
      const map = window.gerlinesMap;
      const y = (lon: number, lat: number) => map?.project([lon, lat]).y ?? Number.NaN;
      return {
        north: y(9.43, 54.78),
        south: y(11.1, 47.49),
        owner: window.gerlinesLive?.cameraOwner(),
      };
    });
    const top = (await sheet.boundingBox())?.y ?? 0;
    expect(seen.owner).toBe("free");
    expect(seen.north).toBeGreaterThan(60);
    expect(seen.south).toBeGreaterThan(seen.north + 120);
    expect(seen.south).toBeLessThan(top);
  });
});
