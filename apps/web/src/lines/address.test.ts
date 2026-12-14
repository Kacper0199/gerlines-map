import { describe, expect, it } from "vitest";
import { parseLinesAddress, writeLinesAddress } from "./address.ts";

describe("parseLinesAddress", () => {
  it("reads the line of a link", () => {
    expect(parseLinesAddress("?line=re1.ostdeutsche-eisenbahn-gmbh&theme=dark")).toEqual({
      lineId: "re1.ostdeutsche-eisenbahn-gmbh",
      explorer: false,
    });
    expect(parseLinesAddress("?line=S1.DB-Regio.Dresden-Hauptbahnhof").lineId).toBe(
      "s1.db-regio.dresden-hauptbahnhof",
    );
  });

  it("reads the explorer only without a line", () => {
    expect(parseLinesAddress("?lines=1")).toEqual({ lineId: null, explorer: true });
    expect(parseLinesAddress("?lines=1&line=re1.odeg").explorer).toBe(false);
    expect(parseLinesAddress("?lines=yes").explorer).toBe(false);
  });

  it("takes nothing that is not a line id", () => {
    for (const bad of ["", "re1", "../etc", "re1.odeg/..", "a.b.c.d", `re1.${"x".repeat(200)}`]) {
      expect(parseLinesAddress(`?line=${encodeURIComponent(bad)}`).lineId).toBeNull();
    }
  });
});

describe("writeLinesAddress", () => {
  it("writes the line and keeps every other parameter", () => {
    expect(
      writeLinesAddress("?theme=dark&lines=1&map=6.00,51.00000,10.00000", {
        lineId: "re1.odeg",
        explorer: false,
      }),
    ).toBe("?theme=dark&map=6.00,51.00000,10.00000&line=re1.odeg");
  });

  it("writes the explorer and clears both when nothing is open", () => {
    expect(writeLinesAddress("?line=re1.odeg", { lineId: null, explorer: true })).toBe("?lines=1");
    expect(writeLinesAddress("?line=re1.odeg", { lineId: null, explorer: false })).toBe("");
  });

  it("reads back what it wrote", () => {
    const address = { lineId: "11.db-fernverkehr-ag", explorer: false };
    expect(parseLinesAddress(writeLinesAddress("?replay=1", address))).toEqual(address);
  });
});
