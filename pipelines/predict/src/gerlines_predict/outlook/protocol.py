"""The pre-registered protocol of the outlook producers: windows, keys, minimum samples and gate
thresholds, fixed before a test window was scored (docs/forecasting.md, section 15).

A constant chosen on a design window is named so and was written here in its own commit before the
test window of its producer was read.
"""

from datetime import date, timedelta

from gerlines_predict.scorer import calendar

BERLIN = "Europe/Berlin"
ON_TIME_S = 360
THRESHOLDS_S = (180, 360, 960, 3600)
THRESHOLD_NAMES = ("lt3", "lt6", "lt16", "lt60")

GROUPS = ("long_distance", "regional", "sbahn")
CATEGORY_GROUP = {
    "hsr": "long_distance",
    "ld": "long_distance",
    "night": "long_distance",
    "rfast": "regional",
    "reg": "regional",
    "sbahn": "sbahn",
}

DAY_TYPES = ("workday", "saturday", "sunday")
MIN_CLUSTERS = 30
LEVEL = 0.95

PIEBRO_FIRST = date(2025, 11, 3)
PIEBRO_LAST = date(2026, 10, 31)
UNTOUCHED = (date(2026, 9, 28), date(2026, 10, 25))

PUNCTUALITY_DESIGN = (PIEBRO_FIRST, date(2026, 6, 28))
PUNCTUALITY_TEST = (date(2026, 6, 29), date(2026, 9, 27))
PUNCTUALITY_FIT_WEEKS = 26
PUNCTUALITY_K_GRID = (5, 10, 20, 50, 100, 200)
PUNCTUALITY_PSEUDO = {"station": 100, "line": 200}
PUNCTUALITY_MIN_ARRIVALS = 20
PUNCTUALITY_MIN_DAYS = 8
RANGE_MIN_DAYS = 12
RANGE_MIN_MEDIAN_ARRIVALS = 8
RANGE_SHARE = (0.1, 0.9)
RANGE_COVERAGE = (0.75, 0.90)
RANGE_COVERAGE_INTERVAL = (0.70, 0.95)
MIN_SKILL = 0.02

NETWORK_HORIZONS = tuple(range(1, 15))
NETWORK_QUANTILES = (0.05, 0.10, 0.25, 0.50, 0.75, 0.90, 0.95)
NETWORK_USUAL_DAYS = 8
NETWORK_MIN_PAIRS = 60
WORSE_THAN_USUAL_POINTS = 0.05
NETWORK_DESIGN = (date(2024, 1, 2), date(2024, 12, 31))
NETWORK_TEST_ARCHIVE = (date(2025, 1, 1), date(2025, 12, 31))
NETWORK_TEST_PIEBRO = (date(2026, 2, 2), date(2026, 9, 27))
ARCHIVE_THIN_DAYS = frozenset(
    {date(2025, 1, 13), date(2025, 3, 19), date(2025, 3, 20), date(2025, 4, 9)}
    | {date(2025, 9, 2) + timedelta(days=offset) for offset in range(27)}
    | {date(2024, 3, 6) + timedelta(days=offset) for offset in range(8)}
    | {date(2024, 12, 1)}
)
FAN_80 = (0.75, 0.85)
FAN_80_INTERVAL = (0.70, 0.90)
FAN_50 = (0.42, 0.58)
FAN_MIN_DAYS = 100
LINE_MIN_ARRIVALS = 30
LINE_HORIZON_BANDS = ((1, 1), (2, 3), (4, 7), (8, 14))

TRANSFER_SLACK = (1, 30)
TRANSFER_BANDS = ((1, 2), (3, 4), (5, 6), (7, 9), (10, 14), (15, 19), (20, 30))
TRANSFER_NEEDS_MIN = 3
TRANSFER_REPORTED_NEEDS = (2, 3, 5)
TRANSFER_GAP = (-15, 60)
TRANSFER_PSEUDO = 200
TRANSFER_FIT = (PIEBRO_FIRST, date(2026, 5, 30))
TRANSFER_TEST = (date(2026, 6, 1), date(2026, 8, 30))
TRANSFER_UNTOUCHED_FIT_LAST = date(2026, 9, 26)
TRANSFER_MIN_PAIRS = 400
TRANSFER_MIN_DAYS = 20
TRANSFER_MAX_GAP = 0.05
TRANSFER_GAP_INTERVAL = 0.075
SIZE_CLASSES = ("small", "medium", "large", "hub")
SIZE_CUTS = (200, 450, 800)

EPISODE_GAP_MIN = 60
EPISODE_MIN_TRAINS = 3
DURATION_FIT = (date(2024, 1, 2), date(2024, 12, 31))
DURATION_TEST = (date(2025, 1, 1), date(2025, 8, 31))
DURATION_UNTOUCHED = (date(2025, 10, 1), date(2025, 12, 31))
DURATION_ELAPSED = (0, 30, 60, 120)
DURATION_JUDGED_ELAPSED = (0, 30, 60)
DURATION_WITHIN = 60
DURATION_MIN_EPISODES = 200
DURATION_MIN_DAYS = 30
DURATION_MAX_GAP = 0.10
DURATION_GAP_INTERVAL = 0.15
DURATION_QUANTILES = (0.25, 0.50, 0.75, 0.90)
DECAY_BIN_MIN = 15
DECAY_WINDOW_MIN = (-60, 360)

# The second protocol, frozen on 2026-12-03 before the archive pass it judges was written or run
# (docs/forecasting.md, section 15.8). Archive: every station of the Bahn-Vorhersage tars.
ARCHIVE_FIT = (date(2024, 1, 2), date(2024, 12, 31))
ARCHIVE_TEST = (date(2025, 1, 1), date(2025, 12, 31))

# Transfers: method T0 and every threshold above unchanged; station sizes are the piebro classes.
# Shown only if, on the archive test, the reliability and the beats gate pass and EVERY judged
# calibration bin passes; a display cell needs its own rule on the archive test and on the piebro
# test window.
TRANSFER_ARCHIVE_FIT = ARCHIVE_FIT
TRANSFER_ARCHIVE_TEST = ARCHIVE_TEST

# Durations, read at the third train of a run: fitted and judged only at stations that the first
# protocol never read (outside the plan stations), with enough traffic for a chain to form.
THIRD_TRAIN = 3
THIRD_MIN_ARRIVALS_PER_DAY = 100
THIRD_WITHIN = 60
THIRD_MAX_GAP = 0.05
THIRD_GAP_INTERVAL = 0.10
THIRD_MIN_RUNS = 200
THIRD_MIN_DAYS = 30
THIRD_REMAINING_QUANTILES = (0.50, 0.75, 0.90)

# A line's day ahead, version 2: the fan from the errors of every line of the same kind whose
# target day lies in the 56 days up to the origin; the median as in version 1.
LINE_V2_POOL_DAYS = 56
LINE_V2_MIN_ERRORS = 200
LINE_V2_HORIZONS = (1, 2, 3)

NEUTRAL_IRIS_CODES = frozenset({2, 3, 5, 6, 7, 8, 13, 19, 23, 67})
IRIS_CAUSE = {
    1: "unknown",
    4: "operational.crew",
    9: "strike",
    10: "external.animal",
    11: "weather.storm",
    12: "operational.connection",
    14: "facility.station",
    15: "external.vandalism",
    16: "external.ordnance",
    17: "infrastructure.bridge",
    18: "external.tree",
    20: "external.animal",
    21: "operational.connection",
    22: "weather.other",
    24: "operational.abroad",
    25: "operational.rolling_stock",
    26: "operational.rolling_stock",
    27: "operational.rolling_stock",
    28: "external.object",
    30: "operational.crew",
    31: "construction",
    32: "operational.dwell",
    33: "infrastructure.catenary",
    34: "infrastructure.signal",
    35: "infrastructure.closure",
    36: "operational.rolling_stock",
    37: "operational.rolling_stock",
    38: "infrastructure.track",
    39: "operational.congestion",
    40: "infrastructure.interlocking",
    41: "infrastructure.level_crossing",
    42: "infrastructure.speed_restriction",
    43: "operational.preceding_train",
    44: "operational.crossing",
    45: "operational.overtaking",
    46: "operational.overtaking",
    47: "operational.rolling_stock",
    48: "operational.previous_trip",
    49: "operational.crew",
    50: "operational.crew",
    51: "operational.crew",
    52: "strike",
    53: "weather.storm",
    54: "infrastructure.capacity",
    55: "operational.preceding_train",
    56: "operational.rolling_stock",
    57: "operational.dwell",
    58: "operational.diversion",
    59: "weather.snow_ice",
    60: "weather.other",
    61: "operational.rolling_stock",
    62: "operational.rolling_stock",
    63: "operational.rolling_stock",
    64: "infrastructure.switch",
    65: "weather.landslide",
    66: "weather.flood",
    68: "operational.dwell",
    69: "operational.reduced_speed",
    99: "operational.general",
}


def weekday_index(day: date) -> int:
    """Monday 0 to Sunday 6; a nationwide public holiday counts as a Sunday."""
    return 6 if day in calendar.holidays(day.year) else day.weekday()


def day_type(day: date) -> str:
    index = weekday_index(day)
    return DAY_TYPES[0] if index < 5 else DAY_TYPES[index - 4]


def days(first: date, last: date) -> list[date]:
    return [first + timedelta(days=offset) for offset in range((last - first).days + 1)]
