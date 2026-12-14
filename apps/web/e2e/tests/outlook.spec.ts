import { expect, test } from "../support/test.ts";

test("the outlook: the transfer explorer answers the minutes and the trains chosen", async ({
  app,
  page,
}) => {
  await app.open();
  await page.locator("[data-slot=stats-button]").click();
  await page.getByRole("radio", { name: "Outlook" }).click({ force: true });
  const outlook = page.locator("[data-slot=outlook-view]");
  await expect(outlook.getByRole("heading", { name: "Does a transfer hold" })).toBeVisible();
  const answer = outlook.locator("[data-slot=transfer-answer]");
  const minutes = outlook.getByRole("slider", { name: /^Planned minutes/ });
  await expect(minutes).toHaveValue("7");
  await expect(answer).toContainText("%");
  const before = await answer.textContent();

  await minutes.press("ArrowRight");
  await minutes.press("ArrowRight");
  await expect(minutes).toHaveValue("9");
  await expect(answer).not.toHaveText(before ?? "");
  const atNine = await answer.textContent();
  await outlook
    .getByRole("radiogroup", { name: "Station size" })
    .getByRole("radio", { name: "Small" })
    .click({ force: true });
  await expect(answer).not.toHaveText(atNine ?? "");
});

test("the track record lists what passed and what failed, and Punctuality brings the numbers back", async ({
  app,
  page,
}) => {
  await app.open();
  await page.locator("[data-slot=stats-button]").click();
  await page.getByRole("radio", { name: "Track record" }).click({ force: true });
  const record = page.locator("[data-slot=record-view]");
  await expect(record.getByRole("region", { name: "Passed and shown" })).toBeVisible();
  const failed = record.getByRole("region", { name: "Failed and not shown" });
  await expect(failed.getByRole("article")).toHaveCount(1);
  await expect(failed).toContainText("Invented method");
  await expect(failed.locator("li[data-result=failed]").first()).toBeVisible();
  await failed.getByRole("button", { name: "Test report" }).click();
  await expect(page.locator("[data-slot=popover-content]")).toContainText(
    "This method is invented for a test.",
  );
  await page.keyboard.press("Escape");
  await expect(
    record.getByRole("img", { name: /^The range held the outcome on \d+ of the last \d+ days/ }),
  ).toBeVisible();

  await page.getByRole("radio", { name: "Punctuality" }).click({ force: true });
  await expect(record).toHaveCount(0);
  await expect(page.getByRole("article", { name: "Statistics" })).toContainText("%");
});
