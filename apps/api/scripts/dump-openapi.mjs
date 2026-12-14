import { writeFileSync } from "node:fs";
import { servedOpenApiDocument } from "../src/openapi/served-document.ts";

const out = process.argv[2];
if (!out) {
  process.stderr.write("usage: node apps/api/scripts/dump-openapi.mjs <file>\n");
  process.exit(2);
}
writeFileSync(out, await servedOpenApiDocument());
