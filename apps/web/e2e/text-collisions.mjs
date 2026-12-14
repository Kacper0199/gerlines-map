#!/usr/bin/env node
// Text collision audit of whatever screen a browser shows, in all nine languages: overlapping texts, text spilling out of
// its box, text cut off without its full words as a label, and rows or scrollers wider inside than outside
// (`support/text-collisions.ts`). The page needs the probes (`?probe=1`, or a dev server), which switch the language in
// place, so the screen stays as it was opened.
// Writes a playwright-cli run-code script that prints one line per collision: language, kind, px, where, text, other.
// Usage: node e2e/text-collisions.mjs <out.js> [css scope ...], then
//   playwright-cli -s=<session> run-code --filename=<out.js>
import { writeFileSync } from "node:fs";
import { detectorSource } from "./support/text-collisions.ts";

const [out, ...scope] = process.argv.slice(2);
if (!out) {
  process.stderr.write("usage: node e2e/text-collisions.mjs <out.js> [css scope ...]\n");
  process.exit(2);
}

const LANGUAGES = ["en", "de", "cs", "da", "es", "fr", "it", "nl", "pl"];
const args = { scope, tolerance: 1, languages: LANGUAGES };

const code = `async (page) => {
  const found = await page.evaluate(${JSON.stringify(`${detectorSource("auditLanguages")}(${JSON.stringify(args)})`)});
  return found
    .map((c) => [c.language, c.kind, c.px + "px", c.where, JSON.stringify(c.text), JSON.stringify(c.other)].join("\\t"))
    .join("\\n");
}`;

writeFileSync(out, code);
