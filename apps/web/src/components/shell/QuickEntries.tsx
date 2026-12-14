import { useCopy } from "@gerlines/i18n/react";
import { useShellWords } from "@gerlines/i18n/shell-words";
import { cn } from "@gerlines/ui";
import {
  DepartureBoardIcon,
  type Icon as EntryIcon,
  HistoryIcon,
  JourneyIcon,
  LineIcon,
  StatisticsIcon,
} from "@gerlines/ui/icons";
import { type FocusEvent, useEffect, useId, useRef, useState } from "react";
import { searchInput } from "../../a11y/focus.ts";
import { togglePlanner } from "../../journeys/JourneyPlanner.tsx";
import { openExplorer } from "../../lines/store.ts";
import { usePlaybackStore } from "../../playback/store.ts";
import { useSearchHint } from "../../search/search-hint.ts";
import { usePanelOpen } from "../../state/panel-store.ts";
import { toggleStatistics } from "../../stats/StatsEntry.tsx";

type Hint = "departures" | null;

/** A right edge fade on the phone's chip row, so a chip cut by the edge reads as more to scroll to. */
const EDGE_FADE =
  "[mask-image:linear-gradient(to_right,#000_calc(100%-3rem),transparent_calc(100%-0.5rem))]";

/**
 * A chip that takes the focus scrolls fully into the row; the row's 2.5 rem end padding and scroll padding keeps it clear of the edge
 * fade, so the focused chip is never hidden under it (WCAG 2.4.11).
 */
export function revealChip(event: FocusEvent<HTMLButtonElement>): void {
  event.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" });
}

/** The row's end padding, so a revealed chip clears the edge fade. */
const REVEAL_END_PX = 40;

/** The pressed chip of the phone's row stands whole in the row whenever the row shows, never as a half disc at the edge. */
function useRevealPressed(compact: boolean, pressed: boolean | undefined) {
  const chip = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const element = chip.current;
    if (!(compact && pressed && element)) return;
    const reveal = () => {
      const row = element.parentElement;
      if (!row || element.offsetWidth === 0) return;
      const start = element.offsetLeft - row.offsetLeft;
      const end = start + element.offsetWidth;
      const visibleEnd = row.scrollLeft + row.clientWidth - REVEAL_END_PX;
      if (end > visibleEnd) row.scrollLeft += end - visibleEnd;
      else if (start < row.scrollLeft) row.scrollLeft = start;
    };
    const observer = new ResizeObserver(reveal);
    observer.observe(element);
    return () => observer.disconnect();
  }, [compact, pressed]);
  return chip;
}

function Entry({
  icon: Icon,
  label,
  name,
  pressed,
  disabled = false,
  slot,
  compact,
  onClick,
}: {
  icon: EntryIcon;
  label: string;
  name?: string;
  pressed?: boolean;
  disabled?: boolean;
  slot: string;
  compact: boolean;
  onClick: () => void;
}) {
  const chip = useRevealPressed(compact, pressed);
  return (
    <button
      ref={chip}
      type="button"
      data-slot={slot}
      aria-label={name}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
      onFocus={compact ? revealChip : undefined}
      className={cn(
        "group/entry flex min-w-0 items-center text-ink disabled:opacity-50",
        compact
          ? "glass-chrome glass-hover focus-ring h-target shrink-0 gap-2 rounded-pill px-3.5 type-label active:scale-[0.97] aria-pressed:bg-ink! aria-pressed:text-on-ink focus-visible:outline-offset-[-2px]!"
          : "flex-col gap-1.5 rounded-lg py-0.5 font-semibold text-[12px] leading-4 outline-none max-[1100px]:text-[11px]",
      )}
    >
      {compact ? (
        <Icon size={18} className="shrink-0" />
      ) : (
        <span className="grid h-10 w-14 place-items-center rounded-pill bg-raised shadow-[inset_0_0_0_1px_var(--gl-control-ring)] outline-(--gl-focus) outline-offset-2 transition-[background-color,box-shadow,scale] group-hover/entry:bg-raised-hover group-hover/entry:shadow-[inset_0_0_0_1px_var(--gl-control-ring-hover)] group-focus-visible/entry:outline-2 group-active/entry:scale-[0.97] group-active/entry:bg-raised-active group-aria-pressed/entry:bg-ink group-aria-pressed/entry:text-on-ink group-aria-pressed/entry:shadow-none motion-reduce:transition-none">
          <Icon size={20} />
        </span>
      )}
      <span className={compact ? "max-w-full truncate" : "whitespace-nowrap"}>{label}</span>
    </button>
  );
}

/**
 * Journey, Departures, Lines, Statistics and History under the search field. Each opens what exists today: the
 * planner, the search for a station whose departures board then opens, the lines, the statistics, and the playback of a past hour in the time dock. The search hint describes the field while it has the
 * focus and goes when the focus leaves it.
 */
export function QuickEntries({ compact = false }: { compact?: boolean }) {
  const { shell, journeys, stats } = useCopy();
  const plannerOpen = usePanelOpen("journeys");
  const statsOpen = usePanelOpen("stats");
  const historyAvailable = usePlaybackStore((state) => state.send !== null);
  const historyOpen = usePlaybackStore((state) => state.panelOpen || state.state !== null);
  const [hint, setHint] = useState<Hint>(null);
  const hintId = useId();
  const { board } = useShellWords();
  const startErrand = useSearchHint((state) => state.startErrand);
  const endErrand = useSearchHint((state) => state.endErrand);
  const search = (next: Exclude<Hint, null>) => {
    const field = searchInput();
    if (field === null) return;
    setHint(next);
    startErrand(next, board.searchStation);
    field.setAttribute("aria-describedby", hintId);
    field.addEventListener(
      "blur",
      () => {
        setHint(null);
        endErrand();
        if (field.getAttribute("aria-describedby") === hintId) {
          field.removeAttribute("aria-describedby");
        }
      },
      { once: true },
    );
    field.focus();
  };
  return (
    <div className="flex flex-col">
      <nav
        aria-label={shell.quickLabel}
        data-slot="quick-entries"
        className={cn(
          "pointer-events-auto",
          compact
            ? cn(
                "-mx-3 -my-2 flex scroll-px-10 gap-2 overflow-x-auto py-2 pr-10 pl-3 [scrollbar-width:none]",
                EDGE_FADE,
              )
            : "grid grid-cols-5 gap-1",
        )}
      >
        <Entry
          icon={JourneyIcon}
          label={shell.quickJourney}
          name={journeys.open}
          pressed={plannerOpen}
          slot="planner-button"
          compact={compact}
          onClick={togglePlanner}
        />
        <Entry
          icon={DepartureBoardIcon}
          label={shell.quickDepartures}
          slot="departures-entry"
          compact={compact}
          onClick={() => search("departures")}
        />
        <Entry
          icon={LineIcon}
          label={shell.quickLines}
          slot="lines-entry"
          compact={compact}
          onClick={openExplorer}
        />
        <Entry
          icon={StatisticsIcon}
          label={shell.quickStatistics}
          name={stats.open}
          pressed={statsOpen}
          slot="stats-button"
          compact={compact}
          onClick={toggleStatistics}
        />
        <Entry
          icon={HistoryIcon}
          label={shell.quickHistory}
          pressed={historyOpen}
          disabled={!historyAvailable}
          slot="history-entry"
          compact={compact}
          onClick={() => {
            const playback = usePlaybackStore.getState();
            if (!historyOpen) {
              playback.openPanel();
              return;
            }
            if (playback.state !== null) playback.stop();
            playback.closePanel();
          }}
        />
      </nav>
      <p id={hintId} role="status" className="sr-only">
        {hint === "departures" ? shell.quickDeparturesHint : ""}
      </p>
    </div>
  );
}
