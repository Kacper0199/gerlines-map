import { describe, expect, it } from "vitest";
import { labelOf } from "../modes/label-mode.ts";
import {
  loadTrainProducts,
  PRODUCTS_AHEAD_MS,
  PRODUCTS_REFRESH_MS,
  PRODUCTS_RETRY_MS,
  ProductsBook,
  type ProductTrain,
  productOf,
  productsOf,
  runningPageOf,
} from "./train-products.ts";

function train(overrides: Partial<ProductTrain> = {}): ProductTrain {
  return { category: "ld", foreign: false, trainNumber: "2013", productName: "IC", ...overrides };
}

function page(trains: readonly ProductTrain[], nextCursor: string | null = null) {
  return {
    at: "2026-11-13T16:00:00.000Z",
    nextCursor,
    trains: trains.map((t) => ({
      train: { ...t, title: "x", line: "30", serviceDate: "2026-11-13" },
      onMap: true,
    })),
  };
}

const frameTrip = { category: "ld", foreign: false, trainNumber: 2013 } as const;

describe("productsOf", () => {
  it("keeps each long-distance train's own product, an EC on an IC line stays EC", () => {
    const products = productsOf([
      train({ trainNumber: "2013", productName: "IC" }),
      train({ trainNumber: "115", productName: "EC" }),
      train({ category: "hsr", trainNumber: "1556", productName: "ICE" }),
      train({ category: "night", trainNumber: "40470", productName: "NJ", foreign: true }),
    ]);
    expect(productOf(products, frameTrip)).toBe("IC");
    expect(productOf(products, { ...frameTrip, trainNumber: 115 })).toBe("EC");
    expect(productOf(products, { category: "hsr", foreign: false, trainNumber: 1556 })).toBe("ICE");
    expect(productOf(products, { category: "night", foreign: true, trainNumber: 40470 })).toBe(
      "NJ",
    );
  });

  it("names nothing where the data does not", () => {
    const products = productsOf([
      train({ productName: null }),
      train({ trainNumber: null, productName: "IC" }),
      train({ category: "reg", trainNumber: "4711", productName: "RE" }),
      train({ trainNumber: "77", productName: "I C" }),
    ]);
    expect(products.size).toBe(0);
    expect(productOf(products, frameTrip)).toBeNull();
    expect(productOf(products, { ...frameTrip, trainNumber: null })).toBeNull();
  });

  it("drops a number two trains share with different products", () => {
    const products = productsOf([
      train({ productName: "IC" }),
      train({ productName: "EC" }),
      train({ trainNumber: "100", productName: "ICE", category: "hsr" }),
      train({ trainNumber: "100", productName: "ICE", category: "hsr" }),
      train({ trainNumber: "200", productName: "EC" }),
      train({ trainNumber: "200", productName: "EC" }),
      train({ trainNumber: "200", productName: "IC" }),
      train({ trainNumber: "200", productName: "EC" }),
    ]);
    expect(productOf(products, frameTrip)).toBeNull();
    expect(productOf(products, { category: "hsr", foreign: false, trainNumber: 100 })).toBe("ICE");
    expect(productOf(products, { ...frameTrip, trainNumber: 200 })).toBeNull();
  });

  it("matches a long-distance trip by number, whichever long-distance category and side each source files it under", () => {
    const products = productsOf([train({ trainNumber: "62", productName: "RJX", foreign: false })]);
    expect(productOf(products, { category: "hsr", foreign: true, trainNumber: 62 })).toBe("RJX");
    expect(productOf(products, { category: "ld", foreign: false, trainNumber: 62 })).toBe("RJX");
    expect(productOf(products, { category: "reg", foreign: false, trainNumber: 62 })).toBeNull();
    const shared = productsOf([
      train({ trainNumber: "62", productName: "RJX" }),
      train({ category: "hsr", trainNumber: "62", productName: "ICE" }),
    ]);
    expect(productOf(shared, { category: "ld", foreign: false, trainNumber: 62 })).toBeNull();
  });

  it("reads leading zeros as the same number", () => {
    const products = productsOf([train({ trainNumber: "0815", productName: "IC" })]);
    expect(productOf(products, { ...frameTrip, trainNumber: 815 })).toBe("IC");
  });
});

describe("badge text with the looked up product", () => {
  it("gives a bare line number its product and leaves unknown ones bare", () => {
    const products = productsOf([train({ trainNumber: "115", productName: "EC" })]);
    const label = (trainNumber: number, line: string) =>
      labelOf("line", {
        line,
        trainNumber,
        delay: null,
        realtime: true,
        foreign: false,
        product: productOf(products, { category: "ld", foreign: false, trainNumber }),
      });
    expect(label(115, "30")).toBe("EC 30");
    expect(label(2013, "30")).toBe("30");
  });
});

describe("runningPageOf", () => {
  it("reads the trains and the cursor of a picker page", () => {
    const read = runningPageOf(page([train()], "next"));
    expect(read?.nextCursor).toBe("next");
    expect(read?.trains).toEqual([train()]);
  });

  it("refuses what is not a picker page and skips malformed rows", () => {
    expect(runningPageOf(null)).toBeNull();
    expect(runningPageOf({ trains: "no" })).toBeNull();
    const read = runningPageOf({
      nextCursor: null,
      trains: [{ train: { category: 3 } }, { nope: 1 }],
    });
    expect(read?.trains).toEqual([]);
  });
});

describe("loadTrainProducts", () => {
  const at = (url: string) => new URL(url, "http://x").searchParams.get("at");

  it("reads every long-distance category in one query page by page, now and a quarter hour ahead, one instant after the other", async () => {
    const asked: string[] = [];
    let inFlight = 0;
    let most = 0;
    const answers: Record<string, unknown> = {
      "": page(
        [
          train({ category: "hsr", trainNumber: "1556", productName: "ICE" }),
          train({ category: "hsr", trainNumber: "9580", productName: null }),
        ],
        "c2",
      ),
      c2: page([train({ trainNumber: "115", productName: "EC" })]),
    };
    const read = await loadTrainProducts(async (url) => {
      asked.push(url);
      inFlight++;
      most = Math.max(most, inFlight);
      await Promise.resolve();
      inFlight--;
      const body = answers[new URL(url, "http://x").searchParams.get("cursor") ?? ""];
      return new Response(JSON.stringify(body), { status: body ? 200 : 404 });
    }, Date.parse("2026-11-13T16:00:42.500Z"));
    expect(read.complete).toBe(true);
    expect(read.products.size).toBe(2);
    expect(productOf(read.products, { category: "hsr", foreign: false, trainNumber: 1556 })).toBe(
      "ICE",
    );
    expect(asked.map(at)).toEqual([
      "2026-11-13T16:00:00.000Z",
      "2026-11-13T16:00:00.000Z",
      "2026-11-13T16:15:00.000Z",
      "2026-11-13T16:15:00.000Z",
    ]);
    const categories = asked.map((url) => new URL(url, "http://x").searchParams.get("category"));
    expect(new Set(categories)).toEqual(new Set(["hsr,ld,night"]));
    expect(asked.every((url) => url.startsWith("/api/v1/trains/running?"))).toBe(true);
    expect(most).toBe(1);
  });

  it("keeps what one instant named when the other fails, and says the read is not complete", async () => {
    const read = await loadTrainProducts(
      async (url) =>
        at(url) === "2026-11-13T16:00:00.000Z"
          ? new Response(JSON.stringify(page([train({ trainNumber: "43", productName: "ICE" })])))
          : new Response("", { status: 503 }),
      Date.parse("2026-11-13T16:00:00Z"),
    );
    expect(read.complete).toBe(false);
    expect([...read.products]).toEqual([["43", "ICE"]]);
  });

  it("names nothing and is not complete when the API does not answer", async () => {
    const refused = await loadTrainProducts(async () => new Response("", { status: 404 }), 0);
    expect(refused).toEqual({ products: new Map(), ambiguous: new Set(), complete: false });
    const thrown = await loadTrainProducts(async () => {
      throw new Error("offline");
    }, 0);
    expect(thrown).toEqual({ products: new Map(), ambiguous: new Set(), complete: false });
  });
});

describe("ProductsBook", () => {
  const HOUR = 3_600_000;
  const read = (entries: [string, string][], complete = true, ambiguous: string[] = []) => ({
    products: new Map(entries),
    ambiguous: new Set(ambiguous),
    complete,
  });

  it("never drops a known product when a later read fails or leaves it out", () => {
    const book = new ProductsBook();
    book.started(HOUR, 0);
    book.finished(
      read([
        ["43", "ICE"],
        ["2013", "IC"],
      ]),
      1_000,
    );
    book.started(HOUR + PRODUCTS_AHEAD_MS, 2_000);
    const after = book.finished(read([["2013", "EC"]], false), 3_000);
    expect(after.get("43")).toBe("ICE");
    expect(after.get("2013")).toBe("EC");
    book.started(HOUR + 2 * PRODUCTS_AHEAD_MS, 400_000);
    expect(book.finished(read([]), 401_000).get("43")).toBe("ICE");
  });

  it("forgets a known product when the newest read finds two trains with that number and different products", () => {
    const book = new ProductsBook();
    book.started(HOUR, 0);
    book.finished(read([["43", "ICE"]]), 1_000);
    book.started(HOUR + PRODUCTS_AHEAD_MS, 2_000);
    expect(book.finished(read([], true, ["43"]), 3_000).has("43")).toBe(false);
  });

  it("forgets the products of another service day when the map's clock moves to a new day", () => {
    const book = new ProductsBook();
    const evening = Date.parse("2026-11-13T20:00:00Z");
    book.started(evening, 0);
    book.finished(read([["43", "ICE"]]), 1_000);
    const nextMorning = Date.parse("2026-11-14T06:00:00Z");
    book.started(nextMorning, 2_000);
    expect(book.products.has("43")).toBe(false);
    expect(book.finished(read([["2013", "IC"]], false), 3_000).has("43")).toBe(false);
  });

  it("asks again soon after a failure, longer after each failure in a row, never later than the refresh", () => {
    const book = new ProductsBook();
    let wall = 0;
    const waits: number[] = [];
    for (let failure = 0; failure < 10; failure++) {
      expect(book.due(HOUR, wall)).toBe(true);
      book.started(HOUR, wall);
      book.finished(read([], false), wall);
      let wait = 0;
      while (!book.due(HOUR, wall + wait)) wait += 1_000;
      waits.push(wait);
      wall += wait;
    }
    expect(waits[0]).toBeLessThanOrEqual(PRODUCTS_RETRY_MS);
    for (let i = 1; i < waits.length; i++) {
      expect(waits[i]).toBeGreaterThanOrEqual(waits[i - 1] ?? 0);
    }
    expect(Math.max(...waits)).toBe(PRODUCTS_REFRESH_MS);
  });

  it("is due after the refresh, when the clock leaves the quarter hour it read, and never while a read runs", () => {
    const book = new ProductsBook();
    book.started(HOUR, 0);
    expect(book.due(HOUR + 2 * PRODUCTS_AHEAD_MS, 1_000)).toBe(false);
    book.finished(read([["43", "ICE"]]), 1_000);
    expect(book.due(HOUR + PRODUCTS_AHEAD_MS - 1, 2_000)).toBe(false);
    expect(book.due(HOUR + PRODUCTS_AHEAD_MS, 2_000)).toBe(true);
    expect(book.due(HOUR - 60_000, 2_000)).toBe(true);
    expect(book.due(HOUR, 1_000 + PRODUCTS_REFRESH_MS)).toBe(true);
  });

  it("waits out a failure's pause even when the clock moves on, so a playback does not hammer a failing API", () => {
    const book = new ProductsBook();
    book.started(HOUR, 0);
    book.finished(read([], false), 0);
    expect(book.due(HOUR + 2 * PRODUCTS_AHEAD_MS, 1_000)).toBe(false);
    expect(book.due(HOUR + 2 * PRODUCTS_AHEAD_MS, PRODUCTS_RETRY_MS)).toBe(true);
  });
});
