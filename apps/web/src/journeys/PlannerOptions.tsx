import { useJourneysCopy } from "@gerlines/i18n/journeys";
import { Button, CategoryMark, Checkbox, InfoTip, Input, Segmented } from "@gerlines/ui";
import { ChevronDownIcon, CloseIcon, MinusIcon, PlusIcon } from "@gerlines/ui/icons";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { formatDuration, type JourneysCopy } from "./format.ts";
import { useNoStopText } from "./PlannerForm.tsx";
import { usePlannerStore } from "./planner-store.ts";
import { PLANNER_CATEGORIES, TRANSFER_BUFFERS, VIA_STAYS } from "./planner-url.ts";
import { StationField } from "./StationField.tsx";

const STEP_SETTLE_MS = 500;

function OptionRow({
  title,
  hint,
  children,
}: {
  title: string;
  hint: string | null;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-13 flex-wrap items-center justify-between gap-x-3 gap-y-1 py-1">
      <span className="flex min-w-0 flex-col">
        <span className="type-label text-ink">{title}</span>
        {hint ? <span className="type-caption text-ink-muted">{hint}</span> : null}
      </span>
      {children}
    </div>
  );
}

/** The stay at the stop on the way in steps; the search runs again once the steps settle. */
function StayStepper() {
  const { journeys } = useJourneysCopy();
  const stay = usePlannerStore((state) => state.viaStay);
  const setStay = usePlannerStore((state) => state.setViaStay);
  const refresh = usePlannerStore((state) => state.refresh);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const shorter = VIA_STAYS.filter((minutes) => minutes < stay).at(-1);
  const longer = VIA_STAYS.find((minutes) => minutes > stay);
  const step = (minutes: number | undefined) => {
    if (minutes === undefined) return;
    setStay(minutes);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void refresh(), STEP_SETTLE_MS);
  };
  return (
    <OptionRow title={journeys.stay} hint={null}>
      <span className="control-ring flex items-center rounded-pill bg-raised">
        <Button
          type="button"
          variant="quiet"
          size="icon"
          aria-label={journeys.stayLess}
          disabled={shorter === undefined}
          focusableWhenDisabled
          onClick={() => step(shorter)}
        >
          <MinusIcon aria-hidden="true" />
        </Button>
        <output aria-live="polite" className="num min-w-18 text-center text-[13px] text-ink">
          {formatDuration(journeys, stay * 60)}
        </output>
        <Button
          type="button"
          variant="quiet"
          size="icon"
          aria-label={journeys.stayMore}
          disabled={longer === undefined}
          focusableWhenDisabled
          onClick={() => step(longer)}
        >
          <PlusIcon aria-hidden="true" />
        </Button>
      </span>
    </OptionRow>
  );
}

function Via() {
  const { journeys } = useJourneysCopy();
  const via = usePlannerStore((state) => state.via);
  const problem = usePlannerStore((state) => state.problem);
  const setVia = usePlannerStore((state) => state.setVia);
  const refresh = usePlannerStore((state) => state.refresh);
  const noStop = useNoStopText();
  const [adding, setAdding] = useState(false);
  const add = useRef<HTMLButtonElement>(null);
  if (via === null && !adding) {
    return (
      <OptionRow title={journeys.via} hint={journeys.viaNone}>
        <Button ref={add} type="button" variant="secondary" onClick={() => setAdding(true)}>
          <PlusIcon aria-hidden="true" />
          {journeys.viaAdd}
        </Button>
      </OptionRow>
    );
  }
  const remove = () => {
    setVia(null);
    setAdding(false);
    void refresh();
    requestAnimationFrame(() => add.current?.focus());
  };
  return (
    <div className="flex flex-col">
      <div className="-mx-3 flex items-start">
        <div className="min-w-0 flex-1">
          <StationField
            label={journeys.via}
            placeholder={journeys.viaPlaceholder}
            mark="via"
            value={via}
            focusOnMount={via === null}
            onChange={(station) => {
              setVia(station);
              if (station) {
                setAdding(true);
                void refresh();
              }
            }}
            invalid={problem === "via"}
            error={noStop(via)}
          />
        </div>
        <Button
          type="button"
          variant="quiet"
          size="icon"
          aria-label={journeys.viaRemove}
          onClick={remove}
          className="mt-0.5 mr-1"
        >
          <CloseIcon aria-hidden="true" />
        </Button>
      </div>
      {via ? <StayStepper /> : null}
    </div>
  );
}

function Buffer() {
  const { journeys } = useJourneysCopy();
  const buffer = usePlannerStore((state) => state.transferBuffer);
  const setBuffer = usePlannerStore((state) => state.setTransferBuffer);
  const refresh = usePlannerStore((state) => state.refresh);
  return (
    <OptionRow title={journeys.buffer} hint={journeys.bufferHint}>
      <Segmented
        label={journeys.buffer}
        value={String(buffer)}
        onValueChange={(value) => {
          const next = TRANSFER_BUFFERS.find((item) => String(item) === value);
          if (next === undefined) return;
          setBuffer(next);
          void refresh();
        }}
        options={TRANSFER_BUFFERS.map((item) => ({
          value: String(item),
          label: journeys.bufferOf(item),
        }))}
        className="[&>label]:px-3"
      />
    </OptionRow>
  );
}

function CategoryChoice() {
  const copy = useJourneysCopy();
  const categories = usePlannerStore((state) => state.categories);
  const toggle = usePlannerStore((state) => state.toggleCategory);
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="type-label mb-1 text-ink-muted">{copy.journeys.categories}</legend>
      <div className="grid grid-cols-2 gap-x-3">
        {PLANNER_CATEGORIES.map((category) => (
          // biome-ignore lint/a11y/noLabelWithoutControl: the Base UI checkbox renders the control inside the label
          <label key={category} className="flex min-h-target cursor-pointer items-center gap-2">
            <Checkbox
              checked={categories.includes(category)}
              onCheckedChange={() => toggle(category)}
            />
            <CategoryMark category={category} size={10} />
            <span className="type-body wrap-break-word text-ink">
              {copy.categories[category].legend}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function filtersSummary(copy: JourneysCopy, kinds: number, operator: string): string {
  const trimmed = operator.trim();
  if (kinds === PLANNER_CATEGORIES.length && trimmed === "") return copy.filtersAll;
  const parts = [
    kinds === PLANNER_CATEGORIES.length ? null : copy.filtersKinds(kinds),
    trimmed || null,
  ];
  return parts.filter(Boolean).join(", ");
}

function Filters({ forceOpen }: { forceOpen: boolean }) {
  const copy = useJourneysCopy();
  const kinds = usePlannerStore((state) => state.categories.length);
  const operator = usePlannerStore((state) => state.operator);
  const setOperator = usePlannerStore((state) => state.setOperator);
  const [open, setOpen] = useState(false);
  const shown = open || forceOpen;
  const panelId = useId();
  const operatorId = useId();
  const hintId = useId();
  return (
    <div className="flex flex-col">
      <button
        type="button"
        aria-expanded={shown}
        aria-controls={panelId}
        onClick={() => setOpen(!shown)}
        className="focus-ring -mx-2 flex min-h-13 items-center justify-between gap-3 rounded-lg px-2 text-left transition-colors hover:bg-raised-hover active:bg-raised-active"
      >
        <span className="flex min-w-0 flex-col">
          <span className="type-label text-ink">{copy.journeys.filters}</span>
          <span className="type-caption wrap-break-word text-ink-muted">
            {filtersSummary(copy.journeys, kinds, operator)}
          </span>
        </span>
        <ChevronDownIcon
          aria-hidden="true"
          className={
            shown
              ? "size-4 shrink-0 rotate-180 text-ink-muted transition-transform motion-reduce:transition-none"
              : "size-4 shrink-0 text-ink-muted transition-transform motion-reduce:transition-none"
          }
        />
      </button>
      <div id={panelId} hidden={!shown} className="flex flex-col gap-3 pt-1 pb-2">
        <CategoryChoice />
        <div className="flex flex-col gap-1">
          <span className="flex items-center gap-1">
            <label htmlFor={operatorId} className="type-label text-ink-muted">
              {copy.journeys.operator}
            </label>
            <InfoTip label={copy.journeys.about(copy.journeys.operator)} side="top">
              {copy.journeys.operatorHint}
            </InfoTip>
          </span>
          <Input
            id={operatorId}
            value={operator}
            maxLength={40}
            placeholder={copy.journeys.operatorPlaceholder}
            aria-describedby={hintId}
            onChange={(event) => setOperator(event.currentTarget.value)}
          />
          <span id={hintId} className="sr-only">
            {copy.journeys.operatorHint}
          </span>
        </div>
      </div>
    </div>
  );
}

/** The platter of options: a stop on the way with its stay, minutes added to every change, the trains and operator. */
export function PlannerOptions({ forceFilters }: { forceFilters: boolean }) {
  return (
    <div
      data-slot="planner-options"
      className="flex flex-col divide-y divide-hairline rounded-2xl bg-platter px-3"
    >
      <Via />
      <Buffer />
      <Filters forceOpen={forceFilters} />
    </div>
  );
}
