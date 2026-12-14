import type { Suggestion } from "../chat/suggestions.ts";

/** A typed question must hold at least this share of the prepared question's words. */
const MIN_SHARE = 0.5;

function wordsOf(text: string): Set<string> {
  const plain = text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replaceAll("ł", "l")
    .replaceAll("ß", "ss");
  return new Set(plain.split(/[^\p{L}\p{N}]+/u).filter((word) => word !== ""));
}

/**
 * The prepared question a typed one asks, when the assistant answers only those: every typed word must be in it, so a
 * question about another place, train or subject never gets its answer, and the typed words must cover at least half
 * of it. Two prepared questions that fit equally well give none.
 */
export function recordedFor(prepared: readonly Suggestion[], typed: string): Suggestion | null {
  const asked = wordsOf(typed);
  if (asked.size === 0) return null;
  let best: { question: Suggestion; share: number } | null = null;
  let tied = false;
  for (const question of prepared) {
    const words = wordsOf(question.text);
    if (![...asked].every((word) => words.has(word))) continue;
    const share = asked.size / words.size;
    if (share < MIN_SHARE) continue;
    if (best === null || share > best.share) {
      best = { question, share };
      tied = false;
    } else if (share === best.share) {
      tied = true;
    }
  }
  return best === null || tied ? null : best.question;
}
