import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * The tables behind rule 1 of docs/signals.md that only their own writer and the API's signal reads may name.
 * `alert_message` keeps every alert text as the feed gave it and `alert_scope` its trains and places; the notice
 * tables and the link table hold what the notice views reduce. A package that serves people reads none of them: it
 * asks the API. Each such package holds a test over its own sources with these patterns. The capitalised forms are
 * the names of the generated table types; `TrainNotices`, the API's answer, is not one of them.
 */
export const ALERT_TABLES = /\balert_(?:message|scope)\b|\bAlert(?:Message|Scope)\b/;
export const NOTICE_TABLES =
  /\btrain_notice\w*|\bnotice_link\w*|\b(?:TrainNotice(?:Board|Statistic)?|NoticeLink(?:Reach)?)\b/;

const SOURCE = /\.(?:tsx?|mjs|cjs|js|sql|py|sh)$/;
const TEST = /\.(?:test|spec)\.[a-z]+$/;
const SKIPPED_FOLDERS = new Set(["node_modules", "dist", "paraglide", "generated"]);

/** Every source file under `root` that is not a test, with its text, named from `root`. */
export function sourceTexts(root: string, base: string = root): { path: string; text: string }[] {
  return readdirSync(root).flatMap((entry) => {
    const path = join(root, entry);
    if (statSync(path).isDirectory()) {
      return SKIPPED_FOLDERS.has(entry) ? [] : sourceTexts(path, base);
    }
    return SOURCE.test(entry) && !TEST.test(entry)
      ? [{ path: relative(base, path), text: readFileSync(path, "utf8") }]
      : [];
  });
}

/** The files under `root` whose text matches `pattern`, apart from those `allowed` names. */
export function filesNaming(
  root: string,
  pattern: RegExp,
  allowed: readonly string[] = [],
): string[] {
  return sourceTexts(root)
    .filter((file) => pattern.test(file.text) && !allowed.includes(file.path))
    .map((file) => file.path)
    .sort();
}
