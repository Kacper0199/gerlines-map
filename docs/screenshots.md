# Screenshots

How the pictures of the README and the docs are taken, what they show and which licences they carry. The scripts are in
`scripts/screenshots/`. They drive Chromium through the repository's Playwright against the local world and never touch a
public site.

**Every picture of the app shows recorded data of 13 November 2026**, replayed as if live. The time dock in the picture
says so, with the time and the day. Say the same wherever a picture is used.

## Take them again

```bash
pnpm world:up                                       # docs/runbooks/world.md
node scripts/screenshots/capture.mjs                # the still pictures, as PNG at twice the pixel density
node scripts/screenshots/animations.mjs             # the four pictures that start by themselves
pnpm --filter @gerlines/trainforge build            # the train models
pnpm --filter @gerlines/trainforge preview          # serves them, keep it running
node scripts/screenshots/models.mjs                 # the renders of the models
node scripts/screenshots/publish.mjs                # WebP files into docs/images
node --test scripts/screenshots/*.test.mjs scripts/pictures/*.test.mjs
```

| Option | Scripts | Default | Meaning |
| --- | --- | --- | --- |
| `--only a,b` | all | everything | file names without ending; `capture`, `models` and `publish` also take the start of a name; a part that names nothing is an error |
| `--base` | capture, animations | `http://127.0.0.1:5950` | the web server of the world; only an address of this machine is accepted |
| `--base` | models | `http://127.0.0.1:5173` | the model preview, also only on this machine |
| `--out` | capture, animations, models | `raw/screenshots/docs` | where the PNG files go (git-ignored) |
| `--from`, `--to` | publish | `raw/screenshots/docs`, `docs/images` | where the PNG files are and where the WebP files go |
| `--scale` | capture | `2` | pixel density |
| `--step` | animations | `both` | `film` takes only the frames, `encode` only makes the WebP files of frames taken before, `both` deletes its frames at the end |
| `--quality` | animations | `70`, or what the animation names | WebP quality |

`ffmpeg` with `libwebp` and `img2webp` (part of libwebp) must be on `PATH`. `SHOTS_CHROMIUM` names another Chromium than the one Playwright installed.

- `shots.mjs` says what each picture shows, `stage.mjs` opens the page and waits for it, `animations.mjs` and `models.mjs`
  hold their own lists. To add a picture, add a row there, then to the table below and to `REUSE.toml`; the test
  compares the three with the folder.
- Each picture gets a fresh browser context, so no theme or language of one reaches the next. `capture.mjs` prints one
  JSON line per picture with the map time and any console error, and ends with 1 when one failed.
- A picture is refused while the page says that something is loading, and whenever the page holds the neutral cause of
  rule 1 in [signals.md](signals.md), in any language of the interface. The app may show it, a lasting picture with a
  train, a place and a time may not. Take another train or station then. An animation that is refused leaves no frames.
- The frames of an animation go into a new folder `<out>/<name>`. One that is there already is refused, never emptied:
  delete it yourself when its frames are no longer needed.
- The trains are chosen when the picture is taken (`pickTrain`): the first running one that fits, with realtime and more
  than four minutes to its next stop. The same script at another time of the replay shows another train.
- The assistant's answer was recorded at 17:46. Take `assistant` just after that time of the replay, so that the answer
  and the map agree.
- The animations are stepped, not filmed: `window.gerlinesStep` (with `?probe=1` on the development server) moves the map's
  clock by one frame, then the page is photographed. They play evenly however slow the machine is.
- The 3D pictures of Köln Hbf and `zoom-levels` raise the zoom and pitch limits of the map in the page (`freeCamera`). The
  close-ups use the app's own Follow camera, turned with a right drag and brought closer with the wheel.

## Photographing one train (dev only)

`window.gerlinesStore` (the app store, to read the route stops and the profile in a check) is installed in the same place, under
`import.meta.env.DEV`, and a test (`apps/web/test/production-bundle.test.ts`) fails when a production bundle of `MapView`
contains it or `gerlinesCheck`. `gerlinesMap` and `gerlinesLive` stay behind `?probe`.

For a visual review of a train's cars and livery the dev server has `window.gerlinesCheck.showTrain(trip, view)`
(`apps/web/src/map/check-hook.ts`, installed in `MapView.tsx` under `import.meta.env.DEV`, so it is not in any
production build and not behind `?probe`). It works without the detail API and does what the card's Follow does, but
from the trip key:

1. Start a replay and the dev server (`pnpm --filter @gerlines/web dev --port <port>` with the live proxy pointed at the
   replay, as in [development.md](development.md)); the forge build must exist (`pnpm --filter @gerlines/trainforge build`).
2. Find a trip alive at the replay time: `node apps/web/scripts/find-trips.ts data/live/<run> --series 422 --operator nrw
   --line '^S1$' --sequence <keyframe near the replay time>` prints key, line, train number, series, operator, units and
   category of each match (no `--sequence`: the newest keyframe of the run, where most trips of the hour have ended).
3. In the browser session (`playwright-cli -s=<name> run-code`), call the hook and then take the picture:

   ```js
   await page.evaluate(() => window.gerlinesCheck.showTrain(25279342, { zoom: 17, pitch: 0, bearing: 0 }));
   ```

   `view` is `{ zoom = 17, pitch = 0, bearing = 0, timeoutMs = 15000, release = false }`; the selected train's roof band is
   drawn amber, so pass `release: true` to drop the selection after framing (the band then shows the colour mode, follow
   ends and the train drifts out of the view within seconds, so take the picture at once); pitch above 0 needs the Terrain style with 3D
   terrain. The call selects the train again (so the camera flies even when it was selected before), follows it, waits
   for the flight to end, jumps to the view and returns `{ found, key, lon, lat, zoom, cars }` after the 0.3 s blend.
   `cars` is `drawn` (cars on screen), `placed` (cars placed, a mesh still loading) or `chevron`; `found: false` means
   the train never appeared in a frame (its trip ended or is not in the replay). A train is a chevron at z17 while it
   waits at its first stop or has not yet moved one consist length (ADR-0012), so a `chevron` result there is the rule
   and not a missing model.
4. Clip the screenshot around the viewport centre, where follow keeps the train.

## Licences of what a screenshot shows

A screenshot of the map is a produced work of several sources. Keep the attribution box visible in every map shot,
never crop it out, and annotate committed images in `REUSE.toml`.

| Layer in the image | Source | What the image needs |
| --- | --- | --- |
| Basemap vectors (roads, places, water, landuse) | OpenStreetMap via OpenFreeMap tiles, OpenMapTiles schema | "© OpenStreetMap contributors" (ODbL produced work), OpenFreeMap and OpenMapTiles credit |
| Map style | GerLines style built on OpenFreeMap and Positron work | covered by the style annotation in `REUSE.toml` (AGPL-3.0, MIT, BSD-3-Clause, CC BY 4.0) |
| Satellite imagery | VersaTiles: orthophotos of the Land survey offices, modified Copernicus Sentinel data | credit each provider as the attribution box does |
| Terrain and hillshade | Mapterhorn | CC BY 4.0 and the source licences from mapterhorn.com/attribution |
| Germany mask, Länder borders | BKG VG250 | DL-DE BY 2.0 "© BKG (2026) dl-de/by-2-0 (Daten verändert)" |
| Trains and timetable text | DELFI through Transitous, the traines mirror and gtfs.de | CC BY 4.0 (timetable) and CC BY-SA 4.0 (realtime): images with trains are CC BY-SA 4.0 AND ODbL-1.0 |
| Vehicle photos, operator logos | Wikimedia Commons, operators | the photo credit must stay in the image, and logos stay out of the README hero (trademarks) |

Images for the repository are WebP without metadata: stills 2160 pixels wide, animations at most 8 MB each, the
folder at most 45 MB. The PNG files of a run stay in `raw/`.

## Pictures in docs/images

Map time is the time of the recorded day, 13 November 2026, when the picture was taken. Each map picture keeps its credit line.

Pictures that start by themselves:

| File | What it shows | Theme, language |
| --- | --- | --- |
| `timelapse-germany.webp` | the morning from 03:33 to 07:32 in the playback, one minute of the day per frame | dark, EN |
| `zoom-levels.webp` | one zoom from the whole country into Köln Hbf: dots, arrows with line labels, 3D cars | dark, EN |
| `select-flight.webp` | a train is selected: the camera flies to it and the route ahead is drawn, then Follow brings the camera down to its 3D cars | dark, EN |
| `cars-3d.webp` | Follow with the view Around: the camera circles a moving ICE drawn as 3D cars | light, EN |

Still pictures:

| File | What it shows | Map time | Theme, language |
| --- | --- | --- | --- |
| `overview-dark.webp` | the whole country, trains coloured by category, with the counts | 18:31 | dark, EN |
| `overview-light.webp` | the same view | 18:32 | light, DE |
| `search.webp` | places and stations found while typing | 18:32 | dark, EN |
| `selected-train-route.webp` | ICE 70 with the rest of its route to Hamburg Hbf | 18:32 | dark, EN |
| `train-card-german.webp` | the card of ICE 7: delay, cancelled stops, speed, next stop, delay reason | 18:32 | dark, DE |
| `train-vehicle.webp` | the vehicle section of the same card, with an ICE 4 as a possible vehicle, its photo and credit | 18:32 | dark, EN |
| `follow-camera.webp` | Follow with the view Behind, over the satellite images | 18:32 | satellite, EN |
| `station-card-german.webp` | the departures of München Hbf | 18:33 | light, DE |
| `hall-display.webp` | the full-screen board of Nürnberg Hbf | 18:51 | dark, EN |
| `lines-explorer.webp` | the lines of the day by category | 18:35 | dark, EN |
| `line-view.webp` | the S 8 in München from the side, with bars for time lost and made up on each section | 18:35 | dark, EN |
| `journey-planner.webp` | a journey from Köln Hbf to München Hbf with one change | 18:35 | dark, EN |
| `reach-frankfurt.webp` | the stations a train journey from Frankfurt (Main) Hbf reaches within six hours | 18:35 | dark, EN |
| `playback-light.webp` | the playback at 07:30 with the ruler of the day | 07:30 | light, EN |
| `statistics.webp` | punctuality in Germany for the stops planned before 18:00 | 18:36 | dark, EN |
| `outlook.webp` | the outlook for 1 November 2026 with its range, not the day on the map | 18:36 | dark, EN |
| `track-record.webp` | on which days the forecast range held, and the checks of each forecast | 18:36 | light, EN |
| `assistant.webp` | an answer recorded at 17:46 that shows a train on the map | 18:33 | dark, EN |
| `weather-warnings.webp` | weather warnings in force, as areas under the trains | 18:54 | dark, EN |
| `weather-now.webp` | air temperature at measuring sites | 18:54 | light, EN |
| `delay-mode-frankfurt.webp` | trains around Frankfurt coloured by delay | 18:54 | dark, EN |
| `operator-mode.webp` | the whole country, trains coloured by operator group | 18:54 | dark, EN |
| `land-focus-polish.webp` | focus on Bavaria | 18:55 | dark, PL |
| `satellite-koeln.webp` | Köln Hbf and the Hohenzollern bridge with 3D trains | 18:11 | satellite, EN |
| `terrain-moselle.webp` | the Moselle valley at Cochem with 3D relief and three trains | 18:20 | terrain, EN |
| `cars-koeln-hbf.webp` | trains as 3D cars on their tracks at Köln Hbf | 18:55 | dark, EN |
| `cars-closeup-1.webp` | ICE 6 after Kassel Wilhelmshöhe as 3D cars, the Follow camera turned to its nose | 15:19 | dark, EN |
| `cars-closeup-2.webp` | MEX16 and an S 1 at Esslingen (N) as 3D cars | 15:19 | light, EN |
| `cars-closeup-3.webp` | an S 41 and an S 42 at Berlin Hohenzollerndamm as 3D cars | 18:00 | satellite, EN |
| `phones.webp` | four phone layouts side by side: the country, a train, a station board, a line | 18:59 | dark and light, EN and DE |

Renders of the train models in the model preview, without a map or timetable data:

| File | Model |
| --- | --- |
| `model-ice1-401.webp`, `model-ice3-403.webp`, `model-ice3neo-408.webp`, `model-ice4.webp`, `model-ice-t-411.webp` | ICE 1, ICE 3, ICE 3neo, ICE 4 with twelve cars, ICE T |
| `model-intercity-2.webp`, `model-flixtrain.webp`, `model-tgv-euroduplex.webp`, `model-sbb-giruno.webp` | Intercity 2, FlixTrain, TGV Euroduplex, Giruno of SBB |
| `model-doppelstock-146.webp`, `model-talent2.webp`, `model-regioswinger-612.webp` | class 146 with double-deck coaches, Talent 2, RegioSwinger |
| `model-flirt-428-db.webp`, `model-flirt-vlexx.webp`, `model-flirt-xl-hannover.webp` | FLIRT 3 of DB Regio and in vlexx colours, FLIRT 3 XL of the S-Bahn Hannover |
| `model-mireo-463-bwegt.webp`, `model-mireo-arverio.webp`, `model-regioshuttle-650-erfurter.webp` | Mireo in bwegt and Arverio colours, Regio-Shuttle in Erfurter Bahn colours |
| `model-sbahn-423.webp`, `model-sbahn-422-vrr.webp`, `model-sbahn-berlin-481.webp`, `model-sbahn-hamburg-490.webp` | S-Bahn classes 423, 422 in the VRR design, 481 in Berlin, 490 in Hamburg |
| `model-lineup.webp` | nine regional trains from the side at one scale |

The renders carry the lettering and logos the livery rules give a train. Those are trademarks of their owners and only
describe the train (see the notice in the README). The preview draws a logo with every livery, while the map hides it for
operators outside the group it belongs to.
