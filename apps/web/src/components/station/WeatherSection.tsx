import { useFormatters, useLocale } from "@gerlines/i18n/react";
import { type StationCardCopy, useStationCardCopy } from "@gerlines/i18n/station-card";
import type { StationForecast, StationWeather } from "@gerlines/schema/signals";
import { InfoTip, TextWithInfo } from "@gerlines/ui";
import { WeatherIcon } from "@gerlines/ui/icons";
import type { ReactNode } from "react";
import type { TimedAnswer } from "../../layers/use-timed-answer.ts";
import { numberFormat } from "../../stats/format.ts";
import { ForecastStrip } from "./ForecastStrip.tsx";
import { Answered, Muted, Section, SignalSources } from "./Section.tsx";
import { type Reading, readingsOf } from "./signals-model.ts";

const UNITS: Readonly<Record<Reading["parameter"], string>> = {
  temperature_c: "°C",
  gust_m_s: "km/h",
  precipitation_mm: "mm",
  snow_depth_cm: "cm",
};

const DIGITS: Readonly<Record<Reading["parameter"], number>> = {
  temperature_c: 1,
  gust_m_s: 0,
  precipitation_mm: 1,
  snow_depth_cm: 0,
};

function labelOf(parameter: Reading["parameter"], copy: StationCardCopy): string {
  return {
    temperature_c: copy.temperature,
    gust_m_s: copy.gust,
    precipitation_mm: copy.rain,
    snow_depth_cm: copy.snow,
  }[parameter];
}

function Measured({ weather, why }: { weather: StationWeather; why: ReactNode }) {
  const copy = useStationCardCopy();
  const locale = useLocale();
  const { clock } = useFormatters();
  const readings = readingsOf(weather);
  const site = weather.values.find(({ status }) => status === "value")?.site ?? null;
  if (readings.length === 0) {
    return (
      <Muted>
        {why === null ? (
          copy.weatherNone
        ) : (
          <TextWithInfo text={copy.weatherNone}>{why}</TextWithInfo>
        )}
      </Muted>
    );
  }
  return (
    <>
      <dl className="m-0 flex flex-wrap gap-x-6 gap-y-3">
        {readings.map(({ parameter, value }) => (
          <div key={parameter} className="flex flex-col gap-1">
            <dd className="m-0 flex items-baseline gap-1 leading-none">
              <span className="num font-semibold text-[22px]">
                {numberFormat(locale, DIGITS[parameter]).format(value)}
              </span>
              <span className="text-[13px] text-ink-muted">{UNITS[parameter]}</span>
            </dd>
            <dt className="order-last text-[12px] text-ink-muted">{labelOf(parameter, copy)}</dt>
          </div>
        ))}
      </dl>
      {site === null || site.name === null || site.distanceM === null ? null : (
        <Muted>
          <TextWithInfo
            text={copy.site(
              clock(Date.parse(weather.hour)),
              site.name,
              numberFormat(locale, 1).format(site.distanceM / 1000),
            )}
          >
            {why}
          </TextWithInfo>
        </Muted>
      )}
    </>
  );
}

/**
 * The weather measured at the DWD site of the station in the hour the map shows, and the forecast of the next day when
 * the map shows the present: DWD offers only its newest run, so a recorded day has none.
 */
export function WeatherSection({
  weather,
  forecast,
}: {
  weather: TimedAnswer<StationWeather>;
  /** Null when the map shows a time in the past. */
  forecast: TimedAnswer<StationForecast> | null;
}) {
  const copy = useStationCardCopy();
  const locale = useLocale();
  const now = weather.answer
    ? readingsOf(weather.answer).find(({ parameter }) => parameter === "temperature_c")
    : undefined;
  const expected = forecast?.answer?.hours[0]?.temperatureC ?? null;
  const degrees = now?.value ?? expected;
  const why =
    forecast === null ? (
      <InfoTip label={copy.forecastAbout} side="top" align="start">
        {copy.forecastPast}
      </InfoTip>
    ) : null;
  return (
    <Section
      icon={WeatherIcon}
      title={copy.weather}
      summary={
        degrees === null ? (
          weather.answer === null ? undefined : (
            copy.noData
          )
        ) : (
          <span>
            <span className="num font-semibold text-ink">
              {numberFormat(locale, 1).format(degrees)}
            </span>{" "}
            °C
          </span>
        )
      }
      defaultOpen
    >
      <Answered held={weather}>
        {(answer) => (
          <>
            <Measured weather={answer} why={why} />
            <SignalSources sources={answer.sources} />
          </>
        )}
      </Answered>
      {weather.answer === null && why !== null ? (
        <Muted>
          <TextWithInfo text={copy.forecast}>{why}</TextWithInfo>
        </Muted>
      ) : null}
      {forecast === null ? null : (
        <>
          <h4 className="m-0 border-hairline border-t pt-3 font-semibold text-[13px]">
            {copy.forecast}
          </h4>
          <Answered held={forecast}>{(answer) => <ForecastStrip forecast={answer} />}</Answered>
        </>
      )}
    </Section>
  );
}
