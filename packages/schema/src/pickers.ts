import { z } from "zod";
import { AnswerSources } from "./sources.ts";
import { BoardTrainRef } from "./station-board.ts";
import { TrainCategory, TrainPlace } from "./train-detail.ts";

/** The train picker and the station picker: what runs at `at`, and every station of the timetable, page by page. */
export const RUNNING_TRAINS_PATH = "/api/v1/trains/running";
export const STATIONS_PATH = "/api/v1/stations";

export const RUNNING_SORTS = ["category", "name", "delay", "departure", "operator"] as const;
export const STATION_SORTS = ["size", "name"] as const;
export const PICKER_PAGE_DEFAULT = 50;
export const PICKER_PAGE_MAX = 200;

const label = z.string().trim().min(1);
const instant = z.iso.datetime();
const count = z.int().nonnegative();
const landCode = z.string().regex(/^DE-[A-Z]{2}$/);

export const RunningTrain = z.object({
  train: BoardTrainRef.extend({ tripInstanceId: z.uuid() }),
  origin: TrainPlace,
  destination: TrainPlace,
  scheduledDeparture: instant,
  scheduledArrival: instant,
  /** The delay at the last stop reached, else at the next one; null without realtime. */
  delaySeconds: z.int().nullable(),
  /** The next call with its expected arrival (the scheduled one without realtime); null past the last. */
  next: TrainPlace.extend({ arrival: instant }).nullable(),
  /**
   * Whether the map can draw the train: its pattern is linked for its timetable version to a shape that passed the
   * track checks (`qa_status = 'pass'`), the only shapes the map's packs hold.
   */
  onMap: z.boolean(),
});

/**
 * `GET /api/v1/trains/running?at=&category=&operator=&q=&sort=&limit=&cursor=`: the trains between their first
 * departure and their last arrival at `at` by the timetable and the delays known then. A train with `onMap` false has
 * no track the map can draw, so the map does not show it.
 */
export const RunningTrains = z.object({
  at: instant,
  timetableVersion: label,
  total: count,
  trains: z.array(RunningTrain).max(PICKER_PAGE_MAX),
  nextCursor: label.nullable(),
  facets: z.object({
    categories: z.array(z.object({ category: TrainCategory, trains: count })),
    operators: z.array(z.object({ id: label, name: label, trains: count })).max(40),
  }),
  sources: AnswerSources.optional(),
});

export const StationListItem = z.object({
  /** The id the station panel, the board and search take. */
  id: z.uuid(),
  name: label,
  eva: z.int().positive().nullable(),
  lon: z.number(),
  lat: z.number(),
  land: landCode.nullable(),
  /** 1 main station to 4 halt (`station_tier`); null where the server has no tiers. */
  tier: z.int().min(1).max(4).nullable(),
  /** Trains that call on the service day, and the long-distance ones among them. */
  trains: count,
  longDistance: count,
});

/** `GET /api/v1/stations?at=&sort=&land=&q=&limit=&cursor=`; `size` sorts by tier, then by trains a day. */
export const StationsAnswer = z.object({
  at: instant,
  serviceDate: z.iso.date(),
  timetableVersion: label,
  total: count,
  stations: z.array(StationListItem).max(PICKER_PAGE_MAX),
  nextCursor: label.nullable(),
  facets: z.object({ lands: z.array(z.object({ land: landCode, stations: count })) }),
  sources: AnswerSources.optional(),
});

export type RunningSort = (typeof RUNNING_SORTS)[number];
export type StationSort = (typeof STATION_SORTS)[number];
export type RunningTrain = z.infer<typeof RunningTrain>;
export type RunningTrains = z.infer<typeof RunningTrains>;
export type StationListItem = z.infer<typeof StationListItem>;
export type StationsAnswer = z.infer<typeof StationsAnswer>;
