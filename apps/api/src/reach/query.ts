import { REACH_MAX_MINUTES, REACH_MIN_MINUTES } from "@gerlines/schema/reach";
import { STOP_ID_PATTERN } from "@gerlines/schema/search";
import { z } from "zod";
import { readAt } from "../signals/http.ts";

const reachQuerySchema = z.object({
  from: z.string().regex(STOP_ID_PATTERN, "must be a stop id"),
  maxMinutes: z
    .string()
    .regex(/^\d{1,3}$/, "must be whole minutes")
    .transform(Number)
    .pipe(z.number().int().min(REACH_MIN_MINUTES).max(REACH_MAX_MINUTES))
    .default(REACH_MAX_MINUTES),
});

export interface ReachQuery {
  readonly from: string;
  readonly maxMinutes: number;
  readonly atMs: number;
}

type Issues = { path: string; message: string }[];

export function readReachQuery(
  params: Readonly<Record<string, string>>,
  now: number,
): ReachQuery | Issues {
  const parsed = reachQuerySchema.safeParse(params);
  const at = readAt(params.at, now);
  const issues = [
    ...(parsed.success
      ? []
      : parsed.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        }))),
    ...(Array.isArray(at) ? at : []),
  ];
  if (!parsed.success || Array.isArray(at)) return issues;
  return { ...parsed.data, atMs: at.getTime() };
}
