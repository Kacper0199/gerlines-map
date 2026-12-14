import { describe, expect, it } from "vitest";
import { sectionFastestQuery } from "./routes.ts";

const BERLIN = "2ef2363b-d131-56c6-8485-40ba8b3ec761";
const HAMBURG = "4eda9b92-2ddf-5610-b59b-ed665a8b2610";

describe("sectionFastestQuery", () => {
  it("takes two different stations", () => {
    expect(sectionFastestQuery.safeParse({ from: BERLIN, to: HAMBURG }).success).toBe(true);
  });

  it("refuses the same station twice, as the journeys do", () => {
    const parsed = sectionFastestQuery.safeParse({ from: BERLIN, to: BERLIN.toUpperCase() });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]).toMatchObject({
      path: ["to"],
      message: "from and to must differ",
    });
  });
});
