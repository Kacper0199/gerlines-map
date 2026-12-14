# ADR-0016: Where station boards are served from

## Status
Accepted (proposed 2026-11-13, WP-13.3a). Option C is built as the board route of the API, and D3, DB OpenBoards, as a
switch that is off by default. A exists as the command `signals board`. B, D1 and D2 are not built.

## Context
Every station should have a board like those of a flight tracker. WP-13.3a built the part every option needs: the board
contract (`Board`, `packages/schema/src/board.ts`) and its assembly from DB Timetables (IRIS) answers
(`services/ingest/src/signals/board`), as known at an instant, with the rules in
[architecture.md](../architecture.md) section 5. The assembly takes parsed answers; one loader reads them from the
recordings folder. Measured on 2026-11-12 and 13:

- 2,820 boards of the 94 recorded stations (30 instants from 2026-11-09 to 13, 120-minute windows): 12 ms median, 62
  ms p95, 234 ms at most in one process on the M1 Pro, 0.30 GB resident for the whole run; the command alone 0.36 s
  and 0.17 GB including Node's start. At Köln Hbf about 60 ms read the recordings (decoding the hour's patch chain of
  the change answer, up to 20 frames of 440 KB, and parsing it) and 3 ms assemble.
- The recorder asks every station's full changes every three minutes and each plan hour once, three hours ahead.
  A machine that sleeps loses plan hours: on 2026-11-12 the hours 13:00 to 20:00 of Köln Hbf were never fetched,
  and a board of 18:00 to 19:00 from the recordings has no planned time or train number for 56 of the 58 rows it
  shares with a board from live answers, and no destination for 52 (`planMissing`), while the expected times agree
  for 57 of 58.
- IRIS covers DB stations only (StaDa lists about 5,400); the recorder polls 100 EVAs, about 94 stations with their
  platform areas, through one key of 60 requests a minute, of which it uses about 35.

## Options
1. **A: assemble at request time from the recordings folder.** The API calls the loader and the assembly for the
   station and instant asked. Cost: no new table, no new process, no call to DB; one read of the newest change answer
   and one to three plan answers per board (12 to 74 ms measured; a per-station cache of the newest parsed change
   answer, keyed by its object, would leave about 5 ms); boards as of any past instant for as long as the raw
   recordings of that day stay on the machine. Limits: only the 100 recorded EVAs; the API must run on the machine
   that holds the recordings; a gap in recording is a gap in the board (the board says so through `planSlots` and
   `realtime`); and a station number the source answers empty for gives an empty board that would read as a quiet
   station: Emmerich 8001774 and Berlin Hbf 8011160 have answered every plan and change request since 2026-11-08 with
   the empty timetable (Berlin's rows come from 8098160 alone). The board marks this with `coverage` (`none`, reason
   `source_empty`, per EVA), and the recorder's cover needs the right numbers for both.
2. **B: a compact current-board table written as answers arrive.** A follower of the recordings (the live signals
   worker that WP-12.4 proposes, not the recorder, which does not parse IRIS) assembles each recorded station's next
   hours after every change answer and writes the rows to the database. Cost: a process running all day, about 100
   stations times 20 answers an hour times 5 to 60 ms, a table of a few thousand current rows plus whatever history
   is kept; the API reads one indexed table. Adds nothing A cannot answer; pays off only where request rates exceed
   what A serves per core (about 15 to 80 boards a second at the measured times) or where the API cannot see the
   recordings folder.
3. **C: the live processor's tables.** A board query over `stop_time` and `stop_event` of the current timetable for
   any of about 7,000 stations, with IRIS, DELFI and gtfs.de merged by source rank (D-041). Cost: the processor running
   all day with the current timetable imported and refreshed weekly; the IRIS match kept for every category
   (ADR-0015) so regional trains get IRIS platforms and cancellations; a new board query. Gives one truth
   with the map and the train card, and boards for non-DB stations from DELFI, but no IRIS reasons or platforms where
   IRIS does not reach.
4. **D: another source for stations we do not poll.**
   - D1, live IRIS calls per view for the other DB stations: one change answer and one to three plan answers per
     board, assembled by the same code (the assembly takes parsed answers from any loader). The spare 25 requests a
     minute serve about 6 to 12 board views a minute without a cache, more with a short one (60 to 180 s).
   - D2, MOTIS `stoptimes` for non-DB and foreign stations: needs the router with a realtime feed configured; the
     DELFI realtime data is CC BY-SA 4.0, so a board built from it carries share-alike attribution.
   - D3, DB OpenBoards for every station with texts: needs a DB OpenBoards subscription. No licence is published; the
     product page refers to the terms of DB's web station board, which name only viewing and checking. Off by default.
     See "The OpenBoards source" below.

## What each option needs
| Option | Raw recordings | A machine running all day | Live processing | Another source |
| --- | --- | --- | --- | --- |
| A | past boards last as long as the raw days stay on the disk the API reads | the API runs where the recorder runs | none | none, for the 100 recorded stations |
| B | none | a database and a follower of the recordings | part of the live signal work | none |
| C | none | yes, for boards of the present | yes | none for DB stations; elsewhere DELFI's data |
| D1 | none | yes | none | DB Timetables within the shared key budget; DB has announced OpenBoards as its successor |
| D2 | none | the router | none | MOTIS, after a comparison over 20 stations |
| D3 | none | none | none | a DB OpenBoards subscription |

## Decision
C: one board query over the timetable and the stop events, for every station of the timetable, so the board, the map
and the train card agree. On a recorded day it needs no live process. D3 can answer boards of the present
(`BOARDS_OPENBOARDS=1`). B is worth its cost only when measured request rates outgrow the present route.

The recorder also fetches the plan hours it missed after any gap (WP-12.1d), the hour that leaves DB's window soonest
first, inside the IRIS rate budget. DB serves only the last 13 hours of plans (measured at one station on one
morning), so a longer gap still loses the older hours, and a board keeps saying which plan hours it lacks.

## The OpenBoards source
`signals board --source openboards` builds the same `Board` from one live answer per list with the IRIS
board's rules (architecture section 5); the board names the licence SPDX `NONE` and `private: true`.
`signals board-compare` builds both boards of a recorded station for the same instant and window. Compared on
recorded hubs and regional stations, the two sources agreed on tracks and cancellations for the trains both listed
at the same stop place, and on predicted times for nearly all of them; where the recorder had missed a plan hour, the
IRIS rows lacked numbers and times and could not be compared. OpenBoards widens a station to its whole transfer area.

Disruptions: no text survives; texts are read in memory and dropped. A disruption with a named cause that is not
neutral (construction, a technical problem) keeps that cause unless its text matches the persons word list, as the
IRIS HIM categories do; unknown, other and missing causes go through the gtfs.de classifier (D-101), so such a
disruption stays neutral unless its text is a known harmless cause text. Residual risk: a persons phrasing outside the
word list under a named harmless cause reads as that cause, a wrong cause but no disclosure. The board route therefore
takes no cause from OpenBoards at all. The same disruption can carry the neutral class on an OpenBoards board where an
IRIS board gives an unspecified cause.

What this says for the options: where the recordings hold the plan, D3 can stand in for D1 for stations not recorded
and fill the plan fields a recording gap leaves empty; it cannot replace A for past instants, since nothing of it is
recorded. Its texts stay out of every board until a classification decides which may be shown.

## Consequences
- A board always says how old its data is and which plan hours are missing; no option may drop those fields.
- The contract does not depend on the source: D1 and D2 must fill the same fields or leave them null. MOTIS gives no
  IRIS reasons; its rows carry empty `reasons`, not guessed ones.
- The neutral class is applied in the assembly, so every option that reuses it keeps rule 1; C and D2 need their own
  test that no row carries a cause other than through the cause map.

## Open
- The cache in A and the request budget in D1 are designs, not measured.
- Boards for instants older than the local raw recordings come from the stop events of days the
  database holds, not from the recordings.

## Date
2026-11-13
