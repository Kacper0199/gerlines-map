# Warnings parser

Reads the official warnings the recorder stores (`dwd-cap-warnings-de`, `dwd-cap-warnings-en`, `nina-mowas-map`,
`nina-police-map`, `lhp-flood-alerts`) into `warning_version`, `warning_text`, `warning_area` and `warning_gap`
(migration 0101), and marks each payload read in `signal_payload`.
Command, from `services/ingest`: `pnpm signals warnings --from DAY|INSTANT [--to DAY|INSTANT]`, then
`pnpm signals warnings-report --from … [--at INSTANT --feed-version ID [--as-of INSTANT]]`. Design and reads:
`docs/architecture.md` (the warnings paragraph) and `docs/signals.md` sections 3 to 5.

| File | What it holds |
| --- | --- |
| `zip.ts` | a zip reader for the DWD snapshot archives (stored and deflated members, CRC checked, limits) |
| `cap.ts` | CAP 1.2 messages: fields, references, warn cells with altitude and ceiling, texts as written |
| `feeds.ts` | NINA map data and LHP alert collections |
| `model.ts` | the item form, display class, licence and source line per feed, identities |
| `records.ts` | the recorded fetches a run reads: its window, the last three stored payloads of each source before it, and the not-modified answers that confirm a refused snapshot |
| `book.ts` | folds snapshots in order into versions, texts, cells, closings and gaps; refuses an implausible snapshot until the next fetch confirms it; stops counting a language feed that has stored nothing for an hour while the other went on |
| `store.ts`, `parse.ts`, `report.ts`, `commands.ts` | writes (the rows, the gaps, the payload log and the rewrite of confirmed refusals), the run, the report, the command lines |

## Rules a reader can rely on

- **A refusal that is confirmed is read.** A snapshot that drops more than half of at least five open messages is a
  payload error until the next fetch of its source confirms it. Then its `signal_payload` row reads without error and
  carries `confirmedAt` (epoch milliseconds of the confirming fetch) in its counts, also when the confirmation falls in
  a later run. The command exits 1 only for refusals still unconfirmed at the end of its window.
- **Gaps are judged at the earlier instant.** `warning_versions_in_force(at, as_of)` leaves a version out at an
  instant inside one of its gaps, also when `as_of` lies after the reopening. History as known later shows the gap.
  The routes pass `as_of = at`, where both readings agree.
- **Heights carry metres of error.** The altitude rule compares the CAP limits, converted to metres and rounded to the
  centimetre, with `stop_place_height`, sampled bilinearly from the Mapterhorn z12 terrain extract, which can be
  metres off at a station. The rounding only removes the noise of the conversion from feet. A station within a few
  metres of a limit is classified by its stored height only; compare `height_m` with `altitude_m` when it matters.

## What the readers have not seen

- **LHP regional flood warnings.** The reader was written from the alert example in the description of the LHP
  public API. No real alert had been recorded when it was written: every recorded collection was empty. It reads the
  fields from `properties` or from the feature itself, takes the id from the feature or its properties and keeps
  every field as given. A feature without a headline gets no text and is counted in the run's summary
  (`itemsWithoutText`), never stored as an empty text. Check the first real alert against the stored row.
- **NINA police warnings.** None had been recorded (the police map data was an empty list). Police versions are
  never joined to places, their texts are never shown and are deleted when the warning closes or expires, at most 30
  days after they were seen.
- **NINA senders and areas.** The map data holds neither; NINA texts are not shown until the sender is recorded.
