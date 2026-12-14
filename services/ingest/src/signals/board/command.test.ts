import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { boardOptions, compareOptions, compareStations } from "./command.ts";
import { savedLimits, savedOpenBoardsBoard } from "./live-openboards.ts";
import { answer, entry } from "./openboards.test-support.ts";
import { realPathOf, saveDirOf, workTrees } from "./save-dir.ts";

const NOW = Date.parse("2026-11-17T20:30:00Z");
const ROOT = "/recordings";

describe("board command options", () => {
  it("keeps the IRIS board as the default source, with its recorded instant", () => {
    const options = boardOptions(
      ["--eva", "8000207", "--at", "2026-11-12T18:48:00+01:00"],
      ROOT,
      NOW,
    );
    expect(options).toEqual({
      source: "iris",
      root: ROOT,
      eva: 8000207,
      at: Date.parse("2026-11-12T17:48:00Z"),
      from: Date.parse("2026-11-12T17:48:00Z"),
      minutes: 60,
    });
  });

  it("asks OpenBoards now, within its eight hours, and keeps answers only in an absolute folder", () => {
    expect(boardOptions(["--source", "openboards", "--eva", "8000207"], "", NOW)).toMatchObject({
      source: "openboards",
      at: NOW,
      from: NOW,
      minutes: 60,
    });
    expect(() =>
      boardOptions(
        ["--source", "openboards", "--eva", "8000207", "--at", "2026-11-12T18:48:00+01:00"],
        "",
        NOW,
      ),
    ).toThrow(/must be now/);
    expect(() =>
      boardOptions(["--source", "openboards", "--eva", "8000207", "--window", "481"], "", NOW),
    ).toThrow(/1 to 480/);
    expect(() =>
      boardOptions(["--source", "openboards", "--eva", "8000207", "--save-dir", "raw/x"], "", NOW),
    ).toThrow(/absolute/);
    expect(() => boardOptions(["--source", "hafas", "--eva", "8000207"], "", NOW)).toThrow(
      /iris or openboards/,
    );
  });

  it("keeps real answers out of every checkout, the main one seen from a worktree included", () => {
    const trees = {
      roots: ["/work/gerlines", "/work/gerlines/.trees/a1"],
      caseInsensitive: true,
    };
    expect(saveDirOf("/work/private/answers", trees)).toBe("/work/private/answers");
    expect(saveDirOf("/work/gerlines/raw/openboards", trees)).toBe("/work/gerlines/raw/openboards");
    expect(saveDirOf("/work/gerlines/data/x", trees)).toBe("/work/gerlines/data/x");
    for (const inside of [
      "/work/gerlines",
      "/work/gerlines/docs/x",
      "/WORK/GERLINES/docs/x",
      "/work/gerlines/raw/../docs/x",
      "/work/gerlines/rawx",
      "/work/gerlines/.trees/a1/services",
    ]) {
      expect(() => saveDirOf(inside, trees), inside).toThrow(/outside every checkout/);
    }
    const strict = { ...trees, caseInsensitive: false };
    expect(saveDirOf("/WORK/GERLINES/docs/x", strict)).toBe("/WORK/GERLINES/docs/x");
  });

  it("follows a link to its real place before judging it", () => {
    const base = realPathOf(mkdtempSync(join(tmpdir(), "save-dir-")));
    const checkout = join(base, "checkout");
    mkdirSync(join(checkout, "docs"), { recursive: true });
    symlinkSync(join(checkout, "docs"), join(base, "link"));
    const trees = { roots: [checkout], caseInsensitive: false };
    expect(() => saveDirOf(join(base, "link", "answers"), trees)).toThrow(/outside every checkout/);
    expect(saveDirOf(join(base, "elsewhere", "answers"), trees)).toBe(
      join(base, "elsewhere", "answers"),
    );
    rmSync(base, { recursive: true, force: true });
  });

  it("finds the checkouts git lists for this repository", () => {
    expect(workTrees().roots.length).toBeGreaterThan(0);
  });

  it("replays saved answers without a key or a call, over a window it is told, and never saves", () => {
    const from = ["--from", "2026-11-17T22:00:00Z"];
    expect(
      compareOptions(["--evas", "8000207", "--replay", "/saved", ...from], ROOT),
    ).toMatchObject({
      replay: "/saved",
      from: Date.parse("2026-11-17T22:00:00Z"),
    });
    expect(() => compareOptions(["--evas", "8000207", "--replay", "/saved"], ROOT)).toThrow(
      /needs --from/,
    );
    expect(() => compareOptions(["--evas", "8000207", "--replay", "saved", ...from], ROOT)).toThrow(
      /absolute/,
    );
    expect(() =>
      compareOptions(
        ["--evas", "8000207", "--replay", "/saved", "--save-dir", "/out", ...from],
        ROOT,
      ),
    ).toThrow(/live runs/);
  });

  it("goes on past a failed station and keeps only the kind of failure, never its message", async () => {
    const base = mkdtempSync(join(tmpdir(), "compare-"));
    const saved = join(base, "saved");
    const recordings = join(base, "recordings");
    mkdirSync(saved);
    mkdirSync(recordings);
    for (const list of ["departures", "arrivals"] as const) {
      const body = answer(list, [
        entry(list, { number: 90080, scheduled: "2026-11-17T22:10:00Z" }),
      ]);
      writeFileSync(join(saved, `20261117T205000Z-${list}-8000207.json`), JSON.stringify(body));
    }
    const lines: string[] = [];
    const options = compareOptions(
      ["--evas", "8000207,8000105", "--replay", saved, "--from", "2026-11-17T22:00:00Z"],
      recordings,
    );
    const result = await compareStations(options, null, (line) => lines.push(line));
    expect(result.total).toMatchObject({ stations: 0, failedStations: 2, openBoardsCalls: 0 });
    expect(result.stations).toEqual([
      { eva: 8000207, error: { class: "Error", kind: "no_recordings" } },
      { eva: 8000105, error: { class: "NoSavedAnswer", kind: "no_saved_answer" } },
    ]);
    expect(lines).toHaveLength(2);
    expect(JSON.stringify(result)).not.toContain(base);
    rmSync(base, { recursive: true, force: true });
  });

  it("reads a saved answer with the limits its saved request asked for", async () => {
    const base = mkdtempSync(join(tmpdir(), "replay-"));
    const via = ["8000044", "8000206", "8000240"].map((eva) => ({ eva }));
    for (const list of ["departures", "arrivals"] as const) {
      const body = answer(list, [
        entry(list, { number: 90081, scheduled: "2026-11-17T22:10:00Z", via }),
      ]);
      writeFileSync(join(base, `20261117T205000Z-${list}-8000207.json`), JSON.stringify(body));
    }
    writeFileSync(
      join(base, "20261117T205000Z-departures-8000207.request.json"),
      JSON.stringify({ maxViaStops: 2, maxEntriesPerTransportType: 10 }),
    );
    expect(savedLimits(join(base, "20261117T205000Z-departures-8000207.request.json"))).toEqual({
      maxViaStops: 2,
      maxEntriesPerTransportType: 10,
    });
    const { board } = await savedOpenBoardsBoard(base, {
      eva: 8000207,
      from: Date.parse("2026-11-17T22:00:00Z"),
      minutes: 60,
    });
    expect(board.departures[0]?.calls).toHaveLength(2);
    expect(board.arrivals[0]?.calls).toHaveLength(3);
    expect(board.sourceAnswers?.[0]?.maxEntriesPerTransportType).toBe(10);
    rmSync(base, { recursive: true, force: true });
  });

  it("budgets six OpenBoards calls per compared station unless told otherwise", () => {
    expect(compareOptions(["--evas", "8000207,8000105,8000207"], ROOT)).toEqual({
      root: ROOT,
      evas: [8000207, 8000105],
      minutes: 60,
      maxCalls: 18,
    });
    expect(compareOptions(["--evas", "8000207", "--max-calls", "4"], ROOT).maxCalls).toBe(4);
    expect(() => compareOptions(["--evas", "8000207,151200"], ROOT)).toThrow(/seven-digit/);
    expect(() => compareOptions(["--evas", "8000207"], "relative")).toThrow(/absolute/);
  });
});
