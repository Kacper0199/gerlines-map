import { z } from "zod";
import { NEUTRAL_CAUSE_CODE } from "./signals/persons.ts";
import { SourceLicence } from "./train-detail.ts";

export { NEUTRAL_CAUSE_CODE };

/**
 * Signal and weather answers (WP-12.8a, docs/signals.md sections 4 and 11): official warnings in force at a station
 * or in an area, the notices and lift states of a station and the notices of a train, and the hourly weather at a
 * station, each as known at one instant `at`. Nothing that became known after `at` is in an answer.
 *
 * Conventions shared with the train card and the board: instants are ISO 8601 in UTC with `Z`; a missing value is
 * `null`, never a guess. Every answer carries `sources` (name, licence, the exact attribution line that stands beside
 * the data, link, display class, and when the newest row of the source known at `at` became known) and `coverage`
 * (how the table behind it is filled and whether this station or train is in its reach). A source whose display
 * class is `model_only` is never in an answer. `facts_link` rows carry no text.
 *
 * Causes that involve persons (docs/signals.md rule 1, D-086) come only as the neutral notice: its cause class, the
 * train and the planned time of the stop, never the source's code, text, message id or a time of the message.
 */

export const STATION_WARNINGS_PATH = "/api/v1/stations/:id/warnings";
export const WARNINGS_PATH = "/api/v1/warnings";
export const STATION_NOTICES_PATH = "/api/v1/stations/:id/notices";
export const TRAIN_NOTICES_PATH = "/api/v1/trains/:id/notices";
export const STATION_FACILITIES_PATH = "/api/v1/stations/:id/facilities";
export const STATION_WEATHER_PATH = "/api/v1/stations/:id/weather";

/** `show`: shown with its attribution. `facts_link`: class, place, time and link, never the text. */
export const SIGNAL_DISPLAY_CLASSES = ["show", "facts_link"] as const;

/**
 * `replay`: rows written by a parser run over recorded payloads after the fact; no processor runs live, so the
 * newest row is as old as the last run. `live`: a processor writes rows within minutes of the fetch. `files`: a
 * history loaded from published files (DWD's checked station files), never live.
 */
export const SIGNAL_FILLED_BY = ["replay", "live", "files"] as const;

/**
 * Why the asked station or train is outside a table's reach: `no_reference_areas` (no warn cell or weather site is
 * stored for the station), `no_eva` (the station has no EVA number, which notices are keyed by),
 * `station_not_recorded` (no notice of the station's EVA is stored: IRIS is recorded at about 100 stations),
 * `no_links_yet` (no notice is linked to a train yet, ADR-0015), `no_stada_number` (no DB station number is stored
 * for the station, which lift states are keyed by), `no_equipment` (no lift or escalator of the station is stored).
 */
export const SIGNAL_COVERAGE_REASONS = [
  "no_reference_areas",
  "no_eva",
  "station_not_recorded",
  "no_links_yet",
  "no_stada_number",
  "no_equipment",
] as const;

const Instant = z.iso.datetime();
const Label = z.string().trim().min(1).max(500);
const Text = z.string().min(1).max(50_000);
const WebLink = z.url({ protocol: /^https$/ });
const Uuid = z.uuid();
const Eva = z.int().min(1_000_000).max(9_999_999);

export const SignalSource = z.strictObject({
  id: Label,
  name: Label,
  licence: SourceLicence,
  /** The line that stands beside the data, word for word (`Quelle: Deutscher Wetterdienst`). */
  attribution: Label,
  link: WebLink.nullable(),
  display: z.enum(SIGNAL_DISPLAY_CLASSES),
  /** When the newest row of this source known at `at` became known; `null` when none is. */
  newestKnownAt: Instant.nullable(),
});

export const SignalCoverage = z.strictObject({
  filledBy: z.enum(SIGNAL_FILLED_BY),
  /** False while no processor writes the table within minutes of the fetch: rows are replayed, not live. */
  live: z.boolean(),
  /** The span of the table's rows known at `at`, by the time each became known (for weather: the hours held). */
  from: Instant.nullable(),
  to: Instant.nullable(),
  /** Whether the asked station or train is in the table's reach. */
  covered: z.boolean(),
  reason: z.enum(SIGNAL_COVERAGE_REASONS).nullable(),
});

export const SignalStation = z.strictObject({
  id: Uuid,
  name: Label,
  eva: Eva.nullable(),
});

export const WARNING_FEEDS = ["dwd_cap", "nina_mowas", "lhp_alert"] as const;

/** The text of a warning in one language exactly as its issuer wrote it, with the line that must stand beside it. */
export const WarningText = z.strictObject({
  language: Label,
  event: Text.nullable(),
  headline: Text.nullable(),
  description: Text.nullable(),
  instruction: Text.nullable(),
  senderName: Label.nullable(),
  web: Label.nullable(),
  /** The source line, unchanged; it may stand only beside this unchanged text. */
  sourceLine: Label,
  /** LHP only: the time the feed gives as Stand for its last sighting. */
  sourceUpdatedAt: Instant.nullable(),
  knownAt: Instant,
});

export const WarningCell = z.strictObject({
  kind: z.enum(["municipality", "county", "land", "coast", "lake"]),
  id: z.int(),
  /** The CAP altitude and ceiling in metres, rounded to the centimetre; `null` for no limit given. */
  altitudeM: z.number().nullable(),
  ceilingM: z.number().nullable(),
});

export const SignalWarning = z.strictObject({
  id: Uuid,
  feed: z.enum(WARNING_FEEDS),
  sourceId: Label,
  display: z.enum(SIGNAL_DISPLAY_CLASSES),
  /** CAP msgType: Alert, Update; a Cancel is never in force. */
  messageType: Label.nullable(),
  /** The issuer the message names (CAP sender); `null` when the source gives none. */
  issuer: Label.nullable(),
  /** The CAP event code (DWD's numeric code) and DWD's event groups, as given. */
  eventCode: Label.nullable(),
  eventGroups: z.array(Label),
  /** CAP severity, urgency and certainty, as given: the level of a DWD warning is its severity. */
  severity: Label.nullable(),
  urgency: Label.nullable(),
  certainty: Label.nullable(),
  sentAt: Instant.nullable(),
  /** The start of validity: onset, else effective, else start, else sent. */
  validFrom: Instant.nullable(),
  /** The end of validity; `null` when the source gives none. */
  validTo: Instant.nullable(),
  knownAt: Instant,
  /** The line that stands beside the texts. A text we shorten or translate drops it and is marked as ours. */
  sourceLine: Label,
  /** Every language held, each unchanged; empty for a `facts_link` source and for a NINA item without its sender. */
  texts: z.array(WarningText),
});

/**
 * How a warning reaches the station: `inside` or `nearest` is the station's own cell, `near` a cell within 250 m
 * (a traveller expects the town's warning), `region` an LHP alert area holding the station.
 */
export const WARNING_RELATIONS = ["inside", "nearest", "near", "region"] as const;

/** The station's ground height against the cell's altitude and ceiling: `no_height` when a limit exists and the height is missing. */
export const WARNING_HEIGHT_RULES = ["no_limit", "inside", "no_height"] as const;

export const StationWarning = z.strictObject({
  ...SignalWarning.shape,
  relation: z.enum(WARNING_RELATIONS),
  heightRule: z.enum(WARNING_HEIGHT_RULES),
  /** The station's cells the warning names; empty for an LHP area. */
  cells: z.array(WarningCell),
});

export const StationWarnings = z.strictObject({
  station: SignalStation,
  at: Instant,
  /** The feed version whose reference areas join the station to warn cells. */
  feedVersionId: z.int().positive().nullable(),
  warnings: z.array(StationWarning),
  /** Warnings in force at the station's cells whose altitude or ceiling leaves the station's height out. */
  outsideHeight: z.int().nonnegative(),
  sources: z.array(SignalSource),
  coverage: SignalCoverage,
});

export const WarningArea = z.strictObject({
  kind: z.enum(["municipality", "county", "land", "coast", "lake", "region"]),
  /** The DWD warn cell id; `null` for an LHP alert area. */
  id: z.int().nullable(),
  name: Label.nullable(),
  landCode: z
    .string()
    .regex(/^DE-[A-Z]{2}$/)
    .nullable(),
  warningIds: z.array(Uuid).min(1),
  /** GeoJSON of the area, only when asked and only where our copy may be drawn (D-084); otherwise `null`. */
  geometry: z.record(z.string(), z.unknown()).nullable(),
  /** The credit of the outline as its source names it; `null` without geometry. */
  geometryCredit: Label.nullable(),
});

export const AreaWarnings = z.strictObject({
  at: Instant,
  filter: z.strictObject({
    land: z
      .string()
      .regex(/^DE-[A-Z]{2}$/)
      .nullable(),
    bbox: z.tuple([z.number(), z.number(), z.number(), z.number()]).nullable(),
    geometry: z.boolean(),
  }),
  areas: z.array(WarningArea),
  warnings: z.array(SignalWarning),
  /**
   * `total`: the areas with warnings in force that match the filter; past 5,000 (2,000 with geometry, refused) the
   * answer holds the first ones by kind and id and says `truncated`.
   */
  size: z.strictObject({
    areas: z.int().nonnegative(),
    warnings: z.int().nonnegative(),
    total: z.int().nonnegative(),
    truncated: z.boolean(),
  }),
  sources: z.array(SignalSource),
  coverage: SignalCoverage,
});

export const NOTICE_KINDS = [
  "delay_cause",
  "quality",
  "him",
  "free",
  "ibis",
  "other_message",
  "platform_change",
  "path_change",
  "cancelled",
  "added",
  "planned_cancelled",
] as const;

/**
 * How the link pass of ADR-0015 identified the train of a notice: `train_number` (the run of the train's number that
 * calls at the IRIS stops within a minute of their planned times) or `stops_and_times` (a run without another number
 * that calls at most of them, for a train IRIS names no number for). Links by stops and times are not covered by the
 * acceptance of ADR-0015: an interface may leave them out.
 */
export const NOTICE_LINK_METHODS = ["train_number", "stops_and_times"] as const;

export const NoticeTrain = z.strictObject({
  category: Label.nullable(),
  number: Label.nullable(),
  line: Label.nullable(),
});

/**
 * A notice whose cause does not involve persons: what the source states, with our cause class. It carries no id of
 * the source's: a client that needs a key within one answer uses the notice's position in the list; the
 * web panel keys a row by station, train, planned time, kind and position, and the assistant tool cites the route,
 * the station and `at` with the position, never a message id that could be matched to an archive of the source.
 */
export const ReportedNotice = z.strictObject({
  neutral: z.literal(false),
  kind: z.enum(NOTICE_KINDS),
  /**
   * Our cause class (`docs/signals.md` section 4); `null` where the notice names no cause. No label is served: the
   * interface owns the words of each class and adds them to its catalogues when it shows notices.
   */
  causeCode: z
    .string()
    .regex(/^[a-z][a-z_]*(\.[a-z][a-z_]*)?$/)
    .nullable(),
  /** IRIS code and HIM category as the source gives them. */
  sourceCode: z.int().nullable(),
  category: Label.nullable(),
  priority: z.int().nullable(),
  validFrom: Instant.nullable(),
  validTo: Instant.nullable(),
  issuedAt: Instant.nullable(),
  /** The changed platform, with the side (arrival or departure) and the planned one. */
  platform: z
    .strictObject({ side: Label.nullable(), planned: Label.nullable(), changed: Label.nullable() })
    .nullable(),
  /** The changed route as the list of stations, with the planned one. */
  route: z
    .strictObject({
      side: Label.nullable(),
      planned: z.array(Label).nullable(),
      changed: z.array(Label),
    })
    .nullable(),
  /** Free messages without a cause seen at the stop (IRIS gives no text). */
  messageCount: z.int().positive().nullable(),
  eva: Eva,
  train: NoticeTrain,
  scheduledAt: Instant.nullable(),
  firstSeenAt: Instant,
  lastSeenAt: Instant,
  /** When the source deleted it, a later answer no longer held it, or a changed version replaced it. */
  endedAt: Instant.nullable(),
  /**
   * The train the notice is linked to by the link pass of ADR-0015, with how it was identified; `null` until the
   * quarter hour after the link was known, as of `at`. A stop whose run was chosen only by the kind IRIS names, or
   * between trains the matcher cannot tell apart, is not linked; one whose train calls at more of the trip's known
   * stops than any other train is.
   */
  tripInstanceId: Uuid.nullable(),
  stopIndex: z.int().nonnegative().nullable(),
  linkMethod: z.enum(NOTICE_LINK_METHODS).nullable(),
  sourceId: Label,
});

/**
 * A notice whose cause involves persons: the neutral class only, with the station's EVA, the train and the planned
 * time of its stop. No code, category, text, message id, validity, issue time or sighting time, by rule 1.
 */
export const NeutralNotice = z.strictObject({
  neutral: z.literal(true),
  causeCode: z.literal(NEUTRAL_CAUSE_CODE),
  eva: Eva,
  train: NoticeTrain,
  scheduledAt: Instant.nullable(),
  sourceId: Label,
});

export const SignalNotice = z.discriminatedUnion("neutral", [ReportedNotice, NeutralNotice]);

export const StationNotices = z.strictObject({
  station: SignalStation,
  at: Instant,
  /** The planned times of the stops whose notices are listed: `[from, to)`. */
  window: z.strictObject({ from: Instant, to: Instant }),
  notices: z.array(SignalNotice),
  /** True when the window held more notices than an answer lists; the first ones by planned time are listed. */
  truncated: z.boolean(),
  sources: z.array(SignalSource),
  coverage: SignalCoverage,
});

/** IRIS's class of the train (`F` long distance, `N` DB regional, `S` S-Bahn, `D` other operators), `other`, `none`. */
export const NOTICE_TRAIN_CLASSES = ["F", "N", "S", "D", "other", "none"] as const;

/**
 * Of the notices of a class recorded at our stations for trains that started on the day (the IRIS start date), how
 * many are attached to a timetable train by its number or by stops and times; the others appear only on the station
 * board. Stored only for a day the link pass has read. Counts for the whole network, by the IRIS
 * class of the train: by train number, by stops and times, and why the others are not linked (`contested`: chosen
 * only by the kind IRIS names, or two trains it cannot tell apart; `unplaced`: the run does not call at the stop's
 * station; `unmatched`: no run fits; `notRead`: the pass read no answer of the stop). Notices of the neutral class are
 * in no count. Counted when the pass or the notice parser last ran (`computedAt`), not as known at `at`.
 */
export const NoticeReach = z.strictObject({
  serviceDate: z.iso.date(),
  computedAt: Instant,
  classes: z.array(
    z.strictObject({
      trainClass: z.enum(NOTICE_TRAIN_CLASSES),
      notices: z.int().nonnegative(),
      byTrainNumber: z.int().nonnegative(),
      byStopsAndTimes: z.int().nonnegative(),
      contested: z.int().nonnegative(),
      unplaced: z.int().nonnegative(),
      unmatched: z.int().nonnegative(),
      notRead: z.int().nonnegative(),
    }),
  ),
});

/**
 * The notices linked to one train, each through a link served at `at` (from the quarter hour after it was known). A
 * notice of the neutral class stands on a train only when the links of its stop are all by train number.
 */
export const TrainNotices = z.strictObject({
  train: z.strictObject({ id: Uuid }),
  at: Instant,
  notices: z.array(SignalNotice),
  truncated: z.boolean(),
  /** The day's linked share; `null` while the link pass has not read the train's day. */
  reach: NoticeReach.nullable(),
  sources: z.array(SignalSource),
  coverage: SignalCoverage,
});

export const FACILITY_TYPES = ["ELEVATOR", "ESCALATOR"] as const;
export const FACILITY_STATES = ["ACTIVE", "INACTIVE", "UNKNOWN"] as const;

export const FacilityState = z.strictObject({
  equipment: z.int().positive(),
  type: z.enum(FACILITY_TYPES),
  state: z.enum(FACILITY_STATES),
  /** True when the equipment was in no answer for an hour: its state is unknown from then on. */
  missing: z.boolean(),
  explanation: Label.nullable(),
  /** The planned return to service the source gives. */
  resumeOn: z.iso.date().nullable(),
  description: Label.nullable(),
  operator: Label.nullable(),
  /** When this state became known: the change at or before `at`. */
  since: Instant,
  previousState: z.enum(FACILITY_STATES).nullable(),
  sourceId: Label,
});

export const StationFacilities = z.strictObject({
  station: z.strictObject({ ...SignalStation.shape, stadaNumber: z.int().positive().nullable() }),
  at: Instant,
  facilities: z.array(FacilityState),
  sources: z.array(SignalSource),
  coverage: SignalCoverage,
});

export const WEATHER_PARAMETERS = [
  "temperature_c",
  "precipitation_mm",
  "gust_m_s",
  "snow_depth_cm",
] as const;

/**
 * `value`: DWD's value. `suspect`: this project's rule marks it (migration 0104), the number is not given.
 * `missing`: DWD marks it missing or it is not reported yet. `not_measured`: the site did not measure the parameter
 * then. `no_hour`: no file read covers the hour. `no_file`: no file of the site was read. `no_site`: no site within
 * the limit. `no_reference`: no site is stored for the station. `produced_later`: the value became known after
 * `at`. `not_shown`: the value's source may not be shown.
 */
export const WEATHER_STATUSES = [
  "value",
  "suspect",
  "missing",
  "not_measured",
  "no_hour",
  "no_file",
  "no_site",
  "no_reference",
  "produced_later",
  "not_shown",
] as const;

/** `band`: within 300 m of the station's height; `nearest`; `nearest_out_of_band`; `beyond_limit` (no value). */
export const WEATHER_SITE_ROLES = [
  "band",
  "nearest",
  "nearest_out_of_band",
  "beyond_limit",
] as const;

export const WeatherValue = z.strictObject({
  parameter: z.enum(WEATHER_PARAMETERS),
  status: z.enum(WEATHER_STATUSES),
  /** The number only when `status` is `value`. */
  value: z.number().nullable(),
  unit: z.enum(["°C", "mm", "m/s", "cm"]),
  /** `instant` at the end of the hour (temperature), `hour` ending at it (precipitation, gusts), `day_reading` (snow at 06 UTC). */
  period: z.enum(["instant", "hour", "day_reading"]),
  quality: z.int().nullable(),
  observedAt: Instant.nullable(),
  site: z
    .strictObject({
      id: z.int().positive(),
      name: Label.nullable(),
      role: z.enum(WEATHER_SITE_ROLES),
      distanceM: z.number().nonnegative().nullable(),
      heightDifferenceM: z.number().nullable(),
    })
    .nullable(),
  /** When the value became known; `null` when that lies after `at`. */
  availableAt: Instant.nullable(),
  /**
   * `own_rule`: the status `suspect` is this project's mark (migration 0104), not DWD's; the source line then reads as
   * DWD data with our own elements added.
   */
  markedBy: z.enum(["own_rule"]).nullable(),
});

export const StationWeather = z.strictObject({
  station: SignalStation,
  at: Instant,
  /** The DWD hour: its stamp is the end of the hour in UTC. */
  hour: Instant,
  feedVersionId: z.int().positive().nullable(),
  values: z.array(WeatherValue).length(4),
  sources: z.array(SignalSource),
  coverage: SignalCoverage,
});

export const STATION_FORECAST_PATH = "/api/v1/stations/:id/weather/forecast";
export const FORECAST_HOURS_DEFAULT = 48;
/** MOSMIX_L reaches 240 hours past its run. */
export const FORECAST_HOURS_MAX = 240;

/**
 * `band`: the nearest MOSMIX point within the limit whose height lies within 300 m of the station's;
 * `nearest_out_of_band`: no point is within the band, so the nearest within the limit; `nearest`: the station has no
 * height, so the nearest within the limit. The rule of the observation sites (docs/signals.md section 11).
 */
export const FORECAST_POINT_ROLES = ["band", "nearest", "nearest_out_of_band"] as const;

/**
 * `forecast`: the newest run DWD offers, as far as the last request found. `stale`: the run held is served though a
 * newer one may exist, because the newest request for it failed (DWD not reached or a broken file) or was not made
 * (the server's request budget for DWD was used up), or because the run is more than 12 hours old; its `issuedAt`
 * says how old. `no_position`: the station has no coordinates. `no_point`: no MOSMIX point lies within the limit.
 * `unavailable`: no run of the point is held and DWD was not reached, a request failed within the last 5 minutes,
 * or the request budget was used up.
 */
export const FORECAST_STATUSES = [
  "forecast",
  "stale",
  "no_position",
  "no_point",
  "unavailable",
] as const;

/**
 * One MOSMIX_L time step, DWD's elements converted only in unit. A value DWD leaves out (`-` in the file) is `null`.
 * Instant values hold at `time` (temperature, wind, cloud cover, visibility); hour values cover the hour that ends at
 * `time` (precipitation, its probability, gusts, sunshine, the significant weather).
 */
export const ForecastHour = z.strictObject({
  time: Instant,
  /** `TTT`, 2 m air temperature. */
  temperatureC: z.number().nullable(),
  /** `RR1c`, precipitation of the hour, kg/m² as mm. */
  precipitationMm: z.number().nonnegative().nullable(),
  /** `R101`, probability of more than 0.1 mm in the hour. */
  precipitationProbabilityPct: z.number().min(0).max(100).nullable(),
  /** `FF`, mean wind 10 m above ground. */
  windMS: z.number().nonnegative().nullable(),
  /** `DD`, where the wind comes from, 0 to 360. */
  windDirectionDeg: z.number().min(0).max(360).nullable(),
  /** `FX1`, highest gust of the hour. */
  gustMS: z.number().nonnegative().nullable(),
  /** `N`, total cloud cover. */
  cloudCoverPct: z.number().min(0).max(100).nullable(),
  /** `VV`, visibility. */
  visibilityM: z.number().nonnegative().nullable(),
  /** `SunD1`, sunshine in the hour. */
  sunshineS: z.number().min(0).max(3_600).nullable(),
  /** `ww`, the significant weather of the hour as a WMO present weather code (DWD's key, 0 to 99). */
  weatherCode: z.int().min(0).max(99).nullable(),
});

export const ForecastPoint = z.strictObject({
  /** DWD's MOSMIX id (a WMO number or DWD's own id, such as 10513 or K2221). */
  id: z.string().regex(/^[0-9A-Z]{3,5}$/),
  name: Label,
  role: z.enum(FORECAST_POINT_ROLES),
  distanceM: z.number().nonnegative(),
  /** The point's height minus the station's ground height; `null` without a station height. */
  heightDifferenceM: z.number().nullable(),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
});

export const ForecastRun = z.strictObject({
  product: z.literal("MOSMIX_L"),
  /** The run's issue time, as DWD writes it in the file: what the forecast is as of. */
  issuedAt: Instant,
  /** When this run was read from DWD's server. */
  fetchedAt: Instant,
});

export const StationForecast = z.strictObject({
  station: SignalStation,
  /** When the answer was made. */
  at: Instant,
  status: z.enum(FORECAST_STATUSES),
  point: ForecastPoint.nullable(),
  run: ForecastRun.nullable(),
  /** The steps from the first at or after `at` on (its hour values cover the hour `at` falls in), at most `hours` of them; empty without a run. */
  hours: z.array(ForecastHour).max(FORECAST_HOURS_MAX),
  sources: z.array(SignalSource),
});

export type SignalSource = z.infer<typeof SignalSource>;
export type SignalCoverage = z.infer<typeof SignalCoverage>;
export type SignalCoverageReason = (typeof SIGNAL_COVERAGE_REASONS)[number];
export type SignalStation = z.infer<typeof SignalStation>;
export type WarningText = z.infer<typeof WarningText>;
export type WarningCell = z.infer<typeof WarningCell>;
export type SignalWarning = z.infer<typeof SignalWarning>;
export type StationWarning = z.infer<typeof StationWarning>;
export type StationWarnings = z.infer<typeof StationWarnings>;
export type WarningArea = z.infer<typeof WarningArea>;
export type AreaWarnings = z.infer<typeof AreaWarnings>;
export type NoticeTrain = z.infer<typeof NoticeTrain>;
export type ReportedNotice = z.infer<typeof ReportedNotice>;
export type NeutralNotice = z.infer<typeof NeutralNotice>;
export type SignalNotice = z.infer<typeof SignalNotice>;
export type StationNotices = z.infer<typeof StationNotices>;
export type NoticeReach = z.infer<typeof NoticeReach>;
export type TrainNotices = z.infer<typeof TrainNotices>;
export type FacilityState = z.infer<typeof FacilityState>;
export type StationFacilities = z.infer<typeof StationFacilities>;
export type WeatherValue = z.infer<typeof WeatherValue>;
export type StationWeather = z.infer<typeof StationWeather>;
export type ForecastHour = z.infer<typeof ForecastHour>;
export type ForecastPoint = z.infer<typeof ForecastPoint>;
export type ForecastRun = z.infer<typeof ForecastRun>;
export type StationForecast = z.infer<typeof StationForecast>;
