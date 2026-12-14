import { z } from "zod";
import { AnswerSources } from "./sources.ts";
import { TrainPlace } from "./train-detail.ts";

/**
 * What runs on a line: the profile per section for the side-on view, and the trips of a day for the time-distance
 * (Marey) diagram. Both use the stops of `LineDetail.directions`.
 */
export const LINE_PROFILE_PATH = "/api/v1/lines/:id/profile";
export const LINE_TRIPS_PATH = "/api/v1/lines/:id/trips";

export const PROFILE_DAYS_DEFAULT = 7;
export const PROFILE_DAYS_MAX = 31;
/** Runs a section needs before its figures are shown; below it they are null and `status` says `too_few_runs`. */
export const PROFILE_MIN_RUNS = 20;
/** The same for one hour of the day. */
export const PROFILE_HOUR_MIN_RUNS = 8;
/** A run loses time on a section when its delay grows by at least this much. */
export const PROFILE_LOSS_SECONDS = 60;
export const LINE_TRIPS_MAX = 1500;

const label = z.string().trim().min(1);
const instant = z.iso.datetime();
const count = z.int().nonnegative();
const direction = z.union([z.literal(0), z.literal(1)]);
const share = z.number().min(0).max(1);

export const PROFILE_STATUSES = ["known", "too_few_runs", "no_runs"] as const;

export const ProfileFigures = z.object({
  status: z.enum(PROFILE_STATUSES),
  runs: count,
  /** Seconds the delay changes from the departure at `from` to the arrival at `to`; positive is time lost. */
  medianChangeS: z.number().nullable(),
  p90ChangeS: z.number().nullable(),
  /** Share of runs whose delay grows by at least `PROFILE_LOSS_SECONDS`. */
  losingShare: share.nullable(),
  /**
   * Share of runs whose delay shrinks by more than `PROFILE_LOSS_SECONDS`: the edge the stored gain bins of the train
   * profile can draw too, so a line and a train card count the same runs.
   */
  gainingShare: share.nullable().optional(),
  /** Mean change of the delay over every run, as the train profile has it. */
  meanChangeS: z.number().nullable().optional(),
  /** Median delay at the arrival at `to`. */
  medianDelayS: z.number().nullable(),
});

export const ProfileSpeed = z.object({
  /** Start to stop speed over the track distance: the median of the scheduled and of the observed run times. */
  scheduledKmh: z.number().positive().nullable(),
  observedKmh: z.number().positive().nullable(),
});

export const ProfileSection = ProfileFigures.extend({
  index: count,
  from: TrainPlace,
  to: TrainPlace,
  /** Metres along the direction's track; null without a measured shape. */
  fromM: z.number().nonnegative().nullable(),
  toM: z.number().nonnegative().nullable(),
  speed: ProfileSpeed,
});

export const ProfileHour = z.object({
  /** German local hour of the scheduled departure at the section's first stop. */
  hour: z.int().min(0).max(23),
  /** One entry per section, in the order of `sections`. */
  sections: z.array(
    ProfileFigures.pick({
      status: true,
      runs: true,
      medianChangeS: true,
      p90ChangeS: true,
      losingShare: true,
      gainingShare: true,
      meanChangeS: true,
    }),
  ),
});

export const ProfileDirection = z.object({
  direction,
  from: TrainPlace,
  to: TrainPlace,
  lengthM: z.number().positive().nullable(),
  sections: z.array(ProfileSection).min(1),
  /** Only with `hours=true`: the hours with at least one run. */
  hours: z.array(ProfileHour).optional(),
});

/**
 * `GET /api/v1/lines/{id}/profile?at=&days=&hours=`: delay change and speed per section between neighbouring stops,
 * from the observed legs of the line's trips on the service days up to `at`. A leg counts only when the train calls at
 * both ends and at nothing between them, so an express run that skips a stop counts on no section of that stretch.
 */
export const LineProfile = z.object({
  lineId: label,
  name: label,
  at: instant,
  days: z.object({
    from: z.iso.date(),
    to: z.iso.date(),
    requested: z.int().positive(),
    /** Days of the span with at least one observed leg. */
    observed: count,
  }),
  minRuns: z.int().positive(),
  hourMinRuns: z.int().positive(),
  lossSeconds: z.int().positive(),
  directions: z.array(ProfileDirection).min(1).max(2),
  sources: AnswerSources.optional(),
});

/** How the actual times of a call are known by `at`, as on the board. */
export const LINE_CALL_KINDS = ["happened", "predicted", "none"] as const;

/**
 * One call of a trip. Times are seconds after `dayStart`, so a chart needs no date parsing and an S-Bahn day stays
 * small; null where the train has no such time or none is known.
 */
export const LineTripCall = z.object({
  /** Index into `axis`. */
  stop: count,
  scheduledArrivalS: z.int().nullable(),
  scheduledDepartureS: z.int().nullable(),
  arrivalS: z.int().nullable(),
  departureS: z.int().nullable(),
  kind: z.enum(LINE_CALL_KINDS),
  cancelled: z.boolean(),
});

export const LineTrip = z.object({
  tripInstanceId: z.uuid(),
  title: label,
  trainNumber: label.nullable(),
  direction,
  /** Every call is cancelled. */
  cancelled: z.boolean(),
  /** Calls at stops of the axis, in running order; calls elsewhere are counted in `offAxis`. */
  calls: z.array(LineTripCall),
  offAxis: count,
});

/**
 * `GET /api/v1/lines/{id}/trips?at=`: every trip of the line on the service day of `at`, planned and actual times per
 * stop as known at `at`.
 */
export const LineTrips = z.object({
  lineId: label,
  name: label,
  at: instant,
  serviceDate: z.iso.date(),
  /** The instant second 0 stands for: local noon minus 12 hours of the service day. */
  dayStart: instant,
  /** The line's stops along direction 0, with their distance; both directions are drawn on this axis. */
  axis: z
    .array(
      z.object({
        stopPlaceId: z.uuid(),
        name: label,
        /** Metres along the track; where no shape is measured, along straight lines between the stops. */
        distanceM: z.number().nonnegative(),
      }),
    )
    .min(2),
  axisKind: z.enum(["measured", "straight"]),
  /** Trips of the day; above `LINE_TRIPS_MAX` the first ones by departure are listed. */
  total: count,
  trips: z.array(LineTrip).max(LINE_TRIPS_MAX),
  sources: AnswerSources.optional(),
});

export type ProfileFigures = z.infer<typeof ProfileFigures>;
export type ProfileSection = z.infer<typeof ProfileSection>;
export type ProfileHour = z.infer<typeof ProfileHour>;
export type ProfileDirection = z.infer<typeof ProfileDirection>;
export type LineProfile = z.infer<typeof LineProfile>;
export type LineTripCall = z.infer<typeof LineTripCall>;
export type LineTrip = z.infer<typeof LineTrip>;
export type LineTrips = z.infer<typeof LineTrips>;
