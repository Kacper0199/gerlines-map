import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/** An ESTree node as a TypeScript-aware parser (oxc through Vite's `parseSync`) returns it. */
export interface AstNode {
  readonly type: string;
  readonly [key: string]: unknown;
}

export type Parse = (file: string, code: string) => { readonly program: AstNode };

/** One read of the clock of the machine the code runs on, named by its file, the declarations around it and its form. */
export interface ClockRead {
  readonly file: string;
  readonly within: string;
  readonly read: string;
}

const GLOBAL_OBJECTS = new Set(["globalThis", "window", "self", "global"]);
const DATE_STATICS_WITHOUT_NOW = new Set(["parse", "UTC"]);
const FORMATS = new Set(["format", "formatToParts"]);

function isNode(value: unknown): value is AstNode {
  return typeof value === "object" && value !== null && typeof (value as AstNode).type === "string";
}

function children(node: AstNode): AstNode[] {
  const found: AstNode[] = [];
  for (const [key, value] of Object.entries(node)) {
    if (key === "type") continue;
    if (Array.isArray(value)) found.push(...value.filter(isNode));
    else if (isNode(value)) found.push(value);
  }
  return found;
}

function nameOf(node: unknown): string | null {
  if (!isNode(node)) return null;
  if (node.type === "Identifier" || node.type === "PrivateIdentifier") return String(node.name);
  if (node.type === "Literal") return String(node.value);
  return null;
}

function memberName(node: AstNode): string | null {
  return node.type === "MemberExpression" && node.computed !== true ? nameOf(node.property) : null;
}

function scopeName(node: AstNode): string | null {
  switch (node.type) {
    case "FunctionDeclaration":
    case "ClassDeclaration":
      return nameOf(node.id);
    case "VariableDeclarator":
      return nameOf(node.id);
    case "MethodDefinition":
    case "PropertyDefinition":
    case "Property":
      return nameOf(node.key);
    default:
      return null;
  }
}

const TYPE_ONLY = /^TS(?!(As|NonNull|Satisfies)Expression$)/;

/** Whether an identifier `Date` stands for the value, not a type, a property name or a module binding. */
function isDateValue(node: AstNode, parent: AstNode | undefined): boolean {
  if (!parent) return true;
  if (TYPE_ONLY.test(parent.type)) return false;
  if (parent.type === "MemberExpression")
    return parent.property !== node || parent.computed === true;
  if (parent.type === "Property" || parent.type === "MethodDefinition") return parent.key !== node;
  return !parent.type.startsWith("Import") && !parent.type.startsWith("Export");
}

/** Whether `node` names the global `Date`: `Date` itself or `globalThis.Date` and its kin. */
function isDateReference(node: AstNode, parent: AstNode | undefined): boolean {
  if (node.type === "Identifier") return node.name === "Date" && isDateValue(node, parent);
  return (
    node.type === "MemberExpression" &&
    memberName(node) === "Date" &&
    GLOBAL_OBJECTS.has(nameOf(node.object) ?? "")
  );
}

function dateMemberUse(parent: AstNode): string | null {
  const member = memberName(parent);
  return member !== null && DATE_STATICS_WITHOUT_NOW.has(member) ? null : `Date.${member ?? "[]"}`;
}

function argumentCount(node: AstNode): number {
  return Array.isArray(node.arguments) ? node.arguments.length : 0;
}

/** The form of a read of the clock through `Date`, or null when `Date` is used without the present. */
function dateUse(node: AstNode, parent: AstNode | undefined): string | null {
  if (!parent) return "Date as a value";
  if (parent.type === "MemberExpression" && parent.object === node) return dateMemberUse(parent);
  if (parent.type === "NewExpression" && parent.callee === node) {
    return argumentCount(parent) > 0 ? null : "new Date()";
  }
  if (parent.type === "CallExpression" && parent.callee === node) return "Date()";
  const instance =
    parent.type === "BinaryExpression" && parent.operator === "instanceof" && parent.right === node;
  return instance ? null : "Date as a value";
}

function otherRead(node: AstNode): string | null {
  const member = memberName(node);
  if (member === "timeOrigin" && isNode(node.object)) {
    const owner = nameOf(node.object) ?? (isNode(node.object) ? memberName(node.object) : null);
    if (owner === "performance") return "performance.timeOrigin";
  }
  if (member === "Now" && nameOf(node.object) === "Temporal") return "Temporal.Now";
  if (
    node.type === "CallExpression" &&
    Array.isArray(node.arguments) &&
    node.arguments.length === 0 &&
    isNode(node.callee) &&
    FORMATS.has(memberName(node.callee) ?? "")
  ) {
    return `${memberName(node.callee)}() of the present`;
  }
  return null;
}

/** Every read of the machine's clock in `code`, found on the parsed tree, so comments, strings and line breaks do not hide or fake one. */
export function clockReadsOf(file: string, code: string, parse: Parse): ClockRead[] {
  const reads: ClockRead[] = [];
  const visit = (node: AstNode, parents: readonly AstNode[], scopes: readonly string[]) => {
    const parent = parents.at(-1);
    const named = scopeName(node);
    const within = named === null ? scopes : [...scopes, named];
    const form = isDateReference(node, parent) ? dateUse(node, parent) : otherRead(node);
    if (form !== null) reads.push({ file, within: within.join(" > ") || "(module)", read: form });
    if (node.type === "MemberExpression" && isDateReference(node, parent)) return;
    for (const child of children(node)) visit(child, [...parents, node], within);
  };
  visit(parse(file, code).program, [], []);
  return reads;
}

/** The modules `code` imports, by the text of their specifiers. */
export function importsOf(file: string, code: string, parse: Parse): string[] {
  const body = parse(file, code).program.body;
  return Array.isArray(body)
    ? body
        .filter((node: AstNode) => node.type === "ImportDeclaration")
        .map((node: AstNode) => nameOf(node.source) ?? "")
    : [];
}

/** The non-test TypeScript sources under `root`, relative to `base`, fixtures left out. */
export function sourceFiles(root: string, base: string = root): { name: string; code: string }[] {
  return readdirSync(root).flatMap((entry) => {
    const path = join(root, entry);
    if (statSync(path).isDirectory()) {
      return entry === "fixtures" || entry === "node_modules" || entry === "paraglide"
        ? []
        : sourceFiles(path, base);
    }
    return /\.tsx?$/.test(entry) && !/\.(test|spec)\.tsx?$/.test(entry) && !entry.endsWith(".d.ts")
      ? [{ name: relative(base, path), code: readFileSync(path, "utf8") }]
      : [];
  });
}

/** Reads found against reads listed, each as `file | within | read`: what is missing from the list and what is listed but gone. */
export function unlistedReads(
  found: readonly ClockRead[],
  listed: readonly ClockRead[],
): { readonly unlisted: string[]; readonly gone: string[] } {
  const key = (read: ClockRead) => `${read.file} | ${read.within} | ${read.read}`;
  const left = listed.map(key);
  const unlisted: string[] = [];
  for (const read of found) {
    const index = left.indexOf(key(read));
    if (index === -1) unlisted.push(key(read));
    else left.splice(index, 1);
  }
  return { unlisted, gone: left };
}
