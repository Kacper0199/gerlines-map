import {
  button,
  camera,
  closePanel,
  openApp,
  option,
  rewind,
  row,
  runningTrains,
  searchField,
  settled,
  slot,
} from "./app.mjs";

const S8 = /^Open line S 8, .*(Flughafen München|Herrsching)/;

const SEARCH = {
  id: "05-search",
  view: "desktop",
  theme: "light",
  seed: 53,
  async prepare(stage) {
    await openApp(stage);
    const trains = await runningTrains(stage, { minutes: 10 });
    const ice = trains.find(({ row: { train } }) => /^ICE \d{3,4}$/.test(train.title));
    if (!ice) throw new Error("no ICE fits the clip now");
    const { title } = ice.row.train;
    const country = await camera(stage);
    for (const text of ["Heidel", title]) {
      await searchField(stage).click();
      await searchField(stage).fill(text);
      await option(stage, text === title ? new RegExp(title) : /Heidelberg Hbf/).click();
      await settled(stage);
      await stage.hold(1500);
      await rewind(stage, country);
    }
    await stage.hold(2000);
    await stage.place({ x: 860, y: 520 });
    return title;
  },
  async play(stage, title) {
    await stage.hold(1300);
    await stage.click(searchField(stage), { dx: -40 });
    await stage.type("Heidel");
    await stage.hold(900);
    await stage.click(option(stage, /Heidelberg Hbf/), { dx: -50 });
    await row(stage).waitFor({ timeout: 8000 });
    await stage.hold(4200);
    await stage.click(slot(stage, "panel-back"), { quick: true });
    await stage.hold(900);
    await stage.click(searchField(stage), { dx: -30 });
    await stage.type(title);
    await stage.hold(900);
    await stage.click(option(stage, new RegExp(title)), { dx: -60 });
    await stage.hold(5000);
  },
};

const LINES = {
  id: "06-lines",
  view: "desktop",
  theme: "dark",
  seed: 67,
  async prepare(stage) {
    await openApp(stage, { line: "s8.db-regio-ag-s-bahn-muenchen" });
    await slot(stage, "band-strip").waitFor({ timeout: 60_000 });
    await stage.hold(5000);
    await openApp(stage);
    await slot(stage, "lines-entry").click();
    await slot(stage, "line-row").waitFor({ timeout: 30_000 });
    await stage.hold(1500);
    await slot(stage, "panel-back").click();
    await stage.hold(3000);
    await stage.place({ x: 760, y: 470 });
  },
  async play(stage) {
    await stage.hold(1200);
    await stage.click(slot(stage, "lines-entry"));
    await stage.hold(1500);
    await stage.click(slot(stage, "lines-explorer").locator("input").first());
    await stage.type("S 8");
    await stage.hold(1300);
    await stage.click(stage.page.getByRole("button", { name: S8 }).first());
    await slot(stage, "band-strip").waitFor({ timeout: 8000 });
    await stage.hold(4500);
    const strip = await slot(stage, "band-strip").boundingBox();
    const along = (share) => ({ x: strip.x + strip.width * share, y: strip.y + strip.height / 2 });
    await stage.point(along(0.2));
    await stage.point(along(0.82), { ms: 4600 });
    await stage.hold(700);
    await stage.click(
      stage.page.getByText("Minutes", { exact: true }).filter({ visible: true }).first(),
    );
    await stage.hold(3600);
  },
};

const JOURNEY = {
  id: "07-journey",
  view: "desktop",
  theme: "light",
  seed: 71,
  async prepare(stage) {
    await openApp(stage);
    await this.play({ ...stage, hold: () => stage.hold(600) });
    await openApp(stage);
    await slot(stage, "planner-button").click();
    await slot(stage, "planner-panel").waitFor({ timeout: 10_000 });
    await closePanel(stage);
    await stage.hold(2500);
    await stage.place({ x: 700, y: 480 });
  },
  async play(stage) {
    const panel = slot(stage, "planner-panel");
    await stage.hold(1200);
    await stage.click(slot(stage, "planner-button"));
    await stage.hold(700);
    await stage.click(panel.getByPlaceholder("Departure station"), { dx: -40 });
    await stage.type("Köln");
    await stage.hold(600);
    await stage.click(option(stage, /Köln Hbf/), { dx: -50, quick: true });
    await stage.hold(250);
    await stage.click(panel.getByPlaceholder("Destination station"), { dx: -40 });
    await stage.type("Münch");
    await stage.hold(600);
    await stage.click(option(stage, /München Hbf/), { dx: -50, quick: true });
    await stage.hold(350);
    await stage.click(button(stage, "journeys_search"));
    await slot(stage, "journey-row").waitFor({ timeout: 15_000 });
    const card = slot(stage, "journey-details-card");
    await card.waitFor({ timeout: 10_000 });
    await stage.hold(4200);
    await stage.point(card, { dx: 30, dy: 90 });
    await stage.scroll(300, 1500);
    await stage.hold(2200);
    await stage.point({ x: 222, y: 640 });
    await stage.scroll(340, 1500);
    await stage.hold(700);
    await stage.click(stage.page.locator("[data-slot=journey-row]").nth(1), { dy: -14 });
    await stage.hold(4200);
  },
};

export const FINDING_CLIPS = [SEARCH, LINES, JOURNEY];
