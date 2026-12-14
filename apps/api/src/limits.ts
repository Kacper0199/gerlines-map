/** Requests a client may make per minute (search, statistics, journeys, train details, live keys, data status, photos). */
export const SEARCH_RATE_LIMIT = 120;
export const STATS_RATE_LIMIT = 60;
/** Statistics periods longer than 31 days also count against this limit. */
export const STATS_LONG_RATE_LIMIT = 15;
export const JOURNEY_RATE_LIMIT = 30;
/**
 * Journeys requests one client key may have running at once, each one router call at a time: 3,
 * since people behind one IPv4 address (carrier NAT, a household) share a key.
 */
export const JOURNEY_CLIENT_IN_FLIGHT_MAX = 3;
/** What a reach the router must answer costs of the journeys budget; one held in memory costs 1. */
export const REACH_ROUTER_COST = 3;
/** Realtime reads of journeys running at once, late ones included until they end: for everyone, and for one client. */
export const JOURNEY_REALTIME_READS_MAX = 8;
export const JOURNEY_REALTIME_CLIENT_READS_MAX = 3;
/** Punctuality lookups: each train number the statistics must read costs one. */
export const RELIABILITY_RATE_LIMIT = 60;
export const TRAIN_DETAIL_RATE_LIMIT = 120;
export const LIVE_KEY_RATE_LIMIT = 120;
/** Data status answers a client may ask a minute; the answer itself changes every 30 s. */
export const STATUS_RATE_LIMIT = 60;
/** Board, line and picker requests a client may make a minute: a board polls twice a minute, a list pages. */
export const BOARD_RATE_LIMIT = 120;
/**
 * Of those, the requests that make the server read a whole service day it does not hold, and the ones for running
 * trains of a minute it does not hold: playback at sixty times the speed passes one minute a second.
 */
export const BOARD_NEW_DAY_RATE_LIMIT = 20;
export const BOARD_NEW_MINUTE_RATE_LIMIT = 60;
/** Photo files a client may fetch a minute: the credits page shows about a hundred at once. */
export const PHOTO_FILE_RATE_LIMIT = 300;
/** Coach sequence calls one client may cause per hour: a twentieth of the 600 an hour all clients share. */
export const SEQUENCE_SHARE_PER_HOUR = 30;

/**
 * The assistant service's own budgets a minute, one window for all its users, apart from every browser's
 * (`API_ASSISTANT_LIMITS` overrides each). Journeys come first: the router has six calls in flight for everyone, so the
 * assistant holds at most two of them and asks at most twice a browser's journeys a minute (one journeys call per
 * question, docs/assistant.md section 7). The others are four to five browsers' worth: a question makes a handful of
 * calls, and the assistant serves many viewers at once.
 */
export const ASSISTANT_BUDGETS = {
  search: 600,
  stats: 240,
  statsLong: 20,
  journeys: 60,
  journeysInFlight: 2,
  reliability: 240,
  status: 60,
  boards: 600,
  boardsNewDay: 60,
  boardsNewMinute: 120,
} as const;

export const RELIABILITY_CACHE_MS = 10 * 60_000;
export const RELIABILITY_CACHE_ENTRIES = 2_000;
export const RELIABILITY_HTTP_CACHE_S = 300;

/** The numbers the privacy page states about what the API counts and keeps, from the code itself. */
export const PRIVACY_FACTS = {
  searchPerMinute: SEARCH_RATE_LIMIT,
  statsPerMinute: STATS_RATE_LIMIT,
  longStatsPerMinute: STATS_LONG_RATE_LIMIT,
  journeysPerMinute: JOURNEY_RATE_LIMIT,
  reliabilityPerMinute: RELIABILITY_RATE_LIMIT,
  trainDetailsPerMinute: TRAIN_DETAIL_RATE_LIMIT,
  liveKeysPerMinute: LIVE_KEY_RATE_LIMIT,
  statusPerMinute: STATUS_RATE_LIMIT,
  photoFilesPerMinute: PHOTO_FILE_RATE_LIMIT,
  boardsPerMinute: BOARD_RATE_LIMIT,
  boardNewDaysPerMinute: BOARD_NEW_DAY_RATE_LIMIT,
  boardNewMinutesPerMinute: BOARD_NEW_MINUTE_RATE_LIMIT,
  sequencePerHour: SEQUENCE_SHARE_PER_HOUR,
  reliabilityCacheMinutes: RELIABILITY_CACHE_MS / 60_000,
  reliabilityCacheEntries: RELIABILITY_CACHE_ENTRIES,
  reliabilityHttpCacheMinutes: RELIABILITY_HTTP_CACHE_S / 60,
} as const;
