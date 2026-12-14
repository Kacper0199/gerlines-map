import type { Root } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import { gfmTable } from "micromark-extension-gfm-table";

const FENCE = /^ {0,3}(```|~~~)/;
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const LONE_MARK = /(^|\s)([*_`]{1,3}|#{1,6}|[-+]|\d+\.)\s*$/;

function lastBlockStart(text: string): number {
  const gap = text.lastIndexOf("\n\n");
  return gap === -1 ? 0 : gap + 2;
}

function insideFence(text: string): boolean {
  return text.split("\n").filter((line) => FENCE.test(line)).length % 2 === 1;
}

/** A table is held back until its rule is complete, so its head never shows as a line of pipes first. */
function withoutHalfTable(text: string): string {
  const start = lastBlockStart(text);
  const lines = text.slice(start).split("\n");
  const head = lines.findIndex((line) => line.trimStart().startsWith("|"));
  if (head === -1) return text;
  const rule = lines[head + 1];
  if (rule !== undefined && lines.length > head + 2 && TABLE_RULE.test(rule)) return text;
  return text.slice(0, start) + lines.slice(0, head).join("\n");
}

function openMarks(text: string, mark: RegExp): boolean {
  return (text.match(mark)?.length ?? 0) % 2 === 1;
}

/**
 * Closes what a half-written answer leaves open, only ever by leaving out or adding at the end, so places in the text
 * stay where they are. Bold text is bold from its first letter on, not only once its closing stars arrive.
 */
export function closeOpenMarks(text: string): string {
  if (insideFence(text)) return text;
  const settled = withoutHalfTable(text).replace(LONE_MARK, "$1");
  const block = settled.slice(lastBlockStart(settled));
  if (openMarks(block, /`/g)) return `${settled}\``;
  if (!openMarks(block, /\*\*/g)) return settled;
  const trimmed = settled.trimEnd();
  return /[^*]\*$/.test(trimmed) ? `${trimmed}*` : `${trimmed}**`;
}

export function parseMarkdown(text: string): Root {
  return fromMarkdown(text, {
    extensions: [gfmTable()],
    mdastExtensions: [gfmTableFromMarkdown()],
  });
}
