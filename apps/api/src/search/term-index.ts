import SearchableMap from "minisearch/SearchableMap";
import { allowedEdits, editDistance, swapsOf, twoSwapsOf } from "./edits.ts";

/**
 * Levenshtein distance asked of the radix tree for a word that may hold typos. The tree counts a
 * swap of two letters as two, so a word allowed one typo is searched at two, and a word allowed two
 * is also searched as each spelling with one pair swapped back at one (a swap and one more typo)
 * and each with two pairs swapped back exactly (two swaps). Every term found is then measured with
 * swaps counting one.
 */
const TREE_DISTANCE = 2;
const AFTER_ONE_SWAP = 1;

export interface Expansion {
  /** The records of each matching term, in record order; a record can appear under several terms. */
  readonly postings: readonly (readonly number[])[];
  /** The number of postings found, an upper bound of the records. */
  readonly size: number;
}

export interface ExpandOptions {
  /** Terms that start with the word count too, for a word still being typed. */
  readonly prefix: boolean;
  /** Terms within the typos the word's length allows count too (default true). */
  readonly fuzzy?: boolean;
}

/**
 * The terms of every record's names in MiniSearch's radix tree, each with the records that hold
 * it, so a typed word finds its records exactly, by its start, or despite typos without reading
 * every name. Records are numbers given in increasing order.
 */
export class TermIndex {
  private readonly tree = new SearchableMap<number[]>();

  add(record: number, terms: Iterable<string>): void {
    for (const term of terms) {
      if (term === "") continue;
      const records = this.tree.fetch(term, () => []);
      if (records[records.length - 1] !== record) records.push(record);
    }
  }

  expand(word: string, { prefix, fuzzy = true }: ExpandOptions): Expansion {
    const postings: (readonly number[])[] = [];
    if (prefix) {
      postings.push(...this.tree.atPrefix(word).values());
    } else {
      const exact = this.tree.get(word);
      if (exact !== undefined) postings.push(exact);
    }
    if (fuzzy) postings.push(...this.withTypos(word, prefix));
    return { postings, size: postings.reduce((sum, records) => sum + records.length, 0) };
  }

  /** The records of terms within the typos the word allows, other than those found as typed. */
  private *withTypos(word: string, prefix: boolean): Generator<readonly number[]> {
    const allowed = allowedEdits(word);
    if (allowed === 0) return;
    for (const [term, records] of this.near(word, allowed)) {
      const asTyped = term === word || (prefix && term.startsWith(word));
      if (!asTyped && editDistance(word, term, allowed) <= allowed) yield records;
    }
  }

  /** The terms the tree finds near the word, each once (see TREE_DISTANCE). */
  private near(word: string, allowed: number): Map<string, number[]> {
    const found = new Map<string, number[]>();
    const take = (results: Map<string, [number[], number]>) => {
      for (const [term, [records]] of results) found.set(term, records);
    };
    take(this.tree.fuzzyGet(word, TREE_DISTANCE));
    if (allowed < 2) return found;
    for (const spelling of swapsOf(word)) take(this.tree.fuzzyGet(spelling, AFTER_ONE_SWAP));
    for (const spelling of twoSwapsOf(word)) {
      const records = this.tree.get(spelling);
      if (records !== undefined) found.set(spelling, records);
    }
    return found;
  }
}
