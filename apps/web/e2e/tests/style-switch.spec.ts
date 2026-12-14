import type { Page } from "@playwright/test";
import { serveElevation } from "../support/elevation.ts";
import { expect, READY_MS, test } from "../support/test.ts";

type Look = "dark" | "light" | "satellite" | "terrain-flat" | "terrain-3d";

const STYLE_BUTTON: Readonly<Record<Look, string>> = {
  dark: "Dark",
  light: "Light",
  satellite: "Satellite",
  "terrain-flat": "Terrain",
  "terrain-3d": "Terrain",
};

const STYLE_OF: Readonly<Record<Look, "dark" | "light" | "satellite" | "terrain">> = {
  dark: "dark",
  light: "light",
  satellite: "satellite",
  "terrain-flat": "terrain",
  "terrain-3d": "terrain",
};

/**
 * Every map style switch is a MapLibre style diff, which can keep parts of the style it leaves. The always-on walk takes
 * the switches that kept something before (the relief of Dark and Light into Terrain flat and 3D, the light of 3D
 * buildings out of Terrain) and compares only where it lands in Dark or Terrain; `style-switch.test.ts` covers every pair
 * in the unit tests. `E2E_STYLE_PAIRS=1` walks all 20 ordered pairs of the five looks in the browser and compares at
 * every stop (about four times as long). A Terrain look is reached flat or in 3D as the 3D terrain switch was last
 * left, so each walk turns it in Terrain before it leaves for the pairs that arrive in the other one.
 */
const ALL_PAIRS = Boolean(process.env.E2E_STYLE_PAIRS);

const LOSSY_WALK: readonly Look[] = [
  "dark",
  "terrain-flat",
  "light",
  "terrain-flat",
  "satellite",
  "terrain-flat",
  "terrain-3d",
  "dark",
  "terrain-3d",
  "light",
  "terrain-3d",
  "satellite",
  "terrain-3d",
  "dark",
];

const FULL_WALK: readonly Look[] = [
  "dark",
  "light",
  "satellite",
  "dark",
  "satellite",
  "light",
  "dark",
  "terrain-flat",
  "light",
  "terrain-flat",
  "satellite",
  "terrain-flat",
  "dark",
  "terrain-flat",
  "terrain-3d",
  "dark",
  "terrain-3d",
  "light",
  "terrain-3d",
  "satellite",
  "terrain-3d",
  "terrain-flat",
];

const WALK = ALL_PAIRS ? FULL_WALK : LOSSY_WALK;
const COMPARED: readonly Look[] = ALL_PAIRS
  ? ["dark", "light", "satellite", "terrain-flat", "terrain-3d"]
  : ["dark", "terrain-flat", "terrain-3d"];

interface Drawn {
  readonly layers: unknown[];
  readonly sources: Record<string, unknown>;
  readonly terrain: unknown;
  readonly light: unknown;
}

/**
 * What MapLibre holds and draws: every layer as its style layer serialises, the sources without their data, the light
 * it lights by. The station tiers are left out: they come as the view asks for them, whatever the style.
 */
function drawn(page: Page): Promise<Drawn> {
  return page.evaluate(() => {
    const map = window.gerlinesMap;
    if (!map) throw new Error("no map");
    const style = map.getStyle();
    const byView = (id: string) => /^stations-\d/.test(id);
    const sources = Object.fromEntries(
      Object.entries(style.sources)
        .filter(([id]) => !byView(id))
        .map(([id, source]) => {
          const { data: _data, ...rest } = source as { data?: unknown };
          return [id, rest];
        }),
    );
    return {
      layers: style.layers.filter((entry) => !byView(entry.id)),
      sources,
      terrain: map.getTerrain() ?? null,
      light: map.style.light.getLight(),
    };
  });
}

async function openStyleCard(page: Page): Promise<void> {
  const layers = page.getByRole("button", { name: "Map layers" });
  if ((await layers.getAttribute("aria-expanded")) !== "true") await layers.click();
  await expect(page.locator("[data-slot=layers-card]")).toBeVisible();
}

async function terrainIs3d(page: Page): Promise<boolean> {
  return page.evaluate(() => Boolean(window.gerlinesMap?.getTerrain()));
}

async function switchTo(page: Page, look: Look): Promise<void> {
  await openStyleCard(page);
  await page
    .locator("[data-slot=layers-card]")
    .getByRole("button", { name: STYLE_BUTTON[look], exact: true })
    .click();
  if (!look.startsWith("terrain")) return;
  const wanted = look === "terrain-3d";
  await expect.poll(() => page.getByRole("switch", { name: "3D terrain" }).count()).toBe(1);
  if ((await terrainIs3d(page)) !== wanted) {
    await openStyleCard(page);
    await page.getByRole("switch", { name: "3D terrain" }).click();
  }
  await expect.poll(() => terrainIs3d(page)).toBe(wanted);
}

async function settled(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const map = window.gerlinesMap;
      return map?.loaded() && !map.isMoving() && window.gerlinesLive?.reliefSettled() === true;
    },
    null,
    { timeout: READY_MS },
  );
}

test.use({ reducedMotion: "no-preference" });

test("a switch between two map styles draws what a fresh load of the second draws", async ({
  app,
  page,
}) => {
  test.slow();
  await serveElevation(page, false);

  const fresh = new Map<Look, Drawn>();
  for (const look of COMPARED) {
    await app.open({ style: STYLE_OF[look] });
    await page.evaluate((on) => {
      localStorage.setItem("gerlines-terrain-3d", on ? "on" : "off");
      localStorage.setItem("gerlines-buildings-3d", "on");
    }, look === "terrain-3d");
    await page.reload();
    await app.settle();
    expect(await terrainIs3d(page)).toBe(look === "terrain-3d");
    fresh.set(look, await drawn(page));
  }

  await app.open({ style: "dark" });
  await page.evaluate(() => localStorage.setItem("gerlines-terrain-3d", "off"));
  await page.reload();
  await app.settle();
  const pairs = new Set<string>();
  for (const [at, look] of WALK.entries()) {
    const step = `${WALK[at - 1] ?? "load"} to ${look}`;
    await test.step(step, async () => {
      if (at > 0) {
        await switchTo(page, look);
        pairs.add(step);
      }
      const expected = fresh.get(look);
      if (!expected) return;
      await settled(page);
      await expect.poll(() => drawn(page), { message: step, timeout: READY_MS }).toEqual(expected);
    });
  }
  if (ALL_PAIRS) expect(pairs.size).toBe(20);
  for (const from of ["dark", "light", "satellite"]) {
    for (const to of ["terrain-flat", "terrain-3d"]) expect(pairs).toContain(`${from} to ${to}`);
  }
  expect(pairs).toContain("terrain-3d to dark");
  expect(app.errors).toEqual([]);
});
