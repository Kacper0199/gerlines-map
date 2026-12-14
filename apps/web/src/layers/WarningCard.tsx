import { useMapLayersCopy } from "@gerlines/i18n/map-layers";
import { useFormatters, useLocale } from "@gerlines/i18n/react";
import type { MapWarning } from "@gerlines/schema/map-data";
import { Button, cn } from "@gerlines/ui";
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef } from "react";
import { WARNING_COLOURS } from "../map/signals/layer-colours.ts";
import { warningText } from "../map/signals/warning-layers.ts";
import { useAppStore } from "../state/store.ts";
import {
  type AnchorSide,
  anchorInView,
  anchorPlace,
  type Insets,
  type ScreenPoint,
} from "./anchor.ts";

/** A place on the map a card is tied to: where it is on the screen now, and a call on every frame the map draws. */
export interface GroundAnchor {
  /** The place in window pixels, or null while the map does not show it. */
  point(): ScreenPoint | null;
  watch(listener: () => void): () => void;
}

export interface WarningPick {
  readonly warnings: readonly MapWarning[];
  readonly lng: number;
  readonly lat: number;
}

const PHONE_QUERY = "(max-width: 640px)";

/** Whole device pixels, so the card's text stays sharp while it rides with the map. */
function snap(value: number): number {
  const ratio = window.devicePixelRatio || 1;
  return Math.round(value * ratio) / ratio;
}

const DOCK_GAP = 8;

/**
 * What the desktop shell covers at the edges of the window: the side panel on the left and the time dock at the
 * bottom. Read when the card opens or changes size and when the window does, not on every frame.
 */
export function shellInsets(viewport: { width: number; height: number }): Insets {
  const panel = document.querySelector("[data-slot=side-panel]")?.getBoundingClientRect();
  const dock = document.querySelector("[data-slot=time-dock]")?.getBoundingClientRect();
  const beside = panel && panel.width > 0 && panel.left < viewport.width / 2 ? panel.right : 0;
  const under = dock && dock.height > 0 ? viewport.height - dock.top + DOCK_GAP : 0;
  return { left: Math.max(0, beside), top: 0, right: 0, bottom: Math.max(0, under) };
}

/**
 * Writes the positions of the card, its tail and the pin straight to the elements, and only when they changed. The
 * card fades out while the map does not show the place and comes back with it.
 */
function anchoredWriter(
  element: HTMLElement,
  mark: HTMLElement,
  anchor: GroundAnchor,
  onAway: () => void,
) {
  const phone = window.matchMedia(PHONE_QUERY);
  let side: AnchorSide | undefined;
  let size = { width: element.offsetWidth, height: element.offsetHeight };
  let kept = shellInsets({ width: window.innerWidth, height: window.innerHeight });
  let drawn = "";
  const hide = () => {
    if (drawn === "away") return;
    drawn = "away";
    if (element.contains(document.activeElement)) onAway();
    element.dataset.away = "true";
    mark.dataset.away = "true";
  };
  const show = (point: ScreenPoint, viewport: { width: number; height: number }) => {
    const next = anchorPlace(point, size, viewport, side, kept);
    side = next.side;
    const left = snap(next.left);
    const top = snap(next.top);
    const key = `${left} ${top} ${next.side} ${next.tail} ${point.x} ${point.y}`;
    if (key === drawn) return;
    drawn = key;
    element.dataset.away = "false";
    mark.dataset.away = "false";
    mark.style.translate = `${point.x}px ${point.y}px`;
    if (phone.matches) return;
    element.dataset.side = next.side;
    element.style.translate = `${left}px ${top}px`;
    element.style.setProperty("--tail", `${snap(next.tail)}px`);
  };
  const place = () => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const point = anchor.point();
    if (point === null || !anchorInView(point, viewport)) hide();
    else show(point, viewport);
  };
  return {
    place,
    measure: () => {
      size = { width: element.offsetWidth, height: element.offsetHeight };
      kept = shellInsets({ width: window.innerWidth, height: window.innerHeight });
      drawn = "";
      place();
    },
  };
}

/** Keeps the card at the anchored place on every frame the map draws, and when the window or the card changes size. */
function useAnchored(anchor: GroundAnchor, onAway: () => void) {
  const card = useRef<HTMLDivElement>(null);
  const pin = useRef<HTMLSpanElement>(null);
  const away = useRef(onAway);
  away.current = onAway;
  useLayoutEffect(() => {
    const element = card.current;
    const mark = pin.current;
    if (!element || !mark) return;
    const writer = anchoredWriter(element, mark, anchor, () => away.current());
    const resized = new ResizeObserver(writer.measure);
    resized.observe(element);
    writer.place();
    const unwatch = anchor.watch(writer.place);
    window.addEventListener("resize", writer.measure);
    return () => {
      resized.disconnect();
      unwatch();
      window.removeEventListener("resize", writer.measure);
    };
  }, [anchor]);
  return { card, pin };
}

const TAIL_SIDE: Readonly<Record<AnchorSide, string>> = {
  right: "group-data-[side=right]/ground:block top-(--tail) -left-[9px] -translate-y-1/2",
  left: "group-data-[side=left]/ground:block top-(--tail) -right-[9px] -translate-y-1/2 rotate-180",
  below:
    "group-data-[side=below]/ground:block left-(--tail) -top-[13px] -translate-x-1/2 rotate-90",
  above:
    "group-data-[side=above]/ground:block left-(--tail) -bottom-[13px] -translate-x-1/2 -rotate-90",
};

/** The tail of the card, pointing at the place it belongs to. */
function Tail({ side }: { side: AnchorSide }) {
  return (
    <svg
      aria-hidden="true"
      data-slot="ground-tail"
      width="9"
      height="18"
      viewBox="0 0 9 18"
      className={cn("pointer-events-none absolute hidden max-[640px]:hidden!", TAIL_SIDE[side])}
    >
      <path d="M9 0 L1 9 L9 18 Z" fill="var(--gl-popover-fill)" />
      <path d="M9 0 L1 9 L9 18" fill="none" stroke="var(--gl-float-edge)" />
    </svg>
  );
}

function heightNote(warning: MapWarning, copy: ReturnType<typeof useMapLayersCopy>["warning"]) {
  const { fromHeightM: low, toHeightM: high } = warning;
  if (low !== null && high !== null) return copy.heights(String(low), String(high));
  if (low !== null) return copy.above(String(low));
  return high === null ? null : copy.below(String(high));
}

function WarningItem({ warning }: { warning: MapWarning }) {
  const { warning: copy, warnings: levels } = useMapLayersCopy();
  const locale = useLocale();
  const theme = useAppStore((state) => state.theme);
  const { clock, day } = useFormatters();
  const text = warningText(warning, locale);
  const moment = (iso: string) => `${day(Date.parse(iso))}, ${clock(Date.parse(iso))}`;
  const from = warning.validFrom === null ? null : moment(warning.validFrom);
  const colour = WARNING_COLOURS[theme][warning.level - 1];
  const heights = heightNote(warning, copy);
  return (
    <li className="space-y-1.5 py-3 first:pt-0 last:pb-0">
      <div className="flex gap-2.5">
        <span
          aria-hidden="true"
          className="mt-1 size-3 shrink-0 rounded-[3px] border-[1.5px]"
          style={{
            borderColor: colour,
            background: `color-mix(in srgb, ${colour} 25%, transparent)`,
          }}
        />
        <div className="min-w-0 space-y-1.5">
          <h3 className="type-label text-ink" lang={text?.language}>
            {text?.headline ?? text?.event ?? warning.eventCode}
          </h3>
          <p className="type-caption text-ink-muted">
            {copy.level(levels.levels[warning.level - 1] ?? "", String(warning.level))}
            {from === null ? null : (
              <>
                <br />
                {warning.validTo === null
                  ? copy.from(from)
                  : copy.until(from, moment(warning.validTo))}
              </>
            )}
          </p>
          {heights ? <p className="type-caption text-ink">{heights}</p> : null}
          {text?.description ? (
            <p className="type-caption text-ink" lang={text.language}>
              {text.description}
            </p>
          ) : null}
          {text?.instruction ? (
            <p className="type-caption text-ink" lang={text.language}>
              {text.instruction}
            </p>
          ) : null}
          <p className="type-caption text-ink-muted">
            <span lang={text?.language}>{text?.sourceLine ?? warning.sourceLine}</span>
            {warning.sentAt === null ? null : <>. {copy.issued(moment(warning.sentAt))}</>}
          </p>
        </div>
      </div>
    </li>
  );
}

/**
 * A card tied to a pressed place on the map: a heading, a close button and a list that scrolls. It stays at the place
 * while the map pans, zooms, turns and tilts, with a pin on the place itself and a tail toward it. On the phone the
 * card keeps its place under the search field and only the pin rides with the map.
 */
export function GroundCard({
  anchor,
  slot,
  heading,
  closeLabel,
  closeShort,
  onClose,
  onAway,
  children,
}: {
  anchor: GroundAnchor;
  slot: string;
  heading: string;
  closeLabel: string;
  closeShort: string;
  onClose: () => void;
  /** The place left the view while the focus was in the card. */
  onAway: () => void;
  children: ReactNode;
}) {
  const headingId = useId();
  const { card, pin } = useAnchored(anchor, onAway);
  useEffect(() => {
    void anchor;
    card.current?.focus({ preventScroll: true });
  }, [anchor, card]);
  return (
    <>
      <span
        ref={pin}
        aria-hidden="true"
        data-slot="ground-pin"
        className="pointer-events-none fixed top-0 left-0 z-30 -mt-[5px] -ml-[5px] size-2.5 rounded-full border-2 border-ink bg-(--gl-surface) shadow-[0_0_0_1.5px_var(--gl-surface),0_1px_4px_rgb(0_0_0/0.4)] transition-opacity duration-(--gl-duration-hover) data-[away=true]:opacity-0"
      />
      <div
        ref={card}
        role="dialog"
        aria-labelledby={headingId}
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.stopPropagation();
          onClose();
        }}
        data-slot={slot}
        className={cn(
          "group/ground float-surface fixed top-0 left-0 z-40 flex max-h-[min(380px,calc(100dvh-24px))] w-[340px] flex-col outline-none",
          "transition-[opacity,visibility] duration-(--gl-duration-hover) data-[away=true]:invisible data-[away=true]:opacity-0",
          "max-[640px]:inset-x-3 max-[640px]:top-32 max-[640px]:w-auto max-[640px]:max-h-[max(200px,calc(100dvh-540px))] max-[640px]:translate-none!",
        )}
      >
        {(["right", "left", "below", "above"] as const).map((side) => (
          <Tail key={side} side={side} />
        ))}
        <div className="flex items-center justify-between gap-3 px-4 pt-3 pb-2">
          <h2 id={headingId} className="type-body-strong text-ink">
            {heading}
          </h2>
          <Button variant="secondary" onClick={onClose} aria-label={closeLabel}>
            {closeShort}
          </Button>
        </div>
        <ul className="divide-y divide-hairline overflow-y-auto overscroll-contain px-4 pb-4">
          {children}
        </ul>
      </div>
    </>
  );
}

/** The warnings at the pressed place, each text exactly as issued beside its source line and time. */
export function WarningCard({
  pick,
  anchor,
  onClose,
  onAway,
}: {
  pick: WarningPick;
  anchor: GroundAnchor;
  onClose: () => void;
  onAway: () => void;
}) {
  const { warning: copy } = useMapLayersCopy();
  return (
    <GroundCard
      anchor={anchor}
      slot="warning-card"
      heading={copy.heading}
      closeLabel={copy.close}
      closeShort={copy.closeShort}
      onClose={onClose}
      onAway={onAway}
    >
      {pick.warnings.map((warning) => (
        <WarningItem key={warning.id} warning={warning} />
      ))}
    </GroundCard>
  );
}
