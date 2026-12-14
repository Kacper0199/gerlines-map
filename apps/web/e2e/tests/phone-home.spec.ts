import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../support/test.ts";

const SLACK_PX = 8;

interface Room {
  readonly scrollHeight: number;
  readonly clientHeight: number;
  /** Where the last part of the panel ends, in the scroller's own coordinates, with the scroller's bottom padding. */
  readonly contentEnd: number;
}

async function room(scroller: Locator, last: string): Promise<Room> {
  return scroller.evaluate((element, selector) => {
    const end = element.querySelector<HTMLElement>(selector);
    if (!end) throw new Error(`the home has no ${selector}`);
    const top = element.getBoundingClientRect().top - element.scrollTop;
    return {
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
      contentEnd:
        end.getBoundingClientRect().bottom -
        top +
        Number.parseFloat(getComputedStyle(element).paddingBottom),
    };
  }, last);
}

/** Loads every drawer body the way a visitor does, by pointing at and tabbing to its head. */
async function mountDrawerBodies(page: Page, panel: Locator): Promise<void> {
  const heads = panel.locator("[data-slot=drawer] h2 button:not([disabled])");
  await expect(heads.first()).toBeAttached();
  for (const head of await heads.all()) {
    await head.hover();
    await head.focus();
  }
  await page.mouse.move(0, 0);
  await expect(
    panel.locator("[data-drawer=pickStation] [data-open=false] li").first(),
  ).toBeAttached();
}

function expectEndsAtContent(measured: Room, where: string): void {
  expect(
    measured.scrollHeight,
    `${where} the home scrolls ${Math.round(measured.scrollHeight - measured.contentEnd)} px past its content`,
  ).toBeLessThanOrEqual(Math.max(measured.clientHeight, Math.ceil(measured.contentEnd) + SLACK_PX));
}

test("the phone home ends at its footer at every detent, also after the drawers loaded their bodies", async ({
  app,
  page,
}, info) => {
  test.skip(info.project.name !== "phone", "the bottom sheet is the phone shell");
  await app.open();
  const sheet = page.locator("[data-slot=phone-sheet]");
  await mountDrawerBodies(page, sheet);
  const scroller = sheet.locator("[data-slot=panel-home-scroll]");
  const handle = page.locator("[data-slot=sheet-handle]");
  for (const detent of ["peek", "half", "full"] as const) {
    for (
      let press = 0;
      press < 3 && (await sheet.getAttribute("data-detent")) !== detent;
      press++
    ) {
      await handle.click();
    }
    await expect(sheet).toHaveAttribute("data-detent", detent);
    expectEndsAtContent(await room(scroller, "[data-slot=panel-footer]"), `at the ${detent}`);
  }
});

test("the side panel home ends at its last drawer after the drawers loaded their bodies", async ({
  app,
  page,
}, info) => {
  test.skip(info.project.name === "phone", "the side panel is the wide shell");
  await app.open();
  const scroller = page.locator("[data-slot=panel-home-scroll]");
  await mountDrawerBodies(page, scroller);
  expectEndsAtContent(await room(scroller, "[data-slot=drawer-group]"), "in the side panel");
});
