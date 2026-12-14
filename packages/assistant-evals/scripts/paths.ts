import { loadFrozenSets } from "../src/case.ts";
import { rowsOf } from "../src/frozen.ts";

const [id, filter] = process.argv.slice(2) as [string, string | undefined];
const set = loadFrozenSets().get(id);
if (!set) throw new Error(`no frozen set ${id}`);
const pattern = filter ? new RegExp(filter) : null;
const leaves = (value: unknown, path: string[], out: string[]) => {
  if (typeof value === "object" && value !== null) {
    for (const [key, item] of Object.entries(value)) leaves(item, [...path, key], out);
    return;
  }
  out.push(`${path.join(".")} = ${JSON.stringify(value)}`);
};
set.calls.forEach((call, index) => {
  const out: string[] = [];
  leaves(rowsOf(call), [], out);
  const shown = out.filter((line) => pattern === null || pattern.test(line));
  for (const line of shown) process.stdout.write(`${index} ${line}\n`);
});
