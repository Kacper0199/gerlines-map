import { useOutlookCopy } from "@gerlines/i18n/outlook";
import { useLocale } from "@gerlines/i18n/react";
import {
  OUTLOOK_GROUPS,
  STATION_SIZES,
  TRANSFER_SUCCESS_PATH,
  TransferSuccess,
} from "@gerlines/schema/outlooks";
import { InfoTip, Notice, TextWithInfo } from "@gerlines/ui";
import { InfoIcon } from "@gerlines/ui/icons";
import { useId, useState } from "react";
import { Segmented } from "../components/shell/Segmented.tsx";
import { DataTable } from "../stats/DataTable.tsx";
import { formatDay, numberFormat } from "../stats/format.ts";
import { percentNumber, percentOf, percentSign } from "../stats/model.ts";
import { NumberText } from "../stats/NumberText.tsx";
import { ResourceFailed, ResourceLoading } from "../stats/ResourceState.tsx";
import { Section } from "../stats/Section.tsx";
import { useResource } from "../stats/use-resource.ts";
import { Method } from "./Method.tsx";
import { SourcesNote } from "./SourcesNote.tsx";
import { TransferChart } from "./TransferChart.tsx";
import { chancesOf, type TransferChoice, type TransferTable } from "./transfer-model.ts";

const START: TransferChoice = { planned: 7, from: "regional", to: "long_distance", size: "large" };

function Pick<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <span id={id} className="type-caption text-ink-muted">
        {label}
      </span>
      <Segmented
        labelledBy={id}
        value={value}
        onValueChange={onChange}
        options={options}
        className="[&_label]:flex-auto [&_label]:px-2"
      />
    </div>
  );
}

function Controls({
  table,
  choice,
  onChoice,
}: {
  table: TransferTable;
  choice: TransferChoice;
  onChoice: (next: TransferChoice) => void;
}) {
  const { outlook } = useOutlookCopy();
  const { transfer, groups } = outlook;
  const slider = useId();
  const kinds = OUTLOOK_GROUPS.map((value) => ({ value, label: groups[value] }));
  const [least, most] = table.sizes.find(({ id }) => id === choice.size)?.arrivalsPerDay ?? [0, 0];
  return (
    <div className="flex flex-col gap-3">
      <Pick
        label={transfer.from}
        value={choice.from}
        options={kinds}
        onChange={(from) => onChoice({ ...choice, from })}
      />
      <Pick
        label={transfer.to}
        value={choice.to}
        options={kinds}
        onChange={(to) => onChoice({ ...choice, to })}
      />
      <div className="flex flex-col gap-1">
        <Pick
          label={transfer.size}
          value={choice.size}
          options={STATION_SIZES.map((value) => ({ value, label: transfer.sizes[value] }))}
          onChange={(size) => onChoice({ ...choice, size })}
        />
        <p className="type-caption text-ink-muted">
          {most === null
            ? transfer.arrivalsFrom(String(least))
            : transfer.arrivals(String(least), String(most))}
        </p>
      </div>
      <div className="flex flex-col">
        <label htmlFor={slider} className="type-caption flex justify-between text-ink-muted">
          {transfer.minutes}
          <span className="type-data text-ink">{outlook.time.min(String(choice.planned))}</span>
        </label>
        <input
          id={slider}
          type="range"
          min={table.slack[0]}
          max={table.slack[1]}
          value={choice.planned}
          aria-valuetext={outlook.time.min(String(choice.planned))}
          onChange={(event) => onChoice({ ...choice, planned: Number(event.target.value) })}
          className="focus-ring h-target w-full cursor-pointer accent-(--gl-ink)"
        />
      </div>
    </div>
  );
}

function Explorer({ table, tables }: { table: TransferTable; tables: boolean }) {
  const { outlook, stats } = useOutlookCopy();
  const locale = useLocale();
  const [choice, setChoice] = useState(START);
  const { transfer } = outlook;
  const minutes = chancesOf(table, choice);
  const chosen = minutes.find(({ minute }) => minute === choice.planned);
  const count = numberFormat(locale, 0);
  return (
    <>
      <Controls table={table} choice={choice} onChoice={setChoice} />
      <div
        aria-live="polite"
        data-slot="transfer-answer"
        className="flex min-h-[84px] flex-col gap-1"
      >
        {chosen === undefined || chosen.chance === null ? (
          <Notice icon={<InfoIcon />}>{transfer.notShown}</Notice>
        ) : (
          <>
            <p className="flex items-baseline gap-1">
              <span className="type-display" data-testid="transfer-chance">
                <NumberText value={percentNumber(chosen.chance)} digits={1} />
              </span>
              <span className="type-body-strong text-ink-muted">{percentSign(locale)}</span>
            </p>
            <p className="type-body">
              <TextWithInfo
                text={stats.ui.transferAnswer(
                  String(table.needsMinutes),
                  count.format(chosen.pairs),
                )}
              >
                <InfoTip label={stats.ui.about(transfer.title)} align="start">
                  {transfer.answer(String(table.needsMinutes), count.format(chosen.pairs))}
                </InfoTip>
              </TextWithInfo>
            </p>
          </>
        )}
      </div>
      {tables ? (
        <DataTable
          caption={transfer.chart}
          head={[transfer.minutes, transfer.held, transfer.pairs]}
          rows={minutes.map(({ minute, chance, pairs }) => [
            String(minute),
            percentOf(chance, locale) ?? outlook.record.state.not_shown,
            chance === null ? "" : count.format(pairs),
          ])}
        />
      ) : (
        <div className="flex flex-col gap-1">
          <TransferChart minutes={minutes} planned={choice.planned} />
          <p className="type-caption text-ink-muted">{transfer.axis}</p>
          {minutes.some(({ chance }) => chance === null) ? (
            <p className="type-caption text-ink-muted">{transfer.hatched}</p>
          ) : null}
        </div>
      )}
    </>
  );
}

/** How the cells did on the two tests, beside the cells and not only in the track record. */
function Tests({ table }: { table: TransferTable }) {
  const { outlook, stats } = useOutlookCopy();
  const locale = useLocale();
  const { transfer } = outlook;
  const { tests } = table;
  const points = (share: number) => numberFormat(locale, 2).format(share * 100);
  return (
    <div className="type-caption flex flex-col gap-1 rounded-xl bg-platter p-3 text-ink-muted">
      <p className="type-body-strong text-ink">
        <TextWithInfo
          text={
            tests === null
              ? transfer.title
              : transfer.shown(String(tests.shown), String(tests.cells))
          }
        >
          <InfoTip label={stats.ui.about(transfer.title)} align="start" className="font-normal">
            {transfer.limitsShort}
          </InfoTip>
        </TextWithInfo>
      </p>
      <Method section="transfer">
        {tests === null ? null : (
          <>
            <p>{transfer.gaps(points(tests.archiveMeanGap), points(tests.laterMeanGap))}</p>
            <p>{transfer.failedLater(String(tests.failedLater), String(tests.passedOnArchive))}</p>
            <p>{transfer.recipe(percentOf(tests.archiveWithoutSize, locale) ?? "")}</p>
          </>
        )}
        <p>
          {transfer.window(
            formatDay(table.window.firstDay, locale),
            formatDay(table.window.lastDay, locale),
          )}
        </p>
        <p>{transfer.limits}</p>
      </Method>
    </div>
  );
}

/** The transfer explorer: planned minutes, the kinds of the two trains and the station size give one chance. */
export function TransferSection({ tables }: { tables: boolean }) {
  const { outlook } = useOutlookCopy();
  const { transfer } = outlook;
  const { view, retry } = useResource(TRANSFER_SUCCESS_PATH, TransferSuccess);
  if (view.state === "failed") {
    return (
      <Section title={transfer.title}>
        <ResourceFailed failure={view.failure} retry={retry} />
      </Section>
    );
  }
  if (view.state !== "ready") {
    return (
      <Section title={transfer.title}>
        <ResourceLoading className="h-80" />
      </Section>
    );
  }
  const { data } = view;
  if (data.table === null) {
    return (
      <Section title={transfer.title}>
        <Notice role="status" icon={<InfoIcon />}>
          {outlook.reasons[data.reason ?? "not_shown"]}
        </Notice>
      </Section>
    );
  }
  return (
    <Section title={transfer.title} info={transfer.note}>
      <Explorer table={data.table} tables={tables} />
      <Tests table={data.table} />
      <SourcesNote sources={data.sources} section="transfer" />
    </Section>
  );
}
