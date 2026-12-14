export type IrisStationRole = "hub" | "regional" | "border" | "cover" | "meta";

export interface IrisStation {
  readonly eva: number;
  readonly label: string;
  readonly role: IrisStationRole;
}

/**
 * The stations polled for SP-2's coverage check and long-distance validation. EVA numbers and names come
 * from `stop_place` in the WP-2.1 load of the DELFI feed of 2026-10-19 (`gerlines_test21`); labels are for logs.
 */
export const IRIS_STATIONS: readonly IrisStation[] = [
  { eva: 8011160, label: "S+U Berlin Hauptbahnhof", role: "hub" },
  { eva: 8002549, label: "Hamburg Hbf", role: "hub" },
  { eva: 8000261, label: "München Hbf", role: "hub" },
  { eva: 8000207, label: "Köln Hbf", role: "hub" },
  { eva: 8000105, label: "Frankfurt (Main) Hauptbahnhof", role: "hub" },
  { eva: 8000096, label: "Stuttgart Hauptbahnhof", role: "hub" },
  { eva: 8000085, label: "Düsseldorf Hbf", role: "hub" },
  { eva: 8000152, label: "Hannover Hauptbahnhof", role: "hub" },
  { eva: 8010205, label: "Leipzig Hbf", role: "hub" },
  { eva: 8000284, label: "Nürnberg Hbf", role: "hub" },
  { eva: 8000244, label: "Mannheim, Hauptbahnhof", role: "hub" },
  { eva: 8010101, label: "Erfurt Hbf", role: "hub" },
  { eva: 8010304, label: "Rostock Hauptbahnhof", role: "regional" },
  { eva: 8010073, label: "Cottbus, Hauptbahnhof", role: "regional" },
  { eva: 8002924, label: "Hof Hbf", role: "regional" },
  { eva: 8000001, label: "Aachen, Hbf", role: "border" },
  { eva: 8010113, label: "Frankfurt (Oder), Bahnhof", role: "border" },
  { eva: 8000298, label: "Passau Hbf", role: "border" },
  { eva: 8000026, label: "Basel Bad Bf", role: "border" },
  { eva: 8000879, label: "Bad Bentheim", role: "border" },
];

/**
 * The recorder's long-distance IRIS poller (D-041 item 1), 100 EVAs at 35 requests a minute. The first 50 stations
 * are the greedy cover of hsr, ld and night runs with gaps of at most 60 minutes over the whole weekday 2026-11-06
 * (Friday, 00:00 to 24:00 Europe/Berlin) of the DELFI feed of 2026-11-02
 * (`spikes/sp-2-coverage/scripts/iris-cover-weekday.sh`, results in
 * `spikes/sp-2-coverage/results/iris-station-cover-gap60-2026-11-06.txt`), in cover order. WP-12.1a
 * continued that order to position 98, leaving out the six border timing points IRIS does not serve
 * (`is_active_iris` false or no IRIS events: Frankfurt(Oder) Grenze, Aachen Süd(Gr), Flensburg Grenze, Schöna(Gr),
 * Kehl(Gr), Horka(Gr)), then gave each Land still under two stations its biggest IRIS station by long-distance
 * service, StaDa category and IRIS event count (Bremerhaven Hbf for Bremen, Homburg(Saar)Hbf for the Saarland), so
 * every Land has at least two. Simbach(Inn) is kept although Bahn-Vorhersage lists only regional trains there: in
 * the cover's DELFI day it is the one German stop of 6 long-distance runs (route 90, trains 1210 to 1219 from Wien
 * Hbf by Linz and Wels, each listed by ÖBB and by DB Fernverkehr). Each station is followed by its meta EVAs that
 * IRIS serves and long-distance trains use (`meta_evas`, `is_active_iris` and `available_transports` in the
 * Bahn-Vorhersage `stations.parquet` of 2026-10-28, ODbL; bus stops, street exits and regional-only stops left out).
 * WP-12.1d put 8010139 Greifswald, the cover's position 99 and IRIS-active with ICE and IC
 * trains in that file, in the place of 8001774 Emmerich(Gr): the border point on the line to Arnhem answered every
 * request from 2026-11-08 15:56 to 2026-11-13 05:01 UTC with the same 13-byte empty timetable (100 plans and 1,880
 * full changes in the recordings), so it held no stop. Taking its place keeps 100 EVAs and every other station's
 * offset; Greifswald's meta EVA 8089306 is its bus station and stays out. Labels are the Bahn-Vorhersage names, for
 * logs; the Länder are in `IRIS_COVER_LANDS`.
 */
export const IRIS_LONG_DISTANCE_COVER: readonly IrisStation[] = [
  { eva: 8000152, label: "Hannover Hbf", role: "cover" },
  { eva: 8000105, label: "Frankfurt(Main)Hbf", role: "cover" },
  { eva: 8011160, label: "Berlin Hbf", role: "cover" },
  { eva: 8098160, label: "Berlin Hbf", role: "meta" },
  { eva: 8000207, label: "Köln Hbf", role: "cover" },
  { eva: 8000244, label: "Mannheim Hbf", role: "cover" },
  { eva: 8010101, label: "Erfurt Hbf", role: "cover" },
  { eva: 8002549, label: "Hamburg Hbf", role: "cover" },
  { eva: 8000080, label: "Dortmund Hbf", role: "cover" },
  { eva: 8000261, label: "München Hbf", role: "cover" },
  { eva: 8098261, label: "München Hbf Gl.27-36", role: "meta" },
  { eva: 8098262, label: "München Hbf Gl.5-10", role: "meta" },
  { eva: 8000096, label: "Stuttgart Hbf", role: "cover" },
  { eva: 8000284, label: "Nürnberg Hbf", role: "cover" },
  { eva: 8000115, label: "Fulda", role: "cover" },
  { eva: 8010205, label: "Leipzig Hbf", role: "cover" },
  { eva: 8000050, label: "Bremen Hbf", role: "cover" },
  { eva: 8000260, label: "Würzburg Hbf", role: "cover" },
  { eva: 8000085, label: "Düsseldorf Hbf", role: "cover" },
  { eva: 8003200, label: "Kassel-Wilhelmshöhe", role: "cover" },
  { eva: 8010224, label: "Magdeburg Hbf", role: "cover" },
  { eva: 8000191, label: "Karlsruhe Hbf", role: "cover" },
  { eva: 8000036, label: "Bielefeld Hbf", role: "cover" },
  { eva: 8000013, label: "Augsburg Hbf", role: "cover" },
  { eva: 8000322, label: "Rottweil", role: "cover" },
  { eva: 8010089, label: "Dresden-Neustadt", role: "cover" },
  { eva: 8070003, label: "Frankfurt(M) Flughafen Fernbf", role: "cover" },
  { eva: 8070004, label: "Frankfurt(M) Flughafen Regionalbf", role: "meta" },
  { eva: 8000107, label: "Freiburg(Breisgau) Hbf", role: "cover" },
  { eva: 8010159, label: "Halle(Saale)Hbf", role: "cover" },
  { eva: 8000049, label: "Braunschweig Hbf", role: "cover" },
  { eva: 8000263, label: "Münster(Westf)Hbf", role: "cover" },
  { eva: 8000320, label: "Rosenheim", role: "cover" },
  { eva: 8000206, label: "Koblenz Hbf", role: "cover" },
  { eva: 8002041, label: "Frankfurt(Main)Süd", role: "cover" },
  { eva: 8000170, label: "Ulm Hbf", role: "cover" },
  { eva: 8000142, label: "Hagen Hbf", role: "cover" },
  { eva: 8000183, label: "Ingolstadt Hbf", role: "cover" },
  { eva: 8010324, label: "Schwerin Hbf", role: "cover" },
  { eva: 8000147, label: "Hamburg-Harburg", role: "cover" },
  { eva: 8010382, label: "Wittenberge", role: "cover" },
  { eva: 8011102, label: "Berlin Gesundbrunnen", role: "cover" },
  { eva: 8002553, label: "Hamburg-Altona", role: "cover" },
  { eva: 8000073, label: "Singen(Hohentwiel)", role: "cover" },
  { eva: 8003368, label: "Köln Messe/Deutz", role: "cover" },
  { eva: 8073368, label: "Köln Messe/Deutz Gl.11-12", role: "meta" },
  { eva: 8000664, label: "Augustfehn", role: "cover" },
  { eva: 8000108, label: "Freilassing", role: "cover" },
  { eva: 8001055, label: "Böblingen", role: "cover" },
  { eva: 8010139, label: "Greifswald", role: "cover" },
  { eva: 8010338, label: "Stralsund Hbf", role: "cover" },
  { eva: 8000128, label: "Göttingen", role: "cover" },
  { eva: 8001751, label: "Ellwangen", role: "cover" },
  { eva: 8000156, label: "Heidelberg Hbf", role: "cover" },
  { eva: 8000294, label: "Osnabrück Hbf", role: "cover" },
  { eva: 8011113, label: "Berlin Südkreuz", role: "cover" },
  { eva: 8000240, label: "Mainz Hbf", role: "cover" },
  { eva: 8000122, label: "Treuchtlingen", role: "cover" },
  { eva: 8010304, label: "Rostock Hbf", role: "cover" },
  { eva: 8000271, label: "Neumünster", role: "cover" },
  { eva: 8011201, label: "Flughafen BER", role: "cover" },
  { eva: 8012666, label: "Potsdam Hbf", role: "cover" },
  { eva: 8000025, label: "Bamberg", role: "cover" },
  { eva: 8000249, label: "Memmingen", role: "cover" },
  { eva: 8010097, label: "Eisenach Hbf", role: "cover" },
  { eva: 8000323, label: "Saarbrücken Hbf", role: "cover" },
  { eva: 8000800, label: "Norden", role: "cover" },
  { eva: 8000316, label: "Rheine", role: "cover" },
  { eva: 8010133, label: "Jena-Göschwitz", role: "cover" },
  { eva: 8010268, label: "Pasewalk", role: "cover" },
  { eva: 8000168, label: "Uelzen", role: "cover" },
  { eva: 8003693, label: "Lindau-Reutin", role: "cover" },
  { eva: 8010404, label: "Berlin-Spandau", role: "cover" },
  { eva: 8000086, label: "Duisburg Hbf", role: "cover" },
  { eva: 8010099, label: "Elsterwerda", role: "cover" },
  { eva: 8000337, label: "Marburg(Lahn)", role: "cover" },
  { eva: 8000155, label: "Heide(Holst)", role: "cover" },
  { eva: 8000250, label: "Wiesbaden Hbf", role: "cover" },
  { eva: 8000150, label: "Hanau Hbf", role: "cover" },
  { eva: 8000149, label: "Hamm(Westf)Hbf", role: "cover" },
  { eva: 8005362, label: "Schleswig", role: "cover" },
  { eva: 8010184, label: "Chemnitz Hbf", role: "cover" },
  { eva: 8000064, label: "Celle", role: "cover" },
  { eva: 8000098, label: "Essen Hbf", role: "cover" },
  { eva: 8011162, label: "Berlin Ostkreuz", role: "cover" },
  { eva: 8000072, label: "Simbach(Inn)", role: "cover" },
  { eva: 8000291, label: "Oldenburg(Oldb)Hbf", role: "cover" },
  { eva: 8004343, label: "Niebüll", role: "cover" },
  { eva: 8074343, label: "Niebüll neg", role: "meta" },
  { eva: 8011191, label: "Ostseebad Binz", role: "cover" },
  { eva: 8000044, label: "Bonn Hbf", role: "cover" },
  { eva: 8000116, label: "Traunstein", role: "cover" },
  { eva: 8010216, label: "Ludwigslust", role: "cover" },
  { eva: 8010297, label: "Riesa", role: "cover" },
  { eva: 8010050, label: "Bitterfeld", role: "cover" },
  { eva: 8010309, label: "Saalfeld(Saale)", role: "cover" },
  { eva: 8000189, label: "Kaiserslautern Hbf", role: "cover" },
  { eva: 8000290, label: "Offenburg", role: "cover" },
  { eva: 8000051, label: "Bremerhaven Hbf", role: "cover" },
  { eva: 8000176, label: "Homburg(Saar)Hbf", role: "cover" },
];

/**
 * The Land (ISO 3166-2) of each cover station, by EVA: DB StaDa `federalStateCode` of 2026-11-08 (CC BY 4.0) for 92
 * of them and of 2026-11-12 for 8010139 Greifswald (DE-MV, station 2252). The one StaDa lacks comes from its DELFI
 * stop position (extended stops of 2026-10-19) against the BKG VG250 Länder polygons of
 * `apps/web/public/geo/laender.geojson`: 8000072 Simbach(Inn) lies inside Bayern (its DHID de:09277:80490 names
 * Landkreis Rottal-Inn too).
 */
export const IRIS_COVER_LANDS: Readonly<Record<string, readonly number[]>> = {
  "DE-BB": [8010382, 8011201, 8012666, 8010099],
  "DE-BE": [8011160, 8011102, 8011113, 8010404, 8011162],
  "DE-BW": [
    8000244, 8000096, 8000191, 8000322, 8000107, 8000170, 8000073, 8001055, 8001751, 8000156,
    8000290,
  ],
  "DE-BY": [
    8000261, 8000284, 8000260, 8000013, 8000320, 8000183, 8000108, 8000122, 8000025, 8000249,
    8003693, 8000072, 8000116,
  ],
  "DE-HB": [8000050, 8000051],
  "DE-HE": [8000105, 8000115, 8003200, 8070003, 8002041, 8000337, 8000250, 8000150],
  "DE-HH": [8002549, 8000147, 8002553],
  "DE-MV": [8010324, 8010338, 8010304, 8010268, 8011191, 8010216, 8010139],
  "DE-NI": [8000152, 8000049, 8000664, 8000128, 8000294, 8000800, 8000168, 8000064, 8000291],
  "DE-NW": [
    8000207, 8000080, 8000085, 8000036, 8000263, 8000142, 8003368, 8000316, 8000086, 8000149,
    8000098, 8000044,
  ],
  "DE-RP": [8000206, 8000240, 8000189],
  "DE-SH": [8000271, 8000155, 8005362, 8004343],
  "DE-SL": [8000323, 8000176],
  "DE-SN": [8010205, 8010089, 8010184, 8010297],
  "DE-ST": [8010224, 8010159, 8010050],
  "DE-TH": [8010101, 8010097, 8010133, 8010309],
};
