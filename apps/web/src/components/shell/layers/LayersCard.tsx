import { useCopy } from "@gerlines/i18n/react";
import { cn, IconButton } from "@gerlines/ui";
import { CloseIcon, HideIcon, LabelsIcon, ShowIcon, TrainIcon } from "@gerlines/ui/icons";
import { useEffect, useId, useRef } from "react";
import { slotButton } from "../../../a11y/focus.ts";
import { LayerRows } from "../../../layers/LayerRows.tsx";
import { isLabelMode, LABEL_MIN_ZOOM, LABEL_MODES } from "../../../modes/label-mode.ts";
import { useAppStore } from "../../../state/store.ts";
import { Drawer, DrawerGroup } from "../home/Drawer.tsx";
import { categoryEntries, type LegendEntry } from "../home/legend-model.ts";
import { LegendCount, LegendMark, toggleEntry } from "../home/TrainLegend.tsx";
import { LAYERS_AREA_ID } from "../MapButtons.tsx";
import { Segmented } from "../Segmented.tsx";
import { StyleSwitches, StyleThumbs } from "../StyleControls.tsx";

function CategoryRow({ entry }: { entry: LegendEntry }) {
  const Eye = entry.shown ? ShowIcon : HideIcon;
  return (
    <li data-slot="layer-row" data-entry={entry.id}>
      <button
        type="button"
        aria-pressed={entry.shown}
        onClick={() => toggleEntry(entry)}
        className={cn(
          "focus-ring flex min-h-target w-full items-center gap-3 rounded-lg px-2 text-left text-[14px] transition-colors hover:bg-raised-hover active:bg-raised-active focus-visible:outline-offset-[-2px]!",
          !entry.shown && "text-ink-muted",
        )}
      >
        <LegendMark entry={entry} />
        <span className="min-w-0 flex-1">{entry.name}</span>
        <LegendCount entry={entry} />
        <Eye size={18} className="shrink-0 text-ink-muted" />
      </button>
    </li>
  );
}

function useCategoryEntries(): LegendEntry[] {
  const copy = useCopy();
  const status = useAppStore((state) => state.status);
  const hiddenCategories = useAppStore((state) => state.hiddenCategories);
  return categoryEntries({ status, hiddenCategories }, copy);
}

function Trains() {
  const { legend, shell } = useCopy();
  const entries = useCategoryEntries();
  const shown = entries.filter((entry) => entry.shown).length;
  return (
    <Drawer
      id="layer-trains"
      icon={TrainIcon}
      title={legend.title}
      summary={shell.layersCard.shown(shown, entries.length)}
      defaultOpen
    >
      <ul aria-label={legend.label} className="-mx-2 flex flex-col">
        {entries.map((entry) => (
          <CategoryRow key={entry.id} entry={entry} />
        ))}
      </ul>
    </Drawer>
  );
}

function Labels() {
  const { labels } = useCopy();
  const labelMode = useAppStore((state) => state.labelMode);
  const setLabelMode = useAppStore((state) => state.setLabelMode);
  const zoomedOut = useAppStore((state) => state.zoom < LABEL_MIN_ZOOM);
  const hint = labelMode !== "off" && zoomedOut;
  return (
    <Drawer id="layer-labels" icon={LabelsIcon} title={labels.label} summary={labels[labelMode]}>
      <div className="flex flex-col gap-2" data-testid="label-mode">
        <Segmented
          label={labels.label}
          value={labelMode}
          onValueChange={(value) => {
            if (isLabelMode(value)) setLabelMode(value);
          }}
          options={LABEL_MODES.map((value) => ({ value, label: labels[value] }))}
        />
        <p role="status" className={cn("type-caption m-0 px-1 text-ink-muted", !hint && "sr-only")}>
          {hint ? labels.hint : ""}
        </p>
      </div>
    </Drawer>
  );
}

/**
 * The layers card beside the map buttons: the base map as four thumbnails with its view switches, which trains show,
 * the train labels, and the layers on the map. A card, opaque, since text sits on it (DESIGN.md, Translucency).
 */
export function LayersCard({ onClose, className }: { onClose: () => void; className?: string }) {
  const { layers, style, shell } = useCopy();
  const titleId = useId();
  const styleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const active = document.activeElement;
    if (active === document.body || active === slotButton("layers-button")()) {
      heading.current?.focus({ preventScroll: true });
    }
  }, []);
  return (
    <section
      id={LAYERS_AREA_ID}
      aria-labelledby={titleId}
      data-slot="layers-card"
      className={cn(
        "float-surface card-enter pointer-events-auto flex min-h-0 flex-col overflow-hidden",
        className,
      )}
    >
      <div className="flex min-h-14 shrink-0 items-center justify-between gap-2 pt-2 pr-3 pb-1 pl-4">
        <h2 ref={heading} id={titleId} tabIndex={-1} className="type-title m-0 outline-none">
          {layers.title}
        </h2>
        <IconButton
          label={shell.layersCard.close}
          variant="secondary"
          data-slot="layers-close"
          onClick={onClose}
        >
          <CloseIcon size={20} />
        </IconButton>
      </div>
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto overscroll-contain px-4 pb-4">
        <fieldset
          aria-labelledby={styleId}
          className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0"
        >
          <h3 id={styleId} className="type-label m-0 text-ink-muted">
            {style.label}
          </h3>
          <div className="-mx-3">
            <StyleThumbs wide />
          </div>
          <div className="-mx-3 flex flex-col">
            <StyleSwitches />
          </div>
        </fieldset>
        <LayerRows />
        <DrawerGroup>
          <Trains />
          <Labels />
        </DrawerGroup>
      </div>
    </section>
  );
}
