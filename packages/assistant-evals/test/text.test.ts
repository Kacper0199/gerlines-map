import { describe, expect, it } from "vitest";
import { sentences } from "../src/text.ts";

const split = (text: string) =>
  sentences(text).map((span) => text.slice(span.start, span.end).trim());

describe("sentences", () => {
  it.each([
    ["Fahrzeit 1:47 Std. Alternativ fährt die S 15036 um 7:57 Uhr.", 2],
    ["Der Zug hält in Köln Hbf. Danach hat er 5 Minuten Verspätung.", 2],
    ["Odjazd o godz. 17.09 z toru 4.", 1],
    ["Czas jazdy 1 godz. 47 min. Potem przesiadka w Berlin Gesundbrunnen.", 2],
    ["Odjazd z Berlin Hbf. Potem 5 min. pieszo.", 2],
    ["Potem 5 min. pieszo do peronu.", 1],
    ["Fahrzeit 1 Std. 47 Min.", 1],
    ["Zug Nr. 104 fährt um 15:16 Uhr.", 1],
    ["Herausgegeben von DELFI e.V. Der Zug fährt.", 1],
    ["DELFI e.V. and GTFS.de publish it.", 1],
    ["Die 2. Verbindung fährt später. Sie hat einen Umstieg.", 2],
  ] as const)("%s has %i sentences", (text, count) => {
    expect(split(text)).toHaveLength(count);
  });
});
