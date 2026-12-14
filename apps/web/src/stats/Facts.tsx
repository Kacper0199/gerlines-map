import { useOutlookCopy } from "@gerlines/i18n/outlook";
import { useLocale } from "@gerlines/i18n/react";
import { useStatsCopy } from "@gerlines/i18n/stats";
import type { StatsSummary } from "@gerlines/schema/stats";
import type { ReactNode } from "react";
import { LATE_FILL } from "./heat.ts";
import { emptyReason, percentNumber, percentSign } from "./model.ts";
import { Duration, NumberText, Percent } from "./NumberText.tsx";

export function Headline({ summary }: { summary: StatsSummary }) {
  const copy = useStatsCopy();
  const locale = useLocale();
  const reason = emptyReason(summary);
  return (
    <section
      className="flex flex-col gap-1"
      aria-label={copy.stats.punctual.title}
      data-slot="headline"
    >
      <h3 className="type-label text-ink-muted">{copy.stats.punctual.title}</h3>
      {summary.punctual6 === null ? (
        <>
          <p className="type-body-strong text-ink-muted">{copy.delay.noData}</p>
          {reason === null || reason === "no-stops" ? null : (
            <p className="type-caption text-ink-muted">{copy.stats.empty[reason]}</p>
          )}
        </>
      ) : (
        <>
          <p className="flex items-baseline gap-1">
            <span className="type-display text-[44px]" data-testid="punctual6">
              <NumberText value={percentNumber(summary.punctual6)} digits={1} />
            </span>
            <span className="type-body-strong text-ink-muted">{percentSign(locale)}</span>
          </p>
          <p className="type-caption text-ink-muted">{copy.stats.punctual.rule}</p>
          <DelaySplit summary={summary} />
        </>
      )}
    </section>
  );
}

/** The observed arrivals as one bar: under 6 minutes late, 6 to 15, and 16 or more. */
function DelaySplit({ summary }: { summary: StatsSummary }) {
  const { outlook } = useOutlookCopy();
  const { punctual6, punctual16 } = summary;
  if (punctual6 === null || punctual16 === null) return null;
  const parts = [
    { label: outlook.rhythm.punctual, share: punctual6, colour: "var(--gl-delay-ok)" },
    {
      label: outlook.rhythm.late6,
      share: Math.max(0, punctual16 - punctual6),
      colour: LATE_FILL.late6,
    },
    { label: outlook.rhythm.late16, share: 1 - punctual16, colour: LATE_FILL.late16 },
  ];
  return (
    <div className="flex flex-col gap-2 pt-2" data-slot="delay-split">
      <div aria-hidden="true" className="flex h-2.5 gap-0.5 overflow-hidden rounded-pill">
        {parts.map(({ label, share, colour }) =>
          share === 0 ? null : (
            <span
              key={label}
              className="min-w-0.5"
              style={{ flexGrow: share, flexBasis: 0, backgroundColor: colour }}
            />
          ),
        )}
      </div>
      <ul
        className="type-caption flex flex-wrap gap-x-4 gap-y-1 text-ink-muted"
        aria-label={outlook.hero.split}
      >
        {parts.map(({ label, share, colour }) => (
          <li key={label} className="flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="size-2.5 rounded-[3px]"
              style={{ backgroundColor: colour }}
            />
            {label}
            <span className="num text-ink">
              <Percent share={share} />
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A fact whose label may wrap; label and value sit at the foot of the grid row, so values beside it share a line. */
function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col justify-end" data-slot="fact">
      <dt className="type-caption text-ink-muted">{label}</dt>
      <dd className="type-data m-0 text-ink">{children}</dd>
    </div>
  );
}

function Missing() {
  const copy = useStatsCopy();
  return <span className="type-body font-normal text-ink-muted">{copy.delay.noData}</span>;
}

export function Facts({ summary, runs }: { summary: StatsSummary; runs?: number }) {
  const copy = useStatsCopy();
  const count = (value: number) => <NumberText value={value} />;
  const delay = (seconds: number | null) =>
    seconds === null ? (
      <Missing />
    ) : (
      <Duration seconds={seconds} minutesWord={copy.delay.minutes} />
    );
  const share = (value: number | null) =>
    value === null ? <Missing /> : <Percent share={value} />;
  return (
    <dl
      className="m-0 grid grid-cols-2 gap-x-4 gap-y-3 rounded-2xl bg-platter p-3.5"
      data-slot="facts"
    >
      {runs === undefined ? null : <Row label={copy.stats.fact.runs}>{count(runs)}</Row>}
      <Row label={copy.stats.punctual.rule16}>{share(summary.punctual16)}</Row>
      <Row label={copy.stats.fact.observedArrivals}>{count(summary.observedArrivals)}</Row>
      <Row label={copy.stats.fact.cancelled}>
        {count(summary.cancelled)}
        {summary.cancelledShare === null ? null : (
          <span className="type-caption ml-2 font-normal text-ink-muted">
            <Percent share={summary.cancelledShare} />
          </span>
        )}
      </Row>
      <Row label={copy.stats.fact.mean}>{delay(summary.meanDelayS)}</Row>
      <Row label={copy.stats.fact.median}>{delay(summary.medianDelayS)}</Row>
      <Row label={copy.stats.fact.p90}>{delay(summary.p90DelayS)}</Row>
      <Row label={copy.stats.fact.max}>{delay(summary.maxDelayS)}</Row>
    </dl>
  );
}
