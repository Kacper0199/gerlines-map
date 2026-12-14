import { z } from "zod";
import { SignalSource, SignalWarning } from "./signals.ts";
import { SourceLicence } from "./train-detail.ts";

/**
 * What the map layers draw nationwide (WP-13.2, WP-12.9): the stations by tier, the official weather warnings as
 * areas, and the hourly weather at DWD's own sites. Each read takes the instant the map shows (`at`, default now).
 * Coordinates are longitude, latitude in WGS 84 degrees, instants ISO 8601 in UTC.
 */

export const MAP_STATIONS_PATH = "/api/v1/map/stations/:tier";
export const MAP_WARNINGS_PATH = "/api/v1/map/warnings";
export const MAP_WEATHER_PATH = "/api/v1/map/weather";
export const MAP_WORKS_PATH = "/api/v1/map/works";

/** 1 main, 2 regional, 3 and 4 local (station_tier, WP-13.1). */
export const STATION_TIERS = [1, 2, 3, 4] as const;
export type StationTier = (typeof STATION_TIERS)[number];

const Instant = z.iso.datetime();
const Label = z.string().trim().min(1).max(500);
const Longitude = z.number().min(-180).max(180);
const Latitude = z.number().min(-90).max(90);

/** `[id, name, longitude, latitude, map zoom the mark appears from, trains on the reference day]`. */
export const MapStation = z.tuple([
  z.uuid(),
  Label,
  Longitude,
  Latitude,
  z.int().min(4).max(14),
  z.int().positive(),
]);

export const MapStations = z.strictObject({
  tier: z.literal(STATION_TIERS),
  /** The timetable version the tiers were built for, and the service day whose trains were counted. */
  feedVersionId: z.int().positive(),
  serviceDate: z.iso.date(),
  /** Busiest first. */
  stations: z.array(MapStation),
  sources: z.array(
    z.strictObject({ id: Label, name: Label, licence: SourceLicence, attribution: Label }),
  ),
});

const Ring = z.array(z.tuple([Longitude, Latitude])).min(4);
const MultiPolygon = z.strictObject({
  type: z.literal("MultiPolygon"),
  coordinates: z.array(z.array(Ring).min(1)),
});

/** 1 minor, 2 moderate, 3 severe, 4 extreme: the CAP severity of a DWD warning. */
export const WARNING_LEVELS = [1, 2, 3, 4] as const;

export const MapWarning = z.strictObject({
  ...SignalWarning.shape,
  level: z.literal(WARNING_LEVELS),
  /** Where the warning holds for a band of heights only, in metres above sea level; `null` for no limit. */
  fromHeightM: z.number().nullable(),
  toHeightM: z.number().nullable(),
  /** The warned area for the click; `null` when none of its cells may be drawn (D-084). */
  area: MultiPolygon.nullable(),
});

export const MAP_WARNINGS_REASONS = ["not_recorded"] as const;

export const MapWarnings = z.strictObject({
  at: Instant,
  /** DWD weather warnings in force at `at`, as known then, the most severe first. */
  warnings: z.array(MapWarning),
  /** One outline per level: every cell some warning of that level names, neighbouring cells merged. */
  levels: z.array(z.strictObject({ level: z.literal(WARNING_LEVELS), area: MultiPolygon })),
  /** Warned cells left out of the outlines because their geometry may not be drawn. */
  cellsNotDrawn: z.int().nonnegative(),
  geometryCredit: Label,
  sources: z.array(SignalSource),
  /** When the newest warning file known at `at` was recorded. */
  recordedAt: Instant.nullable(),
  /** False when the recording had no warning file in the hour before `at`: no warnings then means unknown. */
  covered: z.boolean(),
  reason: z.enum(MAP_WARNINGS_REASONS).nullable(),
});

/**
 * `[site id, name, longitude, latitude, height in m, temperature in °C, strongest gust of the hour in m/s,
 * precipitation of the hour in mm]`; `null` where the site gave no value for the hour, or one far off both
 * neighbouring hours.
 */
export const MapWeatherSite = z.tuple([
  z.int().positive(),
  Label,
  Longitude,
  Latitude,
  z.int(),
  z.number().nullable(),
  z.number().nullable(),
  z.number().nullable(),
]);

export const MapWeather = z.strictObject({
  at: Instant,
  /** The end of the DWD hour the values belong to, the newest held at or up to three hours before `at`. */
  hour: Instant.nullable(),
  sites: z.array(MapWeatherSite),
  sources: z.array(SignalSource),
});

export const WORK_KINDS = ["works", "disruption"] as const;
export const WORK_CATEGORIES = [
  "construction",
  "track",
  "bridge",
  "switch",
  "signal",
  "interlocking",
  "crossing",
  "overhead",
  "vehicle",
  "staff",
] as const;
export const WORK_EFFECTS = [
  "closure",
  "cancelled",
  "partly_cancelled",
  "diversion",
  "slower",
  "opposite_track",
  "held",
  "other_times",
  "other",
] as const;

const LocalTime = z.string().regex(/^\d{2}:\d{2}$/);

/** German local days and times a notice holds for, as the source gives them; weekdays 1 Monday to 7 Sunday. */
export const TrackWindow = z.strictObject({
  fromDate: z.iso.date(),
  toDate: z.iso.date(),
  weekdays: z.array(z.int().min(1).max(7)).min(1),
  fromTime: LocalTime,
  toTime: LocalTime,
});

const Position = z.tuple([Longitude, Latitude]);

/** Closed terms only: no free text, no message id, nothing that may involve a person. */
export const MapWork = z.strictObject({
  id: z.uuid(),
  sourceId: Label,
  kind: z.enum(WORK_KINDS),
  category: z.enum(WORK_CATEGORIES),
  /** The source's own German term for the works or the cause, word for word; `null` when it names none we know. */
  term: Label.nullable(),
  effects: z.array(z.enum(WORK_EFFECTS)),
  /** The source calls the restriction of the track severe (SCHWER). */
  severe: z.boolean(),
  /** DB line numbers. */
  lines: z.array(z.int()),
  from: Label.nullable(),
  to: Label.nullable(),
  startsAt: Instant.nullable(),
  endsAt: Instant.nullable(),
  windows: z.array(TrackWindow),
  /** The rail line between the two ends where a matched shape joins them, else points, never a straight line. */
  geometry: z.discriminatedUnion("type", [
    z.strictObject({
      type: z.literal("MultiLineString"),
      coordinates: z.array(z.array(Position).min(2)),
    }),
    z.strictObject({ type: z.literal("MultiPoint"), coordinates: z.array(Position).min(1) }),
  ]),
});

export const MapWorks = z.strictObject({
  at: Instant,
  notices: z.array(MapWork),
  /** Notices in force without a place we can draw. */
  notPlaced: z.int().nonnegative(),
  sources: z.array(SignalSource),
  /** When the answers shown were recorded; `null` when none is recent enough for `at`. */
  worksRecordedAt: Instant.nullable(),
  disruptionsRecordedAt: Instant.nullable(),
  /** False when nothing was recorded for `at`: no notices then means unknown. */
  covered: z.boolean(),
});

export type MapWork = z.infer<typeof MapWork>;
export type MapWorks = z.infer<typeof MapWorks>;
export type TrackWindow = z.infer<typeof TrackWindow>;
export type MapStations = z.infer<typeof MapStations>;
export type MapStation = z.infer<typeof MapStation>;
export type MapWarning = z.infer<typeof MapWarning>;
export type MapWarnings = z.infer<typeof MapWarnings>;
export type MapWeather = z.infer<typeof MapWeather>;
export type MapWeatherSite = z.infer<typeof MapWeatherSite>;
export type WarningLevel = (typeof WARNING_LEVELS)[number];
