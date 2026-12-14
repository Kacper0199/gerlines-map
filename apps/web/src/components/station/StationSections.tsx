import type {
  StationFacilities,
  StationForecast,
  StationNotices,
  StationWarnings,
  StationWeather,
} from "@gerlines/schema/signals";
import { TimeUnknown } from "../../board/TimeUnknown.tsx";
import { useBoardClock } from "../../board/use-board-clock.ts";
import { type TimedAnswer, useTimedAnswer } from "../../layers/use-timed-answer.ts";
import type { StationSelection } from "../../state/place-store.ts";
import { useAppStore } from "../../state/store.ts";
import { useTimeUnknownAt } from "../../state/world-clock.ts";
import { useHoldPane } from "../shell/HeldSwap.tsx";
import { CausesSection } from "./CausesSection.tsx";
import { LiftsSection } from "./LiftsSection.tsx";
import { PunctualitySection } from "./PunctualitySection.tsx";
import { StationLines } from "./StationLines.tsx";
import { usePunctuality } from "./use-punctuality.ts";
import { WarningsSection } from "./WarningsSection.tsx";
import { WeatherSection } from "./WeatherSection.tsx";

const HOUR_MS = 3_600_000;
const STEP_MS = 5 * 60_000;
/** DWD serves only its newest forecast: it fits the map while the map is live and its hours start this near the map's instant. */
const FORECAST_WITHIN_MS = 3 * HOUR_MS;
/** The notices route lists the stops from an hour before to six hours after. */
const NOTICES_AHEAD_MINUTES = 360;

function pathOf(id: string, part: string): string {
  return `/api/v1/stations/${encodeURIComponent(id)}/${part}`;
}

const GROUP =
  "flex flex-col rounded-2xl bg-platter p-0.5 [&>*+*]:relative [&>*+*]:before:absolute [&>*+*]:before:top-0 [&>*+*]:before:right-3 [&>*+*]:before:left-11 [&>*+*]:before:h-px [&>*+*]:before:bg-hairline";

/** Whether a forecast's first hour lies near the map's instant: DWD's newest run fits only a map that shows the present. */
export function forecastFits(forecast: StationForecast | null, atMs: number): boolean {
  const first = forecast?.hours[0]?.time;
  return first === undefined || Math.abs(Date.parse(first) - atMs) < FORECAST_WITHIN_MS;
}

function Forecast({
  id,
  atMs,
  weather,
}: {
  id: string;
  atMs: number;
  weather: TimedAnswer<StationWeather>;
}) {
  const forecast = useTimedAnswer<StationForecast>(pathOf(id, "weather/forecast?hours=24"), [
    "status",
    "hours",
    "sources",
  ]);
  return (
    <WeatherSection
      weather={weather}
      forecast={forecastFits(forecast.answer, atMs) ? forecast : null}
    />
  );
}

/**
 * What is known about the place at the instant the map shows: warnings, weather, causes, lifts, how punctual its trains
 * are and the lines that call. Every part asks for that instant and says so when nothing was recorded for it. The
 * weather is what the DWD site measured in that hour, as the map's weather layer shows it, also where DWD published the
 * file only the day after.
 */
export function StationSections({ station }: { station: StationSelection }) {
  const { id, name } = station;
  const at = useBoardClock(STEP_MS);
  const timeUnknown = useTimeUnknownAt(at);
  const asked = (part: string) =>
    at === null
      ? null
      : `${pathOf(id, part)}${part.includes("?") ? "&" : "?"}at=${new Date(at).toISOString()}`;
  const warnings = useTimedAnswer<StationWarnings>(asked("warnings"), [
    "warnings",
    "sources",
    "coverage",
  ]);
  const weather = useTimedAnswer<StationWeather>(
    at === null
      ? null
      : pathOf(id, `weather?hour=${new Date(Math.floor(at / HOUR_MS) * HOUR_MS).toISOString()}`),
    ["values", "sources", "coverage"],
  );
  const notices = useTimedAnswer<StationNotices>(
    asked(`notices?minutes=${NOTICES_AHEAD_MINUTES}`),
    ["notices", "sources", "coverage"],
  );
  const facilities = useTimedAnswer<StationFacilities>(asked("facilities"), [
    "facilities",
    "sources",
    "coverage",
  ]);
  const week = usePunctuality(id, name, at);
  useHoldPane(
    timeUnknown ||
      [warnings, weather, notices, facilities].every(
        (part) => part.answer !== null || part.phase === "error",
      ),
  );
  const live = useAppStore(
    (state) => state.status.state === "live" || state.status.state === "stale",
  );
  return (
    <div className="flex flex-col gap-4">
      {timeUnknown ? (
        <TimeUnknown />
      ) : (
        <div className={GROUP}>
          <WarningsSection held={warnings} />
          {live && at !== null ? (
            <Forecast id={id} atMs={at} weather={weather} />
          ) : (
            <WeatherSection weather={weather} forecast={null} />
          )}
          <CausesSection held={notices} />
          <LiftsSection held={facilities} />
          <PunctualitySection week={week} />
        </div>
      )}
      <StationLines station={station} />
    </div>
  );
}
