import { readFileSync } from "node:fs";

const MESSAGES = new URL("../../packages/i18n/messages/", import.meta.url);
const loaded = {};

/** The words the app itself shows, so a clip finds its buttons in every language. */
export function word(lang, key) {
  loaded[lang] ??= JSON.parse(readFileSync(new URL(`${lang}.json`, MESSAGES), "utf8"));
  const text = loaded[lang][key];
  if (typeof text !== "string") throw new Error(`no message ${key}`);
  return text;
}
