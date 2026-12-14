import { type LinesAddress, parseLinesAddress, writeLinesAddress } from "../lines/address.ts";
import type { PanelId } from "../state/panel-store.ts";
import type { HistoryMode } from "./history-step.ts";

export const PANEL_PARAM = "panel";

/** The panels whose opening and closing this sync keeps in the address; the journey planner keeps its own. */
export const ADDRESSED_PANELS = ["stats", "inview", "lines", "line"] as const;
export type AddressedPanel = (typeof ADDRESSED_PANELS)[number];

function addressed(id: PanelId | null): AddressedPanel | null {
  return ADDRESSED_PANELS.find((panel) => panel === id) ?? null;
}

/** The panel an address names: `panel=`, else the lines view a shared link names. */
export function panelOf(search: string): AddressedPanel | null {
  const named = addressed(new URLSearchParams(search).get(PANEL_PARAM) as PanelId | null);
  if (named !== null) return named;
  const lines = parseLinesAddress(search);
  return lines.lineId !== null ? "line" : lines.explorer ? "lines" : null;
}

/** The address search with the panel written in; every other parameter stays as it was, written as it was. */
export function writePanel(search: string, panel: AddressedPanel | null): string {
  const parts = search
    .replace(/^\?/, "")
    .split("&")
    .filter((part) => part !== "" && part.split("=")[0] !== PANEL_PARAM);
  if (panel !== null) parts.push(`${PANEL_PARAM}=${panel}`);
  return parts.length === 0 ? "" : `?${parts.join("&")}`;
}

export interface PanelSyncEnvironment {
  readonly location: Pick<Location, "pathname" | "search" | "hash">;
  readonly history: Pick<History, "pushState" | "replaceState">;
  addPopListener(listener: () => void): () => void;
  /** Turns a push into a rewrite when another sync already pushed for the same click. */
  step?(mode: HistoryMode): HistoryMode;
}

export interface PanelSyncTarget {
  /** The panel in the slot, or the one a train or station card set aside. */
  shown(): PanelId | null;
  /** Calls back when the shown panel or the shown line changes. */
  subscribe(listener: () => void): () => void;
  /** The line the line view shows. */
  lineId(): string | null;
  /**
   * Opens a panel; for the line view `lineId` is the line the address names and `from` the panel shown before, so a
   * line reached from the explorer goes back to it.
   */
  open(panel: AddressedPanel, lineId: string | null, from: AddressedPanel | null): void;
  close(panel: AddressedPanel): void;
}

/**
 * Keeps the side panels in the browser history, so Back and Forward undo whole steps: opening, switching and closing
 * Statistics, In view, Lines and a line are new entries; a train or station card over a panel leaves the panel in
 * place. A step to or from the journey planner only rewrites the entry the planner's own sync has just made. Back and
 * Forward open or close the panel the entry names; what an apply changes never adds an entry.
 */
export function startPanelSync(
  environment: PanelSyncEnvironment,
  target: PanelSyncTarget,
): { stop(): void } {
  const { location, history } = environment;
  let applying = false;
  let last = target.shown();
  let named = panelOf(location.search);
  let namedLine = parseLinesAddress(location.search).lineId;

  const linesOf = (panel: AddressedPanel | null, lineId: string | null): LinesAddress => ({
    lineId: panel === "line" ? lineId : null,
    explorer: panel === "lines",
  });
  const addressOf = (search: string, panel: AddressedPanel | null, lineId: string | null) =>
    writePanel(writeLinesAddress(search, linesOf(panel, lineId)), panel);
  const go = (search: string, mode: "pushState" | "replaceState") => {
    if (search === location.search && mode === "replaceState") return;
    history[mode](null, "", `${location.pathname}${search}${location.hash}`);
  };

  /**
   * The entry left behind keeps the panel it named: the lines view writes its own address as it changes, which may
   * reach that entry before the new one is made.
   */
  const write = (panel: AddressedPanel | null, mode: "pushState" | "replaceState") => {
    const lineId = panel === "line" ? target.lineId() : null;
    const search = addressOf(location.search, panel, lineId);
    const gated = environment.step?.(mode) ?? mode;
    if (gated === "pushState") go(addressOf(location.search, named, namedLine), "replaceState");
    named = panel;
    namedLine = lineId;
    if (search !== location.search || gated === "pushState") go(search, gated);
  };

  const lineOf = (panel: PanelId | null) => (panel === "line" ? target.lineId() : null);
  let lastLine = lineOf(last);

  const apply = () => {
    const wanted = panelOf(location.search);
    const wantedLine = parseLinesAddress(location.search).lineId;
    named = wanted;
    namedLine = wantedLine;
    const shown = addressed(target.shown());
    if (wanted === shown && (wanted !== "line" || wantedLine === target.lineId())) return;
    applying = true;
    try {
      if (wanted === null) {
        if (shown !== null) target.close(shown);
      } else {
        target.open(wanted, wantedLine, shown);
      }
    } finally {
      applying = false;
      last = target.shown();
      lastLine = lineOf(last);
    }
  };

  const onChange = () => {
    const now = target.shown();
    const line = lineOf(now);
    if (now === last && line === lastLine) return;
    const before = last;
    last = now;
    lastLine = line;
    if (applying) return;
    const panel = addressed(now);
    const planner = before === "journeys" || now === "journeys";
    const same = panel === named && (panel !== "line" || line === namedLine);
    write(panel, same || planner ? "replaceState" : "pushState");
  };

  /** A `panel=` naming no panel this sync keeps leaves the address in place of the entry; the planner names its own. */
  const dropUnreadable = () => {
    const value = new URLSearchParams(location.search).get(PANEL_PARAM);
    if (value === null || addressed(value as PanelId) !== null) return;
    go(writePanel(location.search, null), "replaceState");
  };

  const unsubscribe = target.subscribe(onChange);
  const removePop = environment.addPopListener(() => {
    apply();
    dropUnreadable();
  });
  dropUnreadable();
  const first = target.shown();
  if (first === null) apply();
  else write(addressed(first), "replaceState");

  return {
    stop() {
      unsubscribe();
      removePop();
    },
  };
}

export interface PanelWatch {
  search(): string;
  shown(): PanelId | null;
  subscribe(listener: () => void): () => void;
}

/**
 * Starts a sync that only one panel needs, once: at once when the address names the panel, else when it first opens,
 * so its code is loaded only for visits that show it.
 */
export function startWhenPanelShown(
  panel: AddressedPanel,
  watch: PanelWatch,
  start: () => { stop(): void } | Promise<{ stop(): void }>,
): { stop(): void } {
  let running: { stop(): void } | null = null;
  let stopped = false;
  let unsubscribe: (() => void) | null = null;
  const launch = () => {
    unsubscribe?.();
    unsubscribe = null;
    const take = (sync: { stop(): void }) => {
      if (stopped) sync.stop();
      else running = sync;
    };
    const started = start();
    if ("then" in started) void started.then(take);
    else take(started);
  };
  if (panelOf(watch.search()) === panel || watch.shown() === panel) {
    launch();
  } else {
    unsubscribe = watch.subscribe(() => {
      if (unsubscribe !== null && watch.shown() === panel) launch();
    });
  }
  return {
    stop() {
      stopped = true;
      unsubscribe?.();
      running?.stop();
    },
  };
}
