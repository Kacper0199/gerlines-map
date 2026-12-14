import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { zipOf } from "../../test/kmz-fixture.ts";
import {
  FAILURE_BACKOFF_MS,
  KMZ_MAX_BYTES,
  MosmixClient,
  mosmixFromEnv,
  RECHECK_MS,
  RUN_INTERVAL_MS,
  STALE_AFTER_MS,
} from "./mosmix-client.ts";

const KML = readFileSync(
  new URL("../../test/fixtures/mosmix-l-K2221-trimmed.kml", import.meta.url),
).toString("latin1");
const kmz = (kml: string = KML) =>
  zipOf([{ name: "MOSMIX_L_2026111721_K2221.kml", data: Buffer.from(kml, "latin1") }]);
const ISSUED = Date.parse("2026-11-17T21:00:00Z");
const MODIFIED = "Tue, 17 Nov 2026 22:13:19 GMT";
const UA = "gerlines/0.0.0 (+https://example.org/contact)";

type Answer = Response | Error;

function harness(
  answers: Answer[],
  options: { maxEntries?: number; timeoutMs?: number; fetcher?: typeof fetch } = {},
) {
  let now = ISSUED + 3_600_000;
  const calls: { url: string; headers: Record<string, string>; redirect: unknown }[] = [];
  const fetcher =
    options.fetcher ??
    ((async (url: string, init?: RequestInit) => {
      calls.push({
        url,
        headers: (init?.headers ?? {}) as Record<string, string>,
        redirect: init?.redirect,
      });
      const answer = answers.shift();
      if (!answer) throw new Error("no answer left");
      if (answer instanceof Error) throw answer;
      return answer;
    }) as unknown as typeof fetch);
  const lines: string[] = [];
  const client = new MosmixClient({
    userAgent: UA,
    fetch: fetcher,
    now: () => now,
    elapsed: () => now,
    logger: { error: (line) => lines.push(line) },
    requestsPerMinute: 3,
    ...(options.maxEntries ? { maxEntries: options.maxEntries } : {}),
    ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
  });
  return {
    client,
    calls,
    lines,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

const ok = (body: Buffer = kmz()) =>
  new Response(new Uint8Array(body), { status: 200, headers: { "last-modified": MODIFIED } });
const notModified = () => new Response(null, { status: 304 });
const statusOf = async (client: MosmixClient, point = "K2221") => (await client.read(point)).status;

describe("MosmixClient", () => {
  it("fetches a point's newest file with the project User-Agent, no redirects, and holds the run until a newer can exist", async () => {
    const { client, calls, advance } = harness([ok(), notModified()]);
    expect(await statusOf(client)).toBe("forecast");
    expect(calls[0]).toEqual({
      url: "https://opendata.dwd.de/weather/local_forecasts/mos/MOSMIX_L/single_stations/K2221/kml/MOSMIX_L_LATEST_K2221.kmz",
      headers: { "User-Agent": UA },
      redirect: "error",
    });
    advance(RUN_INTERVAL_MS - 2 * 3_600_000);
    expect(await statusOf(client)).toBe("forecast");
    expect(calls).toHaveLength(1);
    advance(2 * 3_600_000);
    expect(await statusOf(client)).toBe("forecast");
    expect(calls[1]?.headers["If-Modified-Since"]).toBe(MODIFIED);
    advance(RECHECK_MS - 1);
    await client.read("K2221");
    expect(calls).toHaveLength(2);
  });

  it("serves the held run as stale when DWD fails, and nothing when none is held", async () => {
    const { client, lines, advance } = harness([
      new Error("down"),
      ok(),
      new Response("gone", { status: 500 }),
    ]);
    expect(await client.read("K2221")).toEqual({ status: "unavailable" });
    advance(RECHECK_MS);
    expect(await statusOf(client)).toBe("forecast");
    advance(RUN_INTERVAL_MS);
    const stale = await client.read("K2221");
    expect(stale.status).toBe("stale");
    expect(stale.status !== "unavailable" && stale.forecast.issuedAt).toBe(
      "2026-11-17T21:00:00.000Z",
    );
    expect(lines).toEqual(["mosmix K2221: Error: down", "mosmix K2221: HTTP 500"]);
  });

  it("backs off after a failure, for a point without a run for 5 minutes and with one for 15", async () => {
    const { client, calls, advance } = harness([
      new Error("down"),
      ok(),
      new Error("down"),
      notModified(),
    ]);
    expect(await statusOf(client)).toBe("unavailable");
    expect(await statusOf(client)).toBe("unavailable");
    advance(FAILURE_BACKOFF_MS - 1);
    expect(await statusOf(client)).toBe("unavailable");
    expect(calls).toHaveLength(1);
    advance(1);
    expect(await statusOf(client)).toBe("forecast");
    advance(RUN_INTERVAL_MS);
    expect(await statusOf(client)).toBe("stale");
    advance(RECHECK_MS - 1);
    expect(await statusOf(client)).toBe("stale");
    expect(calls).toHaveLength(3);
    advance(1);
    expect(await statusOf(client)).toBe("forecast");
    expect(calls).toHaveLength(4);
  });

  it("calls a run older than 12 hours stale though DWD offers nothing newer", async () => {
    const { client, advance } = harness([ok(), notModified(), notModified()]);
    await client.read("K2221");
    advance(STALE_AFTER_MS - 3_600_000 - 1);
    expect(await statusOf(client)).toBe("forecast");
    advance(RECHECK_MS + 1);
    expect(await statusOf(client)).toBe("stale");
  });

  it("says stale for a due point and unavailable for a new one when the budget is used up", async () => {
    const { client, calls, advance } = harness([ok(), ok(), ok(), ok()]);
    await client.read("K2221");
    advance(RUN_INTERVAL_MS);
    await client.read("AAA1");
    await client.read("AAA2");
    await client.read("AAA3");
    expect(calls).toHaveLength(4);
    expect(await statusOf(client)).toBe("stale");
    expect(await statusOf(client, "AAA4")).toBe("unavailable");
    expect(calls).toHaveLength(4);
  });

  it("refuses a 304 without a held run, an older run, a file of another point, a broken file and a bad id", async () => {
    const older = kmz(KML.replace("2026-11-17T21:00:00.000Z", "2026-11-17T15:00:00.000Z"));
    const { client, calls, lines, advance } = harness([
      notModified(),
      ok(),
      ok(older),
      ok(),
      ok(Buffer.from("not a zip at all, but long enough")),
    ]);
    expect(await statusOf(client)).toBe("unavailable");
    advance(FAILURE_BACKOFF_MS);
    expect(await statusOf(client)).toBe("forecast");
    advance(RUN_INTERVAL_MS);
    expect(await statusOf(client)).toBe("stale");
    expect(await statusOf(client, "10513")).toBe("unavailable");
    expect(await statusOf(client, "K2222")).toBe("unavailable");
    expect(await statusOf(client, "../x")).toBe("unavailable");
    expect(calls).toHaveLength(5);
    expect(lines.slice(0, 3)).toEqual([
      "mosmix K2221: HTTP 304",
      "mosmix K2221: Error: the file holds an older run",
      "mosmix 10513: Error: the file is of point K2221",
    ]);
    expect(lines[3]).toMatch(/^mosmix K2222: KmzError/);
  });

  it("asks once for a point read by many at the same time and keeps to its budget a minute", async () => {
    const { client, calls, advance } = harness([ok(), ok(), ok(), ok()]);
    const reads = await Promise.all([client.read("K2221"), client.read("K2221")]);
    expect(reads.map((read) => read.status)).toEqual(["forecast", "forecast"]);
    expect(calls).toHaveLength(1);
    await client.read("AAA1");
    await client.read("AAA2");
    expect(await client.read("AAA3")).toEqual({ status: "unavailable" });
    expect(calls).toHaveLength(3);
    advance(60_000);
    await client.read("AAA3");
    expect(calls).toHaveLength(4);
  });

  it("drops the point read longest ago beyond the cap", async () => {
    const other = kmz(KML.replace("<kml:name>K2221", "<kml:name>K2222"));
    const { client, calls } = harness([ok(), ok(other), ok()], { maxEntries: 1 });
    await client.read("K2221");
    await client.read("K2222");
    await client.read("K2222");
    expect(calls).toHaveLength(2);
    await client.read("K2221");
    expect(calls).toHaveLength(3);
  });

  it("stops reading a body past the cap, with or without a length, and gives up after the timeout", async () => {
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(256 * 1024));
      },
    });
    const declared = new Response(new Uint8Array(8), {
      headers: { "content-length": String(KMZ_MAX_BYTES + 1) },
    });
    const capped = harness([new Response(endless), declared]);
    expect(await statusOf(capped.client)).toBe("unavailable");
    expect(pulled).toBeLessThanOrEqual(6);
    expect(await statusOf(capped.client, "K2222")).toBe("unavailable");
    expect(capped.lines).toEqual([
      "mosmix K2221: TooLarge: the file is too large",
      "mosmix K2222: TooLarge: the file is too large",
    ]);

    const hanging = (async (_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      })) as unknown as typeof fetch;
    const slow = harness([], { fetcher: hanging, timeoutMs: 20 });
    expect(await statusOf(slow.client)).toBe("unavailable");
    expect(slow.lines[0]).toMatch(/^mosmix K2221: TimeoutError/);
  });

  it("is configured only with the User-Agent settings", () => {
    const logger = { error: () => undefined };
    expect(mosmixFromEnv({}, "0.0.0", logger)).toBeUndefined();
    expect(
      mosmixFromEnv({ APP_NAME: "gerlines", APP_CONTACT: "https://example.org" }, "0.0.0", logger),
    ).toBeInstanceOf(MosmixClient);
  });
});
