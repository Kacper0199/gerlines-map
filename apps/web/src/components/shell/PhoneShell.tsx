import { useCopy } from "@gerlines/i18n/react";
import { cn } from "@gerlines/ui";
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useScreenChanges } from "../../assistant/screen/changes.ts";
import { usePlannerStore } from "../../journeys/planner-store.ts";
import { setPanelRoom, setSheetPeek } from "../../map/view-padding.ts";
import { useReachStore } from "../../reach/store.ts";
import { SearchBox } from "../../search/SearchBox.tsx";
import { useFollowStart } from "../../state/follow-start.ts";
import { usePanelCardSwitch } from "../../state/panel-cards.ts";
import { useSideStore } from "../../state/side-store.ts";
import { useAppStore } from "../../state/store.ts";
import { Attribution } from "./Attribution.tsx";
import { BaseMapNotice } from "./BaseMapNotice.tsx";
import { TimeDock } from "./dock/TimeDock.tsx";
import { onRoomAsked } from "./home/room.ts";
import { LandChip } from "./LandChip.tsx";
import { LinkNotice } from "./LinkNotice.tsx";
import { useLayersCard } from "./layers/use-layers-card.ts";
import { MapButtons } from "./MapButtons.tsx";
import { usePanelStack } from "./panel/PanelStack.tsx";
import { topView } from "./panel/panel-view.ts";
import { SidePanel } from "./panel/SidePanel.tsx";
import { QuickEntries } from "./QuickEntries.tsx";
import { SettingsMenu } from "./SettingsMenu.tsx";
import { SideSwitch } from "./SideSwitch.tsx";
import type { Detent } from "./sheet/detents.ts";
import { useSheetUnderDock } from "./sheet/dock-room.ts";
import { PhoneSheet } from "./sheet/PhoneSheet.tsx";
import { useExploreForCards } from "./use-explore-for-cards.ts";

const LayersCard = lazy(() =>
  import("./layers/LayersCard.tsx").then((module) => ({ default: module.LayersCard })),
);

/** The peek of the sheet in px: the switch and the count at home, the navigation row and a card's head otherwise. */
export const HOME_PEEK = 184;
export const VIEW_PEEK = 272;
/** The peek while a train is followed: the card's head, also with a destination of two lines, its actions and the row of camera views. */
export const FOLLOW_PEEK = 356;
/** Half the screen for the reach, so the map keeps 40 % of the height between the search pill and the sheet. */
export const REACH_HALF_SHARE = 0.5;

/** The search field as a pill inside its own card, with the results opening under it inside the same card. */
const SEARCH_PILL = [
  "[&_[data-slot=input-group]]:h-11",
  "[&_[data-slot=input-group]]:rounded-pill",
  "[&_[data-slot=input-group]]:border-transparent",
  "[&_[data-slot=input-group]]:bg-transparent",
  "[&_[data-slot=input-group-control]]:pl-11",
  "[&_[data-slot=search-results]]:mx-0",
  "[&_[data-slot=search-results]]:mt-1",
  "[&_[data-slot=search-results]]:border-b-0",
].join(" ");

/** The result list needs the screen: what floats over the map steps aside while the search shows one. */
const WHILE_SEARCHING = {
  hide: "group-has-[[data-slot=search-card]_[role=combobox][aria-expanded=true]]/shell:hidden",
  fade: "group-has-[[data-slot=search-card]_[role=combobox][aria-expanded=true]]/shell:invisible group-has-[[data-slot=search-card]_[role=combobox][aria-expanded=true]]/shell:opacity-0",
} as const;

/** The grown dock takes the height of the quick entries, so the country still fits between the search and the dock. */
const WITH_GROWN_DOCK = "group-has-[[data-slot=time-dock][data-grown=true]]/shell:hidden";

function Search() {
  const { search, searchField } = useCopy();
  return (
    <div
      data-slot="search-card"
      className="card-surface pointer-events-auto overflow-hidden rounded-[26px] p-1"
    >
      <SearchBox
        className={SEARCH_PILL}
        placeholder={[
          search.placeholder,
          searchField.placeholderMedium,
          search.placeholderShort,
          searchField.placeholderTiny,
        ]}
        endSlot={<SettingsMenu compact />}
      />
    </div>
  );
}

/** Panels that look at the whole country: over their half the country fits as it does over the planner. */
const COUNTRY_PANELS: ReadonlySet<string> = new Set(["stats", "lines", "inview"]);

/**
 * Above the peek of a whole-country panel the quick entries and the time dock step aside and the map frames the
 * country between the search pill and the credit line. A line takes the same room at every detent: its picture is on
 * the map, and under the chips and the dock it would be a strip. The card of a train the map does not draw is a
 * whole-country panel too: no train holds the camera, so the country is what the map has to show above it.
 */
function useCountryRoom(key: string, detent: Detent): boolean {
  const offMap = useAppStore((state) => state.selectedDrawn === false || state.selectedKeyless);
  const line = key === "line";
  const country = COUNTRY_PANELS.has(key) || (key === "train" && offMap);
  const room = (country && detent !== "peek") || line;
  useLayoutEffect(() => setPanelRoom(room, line && detent === "peek"), [room, line, detent]);
  useLayoutEffect(() => () => setPanelRoom(false), []);
  return room;
}

/**
 * What steps aside above the sheet: the quick entries over a card, the planner or a whole-country panel above its
 * peek; the time dock over the reach and the empty planner at the half, and over a whole-country panel.
 */
function useAside(key: string, detent: Detent) {
  const planning = key === "journeys";
  const onCard = key === "train" || key === "station" || key === "line" || planning;
  const reaching = useReachStore((state) => state.stationId !== null) && key === "station";
  const form = usePlannerStore((state) => state.results.status === "idle");
  const room = useCountryRoom(key, detent);
  return {
    reaching,
    chips: (onCard && detent !== "peek") || room,
    dock: ((reaching || (planning && form)) && detent === "half") || room,
  };
}

/**
 * A view that opens raises a sheet at its peek to the half; going home lowers a sheet that was raised that way. A line
 * lowers the sheet to its peek instead: its picture is on the map.
 */
function useSheetDetent(key: string) {
  const [detent, setDetent] = useState<Detent>("peek");
  const [seen, setSeen] = useState({ key, raised: false });
  if (seen.key !== key) {
    const opens = key !== "home";
    if (key === "line") {
      setSeen({ key, raised: seen.raised || detent === "peek" });
      setDetent("peek");
    } else if (opens && detent === "peek") {
      setSeen({ key, raised: true });
      setDetent("half");
    } else if (!opens && seen.raised) {
      setSeen({ key, raised: false });
      setDetent("peek");
    } else {
      setSeen({ key, raised: opens && seen.raised });
    }
  }
  return [detent, setDetent] as const;
}

/** The peek the view asks for; a followed train also shows the row of camera views under its actions. */
function usePeek(key: string): number {
  const following = useAppStore((state) => state.following);
  if (key === "home" || key === "assistant") return HOME_PEEK;
  return following && key === "train" ? FOLLOW_PEEK : VIEW_PEEK;
}

/**
 * The phone shell (DESIGN.md, Layout): the search pill and the quick entries float at the top, the map buttons, the
 * time dock and the credit line float above the one bottom sheet, and the sheet holds the switch and the side panel.
 * What floats above the sheet follows it up to the half detent and steps aside under a sheet at full height. In page
 * order the sheet comes right after the search and the entries, before what floats above it.
 */
export function PhoneShell({ onNorth = () => undefined }: { onNorth?: () => void }) {
  const { brand, sideSwitch, shell } = useCopy();
  const side = useSideStore((state) => state.side);
  const view = topView(usePanelStack());
  const key = side === "assistant" ? "assistant" : view;
  const [detent, setDetent] = useSheetDetent(key);
  useSheetUnderDock(detent, setDetent, key);
  const layers = useLayersCard();
  useScreenChanges(() => {
    if (detent === "full") setDetent("half");
  });
  useEffect(
    () => onRoomAsked(() => setDetent((now) => (now === "peek" ? "half" : now))),
    [setDetent],
  );
  useFollowStart(() => setDetent("peek"));
  const peek = usePeek(key);
  usePanelCardSwitch();
  useExploreForCards();
  const atHome = key === "home" || key === "assistant";
  const covered = detent === "full";
  const aside = useAside(key, detent);
  const float = useRef<HTMLDivElement>(null);
  return (
    <div data-slot="phone-shell" className="group/shell pointer-events-none fixed inset-0">
      <h1 className="sr-only">{brand.name}</h1>
      <div
        data-slot="phone-top"
        className="absolute inset-x-3 top-[calc(env(safe-area-inset-top,0px)+0.75rem)] flex flex-col gap-2"
      >
        <Search />
        <div inert={covered} className={cn("flex min-w-0 flex-col gap-2", covered && "invisible")}>
          <div className={cn(WHILE_SEARCHING.hide, WITH_GROWN_DOCK, aside.chips && "hidden")}>
            <QuickEntries compact />
          </div>
          <LandChip />
          <BaseMapNotice />
          <LinkNotice />
        </div>
      </div>
      <PhoneSheet
        label={sideSwitch.label}
        labels={{
          expand: shell.sheetExpand,
          full: shell.sheetFull,
          collapse: shell.sheetCollapse,
        }}
        peek={peek}
        halfShare={aside.reaching ? REACH_HALF_SHARE : undefined}
        detent={detent}
        onDetentChange={setDetent}
        onHeight={setSheetPeek}
        header={atHome ? <SideSwitch tonal className="mx-4 mb-2" /> : null}
        next={() => float.current}
      >
        <SidePanel phone />
      </PhoneSheet>
      <div
        ref={float}
        data-slot="phone-float"
        inert={covered}
        className={cn(
          "absolute inset-x-3 bottom-[calc(var(--gl-sheet-h,184px)+0.5rem)] flex flex-col gap-2",
          "transition-[bottom,opacity] duration-(--gl-duration-sheet) ease-(--gl-ease-out) motion-reduce:transition-none",
          "group-has-[[data-dragging]]/shell:transition-none",
          covered && "invisible opacity-0",
          WHILE_SEARCHING.fade,
        )}
      >
        <div className="flex flex-wrap-reverse items-start justify-between gap-2">
          <TimeDock className={cn(aside.dock && "hidden")} slim={key === "train"} />
          <MapButtons
            zoom={false}
            onZoom={() => undefined}
            onNorth={onNorth}
            layersOpen={layers.open}
            onLayers={layers.toggle}
            className="ml-auto max-[340px]:flex-row group-has-[[data-slot=time-dock][data-grown=true]]/shell:flex-row"
          />
        </div>
        <Attribution phone />
      </div>
      {layers.open ? (
        <div className="absolute inset-x-3 top-[calc(env(safe-area-inset-top,0px)+0.75rem)] bottom-3 z-30 flex flex-col justify-start">
          <Suspense fallback={null}>
            <LayersCard onClose={layers.close} />
          </Suspense>
        </div>
      ) : null}
    </div>
  );
}
