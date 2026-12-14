import { readFileSync, writeFileSync } from "node:fs";
import { PHOSPHOR_SET } from "../src/icons/phosphor-set.ts";
import { phosphorModule } from "../src/icons/phosphor-source.ts";

writeFileSync(
  new URL("../src/icons/phosphor.generated.ts", import.meta.url),
  phosphorModule(PHOSPHOR_SET, (glyph, weight) => {
    const file = weight === "regular" ? glyph : `${glyph}-${weight}`;
    return readFileSync(
      new URL(`../node_modules/@phosphor-icons/core/assets/${weight}/${file}.svg`, import.meta.url),
      "utf8",
    );
  }),
);
