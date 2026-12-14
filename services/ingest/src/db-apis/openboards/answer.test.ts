import { readdirSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { Board } from "@gerlines/schema";
import { describe, expect, it } from "vitest";
import { answer, entry } from "../../signals/board/openboards.test-support.ts";
import { assembleOpenBoardsBoard } from "../../signals/board/openboards.ts";
import { parseOpenBoardsAnswer } from "./answer.ts";
import type { OpenBoardsList } from "./client.ts";

describe("OpenBoards answer", () => {
  it("keeps each entry's own id and the trains it continues from or as", () => {
    const departure = entry("departures", {
      number: 90040,
      scheduled: "2026-11-17T20:20:00Z",
      extra: {
        continuationFor: [
          { category: "S", journeyNumber: 90041, line: { name: "S9" }, journeyID: "x" },
        ],
      },
    });
    const parsed = parseOpenBoardsAnswer(
      "departures",
      JSON.stringify(answer("departures", [departure])),
    );
    expect(parsed.entries[0]?.entryId).toBe("8000207_D_40");
    expect(parsed.entries[0]?.continuesFrom).toEqual([
      { category: "S", journeyNumber: 90041, line: { name: "S9" } },
    ]);
    expect(parsed.names.get("8000044")).toBe("Bonn Hbf");
    expect(parsed.station).toBe("Köln Hbf");
  });

  it("names a broken field by its path and never repeats the value it held", () => {
    const broken = entry("departures", {
      number: 90042,
      scheduled: "2026-11-17T20:20:00Z",
      extra: { timeType: "made-up-secret-value" },
    });
    const body = JSON.stringify(answer("departures", [broken]));
    expect(() => parseOpenBoardsAnswer("departures", body)).toThrow(/departures\.0\.timeType/);
    expect(() => parseOpenBoardsAnswer("departures", body)).not.toThrow(/made-up-secret-value/);
  });

  it("says an answer is not JSON in a fixed text, never quoting the body", () => {
    const body = "<html>made-up gateway page naming Person XY</html>";
    expect(() => parseOpenBoardsAnswer("departures", body)).toThrow(
      `OpenBoards departures answer is not JSON (${body.length} bytes)`,
    );
    expect(() => parseOpenBoardsAnswer("departures", body)).not.toThrow(/made-up|Person|html/);
  });

  it("reads an answer without its list as no entries", () => {
    const parsed = parseOpenBoardsAnswer(
      "arrivals",
      '{"messages":{},"meta":{"consideredStopPlaces":["8001774"]}}',
    );
    expect(parsed.entries).toEqual([]);
    expect(parsed.consideredStopPlaces).toEqual(["8001774"]);
    expect(parsed.truncatedTransportTypes).toEqual([]);
  });
});

/**
 * Real answers stay outside the repository (they may not be published): set OPENBOARDS_SAMPLES to the absolute path
 * of a folder of saved answers named `<stamp>-<departures|arrivals>-<EVA>.json` to run the contract over each.
 */
const samples = process.env.OPENBOARDS_SAMPLES?.trim() ?? "";
const sampleFiles =
  samples && isAbsolute(samples)
    ? readdirSync(samples).filter((name) => /-(departures|arrivals)-\d{7}\.json$/.test(name))
    : [];

function descriptionTexts(value: unknown, found: Set<string>): Set<string> {
  if (Array.isArray(value)) for (const item of value) descriptionTexts(item, found);
  else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      if ((key === "text" || key === "textShort") && typeof item === "string" && item.length > 3) {
        found.add(item);
      } else descriptionTexts(item, found);
    }
  }
  return found;
}

describe.skipIf(sampleFiles.length === 0)("OpenBoards contract over the saved answers", () => {
  it.each(sampleFiles)(
    "%s parses, builds a board within the contract and keeps no text",
    (name) => {
      const match = /-(departures|arrivals)-(\d{7})\.json$/.exec(name);
      const list = match?.[1] as OpenBoardsList;
      const eva = Number(match?.[2]);
      const body = readFileSync(join(samples, name), "utf8");
      const parsed = parseOpenBoardsAnswer(list, body);
      const times = parsed.entries.flatMap((item) => [
        Date.parse(item.time),
        Date.parse(item.timeSchedule),
      ]);
      const at = times.length === 0 ? Date.parse("2026-11-17T20:17:00Z") : Math.min(...times);
      const input = {
        list,
        status: 200,
        fetchedAt: at,
        answer: parsed,
        maxEntriesPerTransportType: 50,
        maxViaStops: 5,
      };
      const missing = {
        ...input,
        list: list === "departures" ? "arrivals" : "departures",
        answer: null,
        fetchedAt: null,
      };
      const board = Board.parse(
        assembleOpenBoardsBoard({
          eva,
          at,
          from: at,
          minutes: 480,
          departures: (list === "departures" ? input : missing) as typeof input,
          arrivals: (list === "arrivals" ? input : missing) as typeof input,
        }),
      );
      const rows = list === "departures" ? board.departures : board.arrivals;
      const counts = board.sourceAnswers?.find((answer) => answer.list === list);
      const left =
        (counts?.nonRailEntries ?? 0) +
        (counts?.nonEvaEntries ?? 0) +
        (counts?.invalidEntries ?? 0);
      expect(rows.length + board.hiddenCalls + board.replacedCalls + board.movedCalls + left).toBe(
        parsed.entries.length,
      );
      expect(counts?.invalidEntries).toBe(0);
      const kept = JSON.stringify(board);
      for (const text of descriptionTexts(JSON.parse(body), new Set())) {
        expect(kept.includes(text)).toBe(false);
      }
    },
  );
});
