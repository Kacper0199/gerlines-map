import { describe, expect, it } from "vitest";
import { ConfigurationError } from "../config.ts";
import { STATS_CONNECTION_TIMEOUT_MS, sourcesWaitOf, statsDatabaseOptions } from "./config.ts";
import { STATS_READS_MAX } from "./reads.ts";

describe("statsDatabaseOptions", () => {
  const logger = { error: () => undefined };

  it("gives up waiting for a pool connection after 2 s, and holds one connection beside the six reads for the day reads of sources", () => {
    expect(STATS_CONNECTION_TIMEOUT_MS).toBe(2_000);
    const options = statsDatabaseOptions({ STATS_DATABASE_URL: "postgres://stats@db/x" }, logger);
    expect(options?.connectionTimeoutMs).toBe(2_000);
    expect(options?.maxConnections).toBe(STATS_READS_MAX + 1);
    expect(options?.databaseUrl).toBe("postgres://stats@db/x");
  });

  it("falls back to the search database and is undefined when neither is set", () => {
    expect(
      statsDatabaseOptions({ SEARCH_DATABASE_URL: "postgresql://search@db/x" }, logger)
        ?.databaseUrl,
    ).toBe("postgresql://search@db/x");
    expect(statsDatabaseOptions({}, logger)).toBeUndefined();
  });

  it("refuses a URL that is not postgres", () => {
    expect(() => statsDatabaseOptions({ STATS_DATABASE_URL: "mysql://x" }, logger)).toThrow(
      ConfigurationError,
    );
  });
});

describe("sourcesWaitOf", () => {
  it("keeps the defaults while unset, and reads whole milliseconds up to a minute", () => {
    expect(sourcesWaitOf({})).toEqual({});
    expect(
      sourcesWaitOf({ STATS_SOURCES_GRACE_MS: "0", STATS_SOURCES_DEADLINE_MS: "60000" }),
    ).toEqual({ sourcesGraceMs: 0, sourcesDeadlineMs: 60_000 });
  });

  it.each(["-1", "1.5", "60001", "soon"])("refuses %s", (value) => {
    expect(() => sourcesWaitOf({ STATS_SOURCES_DEADLINE_MS: value })).toThrow(ConfigurationError);
  });
});
