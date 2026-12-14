# Weather against delay

How the share of late arrivals moved with the weather at the station, per category group, in one year of past data,
and which of these associations may be shown. Code: [pipelines/weather](../pipelines/weather/README.md). Design
context: [forecasting.md](forecasting.md) (first stage, evidence) and [signals.md](signals.md). Decision on intervals:
D-085 (Newey-West across days, 7-day blocks beside it, at least 20 days, Holm on a primary set).

**What this is.** An association measured in past data: among arrivals at the same time of day, weekday type and half
month (and Land, for Germany as a whole), how much more often trains were late when the nearest weather station
measured this temperature, rain or snow depth than when it measured the reference weather.

**What this is not.** Not a forecast: it uses the weather observed in the hour of the arrival, which nobody knows in
advance, and it was not scored against anything. Not a cause: weather travels with other things the strata do not
hold (storm damage elsewhere, staff shortage on a snow day, building works in summer, trains already late from far
away), and a station's weather is not the weather along the route.

**What a reader sees** is a difference to the reference bin, never a standardised level (no arrival ever had the
"adjusted share"), in one fixed sentence:

> In hours with [weather] at the nearest DWD station, N more in 100 [group] arrivals were 6 or more minutes late than
> in [reference] hours at the same time of day, weekday type and half month. An association in past data, not a forecast
> and not a cause.

## Question and what counts as an answer

The **primary set** is Germany, the three category groups and the harsh bins (below -5 °C, 30 °C and above, gusts of
18.1 m/s and more, 5 mm of rain and more in the hour, 5 cm of snow and more), 33 bins with the outcome late by 6
minutes. A statement from the primary set may be shown when all of these hold:

1. the bin is shown: at least 1,000 observed arrivals, at least 20 service days, at least 99 % valid draws, and its
   reference bin shown too; and its arrivals spread over at least 20 effective days (Kish), since D-085 asks for 20
   day clusters and a bin whose arrivals sit on a few days has fewer effective days than calendar days;
2. its arrivals spread over at least 2 effective episodes. An episode is a run of days with arrivals in the bin in
   which consecutive days lie at most 7 calendar days apart; the effective number is Kish's formula over the arrivals
   per episode. Snow cover and heat waves last for weeks: effective days and 7-day blocks count 8 weeks of one snow
   period as many units, the episodes count it as one;
3. the Newey-West 95 % interval of the difference lies above zero;
4. the 7-day block interval lies above zero;
5. the Holm-adjusted p-value over all 33 bins of the primary set is under 0.05 (a bin that is not shown enters with
   p = 1);
6. the paired difference to the placebo (real minus the weather of 28 days earlier, same days) lies above zero in
   both views, Newey-West and 7-day blocks;
7. robustness, for a bin with 2 to 2.5 effective episodes only: it also reaches 2 effective episodes when gaps of up
   to 14 days are merged, 2 effective seasons (Kish over the arrivals per season: the winter from July to June for
   snow and for temperatures below 0 °C, the calendar year otherwise), and its difference has the same sign in every
   season that holds 10 % or more of its arrivals (each season fitted alone, same strata). A stored row without these
   columns in that range fails it.

Service days count when they hold at least half the median day's planned arrivals and a final time for at least
80 % of the planned arrivals that were not cancelled (the second rule since the second year, below). Strike days stay
in: on the 9 days of 2024 when a third or more of the planned arrivals were cancelled, the trains that ran have
finals like any other day, and leaving the days out moves no primary difference by more than 0.4 points (Second
year, checks).

The table names, for each primary row, the gates it does not clear (`gates_failed`). The gates are applied in code
(`GATES` and `decide()` in `curves.py`); no row is admitted or held back by hand.

**When each rule was set.** No rule was written before the first results (2026-11-12, month strata and a
day bootstrap). The Newey-West intervals across days (lag 3, with 7-day blocks beside them), the minimum of 20
service days and the primary set with Holm come from the project's decision of 2026-11-12 (D-085).
The other gates were set after the first results and the first list of statements had been seen: at least 20 effective days (Kish), the paired difference to the placebo
above zero in both views, half-month strata as the default, and, later, at least 2 effective
episodes. Rule 7 (robustness) and the day rule of 80 % finals were set on 2026-11-18, after the second year's
results had been seen. Each of them only removes statements; none was
added to admit one.

Everything else is exploratory and labelled so in the table, the figures and this note: the Länder, late by 16
minutes, the combined outcome late or cancelled, cancellations, medians, the mild bins, the 24-hour gust and the
snow check. Counting the bins whose interval excludes zero is not evidence for anything and is no longer reported.

## Data

| Input | Window and rows | Source and licence |
| --- | --- | --- |
| Final arrival delays and cancellations | service days 2025-11-03 to 2026-10-31 (363 days), 59,820,013 planned arrivals | DB Timetables (IRIS) as collected by piebro/deutsche-bahn-data, converted months in `data/backfill/piebro/` (CC BY 4.0, [history.md](history.md)) |
| Station position and Land | 5,409 StaDa stations; the 40 busiest per Land by planned rail arrivals summed over each station's EVA numbers (Bremen has 16), 616 stations with 653 EVA numbers | DB StaDa full list of 2026-11-08, CC BY 4.0, Deutsche Bahn AG |
| Weather | hourly air temperature `TT_TU`, highest gust of the hour `FX_911` (and its highest value over the previous 24 hours), precipitation of the hour `R1`, daily snow depth `SH_TAG` | DWD CDC `recent` station files, CC BY 4.0, Source: Deutscher Wetterdienst |
| Holidays by Land | public holidays and school holidays 2025-10 to 2026-11 | OpenHolidays API, ODbL 1.0. Contains information from OpenHolidays API, available under the ODbL. The holiday table stays in the git-ignored `data/weather/downloads/holidays/` and is never published outside the ODbL |

**Why this window.** The DWD `recent` files cover 2025-05-11 to 2026-11-11 (on 2026-11-12) and the converted piebro
months cover 2025-11 to 2026-10, so the whole piebro year has weather without touching the 839 MB `historical` set.
The Bahn-Vorhersage archives (2024 and 2025) would add earlier years, but only through the `historical` files: for
the sites in use, 776 files and 486.8 MB (`history-cost`).
Snow depth alone is 244 files and 25.9 MB, the cheap way to test a second winter. Those delays would come from
Bahn-Vorhersage, not piebro: on 187,912 common long-distance arrivals of November 2025 the two agree on the delay for
93.1 % ([history.md](history.md)) and differ in coverage, so a second year starts with a comparability check of the
two sources at these 653 EVA numbers. On 2026-11-18 that check was run with the snow
depth and temperature files: see [Second year](#second-year). Gusts and rain still rest on the
piebro year alone.

**Rows.** A row is a planned arrival (a stop with a scheduled arrival) of a rail run at one of the 616 stations. A
station is ranked by the sum over its EVA numbers, because IRIS gives some S-Bahn platforms their own number (Berlin's
8089xxx): ranked by number, Berlin's 40 busiest were all S-Bahn platforms and Berlin had no regional or long-distance
rows.
Long-distance means ICE, IC, EC, FLX and night trains, regional means RE and RB with their operator brands, S-Bahn
the S lines (the category rules of `pipelines/backfill`); buses and rail replacement are left out. An arrival is
observed when the stop is not cancelled and IRIS has a final time; its delay is in whole minutes as IRIS gives it.
A cancelled stop counts in the cancellation share and not in the delay shares. Service days with under half the
planned arrivals of the median day are left out as incomplete in the source: 2025-11-01 and 2025-11-02 (piebro's
first file starts during the day).

| Step | Rows |
| --- | --- |
| Stops in the converted year (365 service days) | 178,613,991 |
| on the 363 complete service days | 178,430,056 |
| with a scheduled arrival | 163,427,729 |
| of rail runs (long-distance, regional, S-Bahn) | 159,729,874 |
| at the 653 EVA numbers of the 616 stations (37.5 %) | 59,820,013 planned arrivals |
| of which cancelled | 2,398,983 (4.0 %) |
| of which observed with a final time | 57,291,425 |
| of which neither cancelled nor observed | 129,605 |
| with a temperature, gust, precipitation, snow value | 59,625,224 (99.7 %), 59,097,449 (98.8 %), 57,935,435 (96.9 %), 54,660,089 (91.4 %) |

By group: long-distance 2,416,936 planned arrivals (47.5 % of observed ones 6 or more minutes late, 5.5 % cancelled),
regional 15,963,169 (21.1 %, 3.1 %), S-Bahn 41,439,908 (12.5 %, 4.3 %). Snow depth is missing most in summer, at sites
that report it only from October to April.

## Joining the weather

- **Sites.** For each station and variable, the nearest DWD site that has a station file and data over the window
  (2025-10-02 to 2026-11-01, to cover the placebo), within 25 km for temperature, 40 km for gusts, 15 km for
  precipitation and 20 km for snow (limits from the distance distribution). Many precipitation
  sites never report snow depth and some only from October to April, so for snow a station takes the nearest site
  that reports snow depth on at least 90 % of the December to February days (155 of 653 EVA numbers moved). Every
  EVA number has a site for temperature (167 sites, median 7.7 km, 95th percentile 17.8 km), gusts (133 sites, 9.1 km,
  24.1 km; 31 EVA numbers are more than 25 km from theirs, the farthest 39.3 km) and snow (244 sites); 635 of 653
  have one for precipitation (235 sites, 5.7 km, 11.7 km). Station heights are not checked against site heights
  (WP-12.2 now has both).
- **Hour.** DWD hourly values are stamped with the end of the hour in UTC (`R1` and `FX_911` cover the hour before the
  stamp, `TT_TU` is the value at it). An arrival takes the hour that contains its scheduled arrival: 10:00 UTC takes the
  10:00 stamp, 10:01 the 11:00 stamp. The strata use Berlin time; on 2026-03-29 and 2026-10-25 the two clocks are
  tested apart.
- **Previous 24 hours.** `gust_24h` is the highest `FX_911` of the 24 hourly values ending with the arrival's weather
  hour, with at least 20 of them present: a storm that closed lines in the morning still counts for the afternoon.
- **Snow depth** (`SH_TAG`) is DWD's 06 UTC reading of the day (the zip metadata names the 06 UTC SYNOP), so snow that
  falls later counts only for the next day. The check variable `snow_next` takes the next morning's reading for
  arrivals from noon local time.
- **Missing.** A row without a site or without a value in that hour is counted as missing for that variable and left
  out of its curve. Values are used as DWD delivers them in `recent` (routine checks only).

## Bins

| Variable | Bins | Reference bin | Why |
| --- | --- | --- | --- |
| Air temperature (°C) | below -10, then 5 degree steps to 30 and above | 10 to 15 | frost at 0, strong frost at -10, heat at 30 |
| Highest gust of the hour, and of the previous 24 hours (m/s) | below 10, 10 to 13.9, 13.9 to 18.1, 18.1 to 25, 25 to 29.2, 29.2 and above | below 10 | DWD warning thresholds at 50, 65, 90 and 105 km/h |
| Precipitation of the hour (mm) | dry, 0.1 to 0.9, 1 to 4.9, 5 to 14.9, 15 and above | dry | DWD heavy rain warning at 15 mm in an hour |
| Snow depth (cm) | none, 1 to 4, 5 to 14, 15 to 29, 30 and above | none | whole centimetres as DWD reports them |

The bins were fixed before any delay was looked at; values are binned at DWD's 0.1 resolution. The harsh bins of the
primary set are temperature below -10 and -10 to -5 and 30 and above, gusts from 18.1, rain from 5 and snow from 5.

## Outcomes

Late by 6 minutes: an observed arrival 360 seconds or more after plan (whole minutes rounded down, DB's rule, D-085);
late by 16: 960 seconds or more. Cancelled: a planned arrival whose stop was cancelled. Late or cancelled: among
arrivals that were observed or cancelled, the share 6 or more minutes late or cancelled (the trains that ran in a
storm can look punctual when the others were cancelled). The median arrival delay is a level and stays exploratory.

## Adjustment

Summer afternoons are warm and busy, winter mornings cold and busy, and both differ from a Sunday night, so a raw
curve by temperature reads the calendar as weather. Each row gets a calendar stratum: local hour (Berlin time of the
scheduled arrival) x weekday type (Monday to Friday, Saturday, Sunday or public holiday of the station's Land) x
half month (1st to 15th, 16th to the end), 1,728 strata; for Germany as a whole the stratum also holds the Land. Month
strata (864) were the first specification; under them the placebo rose with temperature as much as the real curve
between 10 and 25 °C, so the half month is the default and the month a stated sensitivity.

For one curve (a Land or Germany, a group, a variable and one outcome), a linear probability model with one fixed
effect per stratum and one effect per weather bin is fitted by weighted least squares on the cell sums, which are
sufficient statistics for it. The strata are profiled out, which leaves a system as small as the number of bins:

```
(diag(n_b) - N' diag(1/n_s) N) beta = k_b - N' (k_s / n_s)
```

with `N` the stratum by bin counts, `n_b` and `k_b` the rows and outcomes per bin and `n_s`, `k_s` per stratum. The
difference `beta_b - beta_ref` compares a bin with the reference bin within the same strata; only comparisons within
a stratum move it, so the summer months, with no snow, do not shift the snow curve. A bin that shares no stratum with
the reference bin's component is not identified and stays missing. School holidays are a context column (the share of
a bin's rows in a school holiday of the Land), not a stratum.

## Intervals, minimum sample and placebo

- **Newey-West across days.** Days are not independent (the daily share late by 6 minutes has a lag-1 autocorrelation
  of 0.49). The difference is linearised into one influence term per service day (Frisch-Waugh-
  Lovell: the day's residuals times the bin regressors left after the strata, through the inverse of the system
  above; a test checks it against leaving one day out). Its standard error uses Bartlett weights up to lag 3, the
  interval a t quantile with days - 1 degrees of freedom. This is the interval that decides.
- **7-day blocks** are the second view: 400 draws of whole weeks (seed 20261112), percentile intervals. The same draws
  serve real and placebo weather, so the paired difference is drawn day for day.
- **Minimum sample.** A bin is shown with at least 1,000 observed arrivals, at least 20 service days and at least 99 %
  of the block draws valid; its counts stay in the table when it is not. Every row states its days, Kish's effective
  number of days (the square of the arrivals over the sum of squares per day), the number of separate spells of
  consecutive days, and its episodes (gaps of up to 7 days merged) with their effective number. A curve whose
  reference bin is not shown has no differences.
- **Placebo.** The same pipeline with the weather of the same site 28 days earlier (same weekday, nearly the same
  season). Every row carries the placebo difference and the paired real-minus-placebo difference with its Newey-West
  and block intervals; both above zero is gate 6.
- **Timetable change.** The days within 3 days of 2025-12-14 are flagged in `days.csv`; a sensitivity run leaves them
  out.

## Statements allowed on screen

The rule of the section above, run on 2026-11-18 on the pooled years (half-month strata with the year, 400 draws,
seed 20261112; [Second year](#second-year)), admits six bins of the primary set, and the code's `allowed` column
holds exactly these six. Heat and snow rest on 2024-01-02 to 2026-10-31, rain on the piebro year alone (no rain file
of the earlier years was fetched): each statement carries its own window and mark. Newey-West 95 % intervals; days,
Kish's effective days, separate spells of consecutive days and effective episodes beside each. These replace the five
statements of 2026-11-13 (heat 11.6, 6.5 and 5.7 on one summer; the model registry keeps them as version 1).

| Weather against reference | Group | Difference, Newey-West | 7-day blocks | Real minus placebo, Newey-West and blocks | Holm p | Days, effective days, spells, effective episodes | Window | Mark |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 30 °C and above against 10 to 15 °C | long-distance | 10.4 (7.7 to 13.0) | 6.2 to 13.0 | 10.5 (7.3 to 13.7), 5.5 to 13.4 | 5.0e-13 | 134, 56.3, 40, 4.75 | 2024-01-02 to 2026-10-31, 992 days | three summers, 2024 to 2026 |
| 30 °C and above against 10 to 15 °C | regional | 6.4 (4.8 to 8.1) | 4.1 to 8.1 | 7.7 (5.6 to 9.7), 4.4 to 9.3 | 1.3e-12 | 139, 54.5, 40, 4.62 | 2024-01-02 to 2026-10-31, 992 days | three summers, 2024 to 2026 |
| 30 °C and above against 10 to 15 °C | S-Bahn | 5.5 (3.4 to 7.7) | 2.7 to 7.8 | 6.8 (4.4 to 9.3), 3.4 to 9.4 | 1.3e-05 | 136, 52.0, 42, 4.62 | 2024-01-02 to 2026-10-31, 992 days | three summers, 2024 to 2026 |
| 5 to 14 cm of snow against none | S-Bahn | 2.9 (1.7 to 4.2) | 1.4 to 4.4 | 3.5 (1.5 to 5.6), 1.7 to 6.2 | 1.0e-04 | 94, 44.2, 13, 2.11 | 2024-01-02 to 2026-10-31, 992 days | three winters, most of it January to February 2026 |
| 5 to 14.9 mm of rain in the hour against a dry hour | long-distance | 5.5 (2.9 to 8.1) | 2.6 to 7.7 | 5.7 (1.8 to 9.6), 2.5 to 10.2 | 6.7e-04 | 105, 40.1, 42, 3.12 | 2025-11-03 to 2026-10-31, 363 days | one year, 2025-11-03 to 2026-10-31 |
| 5 to 14.9 mm of rain in the hour against a dry hour | regional | 5.4 (3.6 to 7.1) | 3.4 to 6.7 | 5.3 (3.2 to 7.5), 2.8 to 7.2 | 4.0e-08 | 132, 42.7, 42, 3.04 | 2025-11-03 to 2026-10-31, 363 days | one year, 2025-11-03 to 2026-10-31 |

Each in the fixed sentence:

> In hours with 30 °C or more at the nearest DWD station, 10.4 more in 100 long-distance arrivals were 6 or more
> minutes late than in hours with 10 to 15 °C at the same time of day, weekday type and half month. An association in
> past data, not a forecast and not a cause.

> In hours with 30 °C or more at the nearest DWD station, 6.4 more in 100 regional arrivals were 6 or more minutes
> late than in hours with 10 to 15 °C at the same time of day, weekday type and half month. An association in past
> data, not a forecast and not a cause.

> In hours with 30 °C or more at the nearest DWD station, 5.5 more in 100 S-Bahn arrivals were 6 or more minutes late
> than in hours with 10 to 15 °C at the same time of day, weekday type and half month. An association in past data, not
> a forecast and not a cause.

> In hours with 5 to 14 cm of snow at the nearest DWD station, 2.9 more in 100 S-Bahn arrivals were 6 or more minutes
> late than in hours without snow at the same time of day, weekday type and half month. An association in past data,
> not a forecast and not a cause.

> In hours with 5 to 14.9 mm of rain at the nearest DWD station, 5.5 more in 100 long-distance arrivals were 6 or more
> minutes late than in dry hours at the same time of day, weekday type and half month. An association in past data, not
> a forecast and not a cause.

> In hours with 5 to 14.9 mm of rain at the nearest DWD station, 5.4 more in 100 regional arrivals were 6 or more
> minutes late than in dry hours at the same time of day, weekday type and half month. An association in past data, not
> a forecast and not a cause.

The heat comes from three summers: by calendar year 2024 holds 18 to 20 % of the arrivals at 30 °C and above, 2025
23 % and 2026 57 to 59 %, with the same sign each year (long-distance 6.0, 13.6, 11.5). The S-Bahn snow comes from
three winters: 2023/24 14 %, 2024/25 21 %, 2025/26 65 % of its arrivals, with differences 5.7, 3.3 and 2.0, so most of
it is January to February 2026 (2.11 effective episodes, 2.11 with gaps of 14 days, 2.05 effective winters). The rain
of 5 to 14.9 mm comes from showers between April and October 2026 (about 3.1 effective episodes) and rests on one
year.

## Not shown, and why

| What | Why |
| --- | --- |
| Snow, every bin and group but S-Bahn 5 to 14 cm; one-year values 5 to 14 cm long-distance 10.2 (6.5 to 13.8), regional 3.4 (2.0 to 4.7), S-Bahn 2.0 (0.7 to 3.3); 15 to 29 cm long-distance 16.1 (8.7 to 23.4), regional 6.8 (3.3 to 10.3), S-Bahn -0.1 (-4.3 to 4.0) | one snow period, January to February 2026. With gaps of up to 7 days merged, every arrival of the 5 to 14 cm bins falls in one episode (2025-12-31 to 2026-02-22, 1.00 to 1.01 effective episodes) and those of the 15 to 29 cm bins in two parts of it (1.84, 1.75 and 1.53), below the gate of 2. Long-distance and regional at 5 to 14 cm and regional at 15 to 29 cm clear every other gate; S-Bahn at 5 to 14 cm also fails Holm (0.06) and the paired block view (lower end -0.9), long-distance at 15 to 29 cm has 17.1 effective days. With the second year S-Bahn 5 to 14 cm clears every gate and is shown; regional 15 to 29 cm clears all but the robustness rule and stays exploratory; long-distance and regional 5 to 14 cm stay under 2 effective episodes (see Second year) |
| S-Bahn, 5 to 14.9 mm of rain (6.9, 2.9 to 10.8) | the paired difference to the placebo reaches below zero in the 7-day blocks (lower end -1.4); in the Newey-West view it touches zero (lower end +0.01) |
| Gusts, every bin and group | a rise in the share late is not measurable with station gusts in the same hour: the differences are near zero or negative, and the placebo falls the same way (regional, 25 to 29.2 m/s: -6.9 real, -8.3 placebo); S-Bahn at 18.1 to 25 m/s (2.7, 0.4 to 5.1) has 12.2 effective days and a Holm p of 0.36. See the gust section below |
| Cold: below -10 °C (regional 11.5, 5.9 to 17.1; S-Bahn 5.5, 2.5 to 8.5) and -10 to -5 °C | below -10 °C: 8.1 and 5.9 effective days out of 29 and 23 days, 1.88 and 1.43 effective episodes (the cold came in few days, most of them from late December to mid-January); long-distance has 884 arrivals on 24 days. -10 to -5 °C: 1.06 to 1.13 effective episodes, and intervals across zero or a Holm p above 0.05 |
| 15 mm of rain and more (regional 14.5, 9.8 to 19.2) | 14.1 effective days; S-Bahn's interval crosses zero; long-distance has 243 arrivals |
| 25 to 30 °C | not in the primary set (the harsh bins); exploratory although its intervals lie above zero |
| Mild bins (10 to 25 °C, light rain, 1 to 4 cm of snow) | exploratory; under month strata the 10 to 25 °C curve rose as much in the placebo |
| The Länder | exploratory; their curves are in the table and the figure `laender-late6-exploratory.png` |
| Late by 16 minutes, the median delay, cancellations, late or cancelled | exploratory outcomes; the median is a level, no reader's arrival had it |
| The previous-24-hours gust and the next-morning snow check | exploratory exposures and checks |

## Exploratory results

These are measured and stated with their intervals; none of them may be shown as a finding.

- **Gusts.** At 18.1 to 25 m/s in the same hour, against below 10 m/s: late by 6 minutes long-distance -0.3 (-6.0 to
  +5.4), regional -0.5 (-4.1 to +3.0), S-Bahn +2.7 (+0.4 to +5.1); late or cancelled +0.3 (-6.1 to +6.7), +1.1 (-3.2
  to +5.3), +3.8 (+0.9 to +6.6); cancelled +1.5 (-2.1 to +5.1), +2.1 (+0.3 to +4.0), +1.5 (+0.2 to +2.8). With the
  highest gust of the previous 24 hours: late by 6 minutes +0.7 (-2.9 to +4.3), -0.4 (-2.0 to +1.1), +0.4 (-1.4 to
  +2.3); late or cancelled +1.1 (-3.0 to +5.1), +0.5 (-1.5 to +2.4), +1.9 (-0.2 to +3.9). So the share late does
  not rise measurably at these 133 sites; cancellations rise a little (exploratory). Storm damage on the line is not
  measured at the station. Limits of the measure: 133 gust sites serve 653 EVA numbers, 31 of them lie more than 25
  km from their site (the farthest 39.3 km), and a station's gust is not the gust on the line; on 2026-06-29, the day
  with the second most cancellations (14.3 %), 0.01 % of arrivals had a gust of 18 m/s or more at their site. Above
  25 m/s most bins are empty because such gusts are rare at these sites (58 long-distance arrivals), not because
  trains were cancelled.
- **Snow, next morning's reading.** DWD's snow depth is read at 06 UTC, so afternoon snow counts for the next day. With
  the next morning's reading for arrivals from noon, 5 to 14 cm gives long-distance 9.2 (5.5 to 12.9), regional 4.1
  (2.5 to 5.7), S-Bahn 2.1 (0.8 to 3.3), against 10.2, 3.4 and 2.0 with the same day's reading: the snow differences do
  not depend on the reading time by more than about one point.
- **25 to 30 °C.** Long-distance 6.7 (3.3 to 10.1), regional 3.5 (1.8 to 5.1), S-Bahn 2.3 (0.8 to 3.8); paired
  differences to the placebo 4.8, 3.1, 2.9 with intervals above zero.
- **Unadjusted against adjusted** (figure `temperature-unadjusted-and-adjusted.png`): the adjustment moves the cold
  end most; unadjusted, cold hours look more punctual than mild ones because they are winter nights and mornings.

## Sensitivity runs (Germany, primary set)

- **Without the timetable change** (2025-12-11 to 17 left out, 356 days, `--without-timetable-change
  --germany-only`): every primary difference moves by at most 0.22 points and the same five bins clear every gate.
- **Month strata** (the first specification, `--period month --germany-only`): the same five bins clear every
  gate. Heat is larger (long-distance 17.1, 12.1 to 22.1; regional 8.5, 6.1 to 10.9; S-Bahn 7.4, 5.1 to 9.8) and so
  is its paired difference to the placebo (13.5, 7.9, 8.2), because under month strata the placebo itself rises with
  temperature; rain and snow change by less than one point (long-distance rain 5.1, 2.0 to 8.1, Holm p 0.024; snow
  9.7, 5.6 to 13.8), and snow fails the episode gate as it does under half months. The half-month numbers are
  reported because their placebo is flatter.
- **Snow reading time:** see `snow_next` above; within about one point.

## Second year

Run on 2026-11-18. Its served run gives the statements above (heat and snow on
the pooled years, rain on the piebro year); the one-year table stays under `curves/` and in the model registry as
version 1.

**Delays.** Bahn-Vorhersage's parsed train delays ([forecasting.md](forecasting.md), ODbL), read from the yearly tars
by byte range and never unpacked, for the service days 2024-01-02 to 2025-10-31, at the same 653 EVA numbers, with
piebro's definitions (`archive-arrivals`): an arrival is cancelled when its final row is cancelled and the departure
at that stop does not run, observed when it has a realtime final, its delay in whole minutes as the archive gives it,
the service day the Berlin date of the trip's first planned departure, buses left out by the same category rules.

**Comparability, checked before any download** (rule written before the check ran): on the 59 days both sources
cover (2025-11-03 to 12-31), every one of the 653 EVA numbers has archive arrivals; the archive has 94.5 %, 99.9 % and
99.6 % of piebro's planned long-distance, regional and S-Bahn arrivals; the share late by 6 minutes differs by -0.12,
+0.35 and +0.03 points; on the arrivals in both (EVA number, scheduled arrival, train number) the late-6 flag agrees
on 99.7 %, 99.6 % and 99.8 % and the cancelled flag on 99.99 %, 99.98 % and 99.97 %. Over 2024-01 to 2025-10 the
archive has 5,630 to 7,341 long-distance, 38,765 to 44,975 regional and 100,455 to 118,478 S-Bahn arrivals a day at
these stations by month, against 6,658, 43,976 and 114,159 in the piebro year. Two things in the archive days: on 9
days a third or more of the planned arrivals were cancelled (the GDL strikes of 2024-01-10 to 12, 01-24 to 28 and
03-08), and in September 2025 only 26.9 % of the planned arrivals have a realtime final (the late-6 share of those,
14.6 %, is in line with August and October). Neither is a rule of the method; a sensitivity run leaves the strike
days out.

**Weather.** DWD `historical` station files of the same sites (CC BY 4.0): snow depth 244 files, 25.9 MB, and air
temperature 167 files, 269.9 MB, every site with a file (`fetch-historical`, one request a second, pinned in the
manifest). 98.9 % of the site-hours have a temperature, 81.0 % of the site-days a snow depth (sites that report only
from October to April). Gusts and rain were not downloaded; their curves stay those of the piebro year.

**Calendar.** Public holidays of the archive days come from the statutory rules of each Land (`rule_holidays`), which
give the same 205 land-days as OpenHolidays over 2025-10-02 to 2026-11-01; no school holidays for these days. The
strata are calendar half months as before, now with the year (`--calendar-years`): a half month of one year never
shares a stratum with the same half month of another, so a level difference between years or sources does not enter a
difference. On the piebro year alone this coding gives the same 1,725 strata (S-Bahn temperature), the same intervals
within 2e-8 and the same gates.

**Run (served).** Both years pooled, with the day rule of 80 % finals and the robustness rule (rules of the first
section, both set after the results): service days 2024-01-02 to 2026-10-31 (992 days), 162,405,272 planned arrivals,
154,331,313 observed, 7,272,334 cancelled; left out: 2024-03-06, 2024-03-09, 2024-03-13, 2024-05-29, 2024-05-30,
2024-12-01, 2025-01-11, 2025-01-13, 2025-01-30, 2025-03-19, 2025-03-20, 2025-04-09, 2025-09-01, 2025-09-02,
2025-09-03, 2025-09-04, 2025-09-09, 2025-09-10, 2025-09-11, 2025-09-12, 2025-09-13, 2025-09-14, 2025-09-15,
2025-09-16, 2025-09-17, 2025-09-18, 2025-09-19, 2025-09-20, 2025-09-21, 2025-09-22, 2025-09-23, 2025-09-24,
2025-09-25, 2025-09-26, 2025-09-27, 2025-09-28, 2025-11-01, 2025-11-02 (8 under half the median's planned arrivals,
30 under 80 % finals, 24 of them in September 2025). Holm over the same 33 primary bins: the table holds the pooled
temperature and snow rows and, with their own window, the one-year gust and rain rows
(`curves --cells cells cells-second-year --variables temperature snow snow_next --holm-from curves/curves.csv --calendar-years --germany-only`).

| Primary bin against reference | Group | Difference, Newey-West 95 % | Holm p | Effective episodes at gaps 7 and 14, effective seasons | Difference by season (share of arrivals) | Gates not cleared |
| --- | --- | --- | --- | --- | --- | --- |
| 30 °C and above | long-distance | 10.4 (7.7 to 13.0) | 5e-13 | 4.75, 2.61, 2.32 | 2024 6.0 (18 %), 2025 13.6 (23 %), 2026 11.5 (59 %) | none |
| 30 °C and above | regional | 6.4 (4.8 to 8.1) | 1.3e-12 | 4.62, 2.60, 2.34 | 2024 4.4, 2025 8.4, 2026 6.6 | none |
| 30 °C and above | S-Bahn | 5.5 (3.4 to 7.7) | 1.3e-05 | 4.62, 2.65, 2.40 | 2024 3.3, 2025 8.0, 2026 5.6 | none |
| 5 to 14 cm of snow | S-Bahn | 2.9 (1.7 to 4.2) | 1.0e-04 | 2.11, 2.11, 2.05 | 2023/24 5.7 (14 %), 2024/25 3.3 (21 %), 2025/26 2.0 (65 %) | none |
| 15 to 29 cm of snow | regional | 7.9 (4.6 to 11.1) | 6.5e-05 | 2.31, 1.35, 1.35 | 2023/24 12.5 (14 %), 2025/26 6.8 (85 %) | robustness |
| 5 to 14 cm of snow | long-distance | 8.1 (5.2 to 11.0) | 1.6e-06 | 1.74, 1.74, 1.72 | 2023/24 5.2, 2024/25 0.7, 2025/26 10.2 (74 %) | effective episodes |
| 5 to 14 cm of snow | regional | 4.2 (2.9 to 5.5) | 1.5e-08 | 1.89, 1.89, 1.85 | 2023/24 7.5, 2024/25 2.8, 2025/26 3.4 (70 %) | effective episodes |
| 15 to 29 cm of snow | long-distance | 15.0 (8.3 to 21.7) | 2.4e-04 | 2.07, 1.13, 1.13 | 2025/26 16.1 (94 %) | effective days, robustness |
| 15 to 29 cm of snow | S-Bahn | 0.5 (-3.4 to 4.3) | 1 | 1.60, 1.39, 1.05 | 2025/26 -0.1 (98 %) | all but shown |
| below -10 °C | long-distance | 11.1 (2.4 to 19.9) | 0.21 | 3.09, 2.66, 2.33 | 2023/24 5.9, 2024/25 6.9, 2025/26 14.7 | effective days, blocks, Holm, placebo blocks |
| below -10 °C | regional | 8.9 (5.4 to 12.4) | 1.6e-05 | 3.47, 2.75, 2.68 | 2023/24 8.9, 2024/25 3.7, 2025/26 11.5 | effective days (12.1) |
| below -10 °C | S-Bahn | 5.5 (3.1 to 8.0) | 1.8e-04 | 2.81, 2.11, 2.08 | 2023/24 3.1, 2024/25 5.8, 2025/26 5.6 | effective days (9.4) |
| -10 to -5 °C | long-distance | 3.5 (-0.5 to 7.4) | 1 | 2.29, 2.26, 2.03 | | Newey-West, blocks, Holm, placebo both |
| -10 to -5 °C | regional | 1.7 (0.1 to 3.3) | 0.51 | 2.42, 2.41, 2.21 | | blocks, Holm, placebo both |
| -10 to -5 °C | S-Bahn | 3.8 (2.0 to 5.5) | 5.2e-04 | 1.95, 1.94, 1.83 | | effective episodes |
| 30 cm of snow and more | all three | not shown (7 to 12 days) | 1 | | | shown and the rest |

So six primary bins clear every gate: heat in the three groups, rain for long-distance and regional (one year, Holm
0.00067 and 4.0e-08 under the new family) and S-Bahn 5 to 14 cm of snow. Rule 7 holds back regional 15 to 29 cm of
snow, which clears every other gate (7.9, 4.6 to 11.1): it reaches 2 effective episodes only because a 10-day dip
below 15 cm in February 2026 cuts one snow cover in two, and its episodes are 2026-01-25 to 02-20 (58.6 % of the
arrivals), 2026-01-02 to 01-15 (26.3 %), 2024-01-06 to 01-22 (13.9 %) and three of under 1 %. It stays exploratory
until a further winter. Frost still fails: below -10 °C has 9.4 to 12.1 effective days of the 20 needed. The rule
also names a gust or rain row of the one-year table that lies in the range without the columns (S-Bahn rain 15 mm and
more, which fails five other gates).

The day rule changed the days: the 24 thin days of September 2025 and 6 others leave, and every primary difference of
the earlier pooled run without it (1,022 days) moves by at most 0.07 points. The trip-start fix of the archive reader
(a trip without the archive's first departure takes its earliest planned time over all its stops) moved 1,631
arrivals between neighbouring days on 101 days, of 107,684,863.

**Checks** (on the earlier pooled run of 1,022 days, before the day rule). Without the 9 strike days (1,013 days)
every primary difference moved by at most 0.4 points (S-Bahn 5 to 14 cm 3.1, 1.8 to 4.3). With the next morning's
snow reading from noon: S-Bahn 5 to 14 cm 3.2 (exploratory). The archive days alone (659 days, Holm over their own 18
primary bins, so a replication and not the rule): heat 9.6, 6.4 and 5.6 and snow 5 to 14 cm for regional (5.4, 3.1
to 7.8) and S-Bahn (4.2, 2.2 to 6.2) clear every gate in winters and summers the piebro year does not hold; every
15 to 29 cm bin and every bin below -10 °C is under the minimum there.

**Files.** `data/weather/bahn-vorhersage-arrivals/` (the archive days in the converted layout, 833 MB, with the
sha256 of each member read), `cells-second-year/`, `curves-second-year/` (the run above), and the checks under
`wx2/`. All git-ignored. The Bahn-Vorhersage extract is ODbL and stays
there.

## Figures

PNG at 200 dpi under `data/weather/figures/` (git-ignored; code `pipelines/weather/src/gerlines_weather/figures.py`,
extra `figures`): `germany-late6.png` (the primary set: observed weather and placebo, Newey-West and 7-day block
whiskers, filled marks for primary bins, shading for the bins that clear every gate), and the exploratory
`laender-late6-exploratory.png`, `germany-cancelled-exploratory.png`, `gust-exposures-exploratory.png` and
`temperature-unadjusted-and-adjusted.png`. Every figure states its window, row counts, method and sources, with the
ODbL notice of OpenHolidays.

## Files and rerun

Downloads, cells, tables and figures are under `data/weather/` (git-ignored):

| Path | What |
| --- | --- |
| `downloads/MANIFEST.jsonl` | every downloaded file with URL, UTC time, bytes, sha256 and licence |
| `downloads/holidays/` | the OpenHolidays answers (ODbL), never published outside the ODbL |
| `plan/stations.csv`, `plan/plan.json` | the stations, their sites and distances, the coverage report |
| `cells/shift0/`, `cells/shift28/` | cell sums per month (half-month strata) and `funnel.csv` |
| `curves/curves.csv` | one row per scope (16 Länder and DE), group, variable and bin: counts, days, effective days, spells, episodes and effective episodes, valid draws, estimates, Newey-West and block intervals, placebo and paired differences, `primary`, `holm_p`, `gates_failed`, `allowed` |
| `curves/days.csv`, `curves/run.json` | daily context with the timetable change window, run report |
| `cells-month/`, `curves-month/`, `curves-without-timetable-change/` | the sensitivity runs |
| `figures/*.png` | the figures |
| `round0/` | the outputs of the first run (month strata, day bootstrap), kept for comparison |

```
uv run gerlines-weather sites --converted data/backfill/piebro --stada data/inputs/stada/2026-11-08/stada/all/2026-11-08T020531-299Z.json --out data/weather --per-land 40 --env-file .env
uv run gerlines-weather fetch --out data/weather --env-file .env
nice uv run gerlines-weather cells --converted data/backfill/piebro --out data/weather
nice uv run gerlines-weather curves --out data/weather --replicates 400
nice uv run --package gerlines-weather --extra figures gerlines-weather figures --out data/weather
nice uv run gerlines-weather curves --out data/weather --replicates 400 --without-timetable-change --germany-only
nice uv run gerlines-weather cells --converted data/backfill/piebro --out data/weather --period month
nice uv run gerlines-weather curves --out data/weather --period month --replicates 400 --germany-only
uv run gerlines-weather history-cost --out data/weather --env-file .env
uv run gerlines-weather statements --out data/weather --curves curves-second-year --target <FORECAST_ARTEFACTS_DIR>/weather-delay/v2
```

A rerun of `curves` with the same seed gives a byte-identical `curves.csv` (checked on 2026-11-13). A rerun of `fetch`
reads the pinned files; DWD replaces `recent` files daily, so a fresh folder gets other bytes and the manifest of this
run is what the numbers rest on.

**Served over the API (WP-16.8a).** `statements` writes `weather-delay.json` (format `gerlines-weather-delay`,
format version 1, model version 2, checked against `weather_delay.schema.json` in the package) from
`curves-second-year/curves.csv`, `curves-second-year/run.json` and `plan/plan.json` only (`--curves curves` builds
from the one-year table): the rows `curves.csv` marks `allowed`, each in the fixed sentence above with the numbers of
the table above at its precision (more late arrivals per 100, one decimal; the Holm p-value to two significant digits;
days, effective days, spells, episodes and effective episodes as the table holds them) and the observed arrivals and
days of its reference bin, its window and its mark; the other 27 bins of the primary set with the gates each fails and no number; the
exploratory classes of the list above by name; the window, the row counts, the stations and the sha256 of each file
read. It holds no time stamp: two runs on the files of 2026-11-18 wrote the same 23,611 bytes (sha256 0c865bc4…).
An allowed row without a fixed wording, or outside the primary set, stops the command, so no other sentence can be
made from the table. `GET /api/v1/weather-delay` serves the statements only as the model registry's entry for these
statements allows ([forecasting.md](forecasting.md) section 11): the file must have the sha256 the entry pins, name
the same six statements and rest on the same `curves.csv`, `run.json` and `plan.json`, else the answer says not
available and holds no number but the registry's. The test fixture of the API is this artefact byte for byte, and a
test checks it against the table, the sentences and the data counts of this note. The weather sources of these
statements carry DWD's line for derived data, "Based on data from Deutscher Wetterdienst, own elements added"
([data-sources.md](data-sources.md)).

## Limits

- **Association, not cause.** Weather hours differ from other hours in ways the strata do not hold: storms close lines
  far away, snow brings staff shortage and damaged trains, heat brings slow orders on tracks and failing air
  conditioning on trains that were already late. The table says how often trains were late in such hours, not why.
- **Few episodes.** Heat and snow rest on three summers and three winters, 2024-01-02 to 2026-10-31, but 57 to 59 % of
  the arrivals at 30 °C and above are from 2026 and 65 % of the S-Bahn arrivals at 5 to 14 cm of snow from January and
  February 2026. Rain and gusts rest on one year, and the hours below -10 °C fall on few days. Another year can look
  different; the effective days, spells and effective episodes in the table say how thin a bin is.
- **Residual season.** Half-month strata leave the placebo flat for heat, rain and snow at the regional and S-Bahn
  level within its interval, but the long-distance snow placebo is 2.9 to 3.3 points; the paired difference is what
  decides.
- **Station weather.** The weather is that of the nearest DWD site to the arrival station, up to 25 km (temperature),
  40 km (gusts), 15 km (rain) and 20 km (snow) away, with no height check; it is not the weather along the route a
  train came over. That pulls rain and gusts toward zero, while heat and snow also carry weather from upstream.
- **Selection.** 616 stations, 37.5 % of the year's rail arrivals, chosen as the busiest per Land, so nothing is said
  about small stations and branch lines.
- **Data quality.** DWD `recent` values are routine-checked only. piebro's finals are IRIS finals at DB stations
  (history.md); 129,605 planned arrivals that were neither cancelled nor given a final time are left out.
- **Not done here.** No forecast was made or scored; the table uses the observed weather of the arrival hour, which a
  forecast cannot know. Weather warnings (recorded only since 2026-11-12) and route-level weather are not in it. The
  Newey-West intervals were not checked for coverage by simulation on these data.
