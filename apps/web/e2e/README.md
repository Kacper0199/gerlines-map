# End-to-end and visual regression suite (WP-9.3)

`pnpm --filter @gerlines/web e2e` builds the web app (without 3D car models) and runs Playwright against it. It needs
no database, router, network or the private `data/` folder.

| Project | Viewport | Specs |
| --- | --- | --- |
| phone | 390x844 | select, shell, visual, sheet, glass, axe, overlap, panels, station, lines, outlook, transitions, resilience, flows-edge |
| tablet-portrait | 834x1194 | select, visual, glass, axe, overlap, panels, station, lines, outlook, transitions |
| tablet-landscape | 1194x834 | select |
| desktop | 1440x900 | select, shell, visual, glass, axe, overlap, panels, station, lines, outlook, transitions, resilience, flows-edge, keyboard, vehicle, deep-link, journeys, modes, profile, terrain, camera, copy, motion |
| large | 2560x1440 | select |

## What it runs against

One origin, `e2e/server/fixture-server.ts` (port 8818, `E2E_PORT`), serves the production build, the live objects, the
API answers and the basemap from `e2e/fixture/data`. `GET /__e2e/info` names the `dist` it serves (the fixture checks it,
so a stale server of another worktree fails the test) and `GET /__e2e/unmatched` lists the requests it had no answer for
(a missing glyph range or API route fails the test; a tile outside the extract only adds an annotation, since a wide window asks for tiles beyond it).

| Part | Content | Source |
| --- | --- | --- |
| `live/` | one keyframe of the trains within 20 km of Frankfurt (plus two long-distance trips), its head and their shape packs, replay of 2026-10-25T15:00:02Z | `services/live` render, cut by `fixture/build-live.ts` |
| `api/trains`, `api/keys` | train details of three of those trains and the key lookups | `services/live` detail render on the replay database, paired by `fixture/build-details.ts` |
| `api/search` | the search answers for the Land test | our API run in process, `fixture/build-search.ts` |
| `basemap/` | OpenFreeMap vector tiles (z4 to z6 Germany, z10 to z12 Frankfurt) and the glyphs of Noto Sans Regular and Bold (station names, weather values) | `fixture/build-basemap.ts` |

`server/invented.ts` answers what no recording holds, with obviously made-up data: Musterstadt Hbf (its board, warnings,
weather, forecast, causes, lifts, statistics, reach), the map's station, warning, weather and works layers, one method
that failed, the list of
rendered hours (none can be played), the assistant's capabilities and two example streams of the contract package. Each
answer is parsed by the API's schema when it is sent. Two parts are not invented: one board row opens the recorded
regional train, and the network statistics and outlooks are the fixtures of `src/stats` and `src/outlook`. It holds no notice that involves
persons, and must not.

`tests/axe.spec.ts` runs axe-core in the rendered page, contrast and target size included, on every panel in both
themes. Where axe cannot compute a contrast (text over the map or a translucent surface) it reports it as incomplete,
which the test does not count.

`tests/overlap.spec.ts` audits text in all nine languages, switched in place through the probe
`window.gerlines.language` (`support/text-collisions.ts`): two texts whose glyphs cover each other, a text running out of
the side of its box, a text cut off by hidden overflow unless the nearest clipping or interactive box names exactly that
text, and a row that does not wrap or a scroller that is wider inside than outside. Always on, on the phone and the
desktop in dark: statistics (every ranking column sorted in every language, each head in its cell, 4 px clear of what
the head before it shows, no column changing width), a train, a line, the planner and a station opened from the
assistant. `E2E_COLLISIONS=1` runs the full sweep: every view of `support/views.ts` plus the settings and language menus
on the phone, the tablet and the desktop, dark and light. `E2E_COLLISIONS_OUT=<folder>` writes every collision as JSON.

`server/faults.ts` holds the fault switches of `tests/resilience.spec.ts`. `GET /__e2e/fault?<switches>` sets the faults
of the key in the request's `x-e2e-fault` header (the spec sends its test id, repeat and retry, so no other test is
touched; the live worker's reads carry the header too): `head=503` or `head=stall` with `for=<ms>`, `keyframe=empty`,
and `delay=<ms>&paths=<prefix>,<prefix>` for API reads. The same address with no switch clears them. Those pages run the
replay at speed 1, so the head is read every second; `?stale=<seconds>` shortens the 180 s after which a head that stopped moving makes the
data stale; it is read only by the end-to-end build (`VITE_E2E_BUILD=1`, set by `pnpm e2e` and the CI job) and in
development, never from a link to a production build.

`server/invented-places.ts` also holds the longest names of `tests/flows-edge.spec.ts`: a station of 60 characters with
the answers of Musterstadt Hbf, trains to a place as long, and RE 98 of an operator of 61 characters.

`server/invented-lines.ts` holds two made-up lines (RE 99 with a track and figures, S 99 without) and the lists of the
pickers; `server/invented-places.ts` the places and times they share.

`tests/vehicle.spec.ts` draws the vehicle stage with the models of `tools/trainforge/dist`. Where the forge has not
built them, as in the CI job, that test is skipped and the one without models still runs.

`fixture/rebuild.sh` holds the literal commands and the input versions. Licences are in `REUSE.toml`.

Test doubles, not recordings: the station records, the earlier page and the 75 minutes of delay of the journeys test,
the vehicle of the vehicle test, and the stats answers (503). Everything else under `api/` is a recorded answer of our own API.

## How the page is frozen and kept hermetic

- A page opens with `?probe=1&replay=0.0001&tier=high`. The live worker's clock cannot be mocked from the page, so the
  replay clock at 0.0001 plan seconds per second freezes the trains, and `page.clock.setFixedTime` freezes the page's
  own clock. `tier=high` (a `?probe` override of the GPU classifier) gives every machine the same app state; without
  it the software GL of a CI runner counts as a low tier and turns relief and buildings off.
- The build leaves the 3D car models out (`GERLINES_TRAIN_MODELS=off`), so cars are drawn the same wherever the suite
  runs, and carries the stepping hook (`GERLINES_E2E_HOOKS=on`; `pnpm e2e` and the CI build set both). A build without
  the hook fails the stepped flows with a message that names the switch; a production build leaves it out.
- Stepped frames (`gerlinesStep`, `support/pace.ts`): the motion flows hold the display's own beat and move the map's
  motion clock and the live worker's clock on by one frame of a 30 Hz display per step, waiting for the worker's
  answers between steps. Each step runs the map's frame loop as the display would and returns the camera and the
  selected train it hands the renderer, so a slow renderer makes a run slower, never different.
- Requests to other hosts are routed to the fixture or fail the test; Chromium is started with a proxy at a dead port
  (bypass for 127.0.0.1), so anything that is not routed, a worker's request included, fails loudly. WebSockets are
  refused and recorded. A console error fails a test.

The camera flows (`tests/camera.spec.ts`, and one on the phone in `tests/sheet.spec.ts`) switch reduced motion off for
themselves. Two of them open the page with `replay=2` so the trains run: the fixture's fastest train makes 31 m/s by
the plan and so 60 m/s and more on the map, which is what a wheel that zooms in on a fast train has to keep up with.
A train picked there has no recorded detail, so those two flows tolerate its 404. What Follow does is read from
`gerlinesLive.follow()` (the view and the zoom it is heading for) and from the camera having set off, not from the
springs having arrived: under software GL a frame takes a third of a second and the rig steps at most 100 ms a frame,
so an arrival takes three times as long as on a GPU.

Limits: every page is a replay, so the production live path (push notices, polling, the "Live" state) is not covered;
satellite and terrain tiles are not in the fixture (404); device scale 2 and 3, touch gestures and VoiceOver are not
covered; reduced motion is on (the signature fly is a cut).

## Another Chromium

`E2E_CHROMIUM=<path of chrome-headless-shell>` runs the suite with a browser other than the one `@playwright/test` downloads.

## Running like the CI runner

The CI runner has two cores and no GPU, so Chromium draws WebGL with SwiftShader. Locally: `E2E_SOFTWARE_GL=1` forces it
(`--use-gl=angle --use-angle=swiftshader`), `E2E_WORKERS` sets the workers (1 in CI, 2 locally), `E2E_CPU_THROTTLE=4` throttles the
page's main thread, `E2E_FULL_MAP=1` turns the lean basemap off, and `E2E_STYLE_PAIRS=1` makes `style-switch.spec.ts`
walk all 20 ordered pairs of the map styles instead of the switches into and out of Terrain. On Apple silicon `taskpolicy -b` in front of the
command keeps the whole run on the two efficiency cores, which gave the CI run times (a shell test 26 to 34 s, as in CI).

The flow specs run on a lean basemap (`leanMap`, on by default): vector tiles are answered empty and the national mask and
outline with no features, because the software GL draws about 7 frames a second at 1440x900 with the full basemap and the
page redraws all the time (0.6 against 2.7 frames a second on the efficiency cores). Only the page shots in `visual.spec.ts` use the real basemap.

## Visual baselines

Linux only, made in the Playwright container image the CI job runs in (lossless WebP). Fonts and the software GL differ
between macOS and Linux, so no macOS baseline is committed and on macOS the screenshot assertions are ignored. All shots
are in `tests/visual.spec.ts`, one folder per component and per map view, so a change to one component changes only the
files of its folder:

```
tests/__screenshots__/component/<component>/<state>-<theme>-<lang>-<viewport>-linux.webp
tests/__screenshots__/page/<view>/<theme>-<lang>-<viewport>-linux.webp
```

- Component shots: each part of the shell alone, taken of its element with the map hidden by `support/hide-map.css`.
  `COMPONENTS` in `support/shots.ts` names each component by the selector of its outer element. A component that
  holds another one with baselines of its own shows it as a magenta mask (the phone search card masks the layers
  button), so the inner one's change stays in its own folder. The states: `idle` (the page as it opens), `results`
  (the search card with the answer for Bayern, in English only, the language of the recorded search answers), `delay`
  (the colour key on the phone, the open legend card on the desktop), `empty` (the journey planner before a search),
  `dwelling` (the card of the regional train standing at Frankfurt Süd). The states after `idle` are taken on the
  phone and desktop shells; the tablet shows the desktop shell and keeps its `idle` shots (the folded style card, the
  collapsed legend). The looks: dark in English and light in German, the longest copy. A shot may differ from its
  baseline in at most 50 pixels, each by at most `threshold` 0.05, and the config's `maxDiffPixelRatio` 0.004 applies
  as well, so the limit is the smaller of 50 pixels and 0.4 % of the shot: 7 pixels for the 44 px layers button, 13
  for the zoom controls, 50 for every card. The smaller bound for small parts is kept on purpose.
- Page shots: the map alone, every element of the shell hidden by `support/hide-chrome.css`, with the real basemap: the
  national overview (dark, English) and Frankfurt at zoom 12 (light, German), compared with `maxDiffPixelRatio` 0.004
  and `threshold` 0.2 (software GL varies). They change with the basemap, the drawing of the trains or the camera, not
  with a card.
- The arrangement, without pixels (`support/layout.ts`), in every state of the component tests and on macOS too:
  every visible element and every run of text outside the map lies inside a component that has baselines (a new part
  of the shell without shots fails, and so does text that overflows its card), and the components lie inside the
  window, apart, above the map (the element at their centre is their own), at the window edges `LAYOUTS` names for the
  viewport and, in each of its `stacks`, in order with the gap DESIGN.md gives (8 px on the phone, 12 px wider).
  Covering is about drawing: a component that lets clicks through (`pointer-events: none`) is tested as if it took
  them. A part drawn outside its component's box (a badge, a handle above a sheet) fails the coverage check: point the
  component's selector at the element that encloses the part, or give the part its own entry in `COMPONENTS`.

Shots are taken only in `visual.spec.ts`: the workflow's baseline run runs that spec alone and a baseline's path does
not name its spec, so `expectComponent` and `expectPage` refuse to run anywhere else.

A component whose size sets the room of another one changes that one's shots too:

- The desktop train card fills the left column, which starts below the search card and ends above the live bar, so a
  taller search card or live bar changes its shots.
- The phone sheet of the planner stops below the search card, so a taller search card changes the planner's phone
  shots.
- The right column walks a fit ladder (DESIGN.md, Layout): the room it has, which the zoom controls bound from below,
  and the heights of the language switch and the style card decide whether the style card folds and the legend
  collapses, so a size change there can change the style picker's and the legend card's shots.

What no shot shows any more, since the page shots hide the shell:

- How a card looks over the map behind it (a translucent surface needs shots over a fixed map backdrop).
- The cards' shadows: an element shot cuts them off at the card's edge.
- The cards in the Frankfurt view in German (the light German cards are shot at the national view), and the live bar's
  stage line at city zoom (its text has a unit test in `src/components/shell/shell.test.tsx`).

### Refreshing the baselines of one component

1. Delete its folder (or the files of one state), `git rm -r apps/web/e2e/tests/__screenshots__/component/<component>`,
   commit and push the branch, and wait until the workflow run of that push has ended: a run started by hand on the
   same branch cancels a run that is still going.
2. Run the CI workflow on that branch by hand with `update-e2e-baselines`. The visual spec runs with
   `--update-snapshots=missing`: it writes the deleted files, compares the others, and uploads every `-linux.webp` file
   as the artifacts `e2e-baselines-linux-<shard>`.
3. Download them with `gh run download <run id> -p 'e2e-baselines-linux-*'`. Each artifact's root is
   `__screenshots__/`, and a component's files can be in several artifacts (Playwright's `--shard` splits the visual
   spec by viewport), so copy the component's folder from each artifact into
   `apps/web/e2e/tests/__screenshots__/`, look at each image and commit them as `test(e2e): baselines for
   <component>`. The other files of the artifacts are the committed ones, so `git status` shows only that folder.

There is no checked way to make the Linux baselines on this machine. What is known: the CI job runs the suite in
`mcr.microsoft.com/playwright:v1.65.0-noble` and installs pnpm and the dependencies inside that container, while a
macOS checkout's `node_modules` hold macOS builds.

To see on macOS which baselines a change touches before the CI run: write macOS baselines on the commit before it
(`E2E_LOCAL_BASELINES=1 E2E_SOFTWARE_GL=1 pnpm --filter @gerlines/web exec playwright test e2e/tests/visual.spec.ts
--update-snapshots=all` after `GERLINES_TRAIN_MODELS=off pnpm --filter @gerlines/web build`), then build the change
and run the same command with `--update-snapshots=changed`: it rewrites exactly the `-darwin.webp` files whose
comparison fails. Git ignores them. Restore them (run it again on the commit before) before the next change.

### Adding a component or a state

Add the component's selector to `COMPONENTS`, its window edges to `LAYOUTS` when the page shows it as it opens, its
place in a stack when it follows another component, and an `expectComponent` call in `visual.spec.ts` where the test
reaches the state. A component that replaces another one deletes the old folder in the same commit. Then make its
baselines as above.

## Stack scripts

`playback.mjs` and `terrain.mjs` need a rendered playback window and elevation tiles, so they stay as `playwright-cli`
scripts against the full stack (`docs/screenshots.md`).

`text-collisions.mjs <out.js> [css scope ...]` writes the collision audit of `overlap.spec.ts` as a `playwright-cli
run-code` script for whatever screen a browser shows (a dev server or the full stack with `?probe=1`): it prints one line
per collision and language and leaves the page in the language it found.

CI timeouts are four times the local ones (test 240 s, expect 60 s): on the efficiency-core emulation a page boot takes
12 to 18 s, a settle 5 to 50 s and a click 6 to 30 s, and the journeys test loads the page five times.

CI runs the suite in four parts, one runner each. `E2E_PART=<index>/<total>` makes the config keep only the specs of that
part (`support/parts.ts`): each spec on each viewport goes, the longest first, to the part with the least time so far,
by the runner seconds in `CI_SECONDS`. Playwright's own `--shard` cuts by the count of tests, which left the quick panel
tests of the phone and tablet in one shard (18 minutes) and the long desktop flows in the other (35 minutes, past the
32 minute step limit). A new spec counts as two minutes until its time from the first CI run is added there;
`test/e2e-parts.test.ts` checks that every spec is in exactly one part and each part plans under 20 minutes.
