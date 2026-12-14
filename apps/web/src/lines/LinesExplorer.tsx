import { useLinesCopy } from "@gerlines/i18n/lines";
import { useCopy, useFormatters, useLocale } from "@gerlines/i18n/react";
import { LINE_SORTS, type LineSummary, type LinesAnswer } from "@gerlines/schema/lines";
import { Button, cn, Notice, SearchField, Skeleton } from "@gerlines/ui";
import { ArrowRightIcon, TrainIcon } from "@gerlines/ui/icons";
import { useEffect, useId, useState } from "react";
import { restoreFocus, slotButton } from "../a11y/focus.ts";
import { PillSelect } from "../components/shell/PillSelect.tsx";
import { useEscape } from "../hooks/use-escape.ts";
import { useLaender } from "../stats/use-laender.ts";
import { LineBadge } from "./LineHead.tsx";
import { fetchLines, type LinesQuery } from "./lines-client.ts";
import { LINE_ROW_HEIGHT } from "./picker-shape.tsx";
import { closeLines, openLine, useLinesStore } from "./store.ts";
import { dataOf, useAnswer } from "./use-answer.ts";
import { type Pages, usePages } from "./use-pages.ts";
import { berlinDayOf, useHeldAt, useWorldMinute } from "./use-world.ts";

/** The categories with lines of their own, in the order of the legend. */
const CATEGORIES = ["hsr", "ld", "night", "rfast", "reg", "sbahn"] as const;
type Category = (typeof CATEGORIES)[number];
const SECTION_ROWS = 4;
const PAGE = 40;
const TYPING_PAUSE_MS = 250;

function isCategory(value: string): value is Category {
  return (CATEGORIES as readonly string[]).includes(value);
}

function useCategoryNames(): Readonly<Record<Category, string>> {
  const { categories } = useCopy();
  return {
    hsr: categories.hsr.legend,
    ld: categories.ld.legend,
    night: categories.night.legend,
    rfast: categories.rfast.legend,
    reg: categories.reg.legend,
    sbahn: categories.sbahn.legend,
  };
}

/** One line of the list: its name as its network draws it, where it runs and how much runs on it today. */
export function LineRow({ line, fromExplorer }: { line: LineSummary; fromExplorer: boolean }) {
  const copy = useLinesCopy();
  const { count } = useFormatters();
  const [from, to] = line.termini;
  const runs = copy.explorer.rowRuns(count(line.tripsToday));
  const length = line.lengthKm === null ? null : copy.km(count(Math.round(line.lengthKm)));
  return (
    <li className="border-hairline border-b last:border-b-0">
      <button
        type="button"
        data-slot="line-row"
        className="focus-ring -mx-2 flex min-h-14 w-[calc(100%+16px)] items-start gap-3 rounded-lg px-2 py-2 text-left hover:bg-raised"
        onClick={() => openLine(line.id, fromExplorer)}
      >
        <span className="sr-only">{copy.explorer.rowOpen(line.name, from.name, to.name)}</span>
        <span aria-hidden="true" className="flex h-[19px] min-w-[68px] shrink-0 items-center">
          <LineBadge line={line} />
        </span>
        <span
          aria-hidden="true"
          className="flex min-w-0 flex-1 flex-col text-[14px] text-ink leading-snug"
        >
          <span className="line-clamp-2 break-words">{from.name}</span>
          <span className="flex min-w-0 items-start gap-1 text-ink-muted">
            <ArrowRightIcon aria-hidden="true" size={12} className="mt-1 shrink-0" />
            <span className="line-clamp-2 break-words">{to.name}</span>
          </span>
        </span>
        <span className="flex shrink-0 flex-col items-end">
          <span className="flex h-[19px] items-center gap-1 text-ink" title={runs}>
            <TrainIcon aria-hidden="true" size={13} className="text-ink-muted" />
            <span aria-hidden="true" className="num font-semibold text-[14px]">
              {count(line.tripsToday)}
            </span>
            <span className="sr-only">{runs}</span>
          </span>
          {length === null ? null : (
            <span className="num text-[12px] text-ink-muted">{length}</span>
          )}
        </span>
      </button>
    </li>
  );
}

function RowsSkeleton({ rows, label }: { rows: number; label: string }) {
  return (
    <div role="status" aria-label={label} className="flex flex-col">
      {Array.from({ length: rows }, (_, index) => `row-${index}`).map((key) => (
        <div key={key} className="flex items-center" style={{ height: `${LINE_ROW_HEIGHT}px` }}>
          <Skeleton className="h-11 w-full rounded-lg" />
        </div>
      ))}
    </div>
  );
}

function CategorySection({
  category,
  total,
  query,
}: {
  category: Category;
  total: number;
  query: LinesQuery;
}) {
  const copy = useLinesCopy();
  const { count } = useFormatters();
  const names = useCategoryNames();
  const titleId = useId();
  const setFilter = useLinesStore((state) => state.setFilter);
  const key = JSON.stringify([category, query]);
  const answer = useAnswer(category, key, (signal) =>
    fetchLines({ ...query, category, limit: SECTION_ROWS }, { signal }),
  );
  const lines = dataOf(answer)?.lines ?? [];
  return (
    <section aria-labelledby={titleId} className="flex flex-col">
      <div className="flex min-h-target items-center justify-between gap-2">
        <h3 id={titleId} className="type-label m-0 text-ink">
          {names[category]}
        </h3>
        <Button variant="quiet" className="-mr-2 h-8 px-2" onClick={() => setFilter({ category })}>
          {copy.explorer.showAll(count(total))}
        </Button>
      </div>
      {answer.status === "failed" && lines.length === 0 ? (
        <p role="alert" className="type-caption m-0 py-2 text-error">
          {copy.explorer.failed}
        </p>
      ) : lines.length === 0 ? (
        <RowsSkeleton rows={Math.min(SECTION_ROWS, total)} label={copy.explorer.loading} />
      ) : (
        <ul className="m-0 list-none p-0">
          {lines.map((line) => (
            <LineRow key={line.id} line={line} fromExplorer />
          ))}
        </ul>
      )}
    </section>
  );
}

const CHIP = cn(
  "focus-ring flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-pill bg-raised px-3 font-semibold text-[13px] text-ink-muted transition-colors",
  "hover:bg-raised-hover hover:text-ink has-checked:bg-ink has-checked:text-on-ink",
  "has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-(--gl-focus) has-focus-visible:outline-solid",
);

function CategoryChips({ facets }: { facets: LinesAnswer["facets"] | undefined }) {
  const copy = useLinesCopy();
  const { count } = useFormatters();
  const names = useCategoryNames();
  const name = useId();
  const category = useLinesStore((state) => state.filter.category);
  const setFilter = useLinesStore((state) => state.setFilter);
  const counts = new Map(facets?.categories.map((entry) => [entry.category, entry.lines]));
  const options: { value: Category | null; label: string; lines: number | null }[] = [
    { value: null, label: copy.explorer.all, lines: null },
    ...CATEGORIES.filter((value) => (counts.get(value) ?? 0) > 0 || value === category).map(
      (value) => ({ value, label: names[value], lines: counts.get(value) ?? null }),
    ),
  ];
  return (
    <div
      role="radiogroup"
      aria-label={copy.explorer.category}
      className="-mx-4 flex gap-1.5 overflow-x-auto px-4 py-1 [mask-image:linear-gradient(to_right,transparent,black_16px,black_calc(100%-48px),transparent_calc(100%-8px))] [scrollbar-width:none]"
    >
      {options.map((option) => (
        <label key={option.value ?? "all"} className={CHIP}>
          <input
            type="radio"
            name={name}
            className="sr-only"
            checked={option.value === category}
            onChange={() => setFilter({ category: option.value })}
          />
          {option.label}
          {option.lines === null ? null : (
            <span className="num font-normal text-[12px]">{count(option.lines)}</span>
          )}
        </label>
      ))}
    </div>
  );
}

function Selects({ facets }: { facets: LinesAnswer["facets"] | undefined }) {
  const copy = useLinesCopy();
  const locale = useLocale();
  const laender = useLaender();
  const names = new Map<string, string>(laender.map((land) => [land.code, land.names[locale]]));
  const filter = useLinesStore((state) => state.filter);
  const setFilter = useLinesStore((state) => state.setFilter);
  const lands = facets?.lands ?? [];
  return (
    <div className="flex gap-1.5">
      {lands.length > 0 || filter.land !== null ? (
        <PillSelect
          aria-label={copy.explorer.land}
          className="flex-1"
          value={filter.land ?? ""}
          onChange={(event) => setFilter({ land: event.target.value || null })}
        >
          <option value="">{copy.explorer.allLands}</option>
          {lands.map((entry) => (
            <option key={entry.land} value={entry.land}>
              {names.get(entry.land) ?? entry.land}
            </option>
          ))}
        </PillSelect>
      ) : null}
      <PillSelect
        aria-label={copy.explorer.sortLabel}
        className="flex-1"
        value={filter.sort}
        onChange={(event) => {
          const sort = LINE_SORTS.find((value) => value === event.target.value);
          if (sort) setFilter({ sort });
        }}
      >
        {LINE_SORTS.map((sort) => (
          <option key={sort} value={sort}>
            {copy.explorer.sorts[sort]}
          </option>
        ))}
      </PillSelect>
    </div>
  );
}

function useTyped(value: string): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), TYPING_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [value]);
  return settled;
}

function ExplorerBody({
  pages,
  flat,
  base,
}: {
  pages: Pages<LinesAnswer, LineSummary>;
  flat: boolean;
  base: LinesQuery;
}) {
  const copy = useLinesCopy();
  const { count } = useFormatters();
  if (pages.status === "failed") {
    return (
      <Notice
        tone="error"
        role="alert"
        action={
          <Button variant="secondary" onClick={pages.retry}>
            {copy.retry}
          </Button>
        }
      >
        {pages.failure === "not-configured" ? copy.notConfigured : copy.explorer.failed}
      </Notice>
    );
  }
  if (!pages.first) return <RowsSkeleton rows={6} label={copy.explorer.loading} />;
  const total = pages.first.total;
  if (!flat) {
    const counts = new Map(
      pages.first.facets.categories.map((entry) => [entry.category, entry.lines]),
    );
    return (
      <div className="flex flex-col gap-2">
        <p role="status" className="type-caption m-0 pt-1 text-ink-muted">
          {copy.explorer.total(count(total))}
        </p>
        {CATEGORIES.filter((value) => (counts.get(value) ?? 0) > 0).map((value) => (
          <CategorySection
            key={value}
            category={value}
            total={counts.get(value) ?? 0}
            query={base}
          />
        ))}
      </div>
    );
  }
  return (
    <div className="flex flex-col">
      <p role="status" className="type-caption m-0 py-1 text-ink-muted">
        {total === 0 ? copy.explorer.none : copy.explorer.total(count(total))}
      </p>
      <ul className={cn("m-0 list-none p-0", pages.status === "loading" && "opacity-60")}>
        {pages.items.map((line) => (
          <LineRow key={line.id} line={line} fromExplorer />
        ))}
      </ul>
      {pages.hasMore ? (
        <Button
          variant="secondary"
          className="mt-2 self-center"
          loading={pages.loadingMore}
          onClick={pages.more}
        >
          {copy.explorer.more}
        </Button>
      ) : null}
    </div>
  );
}

/** Escape closes the explorer, except in a search field that still holds text, which Escape clears first. */
function closeOnEscape(event: KeyboardEvent): void {
  const field = event.target;
  if (field instanceof HTMLInputElement && field.type === "search" && field.value) return;
  closeLines();
  restoreFocus(slotButton("lines-entry"));
}

/**
 * The lines of the timetable: a search that forgives typing slips, the categories as chips with their counts, the
 * Land and the order. Without a search or a category the list opens as sections, the first lines of each category.
 */
export function LinesExplorer({ compact = false }: { compact?: boolean }) {
  const copy = useLinesCopy();
  const { search } = useCopy();
  useEscape(closeOnEscape, !compact);
  const filter = useLinesStore((state) => state.filter);
  const setFilter = useLinesStore((state) => state.setFilter);
  const world = useWorldMinute();
  const q = useTyped(filter.q.trim());
  const category = filter.category !== null && isCategory(filter.category) ? filter.category : null;
  const at = useHeldAt(
    world,
    JSON.stringify({
      q,
      category,
      land: filter.land,
      sort: filter.sort,
      day: berlinDayOf(world.at),
    }),
  );
  const base: LinesQuery = { at, land: filter.land, sort: filter.sort };
  const flat = q !== "" || category !== null;
  const query: LinesQuery = { ...base, q, category, limit: flat ? PAGE : 1 };
  const pages = usePages(
    world.ready ? JSON.stringify(query) : null,
    (cursor, signal) => fetchLines({ ...query, cursor }, { signal }),
    (answer: LinesAnswer) => ({ items: answer.lines, nextCursor: answer.nextCursor }),
  );
  const facets = pages.first?.facets;
  return (
    <div
      data-slot="lines-explorer"
      className={cn("flex flex-col gap-2", compact ? "" : "px-4 pb-4")}
    >
      <search className="flex flex-col gap-2">
        <SearchField
          label={copy.explorer.search}
          placeholder={copy.explorer.hint}
          clearLabel={search.clear}
          value={filter.q}
          onValueChange={(value) => setFilter({ q: value })}
        />
        <CategoryChips facets={facets} />
        <Selects facets={facets} />
      </search>
      <ExplorerBody pages={pages} flat={flat} base={base} />
    </div>
  );
}
