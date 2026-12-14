import { useLinesCopy } from "@gerlines/i18n/lines";
import { useFormatters } from "@gerlines/i18n/react";
import type { LineDetail, LineSummary } from "@gerlines/schema/lines";
import { cn } from "@gerlines/ui";
import { type ReactNode, type Ref, useId } from "react";
import { type LineDirectionId, useLinesStore } from "./store.ts";

const CATEGORY_VAR: Readonly<Record<string, string>> = {
  hsr: "var(--gl-cat-hsr)",
  ld: "var(--gl-cat-ld)",
  night: "var(--gl-cat-ld)",
  rfast: "var(--gl-cat-rfast)",
  reg: "var(--gl-cat-reg)",
  sbahn: "var(--gl-cat-sbahn)",
};

/**
 * The line's name as its network draws it: in the colours of the network's plan where a source names them, else the
 * name with the mark of its category.
 */
export function LineBadge({ line, large = false }: { line: LineSummary; large?: boolean }) {
  const size = large ? "type-headline" : "font-extrabold text-[15px] leading-5";
  if (line.colour) {
    return (
      <span
        data-slot="line-badge"
        className={`${size} inline-block whitespace-nowrap rounded-md px-2`}
        style={{
          background: line.colour.background,
          color: line.colour.text,
          boxShadow: line.colour.border ? `inset 0 0 0 1px ${line.colour.border}` : undefined,
        }}
      >
        {line.name}
      </span>
    );
  }
  return (
    <span
      data-slot="line-badge"
      className={`${size} inline-flex items-center gap-2 whitespace-nowrap`}
    >
      <span
        aria-hidden="true"
        className={large ? "size-3 rounded-full" : "size-2 rounded-full"}
        style={{ background: CATEGORY_VAR[line.category] ?? "var(--gl-cat-foreign)" }}
      />
      {line.name}
    </span>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-auto flex-col gap-0.5 px-3 first:pl-0 last:pr-0">
      <dd className="num m-0 whitespace-nowrap font-semibold text-[17px] text-ink">{value}</dd>
      <dt className="type-caption text-ink-muted">{label}</dt>
    </div>
  );
}

const DIRECTION_OPTION = cn(
  "relative isolate flex min-w-0 flex-1 cursor-pointer items-center justify-center rounded-pill px-3 py-1.5 text-center font-semibold text-[13px] text-ink-muted leading-tight transition-colors",
  "before:absolute before:inset-[3px] before:-z-10 before:rounded-pill before:transition-[background-color,box-shadow] before:duration-(--gl-duration-panel)",
  "hover:text-ink has-checked:text-ink has-checked:before:bg-switch-thumb has-checked:before:shadow-thumb",
  "forced-colors:has-checked:underline forced-colors:has-checked:decoration-2 forced-colors:has-checked:underline-offset-4",
  "has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-(--gl-focus) has-focus-visible:outline-solid",
);

/** The two directions as one pill switch, like the shell's segments; a long station name wraps onto a second line. */
function DirectionSwitch({
  detail,
  value,
  labelledBy,
}: {
  detail: LineDetail;
  value: LineDirectionId;
  labelledBy: string;
}) {
  const copy = useLinesCopy();
  const name = useId();
  const setDirection = useLinesStore((state) => state.setDirection);
  return (
    <div
      role="radiogroup"
      aria-labelledby={labelledBy}
      data-slot="line-direction"
      className="flex min-h-target items-stretch rounded-pill bg-raised"
    >
      {detail.directions.map((entry) => {
        const label = copy.towards(entry.to.name);
        return (
          <label key={entry.direction} className={DIRECTION_OPTION}>
            <input
              type="radio"
              name={name}
              value={entry.direction}
              checked={entry.direction === value}
              onChange={() => setDirection(entry.direction)}
              className="sr-only"
            />
            <span className="min-w-0 text-balance wrap-break-word">{label}</span>
          </label>
        );
      })}
    </div>
  );
}

export interface LineHeadProps {
  readonly detail: LineDetail;
  readonly direction: LineDirectionId;
  readonly headingRef?: Ref<HTMLHeadingElement>;
  readonly headingId: string;
  /** The view's own actions beside the name, where no navigation row holds them (the phone sheet). */
  readonly actions?: ReactNode;
}

/** Which line this is, where it runs, how much runs on it, and the choice of the direction to look at. */
export function LineHead({ detail, direction, headingRef, headingId, actions }: LineHeadProps) {
  const copy = useLinesCopy();
  const { count } = useFormatters();
  const directionLabel = useId();
  const { line } = detail;
  const shown =
    detail.directions.find((entry) => entry.direction === direction) ?? detail.directions[0];
  const operators = line.operators.map((operator) => operator.name).filter(Boolean);
  return (
    <header className="flex flex-col gap-3 px-4 pt-1">
      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between gap-2">
          <h2 id={headingId} ref={headingRef} tabIndex={-1} className="m-0 outline-none">
            <LineBadge line={line} large />
          </h2>
          {actions ? <div className="flex shrink-0 items-center">{actions}</div> : null}
        </div>
        <p className="m-0 font-semibold text-[16px] text-ink leading-snug">
          {copy.to(
            shown?.from.name ?? line.termini[0].name,
            shown?.to.name ?? line.termini[1].name,
          )}
        </p>
        {operators.length > 0 ? (
          <p className="type-caption m-0 text-ink-muted">{operators.join(", ")}</p>
        ) : null}
      </div>
      <dl className="m-0 flex divide-x divide-hairline rounded-2xl bg-platter px-3 py-2.5">
        {line.lengthKm === null ? null : (
          <Fact label={copy.facts.length} value={copy.km(count(Math.round(line.lengthKm)))} />
        )}
        <Fact label={copy.facts.stops} value={count(shown?.stops.length ?? line.stops)} />
        <Fact label={copy.facts.runs} value={count(line.tripsToday)} />
        {shown?.headwayMinutes ? (
          <Fact
            label={copy.facts.headway}
            value={copy.minutes(count(Math.round(shown.headwayMinutes)))}
          />
        ) : null}
      </dl>
      {detail.directions.length > 1 ? (
        <div className="flex flex-col gap-1.5">
          <span id={directionLabel} className="sr-only">
            {copy.directionLabel}
          </span>
          <DirectionSwitch
            detail={detail}
            value={shown?.direction ?? 0}
            labelledBy={directionLabel}
          />
        </div>
      ) : null}
    </header>
  );
}
