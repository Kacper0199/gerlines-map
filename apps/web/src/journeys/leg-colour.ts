import type { TransitLeg } from "@gerlines/schema/journeys";
import { contrastRatio } from "@gerlines/ui";
import type { CategoryKey } from "@gerlines/ui/tokens";
import { categoryColor, colorValue, type ThemeName } from "../theme/tokens.ts";

const COLOURED: ReadonlySet<string> = new Set(["hsr", "ld", "night", "rfast", "reg", "sbahn"]);

/** The colour of a leg on the map and in the bars: its category's, muted ink for a bus or another kind. */
export function legColour(category: TransitLeg["category"], theme: ThemeName): string {
  return COLOURED.has(category)
    ? categoryColor(theme, category as CategoryKey)
    : colorValue("ink-muted", theme);
}

/** White or the near black of the dark surface, whichever reads better on a fill. */
export function textOn(fill: string): string {
  const light = colorValue("on-ink", "light");
  const dark = colorValue("on-ink", "dark");
  return contrastRatio(light, fill) >= contrastRatio(dark, fill) ? light : dark;
}

export interface LegPaint {
  readonly background: string;
  readonly color: string;
  readonly borderColor: string;
}

/** A leg as a bar or a line badge: filled, or hollow for a night train, as its mark on the map. */
export function legPaint(category: TransitLeg["category"], theme: ThemeName): LegPaint {
  const fill = legColour(category, theme);
  return category === "night"
    ? { background: "transparent", color: colorValue("ink", theme), borderColor: fill }
    : { background: fill, color: textOn(fill), borderColor: fill };
}
