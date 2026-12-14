import { access, constants } from "node:fs/promises";
import { delimiter, join } from "node:path";

/**
 * The ids a list such as `02,04` names, by their start or, with `whole`, by the full name. Every part has to name
 * something, so a slip never selects more or less than was asked for.
 */
export function choose(ids, list, { whole = false } = {}) {
  if (list === undefined) return [...ids];
  const parts = list
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");
  if (parts.length === 0) throw new Error(`the list "${list}" names nothing`);
  const names = (part, id) => (whole ? id === part : id.startsWith(part));
  const unknown = parts.filter((part) => !ids.some((id) => names(part, id)));
  if (unknown.length > 0)
    throw new Error(`nothing is called ${unknown.join(", ")}; there are ${ids.join(", ")}`);
  return ids.filter((id) => parts.some((part) => names(part, id)));
}

/** Pictures are taken from this machine only, never from a public site. */
export function localAddress(base) {
  if (/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(base)) return base;
  throw new Error(`--base must be a server of this machine, not ${base}`);
}

/** Says which programs are missing before a long run starts instead of at its end. */
export async function needTools(names, path = process.env.PATH ?? "") {
  const folders = path.split(delimiter).filter((folder) => folder !== "");
  const there = async (name) => {
    for (const folder of folders) {
      const found = await access(join(folder, name), constants.X_OK).then(
        () => true,
        () => false,
      );
      if (found) return true;
    }
    return false;
  };
  const missing = [];
  for (const name of names) if (!(await there(name))) missing.push(name);
  if (missing.length > 0) throw new Error(`not found on PATH: ${missing.join(", ")}`);
}
