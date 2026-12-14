import { readdirSync, readFileSync } from "node:fs";
import type { TurnCall } from "../src/index.ts";

/** The frozen tool results of the golden set (`@gerlines/assistant-evals`), read as data. */
export const FROZEN = new URL("../../assistant-evals/fixtures/frozen/", import.meta.url);

export interface FrozenCall {
  readonly tool: string;
  readonly input: Record<string, unknown>;
  readonly result: unknown;
}

export interface FrozenSet {
  readonly id: string;
  readonly calls: readonly FrozenCall[];
}

export function frozenSet(id: string): FrozenSet {
  return JSON.parse(readFileSync(new URL(`${id}.json`, FROZEN), "utf8")) as FrozenSet;
}

export function frozenSets(): FrozenSet[] {
  return readdirSync(FROZEN)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => frozenSet(name.slice(0, -5)));
}

/** The calls of one frozen set as this question's calls, numbered from 0. */
export function turnOf(id: string, only?: readonly number[]): TurnCall[] {
  const calls = frozenSet(id).calls;
  return (only ?? calls.map((_, index) => index)).map((index, number) => {
    const call = calls[index] as FrozenCall;
    return { number, tool: call.tool, result: call.result };
  });
}
