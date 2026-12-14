// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BOARD_PAUSE_MS, useBoard } from "./use-board.ts";

const reads: { at: number; answer: (kind: string) => void; signal: AbortSignal }[] = [];
vi.mock("./board-client.ts", () => ({
  fetchBoard: (request: { at: number }, { signal }: { signal: AbortSignal }) =>
    new Promise((resolve) => {
      const answer = (kind: string) => resolve({ kind, board: { rows: [] } });
      reads.push({ at: request.at, answer, signal });
    }),
}));

beforeEach(() => {
  reads.length = 0;
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("lets a slow board arrive while the clock moves on, then asks for the newest instant", async () => {
  const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  const span = { back: 0, ahead: 1 } as never;
  const { result, rerender } = renderHook(
    ({ at }) => useBoard({ stationId: "x", direction: "departures", at, span }),
    { initialProps: { at: 1 } },
  );
  await wait(10);
  for (const at of [2, 3, 4]) {
    rerender({ at });
    await wait(BOARD_PAUSE_MS * 2);
  }
  expect(reads).toHaveLength(1);
  expect(reads[0]?.signal.aborted).toBe(false);
  reads[0]?.answer("ok");
  await wait(BOARD_PAUSE_MS);
  expect(result.current.board).not.toBeNull();
  await wait(BOARD_PAUSE_MS);
  expect(reads.map(({ at }) => at)).toEqual([1, 4]);
  reads[1]?.answer("ok");
  await wait(60_000);
  expect(reads).toHaveLength(2);
});
