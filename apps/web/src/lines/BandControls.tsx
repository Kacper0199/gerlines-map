import { useLinesCopy } from "@gerlines/i18n/lines";
import { useFormatters, useLocale } from "@gerlines/i18n/react";
import { InfoTip } from "@gerlines/ui";
import { Segmented } from "../components/shell/Segmented.tsx";
import { MISSING_COLOUR, profileColour } from "../profile/scale.ts";
import { useAppStore } from "../state/store.ts";
import { BAND_METRICS, type BandSet } from "./bands.ts";
import { ceilingText } from "./format.ts";
import { useLinesStore } from "./store.ts";

function Swatch({ colour }: { colour: string }) {
  return (
    <span
      aria-hidden="true"
      className="size-2.5 shrink-0 rounded-[2px]"
      style={{ background: colour }}
    />
  );
}

function Legend({ set }: { set: BandSet | null }) {
  const copy = useLinesCopy();
  const formatters = useFormatters();
  const locale = useLocale();
  const theme = useAppStore((state) => state.theme);
  const metric = useLinesStore((state) => state.metric);
  const [up, down] = copy.bands.key[metric];
  return (
    <ul
      data-slot="band-legend"
      className="type-caption m-0 flex list-none flex-wrap items-center gap-x-3 gap-y-1 p-0 text-[11px] text-ink-muted"
    >
      <li className="flex items-center gap-1.5">
        <Swatch colour={profileColour(2, theme)} />
        {up}
      </li>
      <li className="flex items-center gap-1.5">
        <Swatch colour={profileColour(-2, theme)} />
        {down}
      </li>
      <li className="flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className="h-0 w-4 border-t-2 border-dashed"
          style={{ borderColor: MISSING_COLOUR[theme] }}
        />
        {copy.bands.legend.missing}
      </li>
      {set ? (
        <li className="ml-auto">
          {copy.bands.fullHeight}
          {": "}
          <span className="num text-ink">{ceilingText(set, { copy, formatters, locale })}</span>
        </li>
      ) : null}
    </ul>
  );
}

/** The choice of what the bars stand for, how to read them behind an info button, and their key. */
export function BandControls({ set }: { set: BandSet | null }) {
  const copy = useLinesCopy();
  const metric = useLinesStore((state) => state.metric);
  const setMetric = useLinesStore((state) => state.setMetric);
  return (
    <div className="flex flex-col gap-2 px-4">
      <div className="flex items-center gap-2">
        <Segmented
          label={copy.bands.metricLabel}
          value={metric}
          onValueChange={setMetric}
          options={BAND_METRICS.map((value) => ({ value, label: copy.bands.metrics[value] }))}
          className="min-w-0 flex-1"
        />
        <InfoTip label={copy.bands.infoLabel}>{copy.bands.info[metric]}</InfoTip>
      </div>
      <Legend set={set} />
    </div>
  );
}
