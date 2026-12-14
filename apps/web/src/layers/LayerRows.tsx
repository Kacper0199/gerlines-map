import { LOCALE_TAGS } from "@gerlines/i18n";
import { type MapLayersCopy, useMapLayersCopy } from "@gerlines/i18n/map-layers";
import { useFormatters, useLocale } from "@gerlines/i18n/react";
import { cn, InfoTip, Switch } from "@gerlines/ui";
import {
  AlertIcon,
  BarrierIcon,
  type Icon,
  StationIcon,
  TrackIcon,
  WeatherIcon,
} from "@gerlines/ui/icons";
import { type ReactNode, useId } from "react";
import {
  RAIL_NETWORK_COLOUR,
  WARNING_COLOURS,
  WORKS_COLOURS,
} from "../map/signals/layer-colours.ts";
import { WEATHER_SCALE } from "../map/signals/weather-scale.ts";
import { useAppStore } from "../state/store.ts";
import { type AvailableLayer, WEATHER_VALUES, type WeatherValue } from "./layer-state.ts";
import { RAIL_NETWORK_DAY } from "./rail-network-day.ts";
import { type LayerData, useLayers } from "./store.ts";

function LayerRow({
  id,
  icon: RowIcon,
  label,
  children,
}: {
  id: AvailableLayer;
  icon: Icon;
  label: string;
  children: ReactNode;
}) {
  const switchId = useId();
  const on = useLayers((state) => state.on[id]);
  const setLayer = useLayers((state) => state.setLayer);
  return (
    <li className="py-1">
      <div className="flex min-h-target items-center justify-between gap-3">
        <RowIcon aria-hidden="true" className="size-5 shrink-0 text-ink-muted" />
        <label htmlFor={switchId} className="type-label flex-1 cursor-pointer text-ink">
          {label}
        </label>
        <Switch id={switchId} checked={on} onCheckedChange={(next) => setLayer(id, next)} />
      </div>
      {on ? (
        <div className="type-caption space-y-1.5 pb-2 pl-8 text-ink-muted">{children}</div>
      ) : null}
    </li>
  );
}

/** What the data of a layer are doing, or `ready` once they are drawn. */
function DataLine({
  data,
  ready,
  missing,
}: {
  data: LayerData;
  ready: (data: LayerData) => string;
  missing?: string;
}) {
  const copy = useMapLayersCopy();
  const text: Record<LayerData["phase"], string> = {
    idle: copy.loading,
    loading: copy.loading,
    missing: missing ?? copy.missing,
    error: copy.error,
    ready: data.phase === "ready" ? ready(data) : "",
  };
  return (
    <p role="status" className="min-h-[1.4em]">
      {text[data.phase]}
    </p>
  );
}

function Swatches({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-x-4 gap-y-1">{children}</div>;
}

function Swatch({ mark, label }: { mark: ReactNode; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      {mark}
      {label}
    </span>
  );
}

const TRAFFIC_WIDTHS = [1, 1.5, 2.5, 3.5] as const;

function RailLegend({ copy }: { copy: MapLayersCopy }) {
  const { day } = useFormatters();
  const style = useAppStore((state) => state.mapStyle);
  return (
    <div className="flex items-center gap-2">
      <span>{copy.rail.fewer}</span>
      <svg aria-hidden="true" width="72" height="8" className="shrink-0">
        {TRAFFIC_WIDTHS.map((width, at) => (
          <line
            key={width}
            x1={at * 18}
            x2={at * 18 + 18}
            y1="4"
            y2="4"
            stroke={RAIL_NETWORK_COLOUR[style]}
            strokeWidth={width}
          />
        ))}
      </svg>
      <span>{copy.rail.more}</span>
      <InfoTip label={copy.rail.about} align="end">
        {copy.rail.note(day(Date.parse(`${RAIL_NETWORK_DAY}T12:00:00Z`)))}
      </InfoTip>
    </div>
  );
}

function StationMark({ size, ring }: { size: number; ring: number }) {
  return (
    <span
      aria-hidden="true"
      className={cn("inline-block rounded-full", ring > 0 ? "border-ink" : "bg-ink-muted")}
      style={{ width: size, height: size, borderWidth: ring }}
    />
  );
}

function StationLegend({ copy }: { copy: MapLayersCopy }) {
  const failed = useLayers((state) => state.data.stations.phase === "error");
  return (
    <>
      <Swatches>
        <Swatch mark={<StationMark size={12} ring={3} />} label={copy.stations.main} />
        <Swatch mark={<StationMark size={9} ring={2} />} label={copy.stations.regional} />
        <Swatch mark={<StationMark size={5} ring={0} />} label={copy.stations.local} />
        <InfoTip label={copy.stations.about} align="end">
          {copy.stations.note}
        </InfoTip>
      </Swatches>
      {failed ? <p role="status">{copy.error}</p> : null}
    </>
  );
}

function WarningLegend({ copy }: { copy: MapLayersCopy }) {
  const theme = useAppStore((state) => state.theme);
  const { clock, count } = useFormatters();
  const data = useLayers((state) => state.data.warnings);
  const time = data.at === null ? "" : clock(Date.parse(data.at));
  return (
    <>
      <Swatches>
        {copy.warnings.levels.map((label, at) => (
          <Swatch
            key={label}
            label={label}
            mark={
              <span
                aria-hidden="true"
                className="inline-block size-2.5 rounded-[3px] border-[1.5px]"
                style={{
                  borderColor: WARNING_COLOURS[theme][at],
                  background: `color-mix(in srgb, ${WARNING_COLOURS[theme][at]} 25%, transparent)`,
                }}
              />
            }
          />
        ))}
      </Swatches>
      <DataLine
        data={data}
        ready={(held) =>
          held.count === 0 ? copy.warnings.none(time) : copy.warnings.count(count(held.count), time)
        }
      />
      <p>{copy.sourceDwd}</p>
    </>
  );
}

function WeatherChoice({ copy }: { copy: MapLayersCopy }) {
  const name = useId();
  const value = useLayers((state) => state.weatherValue);
  const setValue = useLayers((state) => state.setWeatherValue);
  return (
    <fieldset className="flex flex-wrap gap-1.5">
      <legend className="sr-only">{copy.weather.value}</legend>
      {WEATHER_VALUES.map((option: WeatherValue) => (
        <label
          key={option}
          className={cn(
            "type-label inline-flex min-h-8 cursor-pointer items-center rounded-pill px-3 text-ink-muted transition-colors",
            "hover:text-ink has-checked:bg-raised has-checked:text-ink",
            "has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-(--gl-focus) has-focus-visible:outline-solid",
            "forced-colors:has-checked:underline pointer-coarse:min-h-target",
          )}
        >
          <input
            type="radio"
            name={name}
            value={option}
            checked={value === option}
            onChange={() => setValue(option)}
            className="sr-only"
          />
          {copy.weather.values[option]}
        </label>
      ))}
    </fieldset>
  );
}

/** The colour steps of the shown value; the number under a colour is where it starts. */
function WeatherScale({ value }: { value: WeatherValue }) {
  const number = new Intl.NumberFormat(LOCALE_TAGS[useLocale()]);
  return (
    <ol aria-hidden="true" className="flex">
      {WEATHER_SCALE[value].map((step) => (
        <li
          key={step.fill}
          className="flex-1 first:[&>span]:rounded-l-sm last:[&>span]:rounded-r-sm"
        >
          <span className="block h-2" style={{ background: step.fill }} />
          <span className="type-caption tabular-nums">
            {Number.isFinite(step.from) ? number.format(step.from) : ""}
          </span>
        </li>
      ))}
    </ol>
  );
}

function WeatherLegend({ copy }: { copy: MapLayersCopy }) {
  const { clock, count } = useFormatters();
  const value = useLayers((state) => state.weatherValue);
  const data = useLayers((state) => state.data.weather);
  return (
    <>
      <WeatherChoice copy={copy} />
      <p>{copy.weather.units[value]}</p>
      <WeatherScale value={value} />
      <DataLine
        data={data}
        ready={(held) =>
          copy.weather.at(count(held.count), held.at === null ? "" : clock(Date.parse(held.at)))
        }
      />
      <p>{copy.sourceDwd}</p>
    </>
  );
}

const WORKS_SOURCE = "strecken.info (DB InfraGO)";

function WorksLegend({ copy }: { copy: MapLayersCopy }) {
  const theme = useAppStore((state) => state.theme);
  const { clock, count } = useFormatters();
  const data = useLayers((state) => state.data.works);
  return (
    <>
      <Swatches>
        {(["works", "disruption"] as const).map((kind) => (
          <Swatch
            key={kind}
            label={copy.works.kinds[kind]}
            mark={
              <svg aria-hidden="true" width="24" height="8" className="shrink-0">
                <line
                  x1="0"
                  x2="24"
                  y1="4"
                  y2="4"
                  stroke={WORKS_COLOURS[theme][kind]}
                  strokeWidth="3"
                  strokeDasharray={kind === "disruption" ? "6 3" : undefined}
                />
              </svg>
            }
          />
        ))}
      </Swatches>
      <p>{copy.works.severe}</p>
      <DataLine
        data={data}
        missing={copy.works.missing}
        ready={(held) =>
          copy.works.count(count(held.count), held.at === null ? "" : clock(Date.parse(held.at)))
        }
      />
      <p>{copy.works.source(WORKS_SOURCE)}</p>
    </>
  );
}

/** The switchable layers of the map with their legends, for the layers card. */
export function LayerRows({ className }: { className?: string }) {
  const copy = useMapLayersCopy();
  const heading = useId();
  return (
    <section aria-labelledby={heading} className={className}>
      <h3 id={heading} className="type-label text-ink-muted">
        {copy.title}
      </h3>
      <ul className="divide-y divide-hairline">
        <LayerRow id="rail" icon={TrackIcon} label={copy.rail.label}>
          <RailLegend copy={copy} />
        </LayerRow>
        <LayerRow id="stations" icon={StationIcon} label={copy.stations.label}>
          <StationLegend copy={copy} />
        </LayerRow>
        <LayerRow id="warnings" icon={AlertIcon} label={copy.warnings.label}>
          <WarningLegend copy={copy} />
        </LayerRow>
        <LayerRow id="weather" icon={WeatherIcon} label={copy.weather.label}>
          <WeatherLegend copy={copy} />
        </LayerRow>
        <LayerRow id="works" icon={BarrierIcon} label={copy.works.label}>
          <WorksLegend copy={copy} />
        </LayerRow>
      </ul>
    </section>
  );
}
