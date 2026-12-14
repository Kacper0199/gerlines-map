import { STATS_LAND_CODES } from "@gerlines/schema/stats";
import { create } from "zustand";
import { showExplore } from "../../a11y/focus.ts";
import { apiFetch } from "../../api-fetch.ts";
import { openLine } from "../../lines/store.ts";
import { type FetchLike, fetchStation } from "../../search/search-client.ts";
import { usePlaceStore } from "../../state/place-store.ts";
import { useAppStore } from "../../state/store.ts";
import type { StatsArea } from "../../stats/area.ts";
import { useStatsStore } from "../../stats/store.ts";
import { leaveForExplore } from "../object-return.ts";
import { keepSideFor } from "../screen/kept-side.ts";
import { type ActionResult, runAction, type StillWanted } from "../screen/run.ts";
import type { ChatObject, Sources } from "./answer.ts";

export type ObjectKind = ChatObject["kind"];

export type ShownObject =
  | {
      readonly kind: ObjectKind;
      readonly id: string;
      readonly label: string;
      /** The chip that opened it, which takes the focus back when the view closes. */
      readonly chip: string | null;
    }
  | { readonly kind: "sources"; readonly sources: Sources; readonly chip: string | null };

export type ObjectStatus = "loading" | "ready" | ActionResult;

interface ObjectViewState {
  readonly shown: ShownObject | null;
  readonly status: ObjectStatus;
  /** Counts the views opened, so a slow answer of an earlier one never changes a later one. */
  readonly turn: number;
}

export const useObjectView = create<ObjectViewState>()(() => ({
  shown: null,
  status: "ready",
  turn: 0,
}));

/**
 * Keeps the assistant side while a panel opens. The shell switches to Explore for the first of the selected train,
 * the selected station and the panel, so the one the shell will look at is the one kept.
 */
function keepPanelSide(panel: "stats" | "line"): void {
  const train = useAppStore.getState().selectedId;
  const place = usePlaceStore.getState();
  keepSideFor(train ?? place.station?.id ?? place.missingStation?.id ?? panel);
}

const browserFetch: FetchLike = (input, init) => apiFetch(input, init);

/** The statistics area a stat object names: `network`, `land:DE-BY`, `station:<id>`, `line:<name>`, `train:<number>`. */
export async function statsAreaOf(id: string, fetch: FetchLike): Promise<StatsArea | null> {
  const [kind, ...rest] = id.split(":");
  const value = rest.join(":");
  if (kind === "network" && value === "") return { kind: "network" };
  if (kind === "land") {
    const code = STATS_LAND_CODES.find((land) => land === value);
    return code ? { kind: "land", code } : null;
  }
  if (kind === "line" && value !== "") return { kind: "line", name: value };
  if (kind === "train" && value !== "") return { kind: "train", number: value };
  if (kind !== "station" || value === "") return null;
  const answer = await fetchStation(value, { fetch, followRedirect: true });
  return answer.kind === "ok"
    ? { kind: "station", id: answer.station.id, name: answer.station.name }
    : null;
}

async function openStats(id: string, fetch: FetchLike, wanted: StillWanted): Promise<ActionResult> {
  const area = await statsAreaOf(id, fetch);
  if (!wanted()) return "dropped";
  if (area === null) return "missing";
  keepPanelSide("stats");
  const stats = useStatsStore.getState();
  stats.setView("history");
  stats.setArea(area);
  stats.setOpen(true);
  return "done";
}

function perform(object: ChatObject, fetch: FetchLike, wanted: StillWanted): Promise<ActionResult> {
  switch (object.kind) {
    case "train":
      return runAction({ type: "openTrain", trainId: object.id }, fetch, wanted);
    case "station":
      return runAction({ type: "openStation", stationId: object.id }, fetch, wanted);
    case "line":
      keepPanelSide("line");
      openLine(object.id);
      return Promise.resolve("done");
    case "stat":
      return openStats(object.id, fetch, wanted).catch(() => "error" as const);
  }
}

/**
 * Opens an object of an answer over the conversation: its card is selected the way Explore selects it (the map shows
 * the train, the station or the line), while the assistant side stays. A second object replaces the first.
 */
export async function showObject(
  object: ChatObject,
  chip: string | null,
  fetch: FetchLike = browserFetch,
): Promise<void> {
  const turn = useObjectView.getState().turn + 1;
  useObjectView.setState({
    shown: { kind: object.kind, id: object.id, label: object.label, chip },
    status: "loading",
    turn,
  });
  const wanted = () => useObjectView.getState().turn === turn;
  const status = await perform(object, fetch, wanted);
  if (wanted()) useObjectView.setState({ status });
}

/** Shows the sources of an answer in the same view. */
export function showSources(sources: Sources, chip: string | null): void {
  const turn = useObjectView.getState().turn + 1;
  useObjectView.setState({ shown: { kind: "sources", sources, chip }, status: "ready", turn });
}

/** Back to the conversation. What the map shows stays; the statistics, which are not on the map, close. */
export function closeObject(): void {
  const { shown } = useObjectView.getState();
  if (shown?.kind === "stat") useStatsStore.getState().setOpen(false);
  useObjectView.setState({ shown: null, status: "ready", turn: useObjectView.getState().turn + 1 });
}

/** The object on to Explore, which then offers the way back here. */
export function openInExplore(): void {
  useObjectView.setState({
    shown: null,
    status: "ready",
    turn: useObjectView.getState().turn + 1,
  });
  leaveForExplore();
  showExplore();
}
