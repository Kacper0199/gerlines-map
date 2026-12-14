# ADR-0015: IRIS notices link to trains of every category through the processor's own match

## Status
Accepted (2026-11-12, WP-12.4) for links by train number, with the conditions
written into the decision: every link carries its match method, links by stops and times are marked so an interface
can leave them out, and the open points below stay named; the first of them is measured before any interface states
a linked share. Built on 2026-11-15 as the offline pass of decision 2 with migration 0107 (section Built), and measured on the
recorded days 2026-11-08 to 2026-11-14 (section Measured after the build); the processor does not write links live
yet.

## Context
WP-12.4 stores the IRIS notices the recorder already holds (`train_notice`, migration 0100,
[signals.md](../signals.md) sections 4 and 5): delay causes, quality notes, HIM categories, free messages, platform
and path changes and cancellations, one row per distinct notice at an IRIS stop. A notice names its stop by the IRIS
stop key (daily trip id, start, stop index), its station by EVA, and, from the IRIS plan answers, the train's
category, number and line and the planned time. A train card and a model need the notice on a trip instance and a
stop index. The matcher of the stop events links IRIS observations to long-distance runs only
(rule 7 of signals.md, decision D-041: `iris_not_long_distance`), so most notices would reach no train.

Measured on Wednesday 2026-11-11, 55 recorded stations (22,642 change answers, 2,244 plan answers including the day
before), timetable version 2 (DELFI 2026-11-02, read only), 18,855 delay-cause notices at stops
(kinds `delay_cause` and `neutral`). The one-off measuring script needed
at its peak 0.88 GB resident, 6 to 7 minutes. The stored notices are linked by
nothing yet (0 %); "today's rule" is what the present matcher would link if it ran over the same answers.

| IRIS class (filter of the train label) | Delay-cause notices | Today's rule | A by train number | A by stops and times | B by train number | B by stops and times |
| --- | --- | --- | --- | --- | --- | --- |
| F long distance | 6,218 | 88.4 % | 88.4 % | 0.0 % | 83.9 % | 0.0 % |
| N DB regional | 4,014 | 2.5 % | 98.6 % | 0.0 % | 97.7 % | 0.0 % |
| D other operators | 3,307 | 0.0 % | 99.7 % | 0.0 % | 99.5 % | 0.0 % |
| S S-Bahn | 2,448 | 0.0 % | 90.3 % | 0.0 % | 89.8 % | 0.0 % |
| no label in any answer | 2,868 | 12.2 % | 87.6 % | 0.3 % | 84.9 % | 0.3 % |
| all | 18,855 | 31.5 % | 92.7 % | 0.1 % | 90.5 % | 0.0 % |

A = the whole IRIS trip matched for every category; B = each notice matched alone by station, planned time, train
number and category. Of the 23,745 IRIS trips with a change, A matches 22,460 (94.6 %); the rest: times differ from
every run of that number 545, no planned stop known 416, number not in the timetable 304, ambiguous 20.

**Precision, checked against what the matcher does not read**: the IRIS line `l` of the notice's stop
against the route short name of the matched trip, and the IRIS destination (the last station of the planned path,
the station itself at a terminus, from the plan answers) against the trip's headsign by a shared name token. A trip
of the timetable that ends earlier on the IRIS path (a cross-border run the German feed cuts at the border, a short
turn) counts as agreeing; 292 notices did so, 249 of them long distance. Rule A, by train number:

| IRIS class | Line checked | Line differs | Destination checked | Destination differs |
| --- | --- | --- | --- | --- |
| F long distance | 0 (IRIS names no line) | | 4,903 | 27 (0.6 %) |
| N DB regional | 3,953 | 1 (0.03 %) | 3,788 | 56 (1.5 %) |
| D other operators | 3,298 | 0 | 3,297 | 20 (0.6 %) |
| S S-Bahn | 2,210 | 0 | 2,200 | 20 (0.9 %) |
| no label | 2,172 | 0 | 2,260 | 1 (0.0 %) |
| all | 11,633 | 1 (0.01 %) | 16,448 | 124 (0.8 %) |

No notice disagrees on both line and destination; the destination differences read as names, not trains
("Mönchengladbach Hbf" against "MG Hbf /Europaplatz", "Lüdenscheid" against "Lüd., Bahnhof", "Bad Reichenhall"
against an S4 to "Berchtesgaden Hbf" that runs through it). The 10 notices matched by stops and times agree on line
and destination. Rule B gives the same rates within 0.1 point. No class is above 2 %. A sample against gtfs.de trip
updates was not made: their trip ids name gtfs.de's own timetable, so reading them needs a fold of the gtfs.de feed
(about 1.8 GB of recordings a day and its static timetable) beyond this package's memory limit and time.

Placement at the stop index: today's rule places 98 % of the notices it links; placement under A and B was not
measured (the method used returns the run without placements). The shares hold only where IRIS notices exist: the
recorded stations (55 then, 100 since 2026-11-12, about half of all runs call at one of them).

## Options
1. **A: the processor keeps the IRIS match for every category.** `resolveIris` already runs the full IRIS match for
   every trip and discards it outside hsr, ld and night. Keep the match for notices only, as a link from the IRIS
   stop key to the trip instance and stop index; stop events stay long-distance only (D-041 unchanged). Cost: no
   second timetable in memory and one truth for stop events and notices; a small table (about 24,000 matched IRIS
   trips a day at 55 stations, their stops a few times that); placing stops that carry only messages, which the
   processor does not place today; it works only while the processor runs, and it does not run live yet (WP-18.0).
2. **B: the notice adapter links each notice** by station, planned time, train number and category, through the same
   `Matcher` on a one-stop observation. Cost: the timetable in the signals process as well (0.6 to 0.9 GB measured
   here, beside the processor's 1.8 to 2.5 GB when both run), a second caller of the matcher whose result can drift
   from the processor's, and 2.2 points fewer links than A, because one stop says less than a trip. Works without
   the processor.
3. **C: no stored link, a join at read time** from a notice's stop place, planned time and train number to
   `stop_event` of any source (DELFI and gtfs.de carry every category). Cost: no memory and the processor's own trip
   instances, but it needs the processor live and a stop event at the same stop and minute. Measured for
   long-distance stops only, on an IRIS-only replay of 2026-11-11 (11,264 stop events; `fix1/agreement2.out`):
   95.7 % of the stop events with an actual platform (856 of 894) and 98.2 % of the cancelled ones (160 of 163) meet a
   current notice at the same EVA, number and planned time. The other way, 321 current platform notices met a stop
   event without that platform: 163 because only the arrival changed (the stop event keeps the departure's platform),
   31 because the notice's platform is the stop event's scheduled one (DELFI plans it where IRIS planned another), 4
   at another EVA of the same station, 123 not explained (38 %); 79 stops with a current cancellation notice are not
   cancelled stop events: 42 have one side cancelled (the processor cancels a stop when all its events are), 4 are at
   another EVA of the same station, 33 not explained (42 %). Not measured for regional runs: no database holds DELFI
   stop events of a day that has IRIS change recordings.

## Decision
1. **Option A is the link.** Whoever holds the timetable matches each IRIS trip once, for every category, with the
   existing IRIS rules, and writes one row per IRIS stop of a matched trip: stop key, trip instance, stop index,
   method, matcher version and the time it was known. In live operation that is the realtime processor; the category
   rule for stop events stays as it is.
2. **The same matcher links offline.** For days the processor did not fold (replays, the backfill, today), a
   `signals link` pass loads the timetable once and writes the same rows with the same `Matcher` (measured: 0.86 GB
   and about 6 minutes for a day of 55 stations, half of it reading the answers).
3. **Notices take the link from those rows**, as state: a notice without a link whose IRIS stop has one gets its
   `trip_instance_id` and `stop_index` on the next pass of the notice writer, so `train_notice` keeps a single
   writer and no job table is needed.
4. **The interface states the reach** (rule 7): the linked share by IRIS class of the last day, next to any figure
   built on notices. A notice without a link stays at its station (board and station card), never on a guessed train.
5. **Option C stays a check, not the link:** where a run has stop events, the link must name the same instance; the
   share that does not is a metric.
6. **Conditions.** Every link row carries its match method (`train_number`, `stops_and_times`). Links by stops and
   times (0.1 % of the delay-cause notices measured) are marked so an interface can leave them out; the acceptance
   covers links by train number. No interface states a linked share before the number of matches with a competing
   candidate inside the matcher's 60-second tolerance has been measured (open point 1).

## Consequences
- Delay causes reach regional, S-Bahn and other operators' trains at the recorded stations: from 0 % stored (31.5 %
  under today's rule) to about 93 % of delay-cause notices, with under 2 % disagreement in every class on line and
  destination (measured once, one weekday).
- No second timetable in memory in live operation; the offline pass needs about 0.9 GB while it runs.
- Unlinked notices (about 7 %: train numbers missing from the timetable, foreign trains, plans not yet fetched) stay
  station notices.
- A matcher change can change links; each link row names its matcher version, and a re-link writes new rows.
- The neutral class (rule 1) is every cause that is an event involving a person at the track or in the train, or
  an operation of police, fire brigade or rescue services: IRIS codes 2 (police), 3 (fire brigade), 5 (a passenger's
  medical care), 6 (emergency brake), 7 (persons on the track), 8 (emergency doctor), 13 (passport and customs check),
  19, 23 and 67 (official measure; 13 and 67 from map version 2, D-103), the HIM categories POLIZEIEINSATZ and
  MEDIZINISCHER_NOTFALL and every category the map does not hold, and the GTFS-RT causes ACCIDENT, POLICE_ACTIVITY and
  MEDICAL_EMERGENCY. A neutral code makes the whole message neutral, a HIM message too. Code 19 (accident at a
  level crossing) is neutral because it involves persons, so there is no level-crossing statistic. Code 23 changed meaning (fire brigade in the older code table, operational stabilisation in the newer)
  and was withdrawn on 2025-12-14. Staff shortage and illness (4, 30, 49, 50, 51) are operational causes, not
  events at the track or train, and stay outside it.
- Accepted limit: a neutral notice is stored under a keyed hash of its message id, as kind `neutral`,
  without code, category, priority, validity, issue time or detail, and the board view never returns the recorded
  payload it came from. Its station and the times it was seen still match a message in the public piebro archive of
  IRIS answers, so someone holding both can learn which code it had; that cannot be removed without dropping the
  notice.
- Once a message is neutral at a stop, every row of that message there carries the keyed hash, never its plain id:
  stored versions are rewritten when the message turns neutral, in the transaction that writes the neutral row, and
  versions after it leaves the neutral class keep the hash. What stays visible is the time span of each
  version and the codes of its versions that are not neutral (for example a delay cause 43 before and after an
  emergency at the same stop).
- The key of that hash (`SIGNALS_NOTICE_KEY`) belongs to the database: the database keeps its fingerprint and refuses
  a run with another key, and IRIS answers are not parsed without it. It must be kept with the
  database's backups. Losing it costs the neutral rows' identity: they can no longer be matched across runs, so
  `train_notice`, `signal_payload` and `signal_notice_key` are emptied and parsed again from the recordings that still
  exist; days whose raw recordings are gone lose their notices.

## Built (2026-11-15)
- **The offline pass, decision 2:** `signals link --from DAY [--to DAY]` (the package script `signals:link`;
  `services/ingest/src/signals/link-days.ts`, migration 0107). For each IRIS start date it loads the two newest
  timetable versions published by that day, and leaves a day no loaded version covers as it is; it folds the recorded
  change and plan answers around the day in observation order, builds one observation per IRIS trip with every stop
  in IRIS order and its planned times only, and matches it once with `Matcher.matchIrisEveryCategory`, the
  processor's own IRIS rules for every category; stop events keep `resolveIris` and D-041. A pass and a notice parse
  of one day take the same advisory lock of the day and the cause map's share lock, so neither writes the day while
  the other does.
- **One row per IRIS stop, decision 1:** `notice_link` (service day, source, stop key). `linked` with trip instance,
  stop index, method (`train_number`, `stops_and_times`) and choice: `only_candidate`, or `more_stops` when its train
  calls at more of the trip's known stops than any other train weighed. Not linked, with the reason: `contested` when
  the matcher cannot tell two trains apart (`ambiguous_train_number`, `ambiguous_candidates`) or chose the run only by
  the kind IRIS names among trains calling at as many stops (`chosen_by_kind`; a constraint refuses such a link);
  `unplaced` when the run does not call at the stop's station; `unmatched` with the matcher's reason. `known_at` is
  the first answer after which the match no longer changed, read as the answers fetched by then said: the pass keeps
  every planned time and every label an answer changed, with that answer's time, and tries each of those instants;
  it is never before the stop itself was first named. `producer` names the pass and its rules (`signals-link@1`).
- **Notices take the link as state, decision 3:** the pass, and every later notice parse, copies the link of a stop key
  into `train_notice.trip_instance_id` and `stop_index` (none when the stop is read and not linked). A neutral notice is
  linked like any other; the link holds no cause.
- **The reach, decision 4:** `notice_link_reach` counts, for each IRIS start date the pass has read, the notices of each
  IRIS class by outcome for the whole network over `train_notice_statistic`, so no neutral notice is in a count and
  nothing is counted per station, stop or train. Read plainly: of the notices of a class recorded at our stations for
  trains that started on the day, the share attached to a timetable train by its number or by stops and times; the
  others appear only on the station board.
- **The routes:** the link of a notice is decided per stop of its train. An ordinary row takes its own link; a row
  whose cause involves persons, whether or not the board view hides its stop key, takes every link of its trip instance
  and stop index, is served only once the latest of their known times has passed, and by stops and times when any of
  them is. Every link,
  and a train only the links know, is served from the quarter hour after its known time, the clock of the neutral row,
  so stepping the read instant cannot find the minute of the answer that settled it. `GET /api/v1/trains/{id}/notices`
  serves the notices linked to the train with `linkMethod`; a notice whose cause involves persons stands on a train
  only through a link by train number. That avoids claiming a weak link for it; it does not hide the stop: on the
  station route an ordinary notice of the same stop may carry its trip linked by stops and times. The train's day is
  its IRIS start date: the date of its links, else the Berlin date of its departure from its origin. The coverage
  reason is `no_links_yet` while the pass has read no row of that day, and no reach is served for such a day.
- **Who reads `notice_link`:** joined to a notice view by trip instance and stop index, it gives back the stop key the
  board view hides for a neutral row. Only the link pass, the notice parser and the API's notice reads read it, none of
  them serves a stop key, and no view or function reads it: the schema test and both SQL lints hold that.
- **Rollout order:** on a database, the API of this build runs before the first link pass (an older API filters links
  neither by their known time nor by method, and would put persons notices on trains linked by stops and times). After
  a change of the cause map, the days held are parsed and then linked again, which also renews the reach.
- **Not built:** the processor does not write `notice_link` while it runs live (it does not run live yet); until it
  does, links come from the pass after each parse and the route says `replay`.

## Measured after the build (2026-11-15)
`signals parse` and then `signals link --from 2026-11-08 --to 2026-11-14` over the recorded IRIS answers (55 stations
until 2026-11-11, 100 from 2026-11-12) against DELFI timetable version 2 (published 2026-11-02), the only version the
replay databases hold. IRIS names no feed version, so every day can be read against it; from 2026-11-10 DB's own
timetable is the version of 2026-11-09, so trains whose times changed with it fall out as unmatched. The pass took 61
minutes for the seven days at 1.16 GB resident. That a second pass over the same answers changes no row is shown on the
recorded Frankfurt answers of the tests; it was not run again on the seven days. These figures were measured before
the pass kept the planned times and labels of each answer and before the per-day timetable and the quarter-hour clock
of the routes; the per-answer history can only move a known time later, and the days held one timetable version, so
the shares stand; the known times were not measured again.

Every count of notices or rows in this section, in the table and in the paragraphs after it, counts the rows of
`train_notice_statistic` (as defined by migration 0105 on the measuring database), the view the stored reach counts
too, so no neutral notice is in any of them; the other figures are shares, or count IRIS stops, trips or runs. Covered
hours are the planned-time windows (UTC) for which plan answers were recorded;
"without a planned time" are the notices no recorded plan answer gave a planned time; "inside" counts only the notices
planned inside the covered hours. The delay causes are the kind `delay_cause`. 2026-11-14 is provisional: its notices
were parsed to midnight UTC only, so the last hours of its trains are missing (other days have 0.5 to 3.1 % of their
notices first seen after midnight).

| IRIS start date | Covered hours | Notices | Without a planned time | By train number | By stops and times | Contested | Unplaced | Unmatched | Linked inside the covered hours | Delay causes linked (number + stops and times) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2026-11-08 | 15 to 24 | 29,229 | 43.7 % | 57.1 % | 0.6 % | 0.03 % | 1.5 % | 40.8 % | 87.3 % of 13,304 | 58.5 + 0.63 % of 7,668 |
| 2026-11-09 | 0 to 24 | 35,035 | 1.3 % | 93.7 % | 0.4 % | 0.05 % | 1.0 % | 4.9 % | 94.2 % of 33,918 | 93.6 + 0.30 % of 10,388 |
| 2026-11-10 | 0 to 11, 14 to 24 | 39,759 | 13.8 % | 86.6 % | 0.1 % | 0.04 % | 1.3 % | 11.8 % | 94.0 % of 32,028 | 87.0 + 0.06 % of 12,523 |
| 2026-11-11 | 0 to 24 | 41,219 | 0.5 % | 93.2 % | 0.1 % | 0.03 % | 1.3 % | 5.4 % | 93.3 % of 40,204 | 93.3 + 0.06 % of 13,123 |
| 2026-11-12 | 4 to 12, 20 to 24 | 48,576 | 44.9 % | 59.2 % | 0.7 % | 0.02 % | 1.1 % | 38.9 % | 91.5 % of 20,227 | 59.8 + 0.77 % of 15,971 |
| 2026-11-13 | 0 to 24 | 57,397 | 0.4 % | 92.1 % | 0.6 % | 0.10 % | 1.7 % | 5.6 % | 92.8 % of 56,156 | 91.5 + 0.35 % of 19,094 |
| 2026-11-14 (provisional) | 0 to 17, 21 to 24 | 39,068 | 19.5 % | 80.6 % | 0.7 % | 0.13 % | 1.8 % | 16.8 % | 93.0 % of 29,578 | 81.2 + 0.63 % of 12,652 |

By IRIS class on the three full weekdays (2026-11-09, 11, 13), linked by train number, from the stored reach (the same
view): D 99.3, 99.5, 99.3 %; N 99.1, 98.6, 96.9 %; S 93.8, 94.5, 95.5 %; F 88.6, 85.0, 80.5 %; no label 87.2, 93.5,
90.9 % plus 3.0, 1.0, 4.8 % by stops and times. Where plan answers are missing, trains without a label in any answer are
unmatched (`no_planned_stop_known`), not linked by guess: inside the covered hours the partial days link 87 to 94 %.

- **Class F and the timetable's age.** At the 49 stations recorded on every day, outside the gaps, class F is linked by
  train number at 88.6, 88.5, 85.0, 81.0, 82.5 and 83.5 % on 2026-11-09 to 11-14: about 6 points are the age of the
  timetable. The stations added on 2026-11-12 link class F at 66 to 71 %, with 11 to 13 % unplaced. Even in the
  timetable's own week 9.5 % of class F is unmatched, mostly ICE numbers the feed does not hold (the 19xx, 22xx and
  24xx to 28xx bands: 44 trips on 2026-11-09, 62 to 74 a day on 2026-11-11 to 11-13). On 2026-11-08, a Sunday, 1,130
  notices of the München S-Bahn differ in time from the timetable.
- **Precision of the links by number** (2026-11-08 to 11-14): the station differs from the linked stop in 0 of 235,479
  notices; the planned time is more than 60 s off in 830 of 220,258 notices with a planned time (0.38 %), never more
  than an hour (the rule needs only half of a trip's known stops to fit); re-matched by number, station and time, where
  the matcher had one candidate, no other run fits where the linked one does not at 0 of 105,463 stops. No IRIS trip
  sits on two runs and no stop order is reversed. The IRIS line differs from the route short name of the linked trip
  in 2 of 26,803 notices (2026-11-11) and 11 of 40,260 (2026-11-13); class F names no line, so it has no line check.
  691 notices linked by number carry no train number on the notice itself.
- **Chosen by more stops.** At 8 of the 148 stops whose run was chosen because it calls at more of the trip's known
  stops, another run fits that stop better; all 8 are trains the timetable files as two trips (agilis 841xx at
  Ingolstadt, ICE 217 at Lindau-Reutin), and the notice lands on the arriving part: 0 of 148 are a wrong train.
- **By stops and times** are all FlixTrain: 582 stops (1,346 notices), because the timetable's FlixTrain trips carry
  no number, so nothing independent can confirm them. The station differs at 0 of 582 stops, the time is more than 60 s
  off at 11 of 494 stops with a planned time, and the line differs in 0 of 1,331 notices.
- **Competing candidates (open point 1).** No match on any day chose its run only by the kind IRIS names (the pass's
  report), so the rule that such a run is contested cost nothing. The matcher could not tell two trains of the same
  number apart for 0.02 to 0.13 % of the notices; they are contested and unlinked. Linked notices whose match weighed
  another train calling at a known stop within 60 s: 13 on 2026-11-08, none on 2026-11-09 to 11-11, and 28, 154 and 175
  on the 100-station days 2026-11-12 to 11-14, each chosen by more stops. Runs without a number are not weighed when a
  run of IRIS's number fits (by the matcher's rules the number identifies the train): one called at a known stop within
  60 s for 1.0 % (2026-11-11) and 3.8 % (2026-11-13) of the notices linked by number, and at as many known stops for
  0.10 and 0.19 %.
- **Placement (open point 2).** 1.0 to 2.6 % of the notices of matched trips (1.0 to 1.8 % of all notices) are at a
  station the matched run does not call at (`unplaced`, never linked); trains the timetable files as two trips are one
  cause. Stops that carry only messages (no time change in any answer) hold under 0.2 % of the notices of 2026-11-11
  and 2026-11-13, and all are placed. A recount of both days with an observation built apart from the pass places the
  same notices (exactly on 2026-11-11; 12 more, 0.02 %, on 2026-11-13). Trips matched by number with a single known
  planned stop carry 31 % (2026-11-11) and 22 % (2026-11-13) of the linked notices.
- **When a link is known** (before the per-answer history). From 2026-11-09 on, 95 % of the linked notices had their
  link settled at least 2.5 hours before the planned time (median 3.4 to 3.5 hours). 26.1 % of the linked rows were
  first seen before their link settled (median 722 minutes, 90 % within 827): notices posted before the plan answers of
  their trip came, such as construction notices, free messages and quality notes. The routes now serve a link from the
  quarter hour after its known time.
- **Two IRIS trips on one run:** 0 to 6 runs a day, mostly IRIS listing a train twice; one is a bus IRIS files under the
  number of a regional run.
- **Neutral notices:** linked like any other; on every day the stored reach sums exactly to the notices of
  `train_notice_statistic`, so none is in a count.
- **Against stop events (decision 5 and open point 3).** An IRIS-only replay of 2026-11-11 gives stop events for
  long-distance runs (D-041). These counts read the kinds platform change, cancellation and delay cause, which no
  neutral row has, so they are the same in `train_notice_statistic`. Of the 12,257 IRIS stops linked by number that
  carry a platform, cancellation or delay notice, 3,028 are on runs with stop events, and every one of them has a stop
  event at the very stop index the link names. Joined through the link (not by station, number and time as before),
  1,199 of 1,502 current platform notices name the stop event's actual platform; of the 303 others, 169 changed only the
  arrival (the stop event keeps the departure's platform), 68 were first seen after the replayed day ended, 29 meet a
  stop event the processor last wrote before the notice appeared, 28 name the stop event's scheduled platform, 4 are at
  another EVA of the station, 3 write the same platforms another way, 1 is a later correction and 1 is not explained. Of
  180 stops with a current cancellation notice, 149 are cancelled stop events; of the 31 others, 27 have one side
  cancelled, 2 were first seen after the replayed day and 2 are not explained.
- **Where the figures come from:** the counts of notices from `train_notice_statistic` and the stored reach, which
  counts the same view; the IRIS stops, trips, choices and reasons from the pass's own rows (one per IRIS stop); the
  runs and stop indexes from the timetable tables of the measuring database.

## Open
1. Competing candidates were measured on seven days: no run was ever chosen by the kind IRIS names, ambiguous trains
   are 0.02 to 0.13 % of the notices and stay unlinked, and a run without a number calling as near is not weighed when a
   run of IRIS's number fits. An interface may state the linked share by IRIS class from `notice_link_reach`, with the
   coverage of the day beside it. A run without a number that calls at as many known stops as the numbered run (0.10 %
   of the notices of 2026-11-11) is the one case the rules decide by the number alone.
2. Placement: what stays open is the 1.0 to 2.6 % of the notices of matched trips at stations the matched run does not
   call at (trains filed as two trips, cross-border ends cut by the German feed, diversions and short turns are the
   likely causes; not checked one by one).
3. Disagreements with stop events (2026-11-11, long distance only): 1 platform notice and 2 cancelled stops stay
   unexplained; 29 stop events the processor did not update from the answer that carried a platform change are a
   question for the processor, not for the link. Regional runs have no stop events of an IRIS day in any database.
4. The live processor does not write links yet (decision 1); the hold of IRIS answers (30 s) and the quarter-hour clock
   are not measured against the card. The known times above were measured before the per-answer history.
5. Measured on 2026-11-08 to 11-14, a weekend with gaps included, against one timetable version that is a week old from
   2026-11-10: class F at the stations recorded throughout falls by about 6 points as the timetable ages, and 9.5 %
   of it is unmatched even in the timetable's own week. Link the days again with the timetable each day reads
   (2026-11-14 after its next day is parsed), and repeat after the timetable change of 2026-12-13.
6. Trips matched by train number with one known planned stop (one recorded station on their path) are 31 % of the
   linked notices of 2026-11-11; the station, time and line checks cover them, a check against another source does not
   exist yet.

## Date
2026-11-12
