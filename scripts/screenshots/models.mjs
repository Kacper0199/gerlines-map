// Renders the train models of docs/images in the model preview. See docs/screenshots.md.
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { choose, localAddress } from "../pictures/options.mjs";
import { launch } from "./stage.mjs";

const FRAMING = {
  view: "cam",
  az: 36,
  dist: 16.5,
  h: 3.8,
  tx: 10.5,
  ty: 1.45,
  fov: 27,
  straight: 1,
};

/** File name, model of `tools/trainforge/dist`, and the livery when it is not the model's own. */
export const MODELS = [
  { id: "model-ice1-401", model: "db-401" },
  { id: "model-ice3-403", model: "db-403" },
  { id: "model-ice3neo-408", model: "db-408" },
  { id: "model-ice4", model: "db-412-12" },
  { id: "model-ice-t-411", model: "db-411" },
  { id: "model-intercity-2", model: "db-intercity-2" },
  { id: "model-flixtrain", model: "flixtrain-ld" },
  { id: "model-tgv-euroduplex", model: "sncf-tgv-duplex" },
  { id: "model-sbb-giruno", model: "sbb-rabe-501" },
  { id: "model-doppelstock-146", model: "doppelstockwagen-re" },
  { id: "model-talent2", model: "db-442-4" },
  { id: "model-regioswinger-612", model: "db-612" },
  { id: "model-flirt-428-db", model: "db-428-flirt3" },
  { id: "model-flirt-vlexx", model: "flirt-3-4", livery: "vlexx-sampled" },
  { id: "model-flirt-xl-hannover", model: "flirt-3-xl" },
  { id: "model-mireo-463-bwegt", model: "db-463-3", livery: "bwegt-463-sampled" },
  { id: "model-mireo-arverio", model: "mireo-3", livery: "arverio-bayern-mireo-sampled" },
  { id: "model-regioshuttle-650-erfurter", model: "rs1", livery: "erfurter-bahn-sampled" },
  { id: "model-sbahn-423", model: "db-423" },
  { id: "model-sbahn-422-vrr", model: "db-422" },
  { id: "model-sbahn-berlin-481", model: "db-481" },
  { id: "model-sbahn-hamburg-490", model: "db-490" },
];

/** The trains of `model-lineup`, from the top, all at one scale. */
export const LINEUP = [
  { model: "rs1", livery: "erfurter-bahn-sampled" },
  { model: "db-481" },
  { model: "desiro-classic", livery: "neb-sampled" },
  { model: "db-612" },
  { model: "db-490" },
  { model: "db-422" },
  { model: "mireo-3", livery: "arverio-bayern-mireo-sampled" },
  { model: "flirt-3-4", livery: "vlexx-sampled" },
  { model: "siemens-desiro-hc-4" },
];
const LINEUP_SCALE = 14;
const LINEUP_ROW = { width: 1600, height: 100 };
const CAR_MIDDLE = 2.6;
const RAIL_TOP = LINEUP_ROW.height / 2 + CAR_MIDDLE * LINEUP_SCALE;
const RAIL = `position:absolute;left:0;right:0;height:1px;background:#9a968d;top:${RAIL_TOP}px`;

const address = (base, { model, livery }, view) =>
  `${base}/?${new URLSearchParams({ model, ...(livery ? { livery } : {}), lods: "0", panel: "0", ...view })}`;

async function render(page, url) {
  await page.goto(url);
  await page.waitForSelector("body[data-ready]", { timeout: 30_000 });
  await page.addStyleTag({ content: "#panel { display: none }" });
  return page.screenshot();
}

async function open(browser, viewport) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 2 });
  return context.newPage();
}

async function lineup(browser, base) {
  const page = await open(browser, LINEUP_ROW);
  const { models } = await (await page.request.get(`${base}/manifest.json`)).json();
  const rows = [];
  for (const train of LINEUP) {
    const { length } = models.find(({ modelId }) => modelId === train.model).consist;
    const middle = LINEUP_ROW.width / LINEUP_SCALE / 2 - 3;
    const view = {
      straight: 1,
      theme: "light",
      ortho: "side",
      scale: LINEUP_SCALE,
      c: `${middle - length},${CAR_MIDDLE},0`,
    };
    rows.push(await render(page, address(base, train, view)));
  }
  const height = LINEUP_ROW.height * rows.length;
  await page.setViewportSize({ width: LINEUP_ROW.width, height });
  const images = rows.map(
    (png) =>
      `<div><img src="data:image/png;base64,${png.toString("base64")}"><i style="${RAIL}"></i></div>`,
  );
  await page.setContent(
    `<style>body{margin:0}div{position:relative}img{display:block;width:100%}</style>${images.join("")}`,
  );
  const sheet = await page.screenshot();
  await page.context().close();
  return sheet;
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      only: { type: "string" },
      base: { type: "string", default: "http://127.0.0.1:5173" },
      out: { type: "string", default: "raw/screenshots/docs" },
    },
  });
  const ids = choose([...MODELS.map(({ id }) => id), "model-lineup"], values.only);
  const out = resolve(values.out);
  const base = localAddress(values.base);
  await mkdir(out, { recursive: true });
  const browser = await launch();
  try {
    const page = await open(browser, { width: 800, height: 450 });
    for (const train of MODELS.filter(({ id }) => ids.includes(id))) {
      await writeFile(
        join(out, `${train.id}.png`),
        await render(page, address(base, train, { ...FRAMING, theme: "dark" })),
      );
    }
    if (ids.includes("model-lineup"))
      await writeFile(join(out, "model-lineup.png"), await lineup(browser, base));
  } finally {
    await browser.close();
  }
}
