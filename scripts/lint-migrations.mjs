#!/usr/bin/env node
// Lint of the SQL migrations in packages/db/migrations (rules and the marker: packages/db/README.md, "Migration safety").
//   (a) every up file has a down file and the reverse, names are NNNN_snake_name with one name per number, numbers
//       above the baseline run on without a gap, and a migration that is not on the comparison base is numbered above
//       the newest migration of the base
//   (b) a migration file of the comparison base is byte-identical here: an applied migration is never edited
//   (c) in up files above the baseline a destructive statement fails unless it carries
//       `-- contract: <earlier migration number or release> <reason>`, deny by default: any DROP but of an index,
//       trigger, policy or statistics; objects created earlier in the same file are exempt; DO blocks and the bodies of
//       routines the file creates and calls are read the same way
//   (d) notes that never fail: an index built without CONCURRENTLY on an existing table, an ALTER of an existing
//       hypertable, a constraint added to an existing table, a DROP without IF EXISTS in a down file
//   (e) the persons guards of 0111 stay: no migration but the down file of 0111 drops or replaces one of its
//       functions, drops, disables or sets to replica one of its triggers, disables the triggers of a table they stand
//       on, or sets session_replication_role; no marker lifts this, a change of the guards names its file in
//       PERSONS_GUARDS.changedBy
// SQL the tokenizer cannot read fails above the baseline. Migrations up to the baseline are grandfathered: what (c)
// and (d) would say about them is listed, never failed. The comparison base is the merge base with --base, CHECK_BASE,
// or main (origin/main on main), as in scripts/check.mjs. With --ci (the CI policy job) a branch keeps that base, and
// main (or a detached HEAD at origin/main's tip) takes MIGRATION_GREEN_BASE, else MIGRATION_PUSH_BEFORE, else HEAD^1
// (only the last commit, named in the header), and refuses to compare a parentless or shallow HEAD that has migrations
// with itself. A marker's commit or tag is an ancestor of HEAD.
// Usage: node scripts/lint-migrations.mjs [--base <ref> | --ci] [--dir <migrations folder>] [--verbose]
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CheckUsageError, repoRoot, resolveBase } from "./check.mjs";

export const MIGRATIONS_DIR = "packages/db/migrations";
export const BASELINE = 101;

const FILE_NAME = /^(\d{4})_([a-z0-9]+(?:_[a-z0-9]+)*)\.(up|down)\.sql$/;
const WORD_START = /[A-Za-z_\u0080-￿]/;
const WORD_CHAR = /[A-Za-z0-9_$\u0080-￿]/;
const DOLLAR_TAG = /^\$(?:[A-Za-z_\u0080-￿][A-Za-z0-9_\u0080-￿]*)?\$/;
const NUMBER = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/;
const PUNCT = "(),;.[]:+-*/<>=~!@#%^&|`?";
const MARKER = /^--\s*contract:(.*)$/i;
const MARKER_BODY = /^\s*(\d{4}|v\d+(?:\.\d+)*|[0-9a-f]{7,40})\s+(\S.*?)\s*$/;

/**
 * The guards that hold rule 1 of docs/signals.md in the database (migration 0111), and the only files that may take
 * one away or change it. A later migration that has to change a guard is added to `changedBy` in the same change.
 */
export const PERSONS_GUARDS = {
  triggers: [
    "notice_persons_guard",
    "cause_map_only_stricter",
    "cause_map_only_stricter_truncate",
    "cause_code_neutral_fixed",
    "cause_code_neutral_fixed_truncate",
  ],
  functions: [
    "notice_source_persons",
    "notice_persons_guard",
    "cause_map_only_stricter",
    "cause_code_neutral_fixed",
  ],
  tables: ["train_notice", "cause_map", "cause_code"],
  changedBy: ["0111_notice_persons_guard.down.sql"],
};

export const FAILING_RULES = {
  "persons-guard":
    "a persons guard of 0111 dropped, replaced, disabled or bypassed (rule 1 of docs/signals.md is held by it)",
  "drop-table": "DROP TABLE",
  "drop-view": "DROP VIEW",
  "drop-materialized-view": "DROP MATERIALIZED VIEW",
  "drop-schema": "DROP SCHEMA",
  "drop-type": "DROP TYPE",
  "drop-function": "DROP FUNCTION, ROUTINE or AGGREGATE",
  "drop-procedure": "DROP PROCEDURE",
  "drop-sequence": "DROP SEQUENCE",
  "drop-extension": "DROP EXTENSION",
  "drop-other": "a DROP of a kind outside the allow list (index, trigger, policy, statistics)",
  "alter-object":
    "ALTER TYPE, DOMAIN, FUNCTION, PROCEDURE, ROUTINE, AGGREGATE, SEQUENCE or SCHEMA with RENAME, DROP, SET SCHEMA, SET NOT NULL or an attribute type change",
  "alter-column-drop": "ALTER COLUMN ... DROP IDENTITY or EXPRESSION",
  "checked-column":
    "a column added to an existing table with a CHECK and no default (older writers leave it NULL, which the check may refuse)",
  "update-all": "UPDATE without WHERE",
  "drop-column": "DROP COLUMN",
  "rename-table": "a table or view renamed or moved to another schema",
  "rename-column": "a column renamed",
  "column-type": "ALTER COLUMN ... TYPE",
  "set-not-null": "SET NOT NULL",
  "not-null-column": "a NOT NULL column without a default added to an existing table",
  truncate: "TRUNCATE",
  "delete-all": "DELETE without WHERE",
  "drop-chunks": "drop_chunks (deletes hypertable rows)",
  "retention-policy": "add_retention_policy (deletes hypertable rows on a schedule)",
};

export const NOTE_RULES = {
  "index-not-concurrent": "an index built without CONCURRENTLY on an existing table",
  "hypertable-alter": "an ALTER of an existing hypertable",
  "constraint-added": "a constraint added to an existing table",
  "down-if-exists": "a DROP without IF EXISTS in a down file",
  "marker-unused": "a contract marker on a statement with nothing destructive",
};

export class SqlReadError extends Error {
  constructor(message, line) {
    super(message);
    this.line = line;
  }
}

function newlines(text) {
  return text.split("\n").length - 1;
}

function take(state, end, token) {
  const text = state.sql.slice(state.i, end);
  if (token) state.tokens.push({ text, line: state.line, ...token });
  state.line += newlines(text);
  state.i = end;
  return true;
}

function blockCommentEnd(sql, from, line) {
  let depth = 0;
  let i = from;
  while (i < sql.length) {
    if (sql.startsWith("/*", i)) {
      depth += 1;
      i += 2;
    } else if (sql.startsWith("*/", i)) {
      depth -= 1;
      i += 2;
      if (depth === 0) return i;
    } else {
      i += 1;
    }
  }
  throw new SqlReadError("a block comment is not closed", line);
}

function quotedEnd(sql, from, quote, backslash, line) {
  let i = from + 1;
  while (i < sql.length) {
    const char = sql[i];
    if (backslash && char === "\\") {
      i += 2;
    } else if (char === quote) {
      if (sql[i + 1] !== quote) return i + 1;
      i += 2;
    } else {
      i += 1;
    }
  }
  throw new SqlReadError(
    quote === '"' ? "a quoted name is not closed" : "a string is not closed",
    line,
  );
}

function lexSpace(state) {
  const match = /^\s+/.exec(state.sql.slice(state.i, state.i + 256));
  return match ? take(state, state.i + match[0].length) : false;
}

function lexComment(state) {
  const { sql, i } = state;
  if (sql.startsWith("--", i)) {
    const end = sql.indexOf("\n", i);
    return take(state, end === -1 ? sql.length : end, { type: "comment" });
  }
  if (sql.startsWith("/*", i)) {
    return take(state, blockCommentEnd(sql, i, state.line), { type: "comment" });
  }
  return false;
}

function stringToken(state, quoteAt, backslash) {
  const end = quotedEnd(state.sql, quoteAt, "'", backslash, state.line);
  return take(state, end, { type: "string", value: state.sql.slice(quoteAt + 1, end - 1) });
}

function lexString(state) {
  return state.sql[state.i] === "'" ? stringToken(state, state.i, false) : false;
}

function identToken(state, quoteAt) {
  const end = quotedEnd(state.sql, quoteAt, '"', false, state.line);
  const value = state.sql.slice(quoteAt + 1, end - 1).replaceAll('""', '"');
  if (value === "") throw new SqlReadError("a quoted name is empty", state.line);
  return take(state, end, { type: "ident", value });
}

function lexQuotedName(state) {
  return state.sql[state.i] === '"' ? identToken(state, state.i) : false;
}

function lexDollar(state) {
  const { sql, i } = state;
  if (sql[i] !== "$") return false;
  const tag = DOLLAR_TAG.exec(sql.slice(i, i + 128))?.[0];
  if (tag === undefined) {
    const param = /^\$\d+/.exec(sql.slice(i, i + 16))?.[0];
    return param ? take(state, i + param.length, { type: "param" }) : false;
  }
  const close = sql.indexOf(tag, i + tag.length);
  if (close === -1)
    throw new SqlReadError(`the dollar-quoted text ${tag} is not closed`, state.line);
  return take(state, close + tag.length, {
    type: "string",
    value: sql.slice(i + tag.length, close),
    bodyLine: state.line + newlines(sql.slice(i, i + tag.length)),
  });
}

function lexNumber(state) {
  const match = NUMBER.exec(state.sql.slice(state.i, state.i + 64));
  return match ? take(state, state.i + match[0].length, { type: "number" }) : false;
}

function prefixedLiteral(state, end, word) {
  const { sql } = state;
  const upper = word.toUpperCase();
  if (sql[end] === "'" && upper === "E") return stringToken(state, end, true);
  if (sql[end] === "'" && ["B", "X", "N"].includes(upper)) return stringToken(state, end, false);
  if (upper === "U" && sql.startsWith("&'", end)) return stringToken(state, end + 1, false);
  if (upper === "U" && sql.startsWith('&"', end)) return identToken(state, end + 1);
  return false;
}

function lexWord(state) {
  const { sql, i } = state;
  if (!WORD_START.test(sql[i] ?? "")) return false;
  let end = i + 1;
  while (end < sql.length && WORD_CHAR.test(sql[end] ?? "")) end += 1;
  const word = sql.slice(i, end);
  if (prefixedLiteral(state, end, word)) return true;
  return take(state, end, {
    type: "word",
    value: word.toLowerCase(),
    upper: word.toUpperCase(),
  });
}

function lexPunct(state) {
  const char = state.sql[state.i] ?? "";
  if (char === "\\")
    throw new SqlReadError("a backslash outside a string (a psql command?)", state.line);
  return PUNCT.includes(char) ? take(state, state.i + 1, { type: "punct" }) : false;
}

const LEXERS = [
  lexSpace,
  lexComment,
  lexString,
  lexQuotedName,
  lexDollar,
  lexNumber,
  lexWord,
  lexPunct,
];

export function tokenize(sql) {
  const state = { sql, i: 0, line: 1, tokens: [] };
  while (state.i < sql.length) {
    const before = state.i;
    if (!LEXERS.some((lex) => lex(state)) || state.i === before) {
      throw new SqlReadError(`cannot read ${JSON.stringify(sql[state.i])}`, state.line);
    }
  }
  return state.tokens;
}

const isWord = (token, ...words) => token?.type === "word" && words.includes(token.upper);
const isPunct = (token, text) => token?.type === "punct" && token.text === text;

function closeStatement(state, endLine) {
  if (state.current.tokens.length > 0) {
    state.current.endLine = endLine;
    state.statements.push(state.current);
    state.previous = state.current;
  }
  state.current = { tokens: [], comments: [] };
}

function addComment(state, token) {
  const { previous } = state;
  const trailing = previous && token.line === previous.endLine && token.text.startsWith("--");
  (trailing ? previous : state.current).comments.push(token);
  if (!trailing) state.previous = undefined;
}

export function splitStatements(tokens) {
  const state = { statements: [], current: { tokens: [], comments: [] }, previous: undefined };
  for (const token of tokens) {
    if (token.type === "comment") {
      addComment(state, token);
    } else if (isPunct(token, ";")) {
      closeStatement(state, token.line);
    } else {
      state.current.tokens.push(token);
      state.previous = undefined;
    }
  }
  closeStatement(state, state.current.tokens.at(-1)?.line ?? 0);
  return state.statements;
}

function unreadableForm(tokens) {
  const atomic = tokens.findIndex(
    (token, i) => isWord(token, "BEGIN") && isWord(tokens[i + 1], "ATOMIC"),
  );
  if (atomic >= 0)
    return {
      line: tokens[atomic].line,
      message: "a BEGIN ATOMIC body is not read; use a dollar-quoted body",
    };
  const copy = isWord(tokens[0], "COPY") && tokens.some((token) => isWord(token, "STDIN"));
  return copy ? { line: tokens[0].line, message: "COPY FROM STDIN data is not read" } : undefined;
}

function skipPhrase(tokens, i, phrase) {
  return phrase.every((word, k) => isWord(tokens[i + k], word)) ? i + phrase.length : i;
}

function skipParens(tokens, i) {
  if (!isPunct(tokens[i], "(")) return i;
  let depth = 0;
  for (let j = i; j < tokens.length; j += 1) {
    if (isPunct(tokens[j], "(")) depth += 1;
    if (isPunct(tokens[j], ")")) depth -= 1;
    if (depth === 0) return j + 1;
  }
  return tokens.length;
}

const namePart = (token) =>
  token?.type === "word" || token?.type === "ident" ? token.value : undefined;

function nameAt(tokens, i) {
  const parts = [];
  let j = i;
  while (namePart(tokens[j]) !== undefined) {
    parts.push(namePart(tokens[j]));
    j += 1;
    if (!isPunct(tokens[j], ".")) break;
    j += 1;
  }
  if (parts.length === 0) return undefined;
  return { parts, name: parts.length === 1 ? `public.${parts[0]}` : parts.join("."), next: j };
}

function nameList(tokens, i, prefix) {
  const names = [];
  let j = i;
  for (;;) {
    const found = nameAt(tokens, j);
    if (!found) return names;
    names.push(prefix ? `${prefix}${found.parts.join(".")}` : found.name);
    j = skipParens(tokens, found.next);
    if (!isPunct(tokens[j], ",")) return names;
    j += 1;
  }
}

const TYPE_ALIASES = {
  int: "integer",
  int4: "integer",
  int2: "smallint",
  int8: "bigint",
  float8: "double precision",
  float4: "real",
  bool: "boolean",
  varchar: "character varying",
  char: "character",
  bpchar: "character",
  decimal: "numeric",
  timestamptz: "timestamp with time zone",
  "timestamp without time zone": "timestamp",
  timetz: "time with time zone",
  "time without time zone": "time",
  varbit: "bit varying",
};
const MULTIWORD_TYPES = new Set([
  "double precision",
  "character varying",
  "timestamp with time zone",
  "timestamp without time zone",
  "time with time zone",
  "time without time zone",
  "bit varying",
]);
const ARG_MODES = ["IN", "OUT", "INOUT", "VARIADIC"];

function appendTypeToken(words, token) {
  const last = words.length - 1;
  if (isPunct(token, "]") && last >= 0) words[last] += "[]";
  if (isPunct(token, ".") && last >= 0) words[last] += ".";
  const part = namePart(token);
  if (part === undefined) return;
  if (last >= 0 && words[last].endsWith(".")) words[last] += part;
  else words.push(part);
}

function typeWords(tokens) {
  const words = [];
  for (const token of tokens) appendTypeToken(words, token);
  return words;
}

function normalType(words) {
  const joined = words.join(" ");
  const array = joined.endsWith("[]") ? "[]" : "";
  const bare = joined.slice(0, joined.length - array.length);
  return `${TYPE_ALIASES[bare] ?? bare}${array}`;
}

function argType(tokens) {
  const outer = topLevel(tokens).filter((token) => !isPunct(token, "(") && !isPunct(token, ")"));
  const cut = outer.findIndex((token) => isWord(token, "DEFAULT") || isPunct(token, "="));
  const plain = cut >= 0 ? outer.slice(0, cut) : outer;
  if (isWord(plain[0], "OUT")) return undefined;
  const words = typeWords(isWord(plain[0], ...ARG_MODES) ? plain.slice(1) : plain);
  const whole = words.join(" ");
  const named = words.length > 1 && !MULTIWORD_TYPES.has(whole.replace(/\[\]$/, ""));
  return normalType(named ? words.slice(1) : words);
}

export function routineKey(tokens, found) {
  if (!isPunct(tokens[found.next], "(")) return { key: `routine:${found.name}`, next: found.next };
  const close = skipParens(tokens, found.next);
  const types = splitTopLevel(tokens.slice(found.next + 1, close - 1))
    .map(argType)
    .filter((type) => type !== undefined);
  return { key: `routine:${found.name}(${types.join(",")})`, next: close };
}

function routineList(tokens, i) {
  const keys = [];
  let j = i;
  for (;;) {
    const found = nameAt(tokens, j);
    if (!found) return keys;
    const { key, next } = routineKey(tokens, found);
    keys.push(key);
    if (!isPunct(tokens[next], ",")) return keys;
    j = next + 1;
  }
}

export function isCreated(created, target) {
  if (created.has(target)) return true;
  if (!target.startsWith("routine:") || target.includes("(")) return false;
  return [...created].some((name) => name.startsWith(`${target}(`));
}

function splitTopLevel(tokens) {
  const parts = [[]];
  let depth = 0;
  for (const token of tokens) {
    if (isPunct(token, "(")) depth += 1;
    if (isPunct(token, ")")) depth -= 1;
    if (depth === 0 && isPunct(token, ",")) parts.push([]);
    else parts.at(-1).push(token);
  }
  return parts.filter((part) => part.length > 0);
}

function topLevel(tokens) {
  const result = [];
  let depth = 0;
  for (const token of tokens) {
    if (isPunct(token, ")")) depth -= 1;
    if (depth === 0) result.push(token);
    if (isPunct(token, "(")) depth += 1;
  }
  return result;
}

const hasPhrase = (tokens, phrase) => tokens.some((_, i) => skipPhrase(tokens, i, phrase) > i);

export const DROP_ALLOWED = [["INDEX"], ["TRIGGER"], ["POLICY"], ["STATISTICS"]];
const ROUTINE = "routine";

const DROP_KINDS = [
  [["MATERIALIZED", "VIEW"], "drop-materialized-view"],
  [["FOREIGN", "TABLE"], "drop-table"],
  [["TABLE"], "drop-table"],
  [["VIEW"], "drop-view"],
  [["SCHEMA"], "drop-schema", "schema:"],
  [["TYPE"], "drop-type"],
  [["DOMAIN"], "drop-type"],
  [["FUNCTION"], "drop-function", ROUTINE],
  [["PROCEDURE"], "drop-procedure", ROUTINE],
  [["ROUTINE"], "drop-function", ROUTINE],
  [["AGGREGATE"], "drop-function", ROUTINE],
  [["SEQUENCE"], "drop-sequence"],
  [["EXTENSION"], "drop-extension", "extension:"],
];

function dropStatement(tokens) {
  if (!isWord(tokens[0], "DROP")) return [];
  if (DROP_ALLOWED.some((phrase) => skipPhrase(tokens, 1, phrase) > 1)) return [];
  const line = tokens[0].line;
  for (const [phrase, rule, prefix] of DROP_KINDS) {
    const after = skipPhrase(tokens, 1, phrase);
    if (after === 1) continue;
    const start = skipPhrase(tokens, after, ["IF", "EXISTS"]);
    const targets =
      prefix === ROUTINE ? routineList(tokens, start) : nameList(tokens, start, prefix);
    return [{ rule, targets, line, what: targets.join(", ").replaceAll("routine:", "") }];
  }
  const kind = topLevel(tokens)
    .slice(1, 3)
    .map((token) => token.text.toUpperCase())
    .join(" ");
  return [{ rule: "drop-other", targets: [], line, what: `DROP ${kind}` }];
}

const ALTERED_OBJECTS = [
  ["TYPE"],
  ["DOMAIN"],
  ["FUNCTION"],
  ["PROCEDURE"],
  ["ROUTINE"],
  ["AGGREGATE"],
  ["SEQUENCE"],
  ["SCHEMA"],
];

function attributeTypeChange(rest, i) {
  if (!(isWord(rest[i], "ATTRIBUTE") && isWord(rest[i - 1], "ALTER"))) return undefined;
  const typed = rest.slice(i + 1, i + 6).some((later) => isWord(later, "TYPE"));
  return typed ? "ALTER ATTRIBUTE ... TYPE" : undefined;
}

function objectActionAt(rest, i) {
  const token = rest[i];
  const next = rest[i + 1];
  if (isWord(token, "RENAME")) return isWord(next, "CONSTRAINT") ? undefined : "RENAME";
  if (isWord(token, "SET") && isWord(next, "SCHEMA")) return "SET SCHEMA";
  if (isWord(token, "SET") && isWord(next, "NOT")) return "SET NOT NULL";
  if (isWord(token, "DROP") && !isWord(next, "DEFAULT", "NOT", "CONSTRAINT")) {
    return `DROP ${(next?.text ?? "").toUpperCase()}`;
  }
  return attributeTypeChange(rest, i);
}

function destructiveObjectAction(rest) {
  for (let i = 0; i < rest.length; i += 1) {
    const action = objectActionAt(rest, i);
    if (action) return action;
  }
  return undefined;
}

const ROUTINE_KINDS = ["FUNCTION", "PROCEDURE", "ROUTINE", "AGGREGATE"];

export function alteredObject(tokens) {
  if (!isWord(tokens[0], "ALTER")) return undefined;
  const phrase = ALTERED_OBJECTS.find((candidate) => skipPhrase(tokens, 1, candidate) > 1);
  if (!phrase) return undefined;
  const found = nameAt(tokens, skipPhrase(tokens, 1 + phrase.length, ["IF", "EXISTS"]));
  if (!found) return undefined;
  const routine = ROUTINE_KINDS.includes(phrase[0]) ? routineKey(tokens, found) : undefined;
  const target =
    routine?.key ?? (phrase[0] === "SCHEMA" ? `schema:${found.parts.join(".")}` : found.name);
  const rest = topLevel(tokens.slice(routine?.next ?? skipParens(tokens, found.next)));
  return { phrase, found, target, rest };
}

function alterObjectStatement(tokens) {
  const altered = alteredObject(tokens);
  if (!altered) return [];
  const { phrase, found, target } = altered;
  const action = destructiveObjectAction(altered.rest);
  if (!action) return [];
  return [
    {
      rule: "alter-object",
      targets: [target],
      line: tokens[0].line,
      what: `ALTER ${phrase[0]} ${found.parts.join(".")} ${action}`,
    },
  ];
}

const RELATIONS = [["MATERIALIZED", "VIEW"], ["FOREIGN", "TABLE"], ["TABLE"], ["VIEW"]];

export function alteredRelation(tokens) {
  if (!isWord(tokens[0], "ALTER")) return undefined;
  for (const phrase of RELATIONS) {
    const after = skipPhrase(tokens, 1, phrase);
    if (after === 1) continue;
    const found = nameAt(
      tokens,
      skipPhrase(tokens, skipPhrase(tokens, after, ["IF", "EXISTS"]), ["ONLY"]),
    );
    if (!found) return undefined;
    const next = isPunct(tokens[found.next], "*") ? found.next + 1 : found.next;
    return { table: found.name, actions: splitTopLevel(tokens.slice(next)), line: tokens[0].line };
  }
  return undefined;
}

function columnAfter(action, i) {
  const j = skipPhrase(action, skipPhrase(action, i, ["COLUMN"]), ["IF", "EXISTS"]);
  return { column: namePart(action[j]), next: j + 1 };
}

function renameAction(action, table) {
  const line = action[0].line;
  if (isWord(action[1], "TO"))
    return [{ rule: "rename-table", targets: [table], line, what: table }];
  if (isWord(action[1], "CONSTRAINT")) return [];
  const { column } = columnAfter(action, 1);
  return [{ rule: "rename-column", targets: [table], line, what: `${table}.${column}` }];
}

function dropAction(action, table) {
  if (isWord(action[1], "CONSTRAINT")) return [];
  const { column } = columnAfter(action, 1);
  return [
    { rule: "drop-column", targets: [table], line: action[0].line, what: `${table}.${column}` },
  ];
}

function alterColumnAction(action, table) {
  if (isWord(action[1], "CONSTRAINT")) return [];
  const { column, next } = columnAfter(action, 1);
  const what = `${table}.${column}`;
  const line = action[0].line;
  const typeAt = skipPhrase(action, next, ["SET", "DATA"]);
  if (isWord(action[typeAt], "TYPE"))
    return [{ rule: "column-type", targets: [table], line, what }];
  if (skipPhrase(action, next, ["SET", "NOT", "NULL"]) > next) {
    return [{ rule: "set-not-null", targets: [table], line, what }];
  }
  if (isWord(action[next], "DROP") && !isWord(action[next + 1], "DEFAULT", "NOT")) {
    const dropped = (action[next + 1]?.text ?? "").toUpperCase();
    return [{ rule: "alter-column-drop", targets: [table], line, what: `${what} DROP ${dropped}` }];
  }
  return [];
}

const CONSTRAINT_STARTS = ["CONSTRAINT", "PRIMARY", "UNIQUE", "CHECK", "FOREIGN", "EXCLUDE"];

function addAction(action, table) {
  const line = action[0].line;
  if (isWord(action[1], ...CONSTRAINT_STARTS)) {
    return [{ rule: "constraint-added", targets: [table], line, what: table }];
  }
  const start = skipPhrase(action, skipPhrase(action, 1, ["COLUMN"]), ["IF", "NOT", "EXISTS"]);
  const column = namePart(action[start]);
  const definition = topLevel(action.slice(start + 1));
  const required =
    hasPhrase(definition, ["NOT", "NULL"]) || hasPhrase(definition, ["PRIMARY", "KEY"]);
  const filled = definition.some((token) => isWord(token, "DEFAULT", "GENERATED"));
  const checked = definition.some((token) => isWord(token, "CHECK"));
  if (filled) return [];
  const what = `${table}.${column}`;
  if (required) return [{ rule: "not-null-column", targets: [table], line, what }];
  return checked ? [{ rule: "checked-column", targets: [table], line, what }] : [];
}

function actionFindings(action, table) {
  const first = action[0];
  if (isWord(first, "RENAME")) return renameAction(action, table);
  if (isWord(first, "SET") && isWord(action[1], "SCHEMA")) {
    return [{ rule: "rename-table", targets: [table], line: first.line, what: table }];
  }
  if (isWord(first, "DROP")) return dropAction(action, table);
  if (isWord(first, "ALTER")) return alterColumnAction(action, table);
  if (isWord(first, "ADD")) return addAction(action, table);
  return [];
}

function alterStatement(tokens, context) {
  const altered = alteredRelation(tokens);
  if (!altered) return [];
  const findings = altered.actions.flatMap((action) => actionFindings(action, altered.table));
  if (context?.hypertables.has(altered.table)) {
    findings.push({
      rule: "hypertable-alter",
      targets: [altered.table],
      line: altered.line,
      what: altered.table,
    });
  }
  return findings;
}

function truncateStatement(tokens) {
  if (!isWord(tokens[0], "TRUNCATE")) return [];
  const start = skipPhrase(tokens, skipPhrase(tokens, 1, ["TABLE"]), ["ONLY"]);
  const targets = nameList(tokens, start);
  return [{ rule: "truncate", targets, line: tokens[0].line, what: targets.join(", ") }];
}

function whereFollows(tokens, from) {
  let depth = 0;
  for (let i = from; i < tokens.length; i += 1) {
    if (isPunct(tokens[i], "(")) depth += 1;
    if (isPunct(tokens[i], ")")) depth -= 1;
    if (depth < 0 || (depth === 0 && isPunct(tokens[i], ";"))) return false;
    if (depth === 0 && isWord(tokens[i], "WHERE")) return true;
  }
  return false;
}

function startsDataStatement(tokens, i) {
  const previous = tokens[i - 1];
  if (previous === undefined || isPunct(previous, "(") || isPunct(previous, ";")) return true;
  return isWord(previous, "THEN", "ELSE", "LOOP", "BEGIN");
}

function updateStatement(tokens) {
  return tokens.flatMap((token, i) => {
    if (!(isWord(token, "UPDATE") && startsDataStatement(tokens, i))) return [];
    if (whereFollows(tokens, i + 1)) return [];
    const target = nameAt(tokens, skipPhrase(tokens, i + 1, ["ONLY"]));
    const targets = target ? [target.name] : [];
    return [{ rule: "update-all", targets, line: token.line, what: targets.join(", ") }];
  });
}

function deleteStatement(tokens) {
  const findings = [];
  for (const [i, token] of tokens.entries()) {
    if (!(isWord(token, "DELETE") && isWord(tokens[i + 1], "FROM"))) continue;
    if (whereFollows(tokens, i + 2)) continue;
    const target = nameAt(tokens, skipPhrase(tokens, i + 2, ["ONLY"]));
    const targets = target ? [target.name] : [];
    findings.push({ rule: "delete-all", targets, line: token.line, what: targets.join(", ") });
  }
  return findings;
}

const DATA_CALLS = { drop_chunks: "drop-chunks", add_retention_policy: "retention-policy" };

function dataCalls(tokens) {
  return tokens.flatMap((token, i) => {
    const name = namePart(token) ?? "";
    const rule = Object.hasOwn(DATA_CALLS, name) ? DATA_CALLS[name] : undefined;
    if (!(rule && isPunct(tokens[i + 1], "("))) return [];
    const relation = tokens.slice(i + 2).find((candidate) => candidate.type === "string");
    return [{ rule, targets: [], line: token.line, what: relation?.value ?? token.value }];
  });
}

function indexStatement(tokens, context) {
  const start = skipPhrase(tokens, 1, ["UNIQUE"]);
  if (!(isWord(tokens[0], "CREATE") && isWord(tokens[start], "INDEX"))) return [];
  if (isWord(tokens[start + 1], "CONCURRENTLY")) return [];
  const outer = topLevel(tokens);
  const on = outer.findIndex((token) => isWord(token, "ON"));
  const table = on >= 0 ? nameAt(outer, skipPhrase(outer, on + 1, ["ONLY"])) : undefined;
  if (!table || context?.created.has(table.name)) return [];
  return [
    { rule: "index-not-concurrent", targets: [table.name], line: tokens[0].line, what: table.name },
  ];
}

const SLICE_RULES = [dropStatement, alterStatement, alterObjectStatement, truncateStatement];
const READABLE_LANGUAGES = ["plpgsql", "sql"];
const ROUTINE_WORDS = ["FUNCTION", "PROCEDURE", "ROUTINE", "AGGREGATE"];

function readBody(body, line, label) {
  try {
    return {
      tokens: tokenize(body.value).map((token) => ({ ...token, line: token.line + line - 1 })),
    };
  } catch (error) {
    if (!(error instanceof SqlReadError)) throw error;
    return {
      unreadable: {
        rule: "unreadable",
        line: error.line + line - 1,
        what: `${label}: ${error.message}`,
      },
    };
  }
}

function bodyStatementFindings(tokens, context) {
  const starts = tokens.flatMap((token, i) =>
    isWord(token, "DROP", "ALTER", "TRUNCATE") && startsDataStatement(tokens, i) ? [i] : [],
  );
  return [
    ...starts.flatMap((i) => SLICE_RULES.flatMap((rule) => rule(tokens.slice(i), context))),
    ...deleteStatement(tokens),
    ...updateStatement(tokens),
    ...dataCalls(tokens),
    ...callFindings(tokens, context),
  ];
}

function bodyFindings(body, line, context, label) {
  const read = readBody(body, line, label);
  if (read.unreadable) return [read.unreadable];
  const opaque = read.tokens.find((token) => token.type === "word" && token.upper === "EXECUTE");
  if (opaque) {
    return [
      {
        rule: "unreadable",
        line: opaque.line,
        what: `EXECUTE in ${label} runs SQL the lint cannot read`,
      },
    ];
  }
  return splitStatements(read.tokens).flatMap((statement) => {
    const marker = context?.check ? markerOf(statement, context.check) : undefined;
    return bodyStatementFindings(statement.tokens, context).map((finding) =>
      finding.inner ? finding : { ...finding, inner: true, marker },
    );
  });
}

function doStatement(tokens, context) {
  if (!isWord(tokens[0], "DO")) return [];
  const body = tokens.find((token) => token.type === "string");
  const language = tokens.findIndex((token) => isWord(token, "LANGUAGE"));
  const named = language >= 0 ? (tokens[language + 1]?.value ?? "") : "plpgsql";
  if (!body || !READABLE_LANGUAGES.includes(named)) {
    return [{ rule: "unreadable", line: tokens[0].line, what: `a DO block in language ${named}` }];
  }
  return bodyFindings(body, body.bodyLine ?? body.line, context, "the DO block");
}

export function routineOf(tokens) {
  if (!isWord(tokens[0], "CREATE")) return undefined;
  const kind = skipPhrase(tokens, 1, ["OR", "REPLACE"]);
  if (!isWord(tokens[kind], "FUNCTION", "PROCEDURE")) return undefined;
  const found = nameAt(tokens, kind + 1);
  if (!found) return undefined;
  const outer = topLevel(tokens.slice(found.next));
  const as = outer.findIndex((token) => isWord(token, "AS"));
  const body = as >= 0 ? outer.slice(as + 1).find((token) => token.type === "string") : undefined;
  const at = outer.findIndex((token) => isWord(token, "LANGUAGE"));
  const language = at >= 0 ? (outer[at + 1]?.value ?? "") : "sql";
  return { name: found.name, body, language, line: tokens[0].line };
}

function calledRoutines(tokens, routines) {
  const calls = [];
  for (const [i, token] of tokens.entries()) {
    const part = namePart(token);
    if (part === undefined || !isPunct(tokens[i + 1], "(")) continue;
    const qualified = isPunct(tokens[i - 1], ".") && namePart(tokens[i - 2]) !== undefined;
    const name = qualified ? `${namePart(tokens[i - 2])}.${part}` : `public.${part}`;
    if (isWord(tokens[qualified ? i - 3 : i - 1], ...ROUTINE_WORDS)) continue;
    if (routines?.has(name)) calls.push({ name, line: token.line });
  }
  return calls;
}

function routineFindings(routine, context, calledAt) {
  const label = `the body of ${routine.name}, called on line ${calledAt}`;
  if (!(routine.body && READABLE_LANGUAGES.includes(routine.language))) {
    return [
      { rule: "unreadable", line: calledAt, what: `${label}, in language ${routine.language}` },
    ];
  }
  const body = routine.body;
  return bodyFindings(body, body.bodyLine ?? body.line, context, label);
}

function callFindings(tokens, context) {
  return calledRoutines(tokens, context?.routines).flatMap(({ name, line }) => {
    if (context.visiting.has(name)) return [];
    context.visiting.add(name);
    try {
      return context.routines
        .get(name)
        .flatMap((routine) => routineFindings(routine, context, line));
    } finally {
      context.visiting.delete(name);
    }
  });
}

const STATEMENT_RULES = [
  ...SLICE_RULES,
  deleteStatement,
  updateStatement,
  dataCalls,
  indexStatement,
  doStatement,
  callFindings,
];

export function statementFindings(tokens, context) {
  const unreadable = unreadableForm(tokens);
  if (unreadable) return [{ rule: "unreadable", line: unreadable.line, what: unreadable.message }];
  return STATEMENT_RULES.flatMap((rule) => rule(tokens, context));
}

const CREATED_KINDS = [
  ["MATERIALIZED", "VIEW"],
  ["FOREIGN", "TABLE"],
  ["RECURSIVE", "VIEW"],
  ["TABLE"],
  ["VIEW"],
  ["TYPE"],
  ["DOMAIN"],
  ["FUNCTION"],
  ["PROCEDURE"],
  ["AGGREGATE"],
  ["SEQUENCE"],
  ["SCHEMA"],
  ["EXTENSION"],
];
const CREATE_MODIFIERS = ["TEMP", "TEMPORARY", "UNLOGGED", "GLOBAL", "LOCAL"];

export function createdName(tokens) {
  if (!isWord(tokens[0], "CREATE") || isWord(tokens[1], "OR")) return undefined;
  let j = 1;
  while (isWord(tokens[j], ...CREATE_MODIFIERS)) j += 1;
  for (const phrase of CREATED_KINDS) {
    const after = skipPhrase(tokens, j, phrase);
    if (after === j) continue;
    const found = isWord(tokens[after], "IF") ? undefined : nameAt(tokens, after);
    if (!found) return undefined;
    if (phrase[0] === "SCHEMA" || phrase[0] === "EXTENSION") {
      return `${phrase[0].toLowerCase()}:${found.parts.join(".")}`;
    }
    return ROUTINE_KINDS.includes(phrase[0]) ? routineKey(tokens, found).key : found.name;
  }
  return undefined;
}

export function renamedTo(tokens) {
  const relation = alteredRelation(tokens);
  if (relation) {
    const [action] = relation.actions;
    if (
      !(relation.actions.length === 1 && isWord(action[0], "RENAME") && isWord(action[1], "TO"))
    ) {
      return undefined;
    }
    const schema = relation.table.slice(0, relation.table.lastIndexOf("."));
    return { from: relation.table, to: `${schema}.${namePart(action[2])}` };
  }
  const object = alteredObject(tokens);
  if (!(object && isWord(object.rest[0], "RENAME") && isWord(object.rest[1], "TO")))
    return undefined;
  const newName = namePart(object.rest[2]);
  if (object.phrase[0] === "SCHEMA") return { from: object.target, to: `schema:${newName}` };
  const from = object.target;
  const qualified = object.found.name;
  const renamed = `${qualified.slice(0, qualified.lastIndexOf("."))}.${newName}`;
  return { from, to: from.replace(qualified, renamed) };
}

function relationName(text) {
  const parts = text.split(".").map((part) => part.trim());
  const folded = parts.map((part) =>
    /^".*"$/.test(part) ? part.slice(1, -1) : part.toLowerCase(),
  );
  return folded.length === 1 ? `public.${folded[0]}` : folded.join(".");
}

export function hypertablesOf(tokens) {
  return tokens.flatMap((token, i) => {
    if (
      !(token.type === "word" && token.value === "create_hypertable" && isPunct(tokens[i + 1], "("))
    ) {
      return [];
    }
    const relation = tokens.slice(i + 2).find((candidate) => candidate.type === "string");
    return relation ? [relationName(relation.value)] : [];
  });
}

export const NO_REFS = { commit: () => false, ancestor: () => false, tag: () => false };

function refProblem(ref, { version, versions, refs = NO_REFS }) {
  if (/^\d{4}$/.test(ref)) {
    if (Number(ref) >= version) {
      return `a contract marker names an earlier migration than ${pad(version)}, not ${ref}`;
    }
    return versions.has(Number(ref))
      ? undefined
      : `a contract marker names ${ref}, no migration here`;
  }
  if (ref.startsWith("v")) {
    if (!refs.tag(ref)) return `a contract marker names ${ref}, no tag of this repository`;
    return refs.ancestor(`refs/tags/${ref}`)
      ? undefined
      : `a contract marker names ${ref}, a tag that is not an ancestor of HEAD`;
  }
  if (!refs.commit(ref)) return `a contract marker names ${ref}, no commit of this repository`;
  return refs.ancestor(ref)
    ? undefined
    : `a contract marker names ${ref}, a commit that is not an ancestor of HEAD`;
}

function markerOf(statement, check) {
  const comment = statement.comments.find((candidate) => MARKER.test(candidate.text));
  if (!comment) return undefined;
  const body = MARKER_BODY.exec(MARKER.exec(comment.text)?.[1] ?? "");
  const line = comment.line;
  if (!body) {
    return {
      line,
      error:
        "a contract marker reads `-- contract: <earlier migration number, vN.N release or commit> <reason>`",
    };
  }
  const [, ref = "", reason = ""] = body;
  const problem = refProblem(ref, check);
  return problem ? { line, error: problem } : { line, ref, reason };
}

export const pad = (version) => String(version).padStart(4, "0");

export function parseFileName(name) {
  const match = FILE_NAME.exec(name);
  if (!match) return undefined;
  const version = Number(match[1]);
  return version === 0 ? undefined : { version, name: match[2], direction: match[3] };
}

function readStatements(file, text) {
  try {
    return { statements: splitStatements(tokenize(text)) };
  } catch (error) {
    if (!(error instanceof SqlReadError)) throw error;
    return { unreadable: { file, line: error.line, rule: "unreadable", message: error.message } };
  }
}

function describeFinding(finding) {
  const rules = { ...FAILING_RULES, ...NOTE_RULES };
  const label =
    rules[finding.rule] ?? (finding.rule === "unreadable" ? "cannot be read" : finding.rule);
  return finding.rule === "unreadable" ? finding.what : `${label}: ${finding.what}`;
}

const INNER_HINT = "; inside a DO block or a called routine each statement carries its own marker";

function judgeFinding(entry, finding, marker) {
  if (finding.rule === "unreadable") return { ...entry, level: "fail" };
  if (finding.rule in NOTE_RULES) return { ...entry, level: "note" };
  if (!marker)
    return {
      ...entry,
      level: "fail",
      message: `${entry.message}${finding.inner ? INNER_HINT : ""}`,
    };
  if (marker.error)
    return { ...entry, level: "fail", message: `${entry.message}; ${marker.error}` };
  return {
    ...entry,
    level: "contract",
    message: `${entry.message} (contract ${marker.ref}: ${marker.reason})`,
  };
}

function judgeUp(file, statement, findings, check) {
  const marker = markerOf(statement, check);
  const results = findings.map((finding) =>
    judgeFinding(
      { file, line: finding.line, rule: finding.rule, message: describeFinding(finding) },
      finding,
      finding.inner ? finding.marker : marker,
    ),
  );
  const own = findings.filter((finding) => !finding.inner && finding.rule in FAILING_RULES);
  if (marker && own.length === 0) {
    const inner = findings.some((finding) => finding.inner);
    results.push({
      file,
      line: marker.line,
      rule: "marker-unused",
      level: "note",
      message: inner
        ? "a contract marker before a DO block or a call covers none of the statements inside it"
        : NOTE_RULES["marker-unused"],
    });
  }
  return results;
}

function remember(routines, tokens) {
  const routine = routineOf(tokens);
  if (routine) routines.set(routine.name, [...(routines.get(routine.name) ?? []), routine]);
}

function upFileResults(file, check, statements, hypertables) {
  const created = new Set();
  const routines = new Map();
  const results = [];
  for (const statement of statements) {
    const context = { created, hypertables, routines, visiting: new Set(), check };
    const findings = statementFindings(statement.tokens, context).filter(
      (finding) =>
        !(
          finding.targets?.length > 0 &&
          finding.targets.every((target) => isCreated(created, target))
        ),
    );
    results.push(...judgeUp(file, statement, findings, check));
    const name = createdName(statement.tokens);
    if (name) created.add(name);
    const renamed = renamedTo(statement.tokens);
    if (renamed && isCreated(created, renamed.from)) created.add(renamed.to);
    remember(routines, statement.tokens);
    for (const table of hypertablesOf(statement.tokens)) hypertables.add(table);
  }
  return results;
}

function downFileResults(file, statements) {
  return statements.flatMap((statement) => {
    const { tokens } = statement;
    const drop = isWord(tokens[0], "DROP") && !hasPhrase(tokens.slice(0, 6), ["IF", "EXISTS"]);
    const altered = alteredRelation(tokens);
    const actionDrop = altered?.actions.some(
      (action) => isWord(action[0], "DROP") && !hasPhrase(action.slice(0, 4), ["IF", "EXISTS"]),
    );
    if (!(drop || actionDrop)) return [];
    const what = topLevel(tokens)
      .slice(0, 4)
      .map((token) => token.text)
      .join(" ");
    return [
      {
        file,
        line: tokens[0].line,
        rule: "down-if-exists",
        level: "note",
        message: `${NOTE_RULES["down-if-exists"]}: ${what}`,
      },
    ];
  });
}

const nameProblem = (file, message) => ({ file, line: 0, rule: "names", level: "fail", message });

function pairsOf(names, problems) {
  const pairs = new Map();
  for (const file of names) {
    const parsed = parseFileName(file);
    if (!parsed) {
      problems.push(
        nameProblem(
          file,
          "not a migration file: names are NNNN_snake_name.up.sql and .down.sql, NNNN from 0001",
        ),
      );
      continue;
    }
    const pair = pairs.get(parsed.version) ?? { names: new Set(), directions: new Set() };
    pair.names.add(parsed.name);
    pair.directions.add(parsed.direction);
    pairs.set(parsed.version, pair);
  }
  return pairs;
}

function pairProblems(pairs) {
  return [...pairs].flatMap(([version, pair]) => [
    ...(pair.names.size > 1
      ? [
          nameProblem(
            pad(version),
            `number ${pad(version)} is used by ${[...pair.names].join(" and ")}`,
          ),
        ]
      : []),
    ...["up", "down"]
      .filter((direction) => !pair.directions.has(direction))
      .map((direction) =>
        nameProblem(pad(version), `migration ${pad(version)} has no ${direction} file`),
      ),
  ]);
}

function gapProblems(versions, baseline) {
  const above = versions.filter((version) => version > baseline).sort((a, b) => a - b);
  return above.flatMap((version, index) =>
    version === baseline + 1 + index
      ? []
      : [
          nameProblem(
            pad(version),
            `numbers above the baseline ${pad(baseline)} run on without a gap: expected ${pad(baseline + 1 + index)}, found ${pad(version)}`,
          ),
        ],
  );
}

function lateProblems(names, base) {
  if (!base) return [];
  const newest = Math.max(0, ...[...base.keys()].map((file) => parseFileName(file)?.version ?? 0));
  return names
    .filter((file) => !base.has(file) && (parseFileName(file)?.version ?? Infinity) <= newest)
    .map((file) =>
      nameProblem(
        file,
        `a new migration must be numbered above the base's newest ${pad(newest)}: the runner refuses a pending migration older than an applied one`,
      ),
    );
}

export function checkNames(names, { baseline = BASELINE, base } = {}) {
  const problems = [];
  const pairs = pairsOf(names, problems);
  return [
    ...problems,
    ...pairProblems(pairs),
    ...gapProblems([...pairs.keys()], baseline),
    ...lateProblems(names, base),
  ];
}

export function checkApplied(base, shas) {
  if (!base) return [];
  const problems = [];
  for (const [file, sha] of base) {
    const message = !shas.has(file)
      ? "is on the comparison base but missing here: an applied migration is never removed"
      : shas.get(file) !== sha
        ? `differs from the comparison base (${sha.slice(0, 8)}): an applied migration is never edited, write a new one`
        : undefined;
    if (message) problems.push({ file, line: 0, rule: "applied", level: "fail", message });
  }
  return problems;
}

function inRunOrder(names) {
  const order = (name) => {
    const parsed = parseFileName(name);
    return parsed ? parsed.version * 2 + (parsed.direction === "up" ? 0 : 1) : -1;
  };
  return names.filter((name) => order(name) >= 0).sort((a, b) => order(a) - order(b));
}

const anyOf = (names) => `(?:public\\s*\\.\\s*)?"?(?:${names.join("|")})"?(?![\\w$])`;

const GUARD_BYPASSES = [
  [
    new RegExp(`\\bDROP\\s+TRIGGER\\s+(?:IF\\s+EXISTS\\s+)?${anyOf(PERSONS_GUARDS.triggers)}`, "i"),
    "drops a guard trigger",
  ],
  [
    new RegExp(
      `\\bDROP\\s+(?:FUNCTION|ROUTINE)\\s+(?:IF\\s+EXISTS\\s+)?${anyOf(PERSONS_GUARDS.functions)}`,
      "i",
    ),
    "drops a guard function",
  ],
  [
    new RegExp(`\\bCREATE\\s+OR\\s+REPLACE\\s+FUNCTION\\s+${anyOf(PERSONS_GUARDS.functions)}`, "i"),
    "replaces a guard function",
  ],
  [
    new RegExp(
      `\\b(?:DISABLE|ENABLE\\s+REPLICA)\\s+TRIGGER\\s+${anyOf(PERSONS_GUARDS.triggers)}`,
      "i",
    ),
    "disables a guard trigger or leaves it to the replica role",
  ],
  [
    new RegExp(
      `\\bALTER\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?(?:ONLY\\s+)?${anyOf(PERSONS_GUARDS.tables)}[^;]*\\b(?:DISABLE|ENABLE\\s+REPLICA)\\s+TRIGGER\\s+(?:ALL|USER)\\b`,
      "i",
    ),
    "disables every trigger of a guarded table",
  ],
  [
    /\bsession_replication_role\b/i,
    "sets session_replication_role, which a guard does not fire under",
  ],
];

/**
 * Rule (f): what a migration does to the persons guards. A statement is read with the text of its strings, so the
 * body of a DO block or a routine and a statement run by EXECUTE count too; comments do not.
 */
export function guardFindings(file, sql) {
  if (PERSONS_GUARDS.changedBy.includes(file)) return [];
  let statements;
  try {
    statements = splitStatements(tokenize(sql));
  } catch (error) {
    if (error instanceof SqlReadError) return [];
    throw error;
  }
  return statements.flatMap(({ tokens }) => {
    const text = tokens
      .map((token) => (token.type === "string" ? token.value : token.text))
      .join(" ");
    return GUARD_BYPASSES.filter(([pattern]) => pattern.test(text)).map(([, what]) => ({
      file,
      line: tokens[0].line,
      rule: "persons-guard",
      level: "fail",
      message: `${FAILING_RULES["persons-guard"]}: ${what}`,
    }));
  });
}

export function lintMigrations({ files, baseline = BASELINE, base, shas, refs = NO_REFS }) {
  const names = [...files.keys()].sort();
  const results = [
    ...checkNames(names, { baseline, base }),
    ...checkApplied(base, shas ?? new Map()),
  ];
  const versions = new Set(names.map((name) => parseFileName(name)?.version).filter(Boolean));
  const hypertables = new Set();
  const grandfathered = [];
  for (const file of inRunOrder(names)) {
    const { version, direction } = parseFileName(file);
    results.push(...guardFindings(file, files.get(file)));
    const read = readStatements(file, files.get(file));
    const old = version <= baseline;
    if (read.unreadable) {
      (old ? grandfathered : results).push({ ...read.unreadable, level: old ? "note" : "fail" });
      continue;
    }
    const found =
      direction === "up"
        ? upFileResults(file, { version, versions, refs }, read.statements, hypertables)
        : downFileResults(file, read.statements);
    if (old) grandfathered.push(...found.filter((result) => result.level !== "contract"));
    else results.push(...found);
  }
  return {
    failures: results.filter((result) => result.level === "fail"),
    notes: results.filter((result) => result.level === "note"),
    contracts: results.filter((result) => result.level === "contract"),
    grandfathered,
  };
}

function git(root, args, input) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    input,
    maxBuffer: 64 * 1024 * 1024,
  });
}

export function baseListing(root, sha, dir = MIGRATIONS_DIR) {
  const listing = new Map();
  for (const entry of git(root, ["ls-tree", "-z", sha, `${dir}/`]).split("\0")) {
    const match = /^\d+ blob ([0-9a-f]+)\t(.+)$/.exec(entry);
    if (match?.[1] && match[2]) listing.set(match[2].slice(dir.length + 1), match[1]);
  }
  return listing;
}

export function blobShas(root, dir, names) {
  if (names.length === 0) return new Map();
  const paths = names.map((name) => join(dir, name));
  const out = git(root, ["hash-object", "--no-filters", "--stdin-paths"], `${paths.join("\n")}\n`);
  const shas = out.trim().split("\n");
  return new Map(names.map((name, i) => [name, shas[i]]));
}

export function readMigrations(dir) {
  const files = new Map();
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    files.set(name, statSync(path).isFile() ? readFileSync(path, "utf8") : "");
  }
  return files;
}

const location = (result) => (result.line > 0 ? `${result.file}:${result.line}` : result.file);

function grandfatheredLines(report, baseline, verbose) {
  const failing = report.grandfathered.filter(
    (result) => result.rule in FAILING_RULES || result.rule === "unreadable",
  );
  const notes = report.grandfathered.filter((result) => !failing.includes(result));
  const counts = Object.entries(Object.groupBy(notes, (result) => result.rule)).map(
    ([rule, list]) => `${list.length} ${rule}`,
  );
  const lines = [
    `grandfathered (0001 to ${pad(baseline)}, listed, never failing): ${failing.length} destructive or unreadable, notes ${counts.join(", ") || "none"}`,
  ];
  for (const result of verbose ? report.grandfathered : failing)
    lines.push(`  ${location(result)} ${result.rule}: ${result.message}`);
  return lines;
}

export function formatReport(report, { baseline = BASELINE, header, verbose = false } = {}) {
  const lines = header ? [header] : [];
  for (const result of report.failures)
    lines.push(`FAIL ${location(result)} ${result.rule}: ${result.message}`);
  for (const result of report.contracts)
    lines.push(`contract ${location(result)} ${result.rule}: ${result.message}`);
  for (const result of report.notes)
    lines.push(`note ${location(result)} ${result.rule}: ${result.message}`);
  lines.push(...grandfatheredLines(report, baseline, verbose));
  const verdict =
    report.failures.length === 0 ? "passed" : `FAILED with ${report.failures.length} problems`;
  lines.push(
    `lint-migrations ${verdict} (${report.notes.length} notes, ${report.contracts.length} contracts)`,
  );
  return `${lines.join("\n")}\n`;
}

function parseArgs(argv) {
  const args = { verbose: argv.includes("--verbose"), ci: argv.includes("--ci") };
  for (const flag of ["--base", "--dir"]) {
    const at = argv.indexOf(flag);
    if (at >= 0) {
      const value = argv[at + 1];
      if (value === undefined || value.startsWith("--"))
        throw new CheckUsageError(`${flag} needs a value`);
      args[flag.slice(2)] = value;
    }
  }
  if (args.ci && args.base) throw new CheckUsageError("pass --ci or --base, not both");
  return args;
}

export const DEFAULT_BRANCH = "main";

function quietGit(root, args) {
  try {
    return execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return undefined;
  }
}

export function headHasMigrations(root) {
  const args = ["ls-tree", "-r", "--name-only", "HEAD", "--", `${MIGRATIONS_DIR}/`];
  return (quietGit(root, args) ?? "") !== "";
}

export function gitRefs(root) {
  return {
    commit: (ref) => quietGit(root, ["cat-file", "-e", `${ref}^{commit}`]) !== undefined,
    ancestor: (ref) =>
      quietGit(root, ["merge-base", "--is-ancestor", `${ref}^{commit}`, "HEAD"]) !== undefined,
    tag: (ref) =>
      quietGit(root, ["rev-parse", "--verify", "--quiet", `refs/tags/${ref}`]) !== undefined,
  };
}

const usable = (ref) => ref !== undefined && ref !== "" && !/^0+$/.test(ref);

const ORIGIN_MAIN = `origin/${DEFAULT_BRANCH}`;

const commitOf = (root, ref) =>
  quietGit(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);

function onMain(root) {
  const branch = quietGit(root, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (branch === DEFAULT_BRANCH) return true;
  const tip = commitOf(root, ORIGIN_MAIN);
  return branch === "HEAD" && tip !== undefined && tip === commitOf(root, "HEAD");
}

function noParentRefusal(root) {
  const shallow = quietGit(root, ["rev-parse", "--is-shallow-repository"]) === "true";
  const state = shallow ? "this is a shallow clone without HEAD's parent" : "HEAD has no parent";
  const fix = shallow
    ? "fetch the history (fetch-depth: 0) or run it with --base <the last verified commit>"
    : "run it with --base <the last verified commit>";
  return new CheckUsageError(
    `on ${DEFAULT_BRANCH} there is neither a green base nor the push's previous commit, and ${state}, so the lint would compare HEAD with itself, and HEAD has files in ${MIGRATIONS_DIR}: ${fix}`,
  );
}

export function ciBase(root, env) {
  if (!onMain(root)) {
    const base = resolveBase(root, undefined);
    return (
      base && {
        ...base,
        why: "the merge base with main: a branch may correct its own unmerged migrations",
      }
    );
  }
  const candidates = [
    [env.MIGRATION_GREEN_BASE, "the nearest commit with a green ci-ok"],
    [env.MIGRATION_PUSH_BEFORE, "the commit before this push"],
  ];
  for (const [ref, why] of candidates) {
    if (usable(ref) && quietGit(root, ["cat-file", "-e", `${ref}^{commit}`]) !== undefined) {
      return { ...resolveBase(root, ref), why };
    }
  }
  if (commitOf(root, ORIGIN_MAIN) === undefined) return undefined;
  const base = resolveBase(root, ORIGIN_MAIN);
  if (base.sha !== commitOf(root, "HEAD"))
    return { ...base, why: "the merge base with origin/main" };
  if (commitOf(root, "HEAD^1") !== undefined) {
    return {
      ...resolveBase(root, "HEAD^1"),
      why: "HEAD's first parent: neither a green base nor the push's previous commit, so only the last commit is checked",
    };
  }
  if (env.CI && headHasMigrations(root)) throw noParentRefusal(root);
  return {
    ...base,
    why: "HEAD itself: HEAD has no parent, and HEAD has no migration",
  };
}

function chooseBase(root, args, env) {
  const base = args.ci
    ? ciBase(root, env)
    : resolveBase(root, args.base || env.CHECK_BASE || undefined);
  if (!base) throw new CheckUsageError("no main or origin/main to compare with; pass --base <ref>");
  return base;
}

export function main(
  argv,
  { root = repoRoot(), env = process.env, write = (text) => process.stdout.write(text) } = {},
) {
  let args;
  let base;
  try {
    args = parseArgs(argv);
    base = chooseBase(root, args, env);
  } catch (error) {
    if (!(error instanceof CheckUsageError)) throw error;
    write(`lint-migrations: ${error.message}\n`);
    return 2;
  }
  const dir = resolve(root, args.dir ?? MIGRATIONS_DIR);
  const files = readMigrations(dir);
  const report = lintMigrations({
    files,
    base: baseListing(root, base.sha),
    shas: blobShas(root, dir, [...files.keys()]),
    refs: gitRefs(root),
  });
  const inside = relative(root, dir);
  const shown = inside.startsWith("..") ? dir : inside || ".";
  const why = base.why ? `, ${base.why}` : "";
  const header = `lint-migrations: ${files.size} files in ${shown}, base ${base.ref} (${base.sha.slice(0, 8)}${why}), baseline ${pad(BASELINE)}`;
  write(formatReport(report, { header, verbose: args.verbose }));
  return report.failures.length === 0 ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
