import { readdirSync, readFileSync } from "node:fs";

const MESSAGES = new URL("../../packages/i18n/messages/", import.meta.url);

/** What the app says for a message in every language it has: a page may change its language while it is filmed. */
export const inEveryLanguage = (key) =>
  readdirSync(MESSAGES)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => {
      const text = JSON.parse(readFileSync(new URL(name, MESSAGES), "utf8"))[key];
      if (typeof text !== "string" || text === "") throw new Error(`no message ${key} in ${name}`);
      return text;
    });

/**
 * The neutral class of causes that involve persons (rule 1 of docs/signals.md). The app may show it, a lasting picture
 * with a train, a place and a time may not.
 */
export const causeWords = () => inEveryLanguage("cause_external_emergency");

const CAUSES = causeWords();

export const refused = (text) => CAUSES.some((cause) => text.includes(cause));

/** The page held the cause: nothing of that picture is kept, and the error names no train and no place. */
export class ForbiddenText extends Error {
  constructor() {
    super("the page held the neutral cause of rule 1, which no picture may show");
    this.name = "ForbiddenText";
  }
}

/** Whether a page is free of the cause. A page that cannot be read is an error, never a clean page. */
export async function isClean(stage) {
  try {
    await stage.inspect();
    return true;
  } catch (error) {
    if (error instanceof ForbiddenText) return false;
    throw error;
  }
}
