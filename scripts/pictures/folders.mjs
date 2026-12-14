import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";

/** Makes a folder for this run alone. What is there already was made by somebody else and is neither used nor deleted. */
export async function newFolder(path) {
  await mkdir(dirname(path), { recursive: true });
  await mkdir(path).catch((error) => {
    if (error.code === "EEXIST")
      throw new Error(`${path} is there already: delete it first if nobody needs it`);
    throw error;
  });
  return path;
}
