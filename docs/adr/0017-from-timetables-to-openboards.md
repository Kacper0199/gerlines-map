# ADR-0017: Moving from DB Timetables to OpenBoards

## Status
Proposed (2026-12-03). It is a plan: nothing of it is built or measured, except the OpenBoards board adapter of
[ADR-0016](0016-where-boards-are-served-from.md), which is off by default.

## Context
DB has announced OpenBoards as the successor of the Timetables API (IRIS). The plan below assumes that both run side
by side until about the middle of 2027; the end of Timetables has no fixed date. Three things here rest on Timetables:
the recorder's plan and change answers of 100 stations, the train notices with their links to trips
([ADR-0015](0015-notice-links-to-trains.md)), and the recorded boards. For OpenBoards no licence is published; the
product page refers to the terms of DB's web station board, which name only viewing and checking. Off by default.

## Decision
Run both sources side by side, move one consumer at a time, and switch Timetables off only after the comparison of
step 4 passed. Nothing recorded from Timetables is deleted or rewritten.

| Step | Work | Passes when |
| --- | --- | --- |
| 1 Record | A recorder source per station for OpenBoards, off by default, in a provider bucket of its own within the plan's rate limit, beside the IRIS sources | a week recorded at the same 100 stations, bytes a day and gaps reported |
| 2 Notices | A parser of OpenBoards messages into the notice tables with its own source id. Persons rule as today: unknown causes and texts are neutral, no text and no message id is kept | the existing persons tests run on the new source, and a new cause value reads as neutral |
| 3 Links | The link pass of ADR-0015 on OpenBoards stops, with its method stored per link | the linked share per category is at least that of IRIS on the same days |
| 4 Compare | `signals board-compare` over the recorded weeks: rows, planned and expected times, platforms, cancellations, causes | every difference above 1 % of the rows has an explanation in the report |
| 5 Switch | Boards, cards and statistics read OpenBoards from a stated day; the source and the day stand beside every series that crosses it | one week without a gap that IRIS did not have as well |
| 6 Stop | The IRIS sources are named in `RECORDER_SOURCES_OFF`, the parsers stay for the recorded days | the recorder's status is clean without them |

Steps 1 to 4 belong in the parallel phase, so recording should start by February 2027: that leaves three months of
overlap before May and covers the timetable change of December only if it starts earlier.

## Consequences
- Cause codes change. IRIS delay codes are numbers, OpenBoards names causes. A cause statistic must not join the two
  without the mapping table and a marked break.
- The recorder is off today. While it stays off, no overlap is recorded and the comparison has no data.
- Twice the requests and storage for the recorded stations while both run.

## Open questions
- The terms. They name only viewing and checking, so recording (step 1) and use in boards and statistics (step 5) need
  terms that cover them.
- The request limit of the OpenBoards plan against 100 stations at the present three minutes. If it does not suffice,
  the pace or the number of stations falls, and the statistics say so.
- Whether OpenBoards gives the plan as early as IRIS (three hours ahead) and a train identity as stable.
- The rule for named OpenBoards causes whose text may still involve persons, before any public board shows a cause.
