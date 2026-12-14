const LETTERS = /^\p{L}+$/u;

/**
 * The typos a typed word may hold and still match a name: none below four letters, one from four,
 * two from six (31 of 32 test queries). A word with a digit (a train number, RE1)
 * must match exactly.
 */
export function allowedEdits(word: string): number {
  if (!LETTERS.test(word)) return 0;
  if (word.length >= 6) return 2;
  return word.length >= 4 ? 1 : 0;
}

function swapAt(word: string, at: number): string {
  return word.slice(0, at) + word.charAt(at + 1) + word.charAt(at) + word.slice(at + 2);
}

/** The word with one pair of neighbouring letters swapped, each different spelling once. */
export function swapsOf(word: string): string[] {
  const spellings = new Set<string>();
  for (let at = 0; at + 1 < word.length; at += 1) {
    if (word[at] !== word[at + 1]) spellings.add(swapAt(word, at));
  }
  return [...spellings];
}

/** The word with two pairs of neighbouring letters swapped that do not overlap (Hmabrug). */
export function twoSwapsOf(word: string): string[] {
  const spellings = new Set<string>();
  for (let first = 0; first + 1 < word.length; first += 1) {
    if (word[first] === word[first + 1]) continue;
    const once = swapAt(word, first);
    for (let second = first + 2; second + 1 < word.length; second += 1) {
      if (once[second] !== once[second + 1]) spellings.add(swapAt(once, second));
    }
  }
  return [...spellings];
}

/**
 * Optimal string alignment distance: insertions, deletions, substitutions and swaps of two
 * neighbouring letters (Bayren for Bayern) each count one. Answers `max + 1` as soon as the
 * distance is known to be above `max`.
 */
export function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let before = new Array<number>(b.length + 1).fill(0);
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  let current = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i += 1) {
    if (fillRow(a, b, i, [before, previous, current]) > max) return max + 1;
    [before, previous, current] = [previous, current, before];
  }
  return Math.min(previous[b.length] as number, max + 1);
}

/** Row `i` of the distance table from the two rows above it; answers the row's lowest value. */
function fillRow(
  a: string,
  b: string,
  i: number,
  [before, previous, current]: readonly [number[], number[], number[]],
): number {
  current[0] = i;
  let low = i;
  for (let j = 1; j <= b.length; j += 1) {
    const cost = a[i - 1] === b[j - 1] ? 0 : 1;
    let value = Math.min(
      (previous[j] as number) + 1,
      (current[j - 1] as number) + 1,
      (previous[j - 1] as number) + cost,
    );
    const swapped = i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1];
    if (swapped) value = Math.min(value, (before[j - 2] as number) + 1);
    current[j] = value;
    low = Math.min(low, value);
  }
  return low;
}
