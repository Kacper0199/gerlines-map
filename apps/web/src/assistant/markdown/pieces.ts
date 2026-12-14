import type { ChatObject, Fact } from "../chat/answer.ts";

export interface Piece {
  readonly text: string;
  readonly start: number;
  readonly fact: Fact | null;
  readonly object: ChatObject | null;
}

type Mark =
  | { readonly start: number; readonly end: number; readonly text: string; readonly fact: Fact }
  | {
      readonly start: number;
      readonly end: number;
      readonly text: string;
      readonly object: ChatObject;
    };

function marksOf(facts: readonly Fact[], objects: readonly ChatObject[]): Mark[] {
  const placed = objects.flatMap((object) =>
    object.at === null ? [] : [{ ...object.at, object }],
  );
  const free = (fact: Fact) =>
    placed.every((mark) => fact.end <= mark.start || fact.start >= mark.end);
  const kept = facts.filter(free).map((fact) => ({ ...fact, fact }));
  return [...placed, ...kept].toSorted((a, b) => a.start - b.start);
}

/**
 * The text of one node cut at the objects and facts inside it. An object takes a fact that lies inside it (the number
 * of ICE 788 opens the train). A node whose text differs from its source (an escape or an entity) or a mark that does
 * not match the text at its place gives plain text: a wrong chip is worse than none.
 */
export function markPieces(
  text: string,
  start: number,
  end: number,
  facts: readonly Fact[],
  objects: readonly ChatObject[],
): Piece[] {
  const plain = (from: number, to: number): Piece => ({
    text: text.slice(from - start, to - start),
    start: from,
    fact: null,
    object: null,
  });
  if (end - start !== text.length) return [{ text, start, fact: null, object: null }];
  const pieces: Piece[] = [];
  let at = start;
  for (const mark of marksOf(facts, objects)) {
    if (mark.start < at || mark.end > end || mark.end <= mark.start) continue;
    const held = text.slice(mark.start - start, mark.end - start);
    if (held !== mark.text) continue;
    if (mark.start > at) pieces.push(plain(at, mark.start));
    pieces.push({
      text: held,
      start: mark.start,
      fact: "fact" in mark ? mark.fact : null,
      object: "object" in mark ? mark.object : null,
    });
    at = mark.end;
  }
  if (at < end) pieces.push(plain(at, end));
  return pieces;
}

export function factPieces(
  text: string,
  start: number,
  end: number,
  facts: readonly Fact[],
): Piece[] {
  return markPieces(text, start, end, facts, []);
}
