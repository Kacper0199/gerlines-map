import { useInViewCopy } from "@gerlines/i18n/inview";
import { useCopy } from "@gerlines/i18n/react";
import { useShellWords } from "@gerlines/i18n/shell-words";
import { Button, cn, IconButton } from "@gerlines/ui";
import { ArrowLeftIcon, CloseIcon } from "@gerlines/ui/icons";
import { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { requestCardFocus } from "../../../a11y/card-focus.ts";
import { focusIsLost, onShowSearch, searchInput } from "../../../a11y/focus.ts";
import { useShortcutsStore } from "../../../a11y/shortcuts.ts";
import {
  anchorAssistantReturn,
  forgetAssistantReturn,
  returnsToAssistantAt,
  returnToAssistant,
  useAssistantReturn,
} from "../../../assistant/object-return.ts";
import { InViewSlot } from "../../../inview/InViewEntry.tsx";
import { JourneyPlannerPanel } from "../../../journeys/JourneyPlanner.tsx";
import { LinesPanelView } from "../../../lines/LinesEntry.tsx";
import { useLineData } from "../../../lines/line-data.ts";
import { useLinesStore } from "../../../lines/store.ts";
import { dataOf } from "../../../lines/use-answer.ts";
import { useReachStore } from "../../../reach/store.ts";
import { usePanelStore } from "../../../state/panel-store.ts";
import { usePlaceStore } from "../../../state/place-store.ts";
import { useAppStore } from "../../../state/store.ts";
import { StatsSlot } from "../../../stats/StatsEntry.tsx";
import { StationPanel } from "../../station/StationPanel.tsx";
import { SelectedTrain, selectedCardKey } from "../../train/SelectedTrain.tsx";
import { HomeView } from "../home/HomeView.tsx";
import { chooseSide } from "../SideSwitch.tsx";
import { type PanelHost, PanelHostProvider } from "./host.tsx";
import { closeToHome, closeView } from "./navigate.ts";
import {
  backTarget,
  type PanelViewKind,
  panelStack,
  type StackMove,
  stackMove,
  topView,
} from "./panel-view.ts";

/** Views whose name is their title in the navigation row; the others carry their own heading. */
const TITLED: ReadonlySet<PanelViewKind> = new Set<PanelViewKind>([
  "stats",
  "journeys",
  "lines",
  "inview",
]);

export function usePanelStack(): readonly PanelViewKind[] {
  const selectedId = useAppStore((state) => state.selectedId);
  const stationId = usePlaceStore((state) => state.station?.id ?? state.missingStation?.id ?? null);
  const returnStationId = usePlaceStore((state) => state.returnStation?.id ?? null);
  const activePanel = usePanelStore((state) => state.active);
  const waitingPanel = usePanelStore((state) => state.returnTo);
  const fromReach = useReachStore((state) => state.origin !== null);
  const underLine = useLinesStore((state) => state.fromExplorer);
  return useMemo(() => {
    const panel = activePanel ?? waitingPanel;
    const parentPanel = panel === "line" && underLine ? ("lines" as const) : null;
    return panelStack({
      selectedId,
      stationId,
      activePanel,
      waitingPanel,
      parentPanel,
      returnStationId,
      fromReach,
    });
  }, [selectedId, stationId, activePanel, waitingPanel, underLine, returnStationId, fromReach]);
}

/** What each view is called in the navigation row: a station and a line by their own names once these are known. */
function useViewNames(): Readonly<Record<PanelViewKind, string>> {
  const origin = useReachStore((state) => state.origin?.station.name);
  const station = usePlaceStore((state) => (state.station ?? state.returnStation)?.name) ?? origin;
  const line = useLineData((state) => dataOf(state.detail)?.line.name);
  const copy = useCopy();
  const inview = useInViewCopy();
  const { lines } = useShellWords();
  return {
    home: copy.sideSwitch.explore,
    train: copy.card.train,
    station: station ?? copy.train.station.label,
    stats: copy.shell.quickStatistics,
    journeys: copy.shell.quickJourney,
    inview: inview.title,
    lines: copy.shell.quickLines,
    line: line ?? lines.line,
  };
}

/** The way the stack last moved, kept until it moves again so a later render never cuts the transition short. */
function useLastMove(stack: readonly PanelViewKind[]): StackMove {
  const [seen, setSeen] = useState<{ stack: readonly PanelViewKind[]; move: StackMove }>({
    stack,
    move: "none",
  });
  if (seen.stack === stack) return seen.move;
  const move = stackMove(seen.stack, stack);
  const next = { stack, move: move === "none" ? seen.move : move };
  setSeen(next);
  return next.move;
}

/** Shown while a view came from an answer of the assistant: the way back to that conversation. */
function AssistantReturn() {
  const { assistant } = useShellWords();
  return (
    <Button
      variant="secondary"
      data-slot="assistant-return"
      onClick={() => {
        returnToAssistant();
        chooseSide("assistant", true);
      }}
      className="min-w-0 shrink pr-4 pl-3"
    >
      <ArrowLeftIcon size={20} aria-hidden="true" />
      <span className="truncate">{assistant.returnTo}</span>
    </Button>
  );
}

function PanelNav({
  stack,
  onActions,
}: {
  stack: readonly PanelViewKind[];
  onActions: (node: HTMLElement | null) => void;
}) {
  const { shell } = useCopy();
  const names = useViewNames();
  const view = topView(stack);
  const back = backTarget(stack);
  const depth = stack.length;
  const waiting = useAssistantReturn((state) => state.waiting);
  const returning = useAssistantReturn((state) => returnsToAssistantAt(state, depth));
  useEffect(() => {
    if (waiting) anchorAssistantReturn(depth);
  }, [waiting, depth]);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const opener = document.activeElement?.closest("[data-slot=quick-entries]") ?? null;
    if (!focusIsLost() && opener === null) return;
    const selected = useAppStore.getState().selectedId;
    if (view === "train" && selected !== null) requestCardFocus(selected);
    else if (!usePanelStore.getState().resumed) title.current?.focus({ preventScroll: true });
  }, [view]);
  return (
    <div data-slot="panel-nav" className="flex min-h-14 shrink-0 items-center gap-2 px-3 pt-2 pb-1">
      {returning ? (
        <AssistantReturn />
      ) : (
        <IconButton
          label={shell.nav.back(names[back])}
          variant="secondary"
          data-slot="panel-back"
          onClick={() => closeView(view)}
        >
          <ArrowLeftIcon size={20} />
        </IconButton>
      )}
      {TITLED.has(view) ? (
        <h2
          ref={title}
          tabIndex={-1}
          className="type-title m-0 min-w-0 flex-1 truncate pl-1 outline-none"
        >
          {names[view]}
        </h2>
      ) : (
        <span
          aria-hidden="true"
          className="min-w-0 flex-1 truncate pl-1 font-semibold text-[15px] text-ink-muted"
        >
          {returning ? null : names[back]}
        </span>
      )}
      <div
        ref={onActions}
        data-slot="panel-nav-actions"
        className="flex shrink-0 items-center gap-2 empty:hidden"
      />
      <IconButton
        label={shell.nav.close}
        variant="secondary"
        data-slot="panel-close"
        onClick={() => closeToHome(stack)}
      >
        <CloseIcon size={20} />
      </IconButton>
    </div>
  );
}

function ViewBody({ view }: { view: PanelViewKind }) {
  const selectedId = useAppStore((state) => state.selectedId);
  const stationCard = usePlaceStore(
    (state) => state.station?.id ?? state.missingStation?.id ?? null,
  );
  if (view === "train" && selectedId !== null) {
    return <SelectedTrain key={selectedCardKey(selectedId)} phone={false} />;
  }
  if (view === "station" && stationCard !== null) {
    return <StationPanel key={stationCard} phone={false} />;
  }
  if (view === "stats") return <StatsSlot phone={false} />;
  if (view === "inview") return <InViewSlot phone={false} />;
  if (view === "journeys") return <JourneyPlannerPanel phone={false} />;
  if (view === "lines" || view === "line") return <LinesPanelView view={view} />;
  return null;
}

function isTyping(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
  );
}

/**
 * On desktop the search field is part of home, so a view above home covers it. Reaching the search (the skip link, the
 * slash key) then returns to home first; the slash key is caught on its way down and handled here, so the search
 * field's own listener, which cannot focus a covered field, leaves the key alone.
 */
function useSearchLeavesViews(stack: readonly PanelViewKind[], active: boolean): void {
  const shortcuts = useShortcutsStore((state) => state.enabled);
  useEffect(() => {
    if (!active) return;
    const leave = () => flushSync(() => closeToHome(stack));
    const stop = onShowSearch(leave);
    const onKey = (event: KeyboardEvent) => {
      if (!shortcuts || event.key !== "/" || isTyping(event.target)) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      event.preventDefault();
      leave();
      searchInput()?.focus();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      stop();
      window.removeEventListener("keydown", onKey, true);
    };
  }, [stack, active, shortcuts]);
}

/**
 * The navigation stack of the side panel: home at the root, and above it one view with Back and Close. Home stays
 * mounted and keeps its scroll position and its open drawers while a view covers it. A view enters from the side it
 * came from: forward from the right, back from the left, a cut under reduced motion.
 */
export function PanelStack({ phone = false }: { phone?: boolean }) {
  const stack = usePanelStack();
  const move = useLastMove(stack);
  const view = topView(stack);
  const covered = view !== "home";
  useSearchLeavesViews(stack, covered && !phone);
  useEffect(() => {
    if (!covered) forgetAssistantReturn();
  }, [covered]);
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const host = useMemo<PanelHost>(() => ({ actions }), [actions]);
  return (
    <div data-slot="panel-stack" data-view={view} className="relative flex min-h-0 flex-1 flex-col">
      <div
        data-slot="panel-home"
        data-view-move={covered ? undefined : move}
        inert={covered}
        className={cn(
          "flex min-h-0 flex-col",
          covered ? "invisible absolute inset-0 overflow-hidden" : "flex-1",
        )}
      >
        <HomeView phone={phone} />
      </div>
      {covered ? (
        <div
          key={view}
          data-slot="panel-view"
          data-view-move={move}
          className="flex min-h-0 flex-1 flex-col"
        >
          <PanelNav stack={stack} onActions={setActions} />
          <PanelHostProvider value={host}>
            <ViewBody view={view} />
          </PanelHostProvider>
        </div>
      ) : null}
    </div>
  );
}
