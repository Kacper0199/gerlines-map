import { useFormatters, useLocale } from "@gerlines/i18n/react";
import { useStationCardCopy } from "@gerlines/i18n/station-card";
import type { ForecastHour, StationForecast } from "@gerlines/schema/signals";
import { SourceNote } from "../../board/SourceNote.tsx";
import { numberFormat } from "../../stats/format.ts";
import { Muted } from "./Section.tsx";
import { forecastSummary } from "./signals-model.ts";

const HOURS = 24;
const PITCH = 14.5;
const WIDTH = HOURS * PITCH;
const CURVE_TOP = 20;
const CURVE_HEIGHT = 30;
const RAIN_TOP = 58;
const RAIN_HEIGHT = 22;
const HEIGHT = 96;
/** The rain scale reaches at least this much in an hour, so drizzle never looks like a cloudburst. */
const RAIN_FULL_MM = 4;

const centre = (index: number) => (index + 0.5) * PITCH;

function curveOf(hours: readonly ForecastHour[], low: number, high: number) {
  const range = Math.max(4, high - low);
  const middle = (low + high) / 2;
  const y = (degrees: number) =>
    CURVE_TOP + CURVE_HEIGHT / 2 - ((degrees - middle) / range) * CURVE_HEIGHT;
  let path = "";
  hours.forEach(({ temperatureC }, index) => {
    if (temperatureC === null) return;
    const before = hours[index - 1]?.temperatureC ?? null;
    path += `${before === null ? "M" : "L"}${centre(index).toFixed(1)} ${y(temperatureC).toFixed(1)}`;
  });
  return { path, y };
}

/** Temperature as a line over the rain of each hour, with the clock and the degrees every third hour. */
export function ForecastStrip({ forecast }: { forecast: StationForecast }) {
  const copy = useStationCardCopy();
  const locale = useLocale();
  const { clock } = useFormatters();
  const hours = forecast.hours.slice(0, HOURS);
  const summary = forecastSummary(hours);
  if (summary === null) return <Muted>{copy.forecastNone}</Muted>;
  const { low, high, rainMm, gustKmh } = summary;
  const { path, y } = curveOf(hours, low, high);
  const most = Math.max(RAIN_FULL_MM, ...hours.map(({ precipitationMm }) => precipitationMm ?? 0));
  const whole = (value: number) => numberFormat(locale, 0).format(value);
  const text = copy.forecastText(
    whole(low),
    whole(high),
    numberFormat(locale, 1).format(rainMm),
    gustKmh === null ? copy.noData : whole(gustKmh),
  );
  return (
    <>
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        aria-hidden="true"
        className="block w-full overflow-visible"
      >
        <line
          x1={0}
          x2={WIDTH}
          y1={RAIN_TOP + RAIN_HEIGHT + 0.5}
          y2={RAIN_TOP + RAIN_HEIGHT + 0.5}
          className="stroke-hairline"
        />
        {hours.map(({ time, precipitationMm }, index) => {
          const height = ((precipitationMm ?? 0) / most) * RAIN_HEIGHT;
          return height === 0 ? null : (
            <rect
              key={time}
              x={centre(index) - PITCH / 2 + 1}
              width={PITCH - 2}
              y={RAIN_TOP + RAIN_HEIGHT - Math.max(1.5, height)}
              height={Math.max(1.5, height)}
              rx={1.5}
              className="fill-cat-reg"
            />
          );
        })}
        <path
          d={path}
          className="fill-none stroke-ink"
          strokeWidth={2}
          strokeLinejoin="round"
          strokeLinecap="round"
        />
        {hours.map(({ time, temperatureC }, index) =>
          index % 3 !== 1 ? null : (
            <g key={time} textAnchor="middle">
              {temperatureC === null ? null : (
                <text
                  x={centre(index)}
                  y={y(temperatureC) - 7}
                  className="num fill-ink font-semibold text-[11px]"
                >
                  {whole(temperatureC)}
                </text>
              )}
              <text x={centre(index)} y={HEIGHT - 3} className="num fill-ink-muted text-[10px]">
                {clock(Date.parse(time))}
              </text>
            </g>
          ),
        )}
      </svg>
      <p className="m-0 text-[13px] leading-[1.4]">{text}</p>
      {forecast.run === null || forecast.point === null ? null : (
        <Muted>
          {copy.forecastRun(clock(Date.parse(forecast.run.issuedAt)), forecast.point.name)}
        </Muted>
      )}
      <SourceNote
        sources={forecast.sources.map(({ id, attribution, link, licence }) => ({
          key: id,
          text: attribution,
          link,
          licence: licence.id,
        }))}
      />
    </>
  );
}
