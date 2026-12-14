import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { copyViolations, type Message } from "../src/copy-lint.ts";

const I18N = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SETTINGS = join(I18N, "project.inlang", "settings.json");
const SCHEMA = "https://inlang.com/schema/inlang-message-format";
const REFERENCE_LOCALES = ["en", "de", "pl"];
const SAME_AS_ENGLISH_FILE = join(I18N, "same-as-english.json");
const USAGE =
  "usage: locale-tool.ts check|lengths|missing [locales] | chunks <locale> --out <dir> [--size 250] [--since <ref>] | merge <locale> <files> | allow-same <locale> <keys.json> | drop-changed --since <ref> [locales]";

type Catalog = Record<string, Message>;
type SameLists = Record<string, string[]>;

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function writeFormatted(path: string, value: unknown): void {
  writeJson(path, value);
  execFileSync(join(I18N, "node_modules", ".bin", "biome"), ["format", "--write", path], {
    cwd: I18N,
    stdio: "ignore",
  });
}

function catalogPath(locale: string): string {
  return join(I18N, "messages", `${locale}.json`);
}

function readCatalog(locale: string): Catalog {
  try {
    return readJson<Catalog>(catalogPath(locale));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return {};
    }
    throw error;
  }
}

function settingsLocales(): string[] {
  return readJson<{ locales: string[] }>(SETTINGS).locales;
}

function keys(catalog: Catalog): string[] {
  return Object.keys(catalog).filter((key) => !key.startsWith("$"));
}

function leaves(message: Message): string[] {
  return typeof message === "string" ? [message] : message.flatMap((v) => Object.values(v.match));
}

function placeholderList(message: Message): string[] {
  const found = new Set<string>();
  for (const text of leaves(message)) {
    for (const hit of text.matchAll(/\{(\w+)\}/g)) {
      found.add(hit[1] ?? "");
    }
  }
  return [...found].sort();
}

function shape(message: Message): string {
  if (typeof message === "string") {
    return "text";
  }
  return message
    .map((v) => `${[...v.declarations].sort().join("+")}|${v.selectors.join("+")}`)
    .join(";");
}

function categories(message: readonly { match: Readonly<Record<string, string>> }[]): string {
  const found = message.flatMap((v) =>
    Object.keys(v.match).map((condition) => condition.split("=").at(-1) ?? ""),
  );
  return [...new Set(found)].sort().join(",");
}

function requiredCategories(locale: string): string {
  return [...new Intl.PluralRules(locale).resolvedOptions().pluralCategories].sort().join(",");
}

function sameAsEnglishAllowed(locale: string): Set<string> {
  const lists = readJson<SameLists>(SAME_AS_ENGLISH_FILE);
  return new Set([...(lists["*"] ?? []), ...(lists[locale] ?? [])]);
}

function structureProblems(source: Message, message: Message, locale: string): string[] {
  const problems: string[] = [];
  const need = placeholderList(source);
  if (need.join() !== placeholderList(message).join()) {
    problems.push(
      `placeholders {${placeholderList(message).join(",")}} differ from {${need.join(",")}}`,
    );
  }
  if (shape(source) !== shape(message)) {
    problems.push("declarations or selectors differ from English");
  }
  if (typeof message === "string") {
    return problems;
  }
  const required = requiredCategories(locale);
  if (categories(message) !== required) {
    problems.push(`plural categories ${categories(message)}, ${locale} needs ${required}`);
  }
  for (const [condition, text] of message.flatMap((v) => Object.entries(v.match))) {
    const missing = need.filter((name) => !text.includes(`{${name}}`));
    if (missing.length > 0 && !condition.endsWith("=one")) {
      problems.push(`${condition} lacks {${missing.join("}, {")}}`);
    }
  }
  return problems;
}

function textProblems(message: Message): string[] {
  return leaves(message).flatMap((text) => [
    ...copyViolations(text).map((rule) => `${rule} in ${text}`),
    ...(text.includes("­") ? ["soft hyphen"] : []),
    ...(text === text.trim() ? [] : ["leading or trailing space"]),
  ]);
}

function check(locale: string): string[] {
  const en = readCatalog("en");
  const target = readCatalog(locale);
  const allowed = sameAsEnglishAllowed(locale);
  const problems: string[] = [];
  for (const key of keys(en)) {
    const source = en[key] as Message;
    const message = target[key];
    if (message === undefined) {
      problems.push(`${locale} ${key}: missing`);
      continue;
    }
    const same =
      locale !== "en" &&
      !allowed.has(key) &&
      leaves(message).join("|") === leaves(source).join("|");
    const found = [
      ...structureProblems(source, message, locale),
      ...textProblems(message),
      ...(same ? ["same as English"] : []),
    ];
    problems.push(...found.map((problem) => `${locale} ${key}: ${problem}`));
  }
  const extra = keys(target).filter((key) => en[key] === undefined);
  return [...problems, ...extra.map((key) => `${locale} ${key}: not in English`)];
}

function lengthReport(locale: string, ratio: number, maxEnglish: number): string[] {
  const en = readCatalog("en");
  const target = readCatalog(locale);
  return keys(en).flatMap((key) => {
    const source = leaves(en[key] as Message).join(" ");
    const message = target[key];
    if (message === undefined || source.length > maxEnglish) {
      return [];
    }
    const text = leaves(message).join(" ");
    const grew = text.length > Math.max(source.length * ratio, source.length + 6);
    return grew
      ? [`${locale} ${key}: ${source.length} to ${text.length} | ${source} | ${text}`]
      : [];
  });
}

function missingKeys(locale: string): string[] {
  const target = readCatalog(locale);
  return keys(readCatalog("en")).filter((key) => target[key] === undefined);
}

function changedSince(ref: string): Set<string> {
  const before = JSON.parse(
    execFileSync("git", ["show", `${ref}:packages/i18n/messages/en.json`], {
      cwd: I18N,
      encoding: "utf8",
    }),
  ) as Catalog;
  const now = readCatalog("en");
  return new Set(
    keys(now).filter((key) => JSON.stringify(before[key]) !== JSON.stringify(now[key])),
  );
}

function writeChunks(locale: string, size: number, out: string, only?: Set<string>): string[] {
  const references = Object.fromEntries(REFERENCE_LOCALES.map((l) => [l, readCatalog(l)]));
  const todo = missingKeys(locale).filter((key) => only === undefined || only.has(key));
  mkdirSync(out, { recursive: true });
  const lines: string[] = [];
  for (let start = 0; start < todo.length; start += size) {
    const slice = todo.slice(start, start + size);
    const body = Object.fromEntries(
      slice.map((key) => [
        key,
        Object.fromEntries(REFERENCE_LOCALES.map((l) => [l, references[l]?.[key] ?? null])),
      ]),
    );
    const index = String(start / size + 1).padStart(2, "0");
    const name = join(out, `${locale}-${index}.source.json`);
    writeJson(name, body);
    lines.push(`${name}: ${slice.length} keys`);
  }
  return [...lines, `${todo.length} keys to translate into ${locale}`];
}

function merge(locale: string, files: readonly string[]): string {
  const en = readCatalog("en");
  const current = readCatalog(locale);
  const incoming: Catalog = Object.assign({}, ...files.map((file) => readJson<Catalog>(file)));
  const unknown = Object.keys(incoming).filter((key) => en[key] === undefined);
  if (unknown.length > 0) {
    throw new Error(`keys not in English: ${unknown.join(", ")}`);
  }
  const merged: Record<string, unknown> = { $schema: SCHEMA };
  for (const key of keys(en)) {
    const value = incoming[key] ?? current[key];
    if (value !== undefined) {
      merged[key] = value;
    }
  }
  writeFormatted(catalogPath(locale), merged);
  return `${locale}: merged ${Object.keys(incoming).length}, now ${keys(merged as Catalog).length} of ${keys(en).length}`;
}

function allowSame(locale: string, file: string): string {
  const lists = readJson<SameLists>(SAME_AS_ENGLISH_FILE);
  const added = readJson<string[]>(file);
  const en = readCatalog("en");
  const unknown = added.filter((key) => en[key] === undefined);
  if (unknown.length > 0) {
    throw new Error(`keys not in English: ${unknown.join(", ")}`);
  }
  const shared = new Set(lists["*"] ?? []);
  const next = [...new Set([...(lists[locale] ?? []), ...added])].filter((key) => !shared.has(key));
  lists[locale] = next.sort();
  writeFormatted(SAME_AS_ENGLISH_FILE, lists);
  return `${locale}: ${next.length} keys may read as in English`;
}

function dropChanged(since: string, locales: readonly string[]): string[] {
  const changed = changedSince(since);
  return locales
    .filter((locale) => !REFERENCE_LOCALES.includes(locale))
    .map((locale) => {
      const catalog = readCatalog(locale);
      const kept = Object.fromEntries(Object.entries(catalog).filter(([key]) => !changed.has(key)));
      writeFormatted(catalogPath(locale), kept);
      return `${locale}: dropped ${Object.keys(catalog).length - Object.keys(kept).length}`;
    });
}

interface Parsed {
  readonly positional: string[];
  readonly options: Map<string, string>;
}

function parse(args: readonly string[]): Parsed {
  const positional: string[] = [];
  const options = new Map<string, string>();
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at] ?? "";
    if (arg.startsWith("--")) {
      options.set(arg, args[at + 1] ?? "");
      at += 1;
    } else {
      positional.push(arg);
    }
  }
  return { positional, options };
}

function required(value: string | undefined, usage: string): string {
  if (value === undefined || value === "") {
    throw new Error(usage);
  }
  return value;
}

function targetsOf(positional: readonly string[]): string[] {
  return positional.length > 0 ? [...positional] : settingsLocales().filter((l) => l !== "en");
}

type Command = (parsed: Parsed) => { lines: string[]; errors?: string[] };

const COMMANDS: Readonly<Record<string, Command>> = {
  check: ({ positional }) => {
    const targets = targetsOf(positional);
    const errors = targets.flatMap(check);
    const count = `${errors.length} problem${errors.length === 1 ? "" : "s"}`;
    return { lines: [`${targets.join(", ")}: ${count}`], errors };
  },
  lengths: ({ positional, options }) => ({
    lines: targetsOf(positional).flatMap((locale) =>
      lengthReport(
        locale,
        Number(options.get("--ratio") ?? "1.5"),
        Number(options.get("--max") ?? "24"),
      ),
    ),
  }),
  missing: ({ positional }) => ({
    lines: targetsOf(positional).map(
      (locale) => `${locale}: ${missingKeys(locale).join(" ") || "none"}`,
    ),
  }),
  chunks: ({ positional, options }) => {
    const usage = "chunks <locale> --out <dir> [--size 250] [--since <ref>]";
    const since = options.get("--since");
    return {
      lines: writeChunks(
        required(positional[0], usage),
        Number(options.get("--size") ?? "250"),
        required(options.get("--out"), usage),
        since === undefined ? undefined : changedSince(since),
      ),
    };
  },
  merge: ({ positional }) => {
    const [locale, ...files] = positional;
    if (files.length === 0) {
      throw new Error("merge <locale> <file.json...>");
    }
    return { lines: [merge(required(locale, "merge <locale> <file.json...>"), files)] };
  },
  "allow-same": ({ positional }) => {
    const usage = "allow-same <locale> <keys.json>";
    return { lines: [allowSame(required(positional[0], usage), required(positional[1], usage))] };
  },
  "drop-changed": ({ positional, options }) => ({
    lines: dropChanged(
      required(options.get("--since"), "drop-changed --since <ref> [locales]"),
      targetsOf(positional),
    ),
  }),
};

function main(args: readonly string[]): number {
  const [name, ...rest] = args;
  const command = name === undefined ? undefined : COMMANDS[name];
  if (command === undefined) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  const { lines, errors = [] } = command(parse(rest));
  for (const line of errors) {
    process.stderr.write(`${line}\n`);
  }
  for (const line of lines) {
    process.stdout.write(`${line}\n`);
  }
  return errors.length === 0 ? 0 : 1;
}

process.exit(main(process.argv.slice(2)));
