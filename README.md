# GerLines

A live 3D map of every passenger train in Germany. Trains move along the real track, computed from the national
timetable and realtime delays. Click one to see where it is going, how late it is, what kind of vehicle it probably
is and where each number comes from.

Around the map there are station boards, a view of every line, a journey planner, weather and official warnings, the
playback of past hours, punctuality statistics, outlooks that show how often they were right, and an assistant that
answers from the same data. The interface is in nine languages.

GerLines is non-commercial and open source (AGPL-3.0-or-later). It is under active development. There is no public
website yet: it runs on a development machine and replays a recorded day.

![Train traffic in Germany on a Friday morning, every dot a train on its own track](docs/images/timelapse-germany.webp)

The morning of 13 November 2026 from 03:33 to 07:32, one minute of the day per frame: the country fills from 107
running trains to 3,051.

[See it move](#see-it-move) · [Pictures](#pictures) · [How it works](#how-it-works) · [Data sources](#data-sources) ·
[Quick start](#quick-start) · [Status and limits](#status-and-limits) · [Next steps](#next-steps)

## See it move

The clips are silent and play on this page. They show recorded data of 13 November 2026, replayed as if it were live, and
not the trains of today. The clock in the picture is the clock of the recording.

### The map and its trains

<table>
<tr>
<td width="50%" valign="top">

**From the whole country into one station**

https://github.com/user-attachments/assets/ddb6a106-9722-4283-a18a-f4d637c3a137

One zoom goes from the trains of the whole country down to Nürnberg Hbf at 18:31, where a click on ICE 1601 tilts
the map and the camera turns while the 3D train leaves its platform.

</td>
<td width="50%" valign="top">

**Pick a train**

https://github.com/user-attachments/assets/206b233e-0595-4dab-b33c-b40b63359252

A click on ICE 147 west of Berlin at 18:34 flies to it and draws its route. The card shows its stops, its delay, a
3D model of the ICE 3neo and a photo.

</td>
</tr>
<tr>
<td width="50%" valign="top">

**Follow it**

https://github.com/user-attachments/assets/8089ab14-851f-4b3f-9df4-ef5793435b7c

Follow rides behind ICE 147 near Bremen at 15:54, then the camera swings beside it and closes in on its nose, over
satellite images.

</td>
<td width="50%" valign="top">

**3D trains up close**

https://github.com/user-attachments/assets/9e96642f-403d-4526-8881-ff2143b51841

ICE 519 at its platform in Stuttgart Hbf at 16:15, circled by the camera between two regional trains, over satellite
images.

</td>
</tr>
</table>

### Stations, lines and journeys

<table>
<tr>
<td width="50%" valign="top">

**Station boards**

https://github.com/user-attachments/assets/0f240e9a-5ad3-4b85-9723-b58504f06888

München Hbf is picked from the list of stations at 15:39, its departures scroll by, and the full-screen board flips
into place.

</td>
<td width="50%" valign="top">

**Every line**

https://github.com/user-attachments/assets/ed407f8d-f95f-4d2c-b683-99d9e9fe5d82

The lines explorer finds the S 8 in München at 18:47, the map lays the line out on its side, and bars show where its
trains lose and make up time.

</td>
</tr>
<tr>
<td width="50%" valign="top">

**Search**

https://github.com/user-attachments/assets/446ce693-a2f3-494e-9256-8b15e79e388c

A few letters find Heidelberg Hbf and its departures, and a train number finds ICE 628 on its way to Düsseldorf, at
15:43.

</td>
<td width="50%" valign="top">

**Journey planner**

https://github.com/user-attachments/assets/fccf3eaf-f5e5-4a71-be1c-853ab3be7dee

A journey from Köln Hbf to München Hbf at 18:34, with its trains, its change and its way on the map. A second one is
marked because its change is too short.

</td>
</tr>
<tr>
<td width="50%" valign="top">

**How far from here**

https://github.com/user-attachments/assets/14633eac-7292-4c58-80ad-4e2e9528b658

From Kassel-Wilhelmshöhe at 15:08 the slider goes from 51 stations within one hour to 5,163 within six.

</td>
<td width="50%" valign="top">

**Play back the day**

https://github.com/user-attachments/assets/69dccb8e-c18a-4fa2-8eb1-c5e7b3599900

The ruler of the day shows how many trains ran and how many were late. A click on the morning plays 07:28 around
Frankfurt at 60 times the speed.

</td>
</tr>
</table>

### Numbers, forecasts and questions

<table>
<tr>
<td width="50%" valign="top">

**Statistics**

https://github.com/user-attachments/assets/1d2a5678-d172-45ea-9651-e1d2663cc86d

The punctuality of the day for Germany at 16:00, by hour, by kind of train and over twelve months, then the same for
Bavaria.

</td>
<td width="50%" valign="top">

**Outlook and track record**

https://github.com/user-attachments/assets/f4d9e7e6-327a-4d3a-9913-78ec475056a9

The forecast for the network with its range, the chance that a transfer holds for a chosen number of minutes, and
the record of what the forecasts got right and wrong.

</td>
</tr>
<tr>
<td width="50%" valign="top">

**Ask the assistant**

https://github.com/user-attachments/assets/29790c73-1524-4f4a-8d6b-c57db4f79b3c

A typed question gets a recorded answer at 17:49: the map moves to ICE 788, and a press on a number shows where it
comes from.

</td>
<td width="50%" valign="top">

**Weather and warnings**

https://github.com/user-attachments/assets/f4a9479a-2a96-4a6d-9e94-a952da994d2e

Warnings of the Deutscher Wetterdienst at 18:22 on both coasts and in the south, the one for the German Bight
opened, then temperature and gusts at the weather stations.

</td>
</tr>
</table>

### Styles and languages

<table>
<tr>
<td width="50%" valign="top">

**Four map styles**

https://github.com/user-attachments/assets/513bbbb3-d22b-4487-846b-5d7736d3d185

The Rhine gorge at the Loreley at 15:02 in the four map styles, dark, satellite, light and terrain, and a turn over
its relief.

</td>
<td width="50%" valign="top">

**Three ways to colour trains**

https://github.com/user-attachments/assets/1c65107d-ef6e-49ed-be91-2fe52fd92516

The legend hides S-Bahn and RB trains and brings them back, then the trains take the colours of their operators and
of their delay.

</td>
</tr>
<tr>
<td width="50%" valign="top">

**One Land, nine languages**

https://github.com/user-attachments/assets/ae179806-86ac-4f9c-81f4-d198b7d08d63

A search for Bavaria brings the map to that state, and the interface changes to German and to Polish.

</td>
<td width="50%"></td>
</tr>
</table>

### On the phone

<table>
<tr>
<td width="50%" valign="top">

**A train on the phone**

https://github.com/user-attachments/assets/e4527d43-bb99-46ce-bed0-d87c611758ef

A tap on ICE 1556 opens its card at 15:45, and Follow and Around bring the camera close to its cars.

</td>
<td width="50%" valign="top">

**A station on the phone**

https://github.com/user-attachments/assets/870d5a95-1c05-4a6c-9321-034f62ba6c55

A search for Hamburg Hbf opens its departures at 15:40, and the sheet grows to the full board.

</td>
</tr>
</table>

## Pictures

They come from the same recorded day.

<table>
<tr>
<td width="50%" valign="top">

![All of Germany in the light style, in German](docs/images/overview-light.webp)

All of Germany at 18:32 in the light style and in German.

</td>
<td width="50%" valign="top">

![The vehicle section of a train card](docs/images/train-vehicle.webp)

The vehicle section of the card of ICE 7: an ICE 4, the typical vehicle of this service and marked as possible, as a
model and as a photo with its credit.

</td>
</tr>
<tr>
<td width="50%" valign="top">

![The camera behind ICE 7](docs/images/follow-camera.webp)

Follow with the view Behind at 18:32: the camera rides behind ICE 7, drawn as 3D cars over the satellite images
between Offenburg and Freiburg.

</td>
<td width="50%" valign="top">

![The departure board of Nürnberg Hbf](docs/images/hall-display.webp)

The full-screen departure board of Nürnberg Hbf at 18:51 with delays and their causes.

</td>
</tr>
<tr>
<td width="50%" valign="top">

![A journey from Köln to München](docs/images/journey-planner.webp)

A journey from Köln to München with one change in Mannheim, drawn on the map, with the delays of both trains as
known at 18:35.

</td>
<td width="50%" valign="top">

![Travel times from Frankfurt (Main) Hbf](docs/images/reach-frankfurt.webp)

How far from here: the 4,230 stations a train journey from Frankfurt (Main) Hbf reaches within six hours when
leaving from 18:45, in bands of one hour. Planned times.

</td>
</tr>
<tr>
<td width="50%" valign="top">

![Köln Hbf on the satellite images](docs/images/satellite-koeln.webp)

Köln Hbf on the satellite images at 18:11, with an ICE as 3D cars on the curve to the Hohenzollern bridge.

</td>
<td width="50%" valign="top">

![The Moselle valley in the terrain style](docs/images/terrain-moselle.webp)

The Moselle valley at Cochem with 3D relief at 18:20, with an RE 1, an RE 11 and an RB 81.

</td>
</tr>
<tr>
<td width="50%" valign="top">

![Air temperatures on the map](docs/images/weather-now.webp)

Air temperature at measuring sites of the Deutscher Wetterdienst, light style.

</td>
<td width="50%" valign="top">

![Four phone layouts](docs/images/phones.webp)

Four phone layouts side by side at 18:59: the country, ICE 7, the board of München Hbf and the S 8.

</td>
</tr>
</table>

<details>
<summary>More pictures</summary>

<table>
<tr>
<td width="50%" valign="top">

![Zoom from the whole country into Köln Hbf](docs/images/zoom-levels.webp)

One zoom from the whole country into Köln Hbf: dots become arrows with line labels, then trains with 3D cars.

</td>
<td width="50%" valign="top">

![The camera flies to ICE 70 and follows it](docs/images/select-flight.webp)

ICE 70 is selected at 18:52: the camera flies to it and the route ahead is drawn, then Follow brings the camera down
behind its 3D cars.

</td>
</tr>
<tr>
<td width="50%" valign="top">

![All of Germany in the dark style](docs/images/overview-dark.webp)

All of Germany at 18:31 with the trains on the map coloured by category, and the counts per category.

</td>
<td width="50%" valign="top">

![ICE 70 and its route](docs/images/selected-train-route.webp)

ICE 70 to Hamburg Hbf, 25 minutes late north of Offenburg at 18:32, with the whole rest of its route drawn along the
track.

</td>
</tr>
<tr>
<td width="50%" valign="top">

![The card of ICE 7 in German](docs/images/train-card-german.webp)

The card of ICE 7 to Basel in German at 18:32: 29 minutes late, two cancelled stops, its speed, the next stop and
the delay reason.

</td>
<td width="50%" valign="top">

![The card of München Hbf in German](docs/images/station-card-german.webp)

The card of München Hbf in German and light at 18:33: departures with delays, and the next hour as dots.

</td>
</tr>
<tr>
<td width="50%" valign="top">

![The lines explorer](docs/images/lines-explorer.webp)

The lines explorer: 925 lines by category, with trips of the day and length.

</td>
<td width="50%" valign="top">

![The S 8 in München from the side](docs/images/line-view.webp)

The S 8 in München from the side, with bars for the share of runs that lose or make up time on each section.

</td>
</tr>
<tr>
<td width="50%" valign="top">

![The search field with its results](docs/images/search.webp)

The search field finds places and stations while typing, here for köln.

</td>
<td width="50%" valign="top">

![Playback of the day at 07:30](docs/images/playback-light.webp)

Playback of the same day at 07:30, with the trains and late trains of each quarter hour above the ruler.

</td>
</tr>
<tr>
<td width="50%" valign="top">

![The punctuality of Germany](docs/images/statistics.webp)

Punctuality in Germany on 13 November 2026, for the stops planned before 18:00.

</td>
<td width="50%" valign="top">

![The outlook panel](docs/images/outlook.webp)

The outlook for 1 November 2026: the expected share of punctual arrivals with its range, after what happened on the
56 days before. It is not the day on the map, and the panel says so.

</td>
</tr>
<tr>
<td width="50%" valign="top">

![The track record of the forecasts](docs/images/track-record.webp)

The track record in the light style: the forecast range held on 42 of 56 days, and which checks each forecast
passed.

</td>
<td width="50%" valign="top">

![An answer of the assistant](docs/images/assistant.webp)

The assistant answers a prepared question from a recording and shows ICE 788, the most delayed train at 17:46, on
the map. No language model runs here.

</td>
</tr>
<tr>
<td width="50%" valign="top">

![Weather warnings on the map](docs/images/weather-warnings.webp)

Weather warnings of the Deutscher Wetterdienst in force at the map's time, as areas under the trains.

</td>
<td width="50%" valign="top">

![Trains around Frankfurt in the delay colours](docs/images/delay-mode-frankfurt.webp)

Trains around Frankfurt coloured by delay.

</td>
</tr>
<tr>
<td width="50%" valign="top">

![Trains in the operator colours](docs/images/operator-mode.webp)

The trains of the whole country coloured by operator group.

</td>
<td width="50%" valign="top">

![Bavaria in focus, interface in Polish](docs/images/land-focus-polish.webp)

Focus on Bavaria, with the interface in Polish.

</td>
</tr>
</table>

</details>

### 3D trains

A generator (`tools/trainforge`) builds the train models from a catalogue of measurements: car lengths, bogie
positions, cross-sections, nose shapes fitted to photos, and a livery per operator. It makes 88 models today: 81 for 80
of the 87 vehicle series in the catalogue, and 7 generic ones for trains whose series is unknown, each in three levels of detail.

<table>
<tr>
<td width="50%" valign="top">

![The camera circles ICE 7](docs/images/cars-3d.webp)

Follow with the view Around: the camera circles ICE 7 south of Karlsruhe at 18:01, drawn as 3D cars. Light style.

</td>
<td width="50%" valign="top">

![3D trains at Köln Hbf](docs/images/cars-koeln-hbf.webp)

An RE 6, an RE 8 and an S 12 as 3D cars on their tracks at Köln Hbf at 18:55.

</td>
</tr>
<tr>
<td width="50%" valign="top">

![ICE 6 from close by](docs/images/cars-closeup-1.webp)

ICE 6 leaving Kassel-Wilhelmshöhe for Göttingen at 15:19, drawn as seven 3D cars on its track, with the Follow
camera turned to its nose.

</td>
<td width="50%" valign="top">

![Two regional trains at Esslingen (Neckar)](docs/images/cars-closeup-2.webp)

MEX16 and an S 1 at Esslingen (Neckar) at 15:19 as 3D cars on their tracks, in the light style.

</td>
</tr>
<tr>
<td width="50%" valign="top">

![Two trains of the S-Bahn Berlin](docs/images/cars-closeup-3.webp)

An S 41 and an S 42 of the S-Bahn Berlin at Hohenzollerndamm at 18:00, drawn as 3D cars over the satellite images.

</td>
<td width="50%"></td>
</tr>
</table>

![Nine regional trains side by side](docs/images/model-lineup.webp)

Nine regional trains at one scale, from the one-car Regio-Shuttle to the Desiro HC with four cars.

<details>
<summary>More models from the generator</summary>

<table>
<tr>
<td width="50%" valign="top">

![ICE 4](docs/images/model-ice4.webp)

ICE 4.

</td>
<td width="50%" valign="top">

![ICE 3, class 403](docs/images/model-ice3-403.webp)

ICE 3, class 403.

</td>
</tr>
<tr>
<td width="50%" valign="top">

![ICE 3neo, class 408](docs/images/model-ice3neo-408.webp)

ICE 3neo, class 408.

</td>
<td width="50%" valign="top">

![ICE 1, class 401](docs/images/model-ice1-401.webp)

ICE 1, class 401.

</td>
</tr>
<tr>
<td width="50%" valign="top">

![ICE T, class 411](docs/images/model-ice-t-411.webp)

ICE T, class 411.

</td>
<td width="50%" valign="top">

![Intercity 2 with double-deck coaches](docs/images/model-intercity-2.webp)

Intercity 2 with double-deck coaches.

</td>
</tr>
<tr>
<td width="50%" valign="top">

![FlixTrain, a Vectron locomotive with its coaches](docs/images/model-flixtrain.webp)

FlixTrain, a Vectron locomotive with its coaches.

</td>
<td width="50%" valign="top">

![TGV Euroduplex](docs/images/model-tgv-euroduplex.webp)

TGV Euroduplex.

</td>
</tr>
<tr>
<td width="50%" valign="top">

![Giruno of SBB](docs/images/model-sbb-giruno.webp)

Giruno of SBB.

</td>
<td width="50%" valign="top">

![Class 146 locomotive with double-deck coaches](docs/images/model-doppelstock-146.webp)

Class 146 locomotive with double-deck coaches.

</td>
</tr>
<tr>
<td width="50%" valign="top">

![Class 612](docs/images/model-regioswinger-612.webp)

Class 612.

</td>
<td width="50%" valign="top">

![Talent 2](docs/images/model-talent2.webp)

Talent 2.

</td>
</tr>
<tr>
<td width="50%" valign="top">

![FLIRT 3, class 428](docs/images/model-flirt-428-db.webp)

FLIRT 3, class 428.

</td>
<td width="50%" valign="top">

![FLIRT 3 in vlexx colours](docs/images/model-flirt-vlexx.webp)

FLIRT 3 in vlexx colours.

</td>
</tr>
<tr>
<td width="50%" valign="top">

![FLIRT 3 XL](docs/images/model-flirt-xl-hannover.webp)

FLIRT 3 XL.

</td>
<td width="50%" valign="top">

![Mireo, class 463, in bwegt colours](docs/images/model-mireo-463-bwegt.webp)

Mireo, class 463, in bwegt colours.

</td>
</tr>
<tr>
<td width="50%" valign="top">

![Mireo in Arverio colours](docs/images/model-mireo-arverio.webp)

Mireo in Arverio colours.

</td>
<td width="50%" valign="top">

![Regio-Shuttle RS1 in Erfurter Bahn colours](docs/images/model-regioshuttle-650-erfurter.webp)

Regio-Shuttle RS1 in Erfurter Bahn colours.

</td>
</tr>
<tr>
<td width="50%" valign="top">

![S-Bahn class 423](docs/images/model-sbahn-423.webp)

S-Bahn class 423.

</td>
<td width="50%" valign="top">

![S-Bahn class 422 in the green of the Rhine-Ruhr network](docs/images/model-sbahn-422-vrr.webp)

S-Bahn class 422 in the green of the Rhine-Ruhr network.

</td>
</tr>
<tr>
<td width="50%" valign="top">

![Berlin S-Bahn class 481](docs/images/model-sbahn-berlin-481.webp)

Berlin S-Bahn class 481.

</td>
<td width="50%" valign="top">

![Hamburg S-Bahn class 490](docs/images/model-sbahn-hamburg-490.webp)

Hamburg S-Bahn class 490.

</td>
</tr>
</table>

</details>

## What it does

**The map.** Germany in four styles: dark, light, satellite and terrain with 3D relief. Everything outside Germany is
greyed out, and you can focus on one Land. Zoomed out, a train is a dot. From about zoom 10 it is an arrow that points where it is
heading, and from about zoom 16 it becomes a 3D model of its cars, with every bogie on the track. Layers you can switch on: the
rail lines the trains run on, stations by size, official weather warnings, measured weather, and works and disruptions
on the track.

**A train.** Its delay and where it holds, every stop with planned and expected times, platforms and cancelled stops, reported
delay reasons, the vehicle as a turning 3D model with a photo, a forecast, where the train usually loses or makes up time,
and its speed beside the fastest recorded on the section. When only a typical vehicle is known, the card says so.

**Follow.** Three camera views: behind the train, slowly around it, or north up. You can turn, tilt and zoom with the
mouse, the keys or two fingers.

**Stations.** Departures and arrivals with delays, changed platforms and cancellations, also as a full-screen display.
Below them weather, warnings, delay reasons, lifts and escalators, punctuality and the lines that call there.

**Lines.** An explorer with filters for all 925 lines of the recorded day, and for each line a side-on 3D view with bars for
the share of runs that lose or make up time on each section.

**Journeys.** Station to station with one stop on the way, a transfer buffer, and filters for trains and operators.
The planner shows the delays known at the time on the map, says when a change is missed, and otherwise gives its
chance from past days.

**How far from here.** Every station you reach by train within up to six hours, by the timetable.

**History.** Any rendered hour of the last seven days at 1x to 60x, on a ruler that shows how many trains ran and how many were
late in every quarter hour.

**Statistics.** Germany, a Land, a station, a line or a train over a day, a month or up to 366 days. An arrival less than
6 minutes late counts as punctual, the rule Deutsche Bahn publishes.

**Outlook and track record.** The punctuality of the network one day ahead, how long past disruptions lasted, the
chance of making a change, and how delays moved with the weather. The track record lists every forecast with its
checks, the failed ones too.

**Assistant.** A chat panel that answers in English, German or Polish. Code, not the language model, writes every number from a
result of the project's own API, and you can open the source of each. Without a model key it answers a list of recorded questions.

**Across the app.** English, German, Czech, Danish, Spanish, French, Italian, Dutch and Polish. Layouts for phones,
tablets and desktops. Keyboard use, reduced motion, a text list of the trains in view, and WCAG 2.2 AA as the target.
A view of how fresh each source is. Missing data is shown as missing, and estimates are labelled.

## How it works

No open data source in Germany publishes measured train positions. The realtime feeds only say how late a train is
at its stops. So GerLines computes the positions:

1. Every trip pattern in the timetable gets a **shape**: a line matched to the OpenStreetMap rail network, with the
   distance along the track and the height stored for every point.
2. The server turns the timetable and the latest realtime predictions into a **motion plan** per train: where its
   stops are along the shape and when it will reach and leave each one.
3. The browser evaluates each plan as a single number, the **distance along the shape**. A train can therefore never
   leave its shape. When a new prediction arrives, the train changes its speed. It does not jump, and it never moves
   backwards.

```mermaid
flowchart LR
  subgraph sources[Open data]
    delfi[DELFI timetable and realtime]
    more[gtfs.de, VBB, VBN, DB, neighbours]
    dwd[DWD warnings and weather]
    osm[OpenStreetMap rail]
  end
  subgraph pipelines[Python pipelines]
    static[static_import]
    rail[rail_graph: shapes]
    geo[geo_base: mask and Länder]
  end
  subgraph services[TypeScript services]
    rec[ingest: recorder]
    proc[ingest: realtime processor]
    live[live: motion plans, frames, train detail]
    router[router: MOTIS 2]
  end
  db[(Postgres, TimescaleDB, PostGIS)]
  valkey[(Valkey)]
  api[apps/api]
  ai[assistant service]
  web[apps/web: MapLibre, deck.gl, worker]

  delfi --> static --> db
  osm --> rail --> db
  delfi & more & dwd --> rec --> proc --> db
  static --> router --> api
  db --> live --> valkey --> api --> web
  live --> web
  api --> ai --> web
  geo --> web
```

### The parts in more detail

**Timetable import.** The national DELFI timetable (GTFS, new every week) is downloaded, validated and loaded into
Postgres. Route types and names are mapped to a small set of categories (high speed, long distance, night, fast
regional, regional, S-Bahn), operators are attached, and stations get their EVA numbers and a name that includes the
town.

**Shapes.** Two matchers propose a path for every trip pattern: MOTIS on a rail-only OpenStreetMap extract, and
pfaedle on the full extract. A quality gate then rejects a shape that runs backwards, cuts a corner with a long
straight line, strays from the track, takes a detour or misses a stop. The better candidate wins. A pattern that
fails with both is drawn as straight lines and flagged as low quality. Heights come from an elevation model, with
straight grades across bridges and through tunnels.

**Recorder.** It fetches 18 timetable and realtime sources (four need a key) and 16 sources of warnings, water levels
and weather, each on its own schedule, and stores every answer byte for byte, with gaps tracked per source. The
station boards of Deutsche Bahn and the feeds of works on the track are switched on separately. Everything downstream
can be replayed and checked against the original data.

**Realtime processor.** It reads the recordings, matches each realtime record to a trip of the timetable and writes
stop events, forecasts and one observation per leg. A record that cannot be matched is kept with the reason. It is
never dropped silently.

**Live engine.** It holds a motion plan for every running train. Between two stops a train follows a simple speed
profile: accelerate, cruise, brake. The engine publishes a full **keyframe** every 30 seconds and a small **delta**
with only the changed plans every few seconds, in a compact binary format (`packages/live-frame/FORMAT.md`). The
geometry travels separately as **shape packs**, which a client downloads once. A national keyframe of 3,000 trains is
about 50 KB compressed. A push notice tells clients when a new frame is ready.

**Browser.** A web worker keeps every train on its shape and steers the displayed position towards the plan with
limits on acceleration and braking, so the motion stays smooth when a delay changes. A continuity meter counts
jumps, stalls and backward steps. The replays checked show none. Rendering is MapLibre GL JS with deck.gl
layers on top.

**Which vehicle is it?** The feeds do not say which vehicle runs a train, so the answer comes in layers, from most
to least certain: the coach sequence of the train where one is available, what the same train number usually ran as,
a rule for the line, the operator's most common series, and last a generic model for the category. The card always
says which layer the answer came from.

**History and forecasts.** Final stop times, every change of a prediction and one row per leg are kept in
TimescaleDB, with rollups for the statistics. The history before the project's own recordings comes from a public
archive of Deutsche Bahn station data. The forecast has two baselines: B0 assumes the current delay stays as it is,
and B1 adds how the delay usually changes for this train and stop. In a backtest over about one billion stop pairs,
B1 was off by 1.65 minutes on average and B0 by 1.87. Where the live feed has its own prediction, the card shows
that one, because it was the better of the two in a live check.

**Assistant.** A separate service gives a language model read-only tools over the API. The model writes references to
values in a result, and code replaces them with the numbers. A draft with a bare number is refused.

**Journeys.** A self-hosted MOTIS 2 instance plans station to station journeys on the same timetable. The router uses
no realtime data; the GerLines API adds the recorded delays, the filters, the paging and the punctuality of each train.

More detail: [docs/architecture.md](docs/architecture.md) for the whole system, [docs/adr/](docs/adr/) for the
reasons behind each major decision, [docs/statistics.md](docs/statistics.md),
[docs/history.md](docs/history.md) and [docs/predictions.md](docs/predictions.md) for the numbers.

## Data sources

GerLines uses open data. Every number, photo and name on screen comes from a named source with its licence. Three
optional parts use sources that publish no open licence, and all three are off by default: the works on the track
(used with the permission of the two providers), DB OpenBoards as a second source for boards, and the bahn.de coach
sequence.

| Source | Used for | Licence |
| --- | --- | --- |
| DELFI e.V. | national timetable, realtime delays and cancellations | CC BY 4.0 (timetable), CC BY-SA (realtime) |
| gtfs.de, VBB, VBN | additional realtime and timetable data | CC BY 4.0, CC BY-SA 4.0 |
| Deutsche Bahn open data | station boards (Timetables), station data, lifts and escalators | CC BY 4.0 |
| Feeds of the Netherlands, Czechia, Poland, Belgium, France and Switzerland | trains near and across the border | per feed |
| Deutscher Wetterdienst (DWD) | weather warnings, measured weather, station forecasts | CC BY 4.0 |
| OpenStreetMap contributors | the rail network for the shapes and, through OpenFreeMap and OpenMapTiles, the basemap | ODbL |
| GeoBasis-DE / BKG | outlines of Germany and the Länder | DL-DE BY 2.0 |
| Mapterhorn, VersaTiles | elevation for the terrain style, imagery for the satellite style | per source |
| piebro/deutsche-bahn-data, Bahn-Vorhersage | history before the project's own recordings, forecasts and their checks | CC BY 4.0, ODbL |
| Wikidata, Wikipedia, Wikimedia Commons | operators, vehicle series, line rules, photos with credits | CC0, CC BY-SA, per file |
| Natural Earth | neighbouring countries and town names | public domain |

Some feeds need a free key or account (the DB APIs, the official DELFI realtime delivery, the Swiss and Belgian
feeds). [docs/KEYS.md](docs/KEYS.md) explains how to get each one. The map and most of the pipeline work without
them. The full list with access rules and attribution texts is in [docs/data-sources.md](docs/data-sources.md) and
[NOTICE.md](NOTICE.md). Data that GerLines derives from share-alike sources keeps their licence.

GerLines is not affiliated with, endorsed by or connected to Deutsche Bahn, DELFI e.V., any railway operator or any
transport association. Operator names, product names and logos are used only to describe the trains they run, and
remain trademarks of their owners.

## Tech stack

| Layer | Technology |
| --- | --- |
| Web client | TypeScript, React 19, MapLibre GL JS 6, deck.gl 9, Vite, Tailwind CSS, Zustand |
| API | Node 24, Hono, zod, an OpenAPI 3.1 document for every route |
| Services | TypeScript on Node 24: recorder, realtime processor, live engine, assistant (Vercel AI SDK); MOTIS 2 for journeys |
| Pipelines | Python 3.13 with uv, polars, shapely, pyproj; pfaedle and MOTIS for the shapes |
| Storage | PostgreSQL 18 with TimescaleDB and PostGIS, Valkey, Centrifugo for push |
| 3D models | a procedural generator that writes glTF with meshopt compression |
| Tooling | pnpm workspaces, Turborepo, Biome, Vitest, Playwright, axe-core, pytest, k6, REUSE, gitleaks |
| Infrastructure | Docker Compose for local use, and a hardened production overlay with Caddy that is prepared but not deployed |

## Repository layout

| Path | Contents |
| --- | --- |
| `apps/web` | web client: map, live worker, 3D car layer, panels |
| `apps/api` | HTTP API: journeys, search, boards, lines, map layers, signals, forecasts, statistics, train detail, photos, data status |
| `services/ingest` | recorder, realtime processor, adapters for each feed |
| `services/live` | live engine: motion plans, frames, shape packs, train detail |
| `services/router` | MOTIS 2 configuration and category rules |
| `services/assistant`, `services/assistant-mcp` | the assistant service, and an MCP server over eight of its read-only tools |
| `pipelines/*` | Python: timetable import, rail graph and shapes, geo base, catalogue, rollups, backfill, weather, warning areas, forecasts |
| `packages/*` | shared TypeScript: schema, migrations, motion kernel, frame codec, translations, design system, the parts of the assistant |
| `catalog/` | categories, operators, transport associations, vehicle series and measurements, liveries, line colours |
| `infra/` | Docker Compose stack and the production overlay |
| `tools/` | the train model generator, the photo review tool, load tests |
| `spikes/` | time-boxed experiments kept for their measurements |
| `docs/` | architecture, decisions, data sources, development guide, runbooks ([index](docs/README.md)) |

## Quick start

You need Node 24 (`.nvmrc`), pnpm 11 (pinned in `package.json`) and [uv](https://docs.astral.sh/uv/).

```bash
git clone https://github.com/Kacper0199/gerlines-map.git
cd gerlines-map
nvm use
pnpm install
uv sync
pnpm --filter @gerlines/i18n compile     # the translations the web client imports
pnpm --filter @gerlines/web dev
```

Open the address Vite prints (`http://127.0.0.1:5173/`). Add `?theme=light` or a language such as `?lang=de` to it.

A fresh clone shows the map, the styles and the interface in nine languages, but **no trains**: the repository holds
the code and not the data, so the page says "No live server is running". To see trains you build a world of one
recorded day: the timetable, the shapes, the shape packs and a render. That needs Docker, the DELFI download, an
OpenStreetMap extract, several hours and several GB of memory. [docs/development.md](docs/development.md) has the
steps (Realtime processing, Live engine) and
[docs/runbooks/world.md](docs/runbooks/world.md) puts them together. On a machine that holds such a world:

```bash
pnpm --filter @gerlines/trainforge build   # the 3D models, once
pnpm world:up                              # then open http://127.0.0.1:5950/?replay=1
pnpm world:down
```

This starts the replay, the API, the assistant with its recorded answers and the web client. It never starts the recorder.

The checks of the main CI jobs, which need no database:

```bash
pnpm turbo run lint typecheck test
uv run pytest -m "not db" --ignore=pipelines/rail_graph
```

The end-to-end suite (`pnpm --filter @gerlines/web e2e`) runs on a small recorded fixture around Frankfurt and needs no
database and no network. The tests that need a database run in the `db` job of `.github/workflows/ci.yml`.

## Status and limits

As of December 2026 everything in the clips is built and runs on a development machine. Nothing is deployed.

| Area | State |
| --- | --- |
| Timetable import, shapes, recorder, realtime processing, live engine, router | built |
| Map, 3D trains, search, station boards, lines, journeys, reach, playback, statistics | built, checked mostly on one recorded day |
| Weather, warnings, delay reasons, lifts | built on recorded data; nothing fills them live yet |
| Works and disruptions on the track | built, off by default; the recorded day has none |
| Forecasts | the network one day ahead, the length of past disruptions and the chance of a change are shown; two outlooks failed their checks and are not shown; a new delay forecast for single trains is still collecting |
| Assistant | built; the recorded mode needs no key; the live mode has run 81 test turns and has no access control |
| Accessibility | automated checks pass in Chromium; no screen reader pass yet, so no conformance statement |
| Public deployment | prepared, not started |

What to know before relying on anything here:

- **Positions are computed, not measured.** A train on the map is where the timetable and the latest delay say it
  should be. Between two reports that is an estimate.
- **It shows a recorded day, not today.** The recorder is off, and 13 November 2026 is the only day loaded whole.
- **Most history is not the project's own.** The recorded day comes from the project's recorder, which ran on a laptop and
  left gaps on other days. The forecasts rest on public archives.
- **Some trains are not on the map.** A train is drawn only when its track is matched well enough. On the recorded Friday at
  17:08 that was 2,578 of 2,631 running trains.
- **Two trains at the same platform are drawn on the same spot**, and a train waiting at its first stop stays an arrow until its
  whole length is on its track.
- **Nothing was measured on a real phone, in Safari or in Firefox.** Frame rates come from Chromium on a laptop, for
  phones from an emulation.
- **The vehicle series is often a guess.** Only long-distance trains are identified reliably. Regional fleets rest on
  rules that have to be rebuilt at every timetable change.
- **The legal pages are not finished.** The imprint and the privacy controller are marked as missing.

## Next steps

In rough order of how much they block a public launch:

1. **An always-on recorder and processor**, on a small server instead of a laptop.
2. **A first deployment** of the prepared production stack. [docs/deployment-options.md](docs/deployment-options.md) compares
   the routes, [docs/runbooks/deploy.md](docs/runbooks/deploy.md) has the steps.
3. **Own basemap tiles and fonts.** Development uses public tile servers.
4. **Legal pages:** imprint, privacy policy and a link to the source in the app.
5. **Real devices:** phones, Safari, Firefox and screen readers.
6. **Rendering gaps:** trains at one platform side by side, 3D cars at a terminus and inside tunnels.
7. **Shapes across borders**, so the remaining straight legs follow the track.
8. **Catalogue:** operator logos where the licence allows it, and the fleet rules of the new timetable year.
9. **Better forecasts:** a delay model that has to beat the realtime feed's own prediction.

Further ideas, none of them built: buses, trams and U-Bahn at closer zoom levels, alerts for a followed train, open
data exports of the matched shapes and delay statistics, full history for trains of the neighbouring countries, an
overlay of railway infrastructure, light by time of day, and an embeddable map for one line or station. The plan is in
[docs/PLAN.md](docs/PLAN.md).

## Contributing, security and licence

Contributions are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md) and the [code of conduct](CODE_OF_CONDUCT.md).
A wrong train, a wrong name or a wrong colour is worth an issue. Report security problems privately as described in
[SECURITY.md](SECURITY.md), not in a public issue.

Code: [AGPL-3.0-or-later](LICENSE). The repository follows the [REUSE](https://reuse.software) specification:
`REUSE.toml` names the licence of every file, including the data fixtures and catalogue files under CC0, CC BY,
CC BY-SA, ODbL and DL-DE BY. If you run a modified version of GerLines as a public service, the AGPL requires you to
offer its source to the users of that service.
