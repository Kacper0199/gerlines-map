# Demo clips

`record.mjs` films nineteen silent clips of 10 to 36 seconds of the local world: seventeen at 1440x900 and two of the phone
layout (390x844). A drawn pointer shows every move, and a ring opens at every real click.

**The clips show recorded data of 13 November 2026**, replayed as if live, not trains of today. The time dock in the
picture says Recorded sample with the time and the day. Say the same wherever a clip is shown. The credits in the picture
stay in it, and the licence table of [docs/screenshots.md](../../docs/screenshots.md) holds for clips too: pictures with
trains are CC BY-SA 4.0 AND ODbL-1.0. The full-screen board names its own sources. The assistant's answer is recorded.

```bash
pnpm --filter @gerlines/trainforge build          # once, else the page draws no 3D cars
pnpm world:up                                     # docs/runbooks/world.md
node scripts/demo/record.mjs                      # all clips, English, into raw/demo/clips
node scripts/demo/record.mjs --clips 02,04 --takes 1
node scripts/demo/record.mjs --clips 02 --only finish    # encode and check the last take again, without filming
pnpm world:down
```

| Option | Default | Meaning |
| --- | --- | --- |
| `--clips 02,04` | `all` | clips by the start of their names; a part that names no clip is an error |
| `--takes` | `3` | how often a clip is filmed until a take has no fault |
| `--only` | both steps | `film` leaves the master and its record, `finish` encodes and checks the last take |
| `--out` | `raw/demo/clips` | the finished clips; `masters/` in it holds the last take of each, `checks/` the reports and sheets |
| `--base` | `http://127.0.0.1:5950` | the web server of the world; only an address of this machine is accepted |
| `--lang` | `en` | `en`, `de` or `pl`, for the page as it opens and the name of the file |

The clips are made for English. 06, 07, 10, 12 and 16 look for English words of the page or type English text, so they
fail with `--lang de` or `pl`; the others have not been filmed in another language yet.

- It needs `ffmpeg` and `ffprobe` on `PATH` (looked for before the first clip) and the full Chromium of the repository's Playwright (not the headless shell).
  `DEMO_CHROMIUM` names another Chromium.
- The map has to be drawn by the graphics card at 60 pictures a second. The arguments in `stage.mjs` ask for Metal on a
  Mac. Film on a machine that does nothing else.
- The clips never go into git; `raw/` is ignored.

| File | Holds |
| --- | --- |
| `clips/` | what each clip prepares and does, by subject; `app.mjs` finds the parts of the app |
| `stage.mjs` | the browser tab, and the actions: point, click, type, scroll, wheel, drag, pull, swipe |
| `hand.mjs` | the pointer drawn in the page, its press and its ring |
| `path.mjs` | the arc, the speed and the time of one move |
| `take.mjs` | one take: what is kept of it and what is not |
| `encode.mjs` | master to finished file: H.264, 60 pictures a second, 1920x1200 or 780x1688, no sound, no metadata, at most 9.5 MB |
| `check.mjs` | what is measured on the finished file, and the two sheets to look at |
| `../pictures/` | shared with the pictures of `docs/images`: the guard of rule 1, the choice of names, the local address |

## The clips

| Clip | Shows |
| --- | --- |
| 01-country-to-station | one zoom from the whole country to an ICE at a platform, tilted among 3D trains |
| 02-select-train | a click on a running ICE: flight, route, card, vehicle |
| 03-follow | Follow behind a white ICE on satellite pictures, then from its side |
| 04-station-board | a station from the list, its departures, the full-screen board |
| 05-search | a station and a train found by typing |
| 06-lines | the lines explorer, the line laid out on its side, its bars |
| 07-journey | a journey from typing to its way on the map |
| 08-reach | how far a station reaches within one to six hours |
| 09-day-playback | the ruler of the day, a past hour, 60 times the speed |
| 10-statistics | punctuality of Germany, then of one state |
| 11-outlook | forecast, chance of a transfer, track record |
| 12-assistant | a recorded answer that moves the map, and where a number comes from |
| 13-weather-warnings | weather warnings, temperature, gusts |
| 14-map-styles | dark, satellite, light and terrain over the Rhine gorge |
| 15-colour-modes | the legend and the three ways to colour the trains |
| 16-land-and-language | one state, and two changes of language |
| 17-cars-close-up | an ICE at its platform, circled by the camera |
| 18-phone-train | phone: a train, Follow, Around |
| 19-phone-board | phone: a station and its board |

## How a clip is made

- `prepare` runs before the camera: it finds a train or a station that looks good, goes through the clip once so that
  tiles, fonts and answers are there, and returns to the first picture. `play` is filmed in one piece, without cuts.
- The pointer moves only to click, to scroll or to point at something. Every move is a gentle arc with its own bend and
  speed, drawn by the frames of the page itself. The real pointer follows it, so hover states show.
- A click outside the picture is an error, never a silent miss. The map is turned as a visitor does it, by a drag with
  the Command key.
- Trains, stations and lines are searched at the time of filming, so two takes may show different ones.

## What is checked

Beside the clips, `checks/` holds a report for each clip with a sheet of sixteen pictures and a sheet of every click (just
before, just after, at the full ring, and after it). The exit code is 1 when a clip has a fault:

- the pointer jumps, the picture stands still in the middle of a move, the map stutters in a turn or a zoom, or the whole
  picture changes without a click;
- the page logs an error, shows a loading text, or the clip has the wrong length, size or format;
- the page holds the neutral cause of rule 1 (`docs/signals.md`). The app may show it, a lasting clip that names a train
  and a time may not. It is looked for in every language of the interface, all through a take and once more after its
  last picture; a page that cannot be read fails the take. The station clips go to the next station when a board holds
  it, the platform clips to the next train. Nothing of such a take is kept, and the report names no station or train.

The sheets are for a person: look at them before a clip is used.

- The replay begins again at its first minute when it reaches the last one. A take that runs over that moment shows Loading
  trains: film it again.
- The assistant's answer was recorded at 17:46. Film clip 12 after that time of the replay, so that the answer and the map
  agree.
- The weather warnings of clip 13 lie over the German Bight on that afternoon and evening.
- Clips 01 and 17 need an ICE that stands in a big station on its way for a minute or two and has its place on the map for
  itself. When none does, they end with an error: try again a few minutes later.
- The journey of clip 07 is searched for the map time. Late in the evening a search may end in a night of waiting, so film
  it before 18:45.
- The API answers a limited number of questions a minute, so leave a minute between takes that search for trains.

`node --test scripts/demo/*.test.mjs scripts/pictures/*.test.mjs` checks the moves, the measurements, the encoding and the
guard, without a browser and without the world.
