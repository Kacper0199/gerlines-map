import { useCopy } from "@gerlines/i18n/react";
import { cn } from "@gerlines/ui";
import { type CSSProperties, lazy, Suspense, useEffect, useRef, useState } from "react";
import { JourneyDetailsBeside } from "../../journeys/JourneyPlanner.tsx";
import { usePanelCardSwitch } from "../../state/panel-cards.ts";
import { Attribution } from "./Attribution.tsx";
import { BaseMapNotice } from "./BaseMapNotice.tsx";
import { TimeDock } from "./dock/TimeDock.tsx";
import { LandChip } from "./LandChip.tsx";
import { LinkNotice } from "./LinkNotice.tsx";
import { useLayersCard } from "./layers/use-layers-card.ts";
import { MapButtons } from "./MapButtons.tsx";
import { SidePanel } from "./panel/SidePanel.tsx";
import { LanguageMenu, SettingsMenu } from "./SettingsMenu.tsx";
import { SideSwitch } from "./SideSwitch.tsx";
import { useExploreForCards } from "./use-explore-for-cards.ts";

/**
 * The widths the layout is built from, as custom properties on the shell: the side panel (400 px, 360 px up to
 * 1100 px wide), the 12 px edge and the 44 px column of map buttons. Every class is written out whole, since Tailwind
 * finds classes by scanning the source for literal strings.
 */
const loadLayersCard = () => import("./layers/LayersCard.tsx");
const LayersCard = lazy(() => loadLayersCard().then((module) => ({ default: module.LayersCard })));

const MEASURES = "[--gl-panel-w:400px] max-[1100px]:[--gl-panel-w:360px] [--gl-edge-gap:12px]";

/** One row of the credit line with its border and insets. */
const CREDIT_ROW = 24;

/** The free map area between the side panel and the button column, where the time dock and the Land chip sit. */
const FREE_AREA =
  "left-[calc(var(--gl-panel-w)+2*var(--gl-edge-gap))] right-[calc(44px+2*var(--gl-edge-gap))]";

/** The height of the credit line, which wraps on narrow screens, so the time dock and the layers card stand above it. */
function useCreditHeight() {
  const line = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(CREDIT_ROW);
  useEffect(() => {
    const element = line.current;
    if (element === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setHeight(element.offsetHeight || CREDIT_ROW));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { line, height };
}

/**
 * The desktop and tablet shell (DESIGN.md, Layout): the switch and one side panel on the left, 12 px from the edges;
 * language, settings and the map buttons on the right with the layers card beside them; the time dock centred in the
 * free map area at the bottom, and the credit line in the bottom right corner.
 */
export function DesktopShell({
  onZoom,
  onNorth = () => undefined,
}: {
  onZoom: (delta: number) => void;
  onNorth?: () => void;
}) {
  const { brand } = useCopy();
  const layers = useLayersCard();
  const credits = useCreditHeight();
  usePanelCardSwitch();
  useExploreForCards();
  return (
    <div
      data-slot="desktop-shell"
      className={cn("pointer-events-none fixed inset-0", MEASURES)}
      style={{ "--gl-credits-h": `${credits.height}px` } as CSSProperties}
    >
      <h1 className="sr-only">{brand.name}</h1>
      <div
        data-slot="left-column"
        className="absolute top-3 bottom-3 left-3 flex w-(--gl-panel-w) flex-col gap-2"
      >
        <SideSwitch />
        <SidePanel />
      </div>
      <JourneyDetailsBeside />
      <div className={cn("absolute top-3 flex flex-wrap items-start gap-2", FREE_AREA)}>
        <LandChip />
        <BaseMapNotice />
        <LinkNotice />
      </div>
      <div className="absolute top-3 right-3 flex flex-col items-end gap-3">
        <div className="flex items-center gap-2">
          <LanguageMenu />
          <SettingsMenu language={false} />
        </div>
        <MapButtons
          onZoom={onZoom}
          onNorth={onNorth}
          layersOpen={layers.open}
          onLayers={layers.toggle}
        />
      </div>
      {layers.open ? (
        <div className="absolute top-[68px] right-[68px] bottom-[calc(var(--gl-credits-h)+80px)] flex w-[min(360px,calc(100vw-var(--gl-panel-w)-104px))] flex-col items-end">
          <Suspense fallback={null}>
            <LayersCard onClose={layers.close} className="w-full" />
          </Suspense>
        </div>
      ) : null}
      <div
        data-slot="bottom-row"
        className={cn(
          "@container/dock absolute bottom-[calc(var(--gl-credits-h)+16px)] flex justify-center",
          FREE_AREA,
        )}
      >
        <TimeDock />
      </div>
      <div
        ref={credits.line}
        className="absolute right-3 bottom-2.5 flex max-w-[calc(100vw-var(--gl-panel-w)-3*var(--gl-edge-gap))] justify-end"
      >
        <Attribution />
      </div>
    </div>
  );
}
