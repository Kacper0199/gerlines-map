/**
 * A lint for rule 1 of docs/signals.md: no query of the signal plane may hold a count per place.
 * Two rules. (1) A query that reads `train_notice` or `train_notice_board`, in any form (a CTE, a subquery, a join),
 * may hold no aggregate, GROUP BY, HAVING, DISTINCT, window or set operation unless it carries the comment
 * `place-lint reviewed: <reason>` that names why it holds no count per place; grouped reads go through
 * `train_notice_statistic`, which has no neutral rows. (2) Any other query is checked for a GROUP BY item, window
 * PARTITION BY item, DISTINCT ON item or aggregate FILTER condition that names a place column, positions resolved
 * against the select list. (3) A query that reads `notice_link` beside a notice table or view may not give a stop key
 * or a whole row of the link table out of a SELECT or RETURNING: joined by trip and stop index, the link gives back
 * the stop key the board view hides for a neutral row. The link's stop key may stand in a join condition, a filter or
 * an order. (4) The reviewed comment of rule 1 lets a query count notices, the neutral class among them, only as a
 * total: outside its aggregates such a query names no place, no train and no instant, so a count by kind or cause
 * (what the parser's own report gives an operator) can never stand beside the train, place and time of a notice.
 * It guards this repository's own queries, not every reader: each consumer carries its own test (rule 2).
 */

export const PLACE_COLUMNS =
  /\b(station_eva|eva|stop_key|stop_place_id|station_number|station|place|lon|lat|scheduled_at|stop_index)\b/i;

export interface PlaceFinding {
  readonly clause:
    | "GROUP BY"
    | "PARTITION BY"
    | "DISTINCT ON"
    | "FILTER"
    | "NOTICE READ"
    | "LINK STOP KEY"
    | "REVIEWED COUNT";
  readonly text: string;
}

/** The tables that hold neutral rows; `train_notice_statistic` does not. */
const NOTICE_TABLES = /\b(train_notice|train_notice_board)\b/i;

/**
 * The link table beside any notice table or view: a join of the two gives a neutral row's stop key back through its
 * trip and stop index, so such a query is a notice read too.
 */
const LINKED_NOTICES =
  /\bnotice_link\b[\s\S]*\btrain_notice\w*|\btrain_notice\w*[\s\S]*\bnotice_link\b/i;

/** The comment that lets a reviewed query over the notice tables group or aggregate: a reason of 20 characters. */
const REVIEWED = /place-lint reviewed: ([^*\n]{20,})/;

const GROUPING: readonly (readonly [string, RegExp])[] = [
  [
    "aggregate",
    /\b(count|sum|avg|min|max|array_agg|string_agg|json_agg|jsonb_agg|json_object_agg|jsonb_object_agg|bool_and|bool_or|every|bit_and|bit_or|percentile_cont|percentile_disc|mode|stddev|stddev_pop|stddev_samp|variance|var_pop|var_samp|xmlagg|range_agg|corr|covar_pop|covar_samp|regr_\w+)\s*\(/i,
  ],
  ["GROUP BY", /\bGROUP\s+BY\b/i],
  ["HAVING", /\bHAVING\b/i],
  ["DISTINCT", /\bDISTINCT\b/i],
  ["window", /\bOVER\s*(\(|\w)/i],
  ["set operation", /\b(UNION|INTERSECT|EXCEPT)\b/i],
];

/** Rule 1: what a query that reads the notice tables groups or aggregates without a reviewed reason. */
export function noticeReadFindings(query: string): PlaceFinding[] {
  const text = mask(query).replace(/\bIS\s+(NOT\s+)?DISTINCT\s+FROM\b/gi, " is_distinct_from ");
  if (!(NOTICE_TABLES.test(text) || LINKED_NOTICES.test(text)) || REVIEWED.test(query)) return [];
  return GROUPING.filter(([, pattern]) => pattern.test(text)).map(([what]) => ({
    clause: "NOTICE READ",
    text: what,
  }));
}

const END_OF_GROUP =
  /^(HAVING|ORDER\s+BY|WINDOW|LIMIT|OFFSET|UNION|EXCEPT|INTERSECT|FETCH|FOR|RETURNING|ON\s+CONFLICT)\b/i;

/** SQL text with comments removed and string literals emptied, so words inside them are not read as SQL. */
function mask(sql: string): string {
  return sql
    .replace(/\$\{[^}]*\}/g, "$0")
    .replace(/--[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/'(?:[^']|'')*'/g, "''");
}

/**
 * The bodies of functions and procedures written as a quoted string (`AS '...'`), unquoted, so they are read as SQL
 * too; `mask` empties every string, and a body in dollar quotes is read as SQL already.
 */
function quotedBodies(sql: string): string[] {
  const routine =
    /\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE)\b[\s\S]*?\bAS\s*'((?:[^']|'')*)'/gi;
  return [...sql.matchAll(routine)].map((match) => (match[1] ?? "").replace(/''/g, "'"));
}

/** Paren depth before each character. */
function depths(text: string): number[] {
  const result: number[] = [];
  let depth = 0;
  for (const char of text) {
    result.push(depth);
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
  }
  return result;
}

/** Splits `text[start, end)` at commas of `depth`. */
function splitTop(
  text: string,
  levels: readonly number[],
  start: number,
  end: number,
  depth: number,
): string[] {
  const items: string[] = [];
  let from = start;
  for (let i = start; i < end; i += 1) {
    if (text[i] === "," && levels[i] === depth) {
      items.push(text.slice(from, i).trim());
      from = i + 1;
    }
  }
  items.push(text.slice(from, end).trim());
  return items.filter((item) => item !== "");
}

/** Where a clause that starts at `start` on `depth` ends: a closing bracket below it, a clause keyword, or `;`. */
function clauseEnd(
  text: string,
  levels: readonly number[],
  start: number,
  depth: number,
  stop: RegExp,
): number {
  for (let i = start; i < text.length; i += 1) {
    if (levels[i] === depth && text[i] === ")") return i;
    if ((levels[i] ?? 0) < depth) return i;
    if (levels[i] !== depth) continue;
    if (text[i] === ";") return i;
    if (/\s/.test(text[i - 1] ?? " ") && stop.test(text.slice(i, i + 40))) return i;
  }
  return text.length;
}

/** The select list of the query level that holds `position`: the items between its SELECT and FROM. */
function selectList(text: string, levels: readonly number[], position: number): string[] | null {
  const depth = levels[position] ?? 0;
  let select = -1;
  for (const match of text.matchAll(/\bSELECT\b/gi)) {
    const at = match.index ?? 0;
    if (at > position) break;
    if (levels[at] === depth) select = at;
  }
  if (select < 0) return null;
  let start = select + "SELECT".length;
  const distinct = /^\s+DISTINCT(\s+ON\s*\()?/i.exec(text.slice(start));
  if (distinct) {
    start += distinct[0].length;
    if (distinct[1]) {
      while (start < text.length && levels[start] !== depth) start += 1;
      start += 1;
    }
  }
  const end = clauseEnd(text, levels, start, depth, /^FROM\b/i);
  return splitTop(text, levels, start, end, depth).map((item) => item.replace(/\s+AS\s+\w+$/i, ""));
}

interface Scan {
  readonly text: string;
  readonly levels: readonly number[];
}

/** GROUP BY items, a position resolved to its select item; a position that does not resolve is a finding. */
function groupItems(scan: Scan): string[] {
  const { text, levels } = scan;
  return [...text.matchAll(/\bGROUP\s+BY\b/gi)].flatMap((match) => {
    const at = match.index ?? 0;
    const depth = levels[at] ?? 0;
    const start = at + match[0].length;
    const items = splitTop(
      text,
      levels,
      start,
      clauseEnd(text, levels, start, depth, END_OF_GROUP),
      depth,
    );
    return items.map((item) => {
      if (!/^\d+$/.test(item)) return item;
      return (
        selectList(text, levels, at)?.[Number(item) - 1] ?? `unresolved position station ${item}`
      );
    });
  });
}

function partitionItems(scan: Scan): string[] {
  const { text, levels } = scan;
  return [...text.matchAll(/\bPARTITION\s+BY\b/gi)].flatMap((match) => {
    const depth = levels[match.index ?? 0] ?? 0;
    const start = (match.index ?? 0) + match[0].length;
    const end = clauseEnd(text, levels, start, depth, /^(ORDER\s+BY|ROWS|RANGE|GROUPS)\b/i);
    return splitTop(text, levels, start, end, depth);
  });
}

function distinctOnItems(scan: Scan): string[] {
  const { text, levels } = scan;
  return [...text.matchAll(/\bDISTINCT\s+ON\s*\(/gi)].flatMap((match) => {
    const open = (match.index ?? 0) + match[0].length - 1;
    const depth = (levels[open] ?? 0) + 1;
    return splitTop(text, levels, open + 1, clauseEnd(text, levels, open + 1, depth, /^$/), depth);
  });
}

function filterConditions(scan: Scan): string[] {
  const { text, levels } = scan;
  return [...text.matchAll(/\bFILTER\s*\(\s*WHERE\b/gi)].map((match) => {
    const start = (match.index ?? 0) + match[0].length;
    return text.slice(start, clauseEnd(text, levels, start, levels[start] ?? 0, /^$/)).trim();
  });
}

/** Every grouping, partition, DISTINCT ON and FILTER in a query that names a place column. */
export function placeFindings(query: string): PlaceFinding[] {
  const text = mask(query);
  const scan: Scan = { text, levels: depths(text) };
  const clauses: readonly (readonly [PlaceFinding["clause"], string[]])[] = [
    ["GROUP BY", groupItems(scan)],
    ["PARTITION BY", partitionItems(scan)],
    ["DISTINCT ON", distinctOnItems(scan)],
    ["FILTER", filterConditions(scan)],
  ];
  return clauses.flatMap(([clause, items]) =>
    items.filter((item) => PLACE_COLUMNS.test(item)).map((item) => ({ clause, text: item })),
  );
}

const AGGREGATE = GROUPING[0]?.[1] ?? /$^/;

/** A train or an instant of a notice; with `PLACE_COLUMNS`, what a reviewed count may not stand beside. */
const TRAIN_AND_TIME_COLUMNS =
  /\b(train_number|train_line|trip_instance_id|first_observed_at|last_observed_at|issued_at|valid_from|valid_to|deleted_at|withdrawn_at|superseded_at)\b/i;

/** `text` without the arguments of its aggregate calls and without its tests for NULL. */
function outsideAggregates(text: string): string {
  let rest = text.replace(/\b[\w.]+\s+IS\s+(?:NOT\s+)?NULL\b/gi, " ");
  for (let match = AGGREGATE.exec(rest); match !== null; match = AGGREGATE.exec(rest)) {
    const open = match.index + match[0].length - 1;
    const levels = depths(rest);
    let close = open + 1;
    while (close < rest.length && (levels[close] ?? 0) > (levels[open] ?? 0)) close += 1;
    rest = `${rest.slice(0, match.index)} aggregate ${rest.slice(close + 1)}`;
  }
  return rest;
}

/**
 * Rule 4: the place, train and time columns a reviewed query over the notice tables names outside its aggregates.
 * `notice_key` may stand in a condition (the one row of free messages is found by it), never in what is given out.
 */
export function reviewedCountFindings(query: string): PlaceFinding[] {
  const text = mask(query).replace(/\bIS\s+(NOT\s+)?DISTINCT\s+FROM\b/gi, " is_distinct_from ");
  if (!(NOTICE_TABLES.test(text) && REVIEWED.test(query))) return [];
  const rest = outsideAggregates(text);
  const named = [
    ...rest.matchAll(new RegExp(PLACE_COLUMNS.source, "gi")),
    ...rest.matchAll(new RegExp(TRAIN_AND_TIME_COLUMNS.source, "gi")),
  ].map((match) => match[0]);
  const given = outputItems({ text: rest, levels: depths(rest) }).filter((item) =>
    /\bnotice_key\b/i.test(item),
  );
  return [...new Set([...named, ...given])].map((found) => ({
    clause: "REVIEWED COUNT" as const,
    text: found,
  }));
}

const NOT_AN_ALIAS =
  /^(WHERE|ON|JOIN|LEFT|RIGHT|INNER|FULL|CROSS|NATURAL|USING|SET|GROUP|ORDER|LIMIT|OFFSET|UNION|INTERSECT|EXCEPT|HAVING|WINDOW|RETURNING|FOR|LATERAL|VALUES|SELECT|AND|OR)$/i;

/** The names the link table is read by in a query: its own, and each alias it is given. */
function linkNames(text: string): string[] {
  const names = new Set(["notice_link"]);
  for (const match of text.matchAll(/\bnotice_link\b(?:\s+AS)?\s+([A-Za-z_]\w*)/gi)) {
    const alias = match[1] ?? "";
    if (!NOT_AN_ALIAS.test(alias)) names.add(alias);
  }
  return [...names];
}

/** `item` without its subqueries, which are read as SELECTs of their own; a function call keeps its arguments. */
function withoutSubqueries(item: string): string {
  const levels = depths(item);
  let out = "";
  let skipAbove: number | null = null;
  for (let i = 0; i < item.length; i += 1) {
    const depth = levels[i] ?? 0;
    if (skipAbove !== null) {
      if (depth > skipAbove) continue;
      skipAbove = null;
    }
    if (item[i] === "(" && /^\(\s*(SELECT|WITH|VALUES)\b/i.test(item.slice(i, i + 40))) {
      skipAbove = depth;
      out += "()";
      continue;
    }
    out += item[i];
  }
  return out;
}

/** What every SELECT and RETURNING of a query gives out, item by item, at every level. */
function outputItems(scan: Scan): string[] {
  const { text, levels } = scan;
  const selected = [...text.matchAll(/\bSELECT\b/gi)].flatMap(
    (match) => selectList(text, levels, match.index ?? 0) ?? [],
  );
  const returned = [...text.matchAll(/\bRETURNING\b/gi)].flatMap((match) => {
    const start = (match.index ?? 0) + match[0].length;
    const depth = levels[start] ?? 0;
    return splitTop(text, levels, start, clauseEnd(text, levels, start, depth, /^$/), depth);
  });
  return [...selected, ...returned];
}

/**
 * Rule 3: what a query that reads the link table beside a notice table or view gives out of the link table's stop
 * key: the column by any of the link's names, a whole row of the link, an unqualified `stop_key` or `*`. A package
 * that composes its queries from fragments passes `anyLinkRead`: there a fragment that names the link table is held
 * to the rule whatever else it names, since the notices may stand in another fragment.
 */
export function linkStopKeyFindings(
  query: string,
  scope: "beside notices" | "anyLinkRead" = "beside notices",
): PlaceFinding[] {
  const text = mask(query);
  if (!(scope === "anyLinkRead" ? /\bnotice_link\b/i : LINKED_NOTICES).test(text)) return [];
  const names = linkNames(text).join("|");
  const fromLink = new RegExp(`(?<![\\w.])(?:${names})\\s*\\.\\s*(?:stop_key\\b|\\*)`, "i");
  const wholeRow = new RegExp(`(?<![\\w.])(?:${names})\\b(?!\\s*[.\\w(])`, "i");
  const unqualified = /(?<![\w.])stop_key\b|^\*$/i;
  return outputItems({ text, levels: depths(text) })
    .map(withoutSubqueries)
    .filter((item) => fromLink.test(item) || wholeRow.test(item) || unqualified.test(item))
    .map((item) => ({ clause: "LINK STOP KEY" as const, text: item }));
}

const SQL_TAG = /\bsql(?:<[^`]*?>)?$/;

/**
 * Reads a template literal from the character after its opening backtick: its text with every interpolation replaced
 * by `$0`, and where it ends. The `sql` templates nested in its interpolations are added to `found`.
 */
function readTemplate(text: string, start: number, found: string[]): { body: string; end: number } {
  let body = "";
  let i = start;
  while (i < text.length) {
    const char = text[i];
    if (char === "\\") {
      body += text.slice(i, i + 2);
      i += 2;
    } else if (char === "`") {
      return { body, end: i + 1 };
    } else if (char === "$" && text[i + 1] === "{") {
      i = skipInterpolation(text, i + 2, found);
      body += "$0";
    } else {
      body += char;
      i += 1;
    }
  }
  return { body, end: i };
}

/** Where the interpolation that opened before `start` closes; templates inside it are read on the way. */
function skipInterpolation(text: string, start: number, found: string[]): number {
  let depth = 1;
  let i = start;
  while (i < text.length && depth > 0) {
    const char = text[i];
    if (char === "`") {
      i = readNested(text, i, found);
    } else if (char === "'" || char === '"') {
      i = skipQuoted(text, i);
    } else {
      depth += char === "{" ? 1 : char === "}" ? -1 : 0;
      i += 1;
    }
  }
  return i;
}

/** Reads the template that opens at `at`, keeps it when it is tagged `sql`, and gives where it ends. */
function readNested(text: string, at: number, found: string[]): number {
  const inner = readTemplate(text, at + 1, found);
  if (SQL_TAG.test(text.slice(Math.max(0, at - 200), at))) found.push(inner.body);
  return inner.end;
}

function skipQuoted(text: string, start: number): number {
  const quote = text[start];
  let i = start + 1;
  while (i < text.length && text[i] !== quote && text[i] !== "\n") i += text[i] === "\\" ? 2 : 1;
  return i + 1;
}

/**
 * The bodies of the `sql` template literals of a TypeScript source, each whole: an interpolation stands as `$0`, and
 * the text after an interpolation that holds a template of its own is still part of the body. A template nested in an
 * interpolation is a body too.
 */
function sqlTemplates(text: string): string[] {
  const found: string[] = [];
  const opener = /\bsql(?:<[^`]*?>)?`/g;
  for (let match = opener.exec(text); match !== null; match = opener.exec(text)) {
    const read = readTemplate(text, match.index + match[0].length, found);
    found.push(read.body);
    opener.lastIndex = read.end;
  }
  return found;
}

/** The SQL of a source file: the bodies of `sql` template literals in TypeScript, the statements of a SQL file. */
export function sqlFragments(name: string, text: string): string[] {
  if (name.endsWith(".sql"))
    return [
      ...mask(text).split(";"),
      ...quotedBodies(text).flatMap((body) => body.split(";")),
    ].filter((part) => part.trim() !== "");
  return sqlTemplates(text);
}
