import { useOutlookCopy } from "@gerlines/i18n/outlook";
import { useLocale } from "@gerlines/i18n/react";
import { Button, cn } from "@gerlines/ui";
import { ChevronDownIcon } from "@gerlines/ui/icons";
import { useState } from "react";
import { durationText, percentOf } from "./model.ts";
import { type RankColumn, type RankRow, ranked } from "./rank.ts";

const FOLDED_ROWS = 8;
const COLUMNS = ["name", "punctual", "cancelled", "mean"] as const;
const NUMBER_COLUMNS = ["punctual", "cancelled", "mean"] as const;
type NumberColumn = (typeof NUMBER_COLUMNS)[number];
const STRONG = "type-data text-[14px]";
const QUIET = "num text-[13px] text-ink-muted";
const SHORT_LAST_WORD = /^(.+\S+) (\S{1,4})$/u;

/** Joins a short last word (Hbf, Ost, Süd) to the word before when the name can still wrap at another space. */
export function keepLastWord(name: string): string {
  const parts = SHORT_LAST_WORD.exec(name);
  if (parts === null || !parts[1]?.includes(" ")) return name;
  return `${parts[1]} ${parts[2]}`;
}

function widestValues(rows: readonly Record<NumberColumn, string>[]): Record<NumberColumn, string> {
  const longest = (id: NumberColumn) =>
    rows.reduce((wide, row) => (row[id].length > wide.length ? row[id] : wide), "");
  return { punctual: longest("punctual"), cancelled: longest("cancelled"), mean: longest("mean") };
}

/** A dense table whose heads sort it and whose names open their own statistics. */
export function RankTable({
  caption,
  nameHead,
  nameLang,
  rows,
  onOpen,
}: {
  caption: string;
  nameHead: string;
  /** The language the names are written in when it is not the interface's (station names), for hyphenation. */
  nameLang?: string;
  rows: readonly RankRow[];
  onOpen: (row: RankRow) => void;
}) {
  const { outlook, delay } = useOutlookCopy();
  const locale = useLocale();
  const [column, setColumn] = useState<RankColumn>("punctual");
  const [open, setOpen] = useState(false);
  const { tables } = outlook;
  const heads: Record<RankColumn, string> = {
    name: nameHead,
    punctual: tables.punctual,
    cancelled: tables.cancelled,
    mean: tables.mean,
  };
  const sorted = ranked(rows, column, locale);
  const shown = open ? sorted : sorted.slice(0, FOLDED_ROWS);
  const emphasised: NumberColumn = column === "name" ? "punctual" : column;
  const values = (row: RankRow): Record<NumberColumn, string> => ({
    punctual: percentOf(row.summary.punctual6, locale) ?? delay.noData,
    cancelled: percentOf(row.summary.cancelledShare, locale) ?? delay.noData,
    mean: durationText(row.summary.meanDelayS, locale, delay.minutes) ?? delay.noData,
  });
  const widest = widestValues(rows.map(values));
  return (
    <div className="flex flex-col gap-3">
      <table className="w-full table-auto border-collapse text-left" data-slot="rank-table">
        <caption className="sr-only">{caption}</caption>
        <colgroup>
          <col />
          <col className="w-px" />
          <col className="w-px" />
          <col className="w-px" />
        </colgroup>
        <thead>
          <tr>
            {COLUMNS.map((id) => {
              const ascending = id === "name" || id === "punctual";
              return (
                <th
                  key={id}
                  scope="col"
                  aria-sort={column === id ? (ascending ? "ascending" : "descending") : "none"}
                  className={cn("border-b p-0", id !== "name" && "pl-2")}
                >
                  <button
                    type="button"
                    title={tables.sort(heads[id])}
                    onClick={() => setColumn(id)}
                    className={cn(
                      "focus-ring type-caption flex min-h-target w-full items-center gap-0.5 whitespace-nowrap rounded-md font-semibold transition-colors hover:text-ink",
                      id === "name" ? "justify-start" : "justify-end-safe",
                      column === id ? "text-ink" : "text-ink-muted",
                    )}
                  >
                    {heads[id]}
                    <ChevronDownIcon
                      aria-hidden="true"
                      size={12}
                      data-slot="sort-mark"
                      className={cn("shrink-0", column !== id && "invisible")}
                    />
                  </button>
                  {id === "name" ? null : (
                    <span
                      aria-hidden="true"
                      data-slot="width-keeper"
                      className={cn(
                        STRONG,
                        "invisible block h-0 overflow-hidden whitespace-nowrap",
                      )}
                    >
                      {widest[id]}
                    </span>
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {shown.map((row) => (
            <tr key={row.id} className="border-b last:border-b-0 hover:bg-raised">
              <th scope="row" className="max-w-0 p-0 font-normal">
                <button
                  type="button"
                  lang={nameLang}
                  onClick={() => onOpen(row)}
                  className="focus-ring type-body wrap-break-word min-h-target w-full hyphens-auto rounded-md py-1 text-left leading-tight underline-offset-4 hover:underline"
                >
                  {keepLastWord(row.name)}
                </button>
              </th>
              {NUMBER_COLUMNS.map((id) => (
                <td
                  key={id}
                  data-emphasis={id === emphasised}
                  className={cn(
                    "whitespace-nowrap pl-2 text-right",
                    id === emphasised ? STRONG : QUIET,
                  )}
                >
                  {values(row)[id]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length > FOLDED_ROWS ? (
        <Button
          variant="secondary"
          className="self-start"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? tables.less : tables.more}
        </Button>
      ) : null}
    </div>
  );
}
