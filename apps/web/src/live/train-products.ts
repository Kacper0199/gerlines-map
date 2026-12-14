/**
 * The product a long-distance train runs as (ICE, IC, EC, NJ, FLX), which the live frame does not carry: read from
 * the train picker's answer (`GET /api/v1/trains/running`, the timetable's `trip_product` and route names) and
 * matched to a long-distance frame trip by train number alone, since the frame and the timetable may file one train
 * under different long-distance categories. A number two long-distance trains share with different products names none.
 */

export const PRODUCT_CATEGORIES = ["hsr", "ld", "night"] as const;
export const PRODUCTS_REFRESH_MS = 300_000;
/** The pause after a first failed read; it doubles with each failure in a row, up to the refresh. */
export const PRODUCTS_RETRY_MS = 5_000;
export const PRODUCTS_PAGE_LIMIT = 200;
/** The map shows a train waiting at its first stop before the picker counts it as running. */
export const PRODUCTS_AHEAD_MS = 900_000;
const MAX_PAGES = 5;
const MINUTE_MS = 60_000;
const RUNNING_PATH = "/api/v1/trains/running";
const PRODUCT_NAME = /^[A-Za-z]{1,8}$/;
const NUMBER = /^\d{1,9}$/;

export interface ProductTrain {
  readonly category: string;
  readonly foreign: boolean;
  readonly trainNumber: string | null;
  readonly productName: string | null;
}

export interface ProductTrip {
  readonly category: string;
  readonly foreign: boolean;
  readonly trainNumber: number | null;
}

export type TrainProducts = ReadonlyMap<string, string>;

export const NO_PRODUCTS: TrainProducts = new Map();

const isProductCategory = (category: string): boolean =>
  (PRODUCT_CATEGORIES as readonly string[]).includes(category);

function keyOf(trainNumber: number): string {
  return String(trainNumber);
}

export function productsOf(trains: Iterable<ProductTrain>): Map<string, string> {
  return namedProducts(trains).products;
}

/** The products of `trains`, and the numbers two of them share with different products, which name none. */
function namedProducts(trains: Iterable<ProductTrain>): {
  products: Map<string, string>;
  ambiguous: Set<string>;
} {
  const products = new Map<string, string>();
  const ambiguous = new Set<string>();
  for (const train of trains) {
    const product = train.productName?.trim() ?? "";
    const number = train.trainNumber?.trim() ?? "";
    if (!(isProductCategory(train.category) && PRODUCT_NAME.test(product) && NUMBER.test(number)))
      continue;
    const key = keyOf(Number(number));
    if (ambiguous.has(key)) continue;
    const held = products.get(key);
    if (held === undefined) products.set(key, product);
    else if (held !== product) {
      products.delete(key);
      ambiguous.add(key);
    }
  }
  return { products, ambiguous };
}

export function productOf(products: TrainProducts, trip: ProductTrip): string | null {
  if (trip.trainNumber === null || products.size === 0 || !isProductCategory(trip.category))
    return null;
  return products.get(keyOf(trip.trainNumber)) ?? null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const textOrNull = (value: unknown): string | null | undefined =>
  value === null ? null : typeof value === "string" ? value : undefined;

function productTrainOf(row: unknown): ProductTrain | null {
  if (!isRecord(row) || !isRecord(row.train)) return null;
  const { category, foreign, trainNumber, productName } = row.train;
  const number = textOrNull(trainNumber);
  const product = textOrNull(productName);
  if (typeof category !== "string" || typeof foreign !== "boolean") return null;
  if (number === undefined || product === undefined) return null;
  return { category, foreign, trainNumber: number, productName: product };
}

export function runningPageOf(
  body: unknown,
): { readonly trains: ProductTrain[]; readonly nextCursor: string | null } | null {
  if (!isRecord(body) || !Array.isArray(body.trains)) return null;
  const trains = body.trains.map(productTrainOf).filter((train) => train !== null);
  return { trains, nextCursor: typeof body.nextCursor === "string" ? body.nextCursor : null };
}

type Fetch = (url: string, init?: { signal?: AbortSignal }) => Promise<Response>;

async function readPage(
  fetch: Fetch,
  query: URLSearchParams,
  signal: AbortSignal | undefined,
): Promise<ReturnType<typeof runningPageOf>> {
  const response = await fetch(`${RUNNING_PATH}?${query}`, signal ? { signal } : undefined);
  return response.ok ? runningPageOf(await response.json()) : null;
}

/** Every long-distance train at one instant, in one query of all three categories; null when a page fails. */
async function readInstant(
  fetch: Fetch,
  at: string,
  signal: AbortSignal | undefined,
): Promise<ProductTrain[] | null> {
  const trains: ProductTrain[] = [];
  let cursor: string | null = null;
  for (let read = 0; read < MAX_PAGES; read++) {
    const query = new URLSearchParams({
      at,
      category: PRODUCT_CATEGORIES.join(","),
      limit: String(PRODUCTS_PAGE_LIMIT),
    });
    if (cursor !== null) query.set("cursor", cursor);
    const page = await readPage(fetch, query, signal).catch(() => null);
    if (page === null) return null;
    trains.push(...page.trains);
    cursor = page.nextCursor;
    if (cursor === null) break;
  }
  return trains;
}

export interface ProductsRead {
  readonly products: Map<string, string>;
  /** Numbers the read found on two trains with different products: a product known for them is no longer sure. */
  readonly ambiguous: ReadonlySet<string>;
  /** False when a read of either instant failed: what the other named is still in `products`. */
  readonly complete: boolean;
}

/**
 * The product of every long-distance train running at the minute of `atMs` (the map's instant) or a quarter hour later.
 * The two instants are read one after the other, so a client asks the API for at most one minute it may not hold yet;
 * whole minutes are what the API keeps and shares between requests.
 */
export async function loadTrainProducts(
  fetch: Fetch,
  atMs: number,
  signal?: AbortSignal,
): Promise<ProductsRead> {
  const minute = Math.floor(atMs / MINUTE_MS) * MINUTE_MS;
  const trains: ProductTrain[] = [];
  let complete = true;
  for (const ms of [minute, minute + PRODUCTS_AHEAD_MS]) {
    const read = await readInstant(fetch, new Date(ms).toISOString(), signal);
    if (read === null) complete = false;
    else trains.push(...read);
  }
  return { ...namedProducts(trains), complete };
}

const berlinDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" });

/**
 * When to read the products again and what is known: a train's product, once named, is kept until a later read names
 * another, so a failed or partial read never turns a badge back into a bare number. After a failure the next read
 * comes within seconds and waits longer with each failure in a row, never longer than the refresh; after a success it
 * comes with the refresh or as soon as the map's clock leaves the quarter hour that was read. A number a later read finds
 * on two trains with different products names none, and a new service day of the map starts from nothing.
 */
export class ProductsBook {
  private known = new Map<string, string>();
  private knownDay: string | null = null;
  private askedPlanMs = Number.NaN;
  private nextWall = Number.NEGATIVE_INFINITY;
  private failures = 0;
  private loading = false;

  get products(): TrainProducts {
    return this.known;
  }

  due(planMs: number, wall: number): boolean {
    if (this.loading) return false;
    if (wall >= this.nextWall) return true;
    if (this.failures > 0) return false;
    return !(planMs >= this.askedPlanMs && planMs < this.askedPlanMs + PRODUCTS_AHEAD_MS);
  }

  started(planMs: number, wall: number): void {
    const day = berlinDay.format(planMs);
    if (day !== this.knownDay) {
      this.known = new Map();
      this.knownDay = day;
    }
    this.loading = true;
    this.askedPlanMs = planMs;
    this.nextWall = wall + PRODUCTS_REFRESH_MS;
  }

  finished(read: ProductsRead, wall: number): TrainProducts {
    this.loading = false;
    if (read.products.size > 0 || read.ambiguous.size > 0) {
      const known = new Map([...this.known, ...read.products]);
      for (const number of read.ambiguous) known.delete(number);
      this.known = known;
    }
    if (read.complete) {
      this.failures = 0;
      this.nextWall = wall + PRODUCTS_REFRESH_MS;
    } else {
      this.failures++;
      this.nextWall =
        wall + Math.min(PRODUCTS_REFRESH_MS, PRODUCTS_RETRY_MS * 2 ** (this.failures - 1));
    }
    return this.known;
  }
}
