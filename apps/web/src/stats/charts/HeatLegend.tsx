import { useOutlookCopy } from "@gerlines/i18n/outlook";
import { useLocale } from "@gerlines/i18n/react";
import { heatColour } from "../heat.ts";
import { percentOf } from "../model.ts";

/** The classes of a heat map from the strongest to the palest, each with its lower bound, and the missing mark. */
export function HeatLegend({ bounds, missing }: { bounds: readonly number[]; missing: string }) {
  const { outlook } = useOutlookCopy();
  const locale = useLocale();
  const classes = bounds.length + 1;
  const text = (share: number | undefined) => percentOf(share ?? null, locale) ?? "";
  return (
    <ul
      className="type-caption flex flex-wrap gap-x-3 gap-y-1 text-ink-muted"
      data-slot="heat-legend"
    >
      {Array.from({ length: bounds.length === 0 ? 0 : classes }, (_, index) => (
        <li key={bounds[index] ?? "best"} className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="size-2.5 rounded-[3px]"
            style={{ backgroundColor: heatColour(classes - 1 - index, classes) }}
          />
          {index === 0
            ? outlook.scale.under(text(bounds[0]))
            : outlook.scale.from(text(bounds[index - 1]))}
        </li>
      ))}
      <li className="flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className="size-2.5 rounded-[3px] border border-hairline-strong/50"
        />
        {missing}
      </li>
    </ul>
  );
}
