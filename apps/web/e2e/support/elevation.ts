import { crc32, deflateSync } from "node:zlib";
import type { Page } from "@playwright/test";

const TILE = 512;
const WORLD_M = 40_075_016.69;
/** Gentle hills about 750 m apart at this latitude, 20 m high: slopes up to about 17 %, like the hill of the report. */
const HILL_PERIOD_M = 1200;
const BASE_M = 400;
const HILL_M = 20;
export const ELEVATION_TILES = /tiles\.mapterhorn\.com/;

/** A terrarium tile of hills in a grid fixed to the ground, alike at every zoom, or of level ground. */
export function elevationTile(address: string, hills: boolean, baseM = BASE_M): Buffer {
  const [z, x, y] = (/\/(\d+)\/(\d+)\/(\d+)\.webp/.exec(address) ?? []).slice(1).map(Number) as [
    number,
    number,
    number,
  ];
  const pixelM = WORLD_M / (TILE * 2 ** z);
  const rows: Buffer[] = [];
  for (let row = 0; row < TILE; row += 1) {
    const line = Buffer.alloc(1 + TILE * 3);
    const north = ((y * TILE + row) * pixelM * 2 * Math.PI) / HILL_PERIOD_M;
    for (let column = 0; column < TILE; column += 1) {
      const east = ((x * TILE + column) * pixelM * 2 * Math.PI) / HILL_PERIOD_M;
      const value = baseM + (hills ? HILL_M * Math.sin(east) * Math.sin(north) : 0) + 32768;
      line[1 + column * 3] = Math.floor(value / 256);
      line[2 + column * 3] = Math.floor(value) % 256;
      line[3 + column * 3] = Math.floor((value % 1) * 256);
    }
    rows.push(line);
  }
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(TILE, 0);
  header.writeUInt32BE(TILE, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * Answers every elevation tile with hills or level ground made here, so the relief needs no network. `baseM` is the
 * height of the level the hills rise from and fall to.
 */
export async function serveElevation(page: Page, hills: boolean, baseM = BASE_M): Promise<void> {
  await page.route(ELEVATION_TILES, (route) =>
    route.fulfill({
      status: 200,
      contentType: "image/png",
      body: elevationTile(route.request().url(), hills, baseM),
    }),
  );
}
