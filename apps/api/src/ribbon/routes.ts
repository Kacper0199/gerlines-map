import { DAY_RIBBON_PATH, DayRibbon } from "@gerlines/schema/day-ribbon";
import type { Hono } from "hono";
import { z } from "zod";
import type { BoardHttp } from "../boards/http.ts";
import type { RibbonService } from "./service.ts";

const RIBBON_CACHE = "public, max-age=60";
const FIRST_DAY = "2000-01-01";
const LAST_DAY = "2100-12-31";

export const dayRibbonQuery = z.object({
  date: z.iso
    .date()
    .refine((date) => date >= FIRST_DAY && date <= LAST_DAY, "a day between 2000 and 2100")
    .describe("Calendar day in Berlin (YYYY-MM-DD)"),
});

/** `GET /api/v1/stats/day-ribbon?date=&at=` (packages/schema/src/day-ribbon.ts). */
export function registerRibbonRoute(
  app: Hono,
  http: BoardHttp,
  service: Pick<RibbonService, "ribbon" | "holds" | "warmAround"> | undefined,
): void {
  app.get(DAY_RIBBON_PATH, (context) =>
    http.handle(context, {
      configured: service !== undefined,
      query: dayRibbonQuery,
      contract: DayRibbon,
      cache: RIBBON_CACHE,
      holdsDay: (at) => service?.holds(context.req.query("date") ?? "", at) ?? true,
      read: async ({ date }, at) => {
        if (!service) return null;
        const ribbon = await service.ribbon(date, at);
        service.warmAround(date, http.newDayCharge(context));
        return ribbon;
      },
    }),
  );
}
