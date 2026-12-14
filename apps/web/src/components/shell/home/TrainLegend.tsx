import { useCopy, useLocale } from "@gerlines/i18n/react";
import { cn, Num } from "@gerlines/ui";
import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { isOperatorGroup } from "../../../modes/operator-groups.ts";
import type { CategoryKey } from "../../../motion/categories.ts";
import { useAppStore } from "../../../state/store.ts";
import {
  type BarSegment,
  LEGEND_CATEGORIES,
  type LegendEntry,
  legendColumns,
  legendEntries,
} from "./legend-model.ts";

function isCategory(value: string): value is CategoryKey {
  return (LEGEND_CATEGORIES as readonly string[]).includes(value);
}

/** The entries of the active colour mode with the store's counts and hidden sets. */
export function useLegendEntries(): LegendEntry[] {
  const copy = useCopy();
  const status = useAppStore((state) => state.status);
  const colourMode = useAppStore((state) => state.colourMode);
  const hiddenCategories = useAppStore((state) => state.hiddenCategories);
  const hiddenOperatorGroups = useAppStore((state) => state.hiddenOperatorGroups);
  return legendEntries({ status, colourMode, hiddenCategories, hiddenOperatorGroups }, copy);
}

export function toggleEntry(entry: LegendEntry): void {
  const store = useAppStore.getState();
  if (entry.toggle === "category" && isCategory(entry.id)) {
    store.setCategoryVisible(entry.id, !entry.shown);
  } else if (entry.toggle === "operator" && isOperatorGroup(entry.id)) {
    store.setOperatorGroupVisible(entry.id, !entry.shown);
  }
}

export function LegendMark({ entry, size = 10 }: { entry: LegendEntry; size?: number }) {
  const radius = 4 * entry.scale;
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 10 10"
      width={size}
      height={size}
      className="shrink-0"
      style={{ opacity: entry.opacity * (entry.shown ? 1 : 0.4) }}
    >
      {entry.hollow ? (
        <circle
          cx={5}
          cy={5}
          r={radius - 0.75}
          fill="none"
          stroke={entry.colour}
          strokeWidth={1.5}
        />
      ) : (
        <circle cx={5} cy={5} r={radius} fill={entry.colour} />
      )}
    </svg>
  );
}

export function LegendCount({ entry }: { entry: LegendEntry }) {
  const locale = useLocale();
  const liveOut = useAppStore(
    (state) => state.status.state === "error" || state.status.state === "stale",
  );
  if (entry.count === null && liveOut) {
    return (
      <span
        aria-hidden="true"
        data-testid="count-unknown"
        className="control-label text-[13px] text-ink-muted"
      >
        {"\u2013"}
      </span>
    );
  }
  if (entry.count === null) {
    return (
      <span aria-hidden="true" className="flex items-center">
        <span
          data-testid="count-missing"
          className="h-2.5 w-6 animate-pulse rounded-sm bg-ink-muted/25 motion-reduce:animate-none"
        />
      </span>
    );
  }
  return (
    <Num
      value={entry.count}
      locale={locale}
      className={cn(
        "control-label font-semibold text-[13px]",
        entry.shown && entry.count > 0 ? "text-ink" : "text-ink-muted",
      )}
    />
  );
}

const ROW =
  "flex w-full items-center gap-1.5 rounded-pill px-2 text-left text-[13px] leading-[1.25]";

function LegendItem({ entry }: { entry: LegendEntry }) {
  const locale = useLocale();
  const body = (
    <>
      <LegendMark entry={entry} />
      <span
        lang={locale}
        data-slot="legend-name"
        className="control-label min-w-0 flex-1 hyphens-auto"
      >
        {entry.name}
      </span>
      <LegendCount entry={entry} />
    </>
  );
  if (entry.toggle === null) {
    return (
      <li data-slot="legend-row" data-entry={entry.id} className={cn(ROW, "min-h-8")}>
        {body}
      </li>
    );
  }
  return (
    <li data-slot="legend-row" data-entry={entry.id}>
      <button
        type="button"
        aria-pressed={entry.shown}
        onClick={() => toggleEntry(entry)}
        className={cn(
          ROW,
          "focus-ring min-h-8 transition-colors hover:bg-raised active:bg-raised-hover focus-visible:outline-offset-[-2px]! max-[640px]:min-h-target",
          !entry.shown && "text-ink-muted",
        )}
      >
        {body}
      </button>
    </li>
  );
}

const COLUMN_GAP_PX = 8;

let measuring: CanvasRenderingContext2D | null | undefined;

/** How wide a name is on one line, in the face it is set in. */
function unbrokenWidth(name: HTMLElement): number {
  if (measuring === undefined) measuring = document.createElement("canvas").getContext("2d");
  let width = 0;
  if (measuring) {
    measuring.font = getComputedStyle(name).font;
    width = measuring.measureText(name.textContent ?? "").width;
  }
  return width > 0 ? width : name.scrollWidth;
}

/** The rows' widths with their names whole, read off the list as it is laid out now. */
function rowNeeds(list: HTMLElement): number[] {
  return [...list.querySelectorAll<HTMLElement>("[data-slot=legend-row]")].map((row) => {
    const body = row.querySelector<HTMLElement>("button") ?? row;
    const name = body.querySelector<HTMLElement>("[data-slot=legend-name]");
    if (!name) return 0;
    const around = body.getBoundingClientRect().width - name.getBoundingClientRect().width;
    return around + unbrokenWidth(name);
  });
}

/** One column where two would break a name, measured again as the list, its words or its counts change. */
function useLegendColumns(list: RefObject<HTMLUListElement | null>, words: string): 1 | 2 {
  const [columns, setColumns] = useState<1 | 2>(2);
  useLayoutEffect(() => {
    const element = list.current;
    if (!element || words === "") return;
    const measure = () =>
      setColumns(legendColumns(rowNeeds(element), element.clientWidth, COLUMN_GAP_PX));
    measure();
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    resize?.observe(element);
    let live = true;
    void document.fonts?.ready.then(() => {
      if (live) measure();
    });
    return () => {
      live = false;
      resize?.disconnect();
    };
  }, [list, words]);
  return columns;
}

/**
 * The legend in two columns, read down the first and then the second, each as wide as its longest row and the room left
 * shared between them. Where the two would not fit side by side with every name whole, as the German names in a tablet's
 * panel, the legend stands in one column. A row of a colour mode whose trains can be hidden is a toggle: pressed while
 * its trains are on the map.
 */
export function LegendGrid({ entries, label }: { entries: readonly LegendEntry[]; label: string }) {
  const list = useRef<HTMLUListElement>(null);
  const words = entries.map((entry) => `${entry.name} ${entry.count ?? ""}`).join("|");
  const columns = useLegendColumns(list, words);
  const rows = columns === 2 ? Math.ceil(entries.length / 2) : entries.length;
  return (
    <ul
      ref={list}
      aria-label={label}
      data-slot="train-legend"
      data-columns={columns}
      className={cn(
        "-mx-2 grid grid-flow-col gap-x-2",
        columns === 2 ? "grid-cols-[auto_auto]" : "grid-cols-1",
      )}
      style={{ gridTemplateRows: `repeat(${rows}, auto)` }}
    >
      {entries.map((entry) => (
        <LegendItem key={entry.id} entry={entry} />
      ))}
    </ul>
  );
}

/** The share of each colour among the running trains as one stacked bar; a hidden colour stays, dimmed. */
export function LegendBar({ segments }: { segments: readonly BarSegment[] }) {
  return (
    <div
      aria-hidden="true"
      data-slot="legend-bar"
      className="flex h-2 gap-0.5 overflow-hidden rounded-pill bg-raised"
    >
      {segments.map((segment) => (
        <span
          key={segment.id}
          data-entry={segment.id}
          className="h-full min-w-0.5 transition-[flex-grow,opacity] duration-500 ease-out motion-reduce:transition-none"
          style={{
            flexGrow: segment.share,
            flexBasis: 0,
            opacity: segment.opacity * (segment.shown ? 1 : 0.3),
            ...(segment.hollow
              ? { boxShadow: `inset 0 0 0 1.5px ${segment.colour}` }
              : { backgroundColor: segment.colour }),
          }}
        />
      ))}
    </div>
  );
}
