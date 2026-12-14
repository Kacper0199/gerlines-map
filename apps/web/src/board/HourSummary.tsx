import type { BoardCopy } from "@gerlines/i18n/board";
import { useFormatters } from "@gerlines/i18n/react";
import type { StationBoardRow } from "@gerlines/schema/station-board";
import { HourRibbon } from "./HourRibbon.tsx";
import { HOUR_MS, summaryOf, timesOf } from "./model.ts";

function Figure({ value, label, dot }: { value: string; label: string; dot?: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 px-3 first:pl-0 last:pr-0">
      <dd className="num m-0 flex items-center gap-1.5 font-semibold text-[20px] leading-none">
        {dot ? (
          <span aria-hidden="true" className="size-2 rounded-full bg-delay-major-text" />
        ) : null}
        {value}
      </dd>
      <dt className="order-last text-[12px] text-ink-muted leading-[1.25]">{label}</dt>
    </div>
  );
}

/** The next hour in three numbers and one picture. */
export function HourSummary({
  rows,
  now,
  copy,
}: {
  rows: readonly StationBoardRow[];
  now: number;
  copy: BoardCopy;
}) {
  const { count } = useFormatters();
  const hour = rows.filter((row) => {
    const { shown } = timesOf(row);
    return shown >= now && shown < now + HOUR_MS;
  });
  const { trains, known, late, cancelled } = summaryOf(hour);
  return (
    <section className="flex flex-col gap-3 rounded-2xl bg-platter p-3">
      <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)_auto] divide-x divide-hairline">
        <Figure value={count(trains)} label={copy.nextHour} />
        <Figure
          value={known === 0 ? "–" : `${Math.round((late / known) * 100)}%`}
          label={known === 0 ? copy.lateUnknown : copy.late}
          dot={late > 0}
        />
        <Figure value={count(cancelled)} label={copy.cancelledCount} />
      </dl>
      <HourRibbon rows={hour} fromMs={now} />
    </section>
  );
}
