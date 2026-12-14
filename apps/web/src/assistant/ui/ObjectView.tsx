import { useAssistantCopy } from "@gerlines/i18n/assistant";
import { Button, Skeleton } from "@gerlines/ui";
import { ArrowLeftIcon, ExternalLinkIcon, InfoIcon } from "@gerlines/ui/icons";
import { useEffect, useMemo, useRef, useState } from "react";
import { type PanelHost, PanelHostProvider } from "../../components/shell/panel/host.tsx";
import { StationPanel } from "../../components/station/StationPanel.tsx";
import { SelectedTrain, selectedCardKey } from "../../components/train/SelectedTrain.tsx";
import { LinesPanelView } from "../../lines/LinesEntry.tsx";
import { usePanelStore } from "../../state/panel-store.ts";
import { usePlaceStore } from "../../state/place-store.ts";
import { useAppStore } from "../../state/store.ts";
import { StatsSlot } from "../../stats/StatsEntry.tsx";
import {
  closeObject,
  type ObjectStatus,
  openInExplore,
  type ShownObject,
  useObjectView,
} from "../chat/object-view.ts";
import { SourceRows } from "./SourceList.tsx";

function Waiting() {
  return (
    <div className="flex flex-col gap-3 p-4" aria-hidden="true">
      <Skeleton className="h-6 w-3/5" />
      <Skeleton className="h-4 w-4/5" />
      <Skeleton className="h-24 w-full rounded-2xl" />
    </div>
  );
}

function Failed({ status }: { status: ObjectStatus }) {
  const copy = useAssistantCopy();
  const text =
    status === "missing"
      ? copy.objects.missing
      : status === "time"
        ? copy.actionTime
        : copy.actionError;
  return (
    <div role="status" className="m-4 flex items-center gap-2 rounded-2xl bg-platter px-3 py-2.5">
      <InfoIcon size={16} aria-hidden="true" className="block shrink-0 text-ink-muted" />
      <p className="type-body m-0">{text}</p>
    </div>
  );
}

function Card({ shown }: { shown: Exclude<ShownObject, { kind: "sources" }> }) {
  const selectedId = useAppStore((state) => state.selectedId);
  const station = usePlaceStore((state) => state.station?.id ?? state.missingStation?.id ?? null);
  if (shown.kind === "train") {
    return selectedId === null ? null : (
      <SelectedTrain key={selectedCardKey(selectedId)} phone={false} />
    );
  }
  if (shown.kind === "station") {
    return station === null ? null : <StationPanel key={station} phone={false} />;
  }
  if (shown.kind === "line") return <LinesPanelView view="line" />;
  return <StatsSlot phone={false} />;
}

/** A card closed from inside (its own Escape, a press on the map) leaves no empty view behind. */
function useCloseWhenGone(shown: ShownObject, status: ObjectStatus): void {
  const selectedId = useAppStore((state) => state.selectedId);
  const station = usePlaceStore((state) => state.station?.id ?? state.missingStation?.id ?? null);
  const panel = usePanelStore((state) => state.active);
  const gone =
    status === "done" &&
    ((shown.kind === "train" && selectedId === null) ||
      (shown.kind === "station" && station === null) ||
      (shown.kind === "line" && panel !== "line") ||
      (shown.kind === "stat" && panel !== "stats"));
  useEffect(() => {
    if (gone) closeObject();
  }, [gone]);
}

/**
 * A train, station, line, statistic or the sources of an answer, over the conversation in the same panel. The
 * conversation stays mounted below, so its place is kept; Conversation, Escape or the close button lead back to it.
 */
export function ObjectView({ shown }: { shown: ShownObject }) {
  const copy = useAssistantCopy();
  const status = useObjectView((state) => state.status);
  const back = useRef<HTMLButtonElement>(null);
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const host = useMemo<PanelHost>(() => ({ actions }), [actions]);
  useCloseWhenGone(shown, status);
  useEffect(() => {
    back.current?.focus({ preventScroll: true });
  }, []);
  const title = shown.kind === "sources" ? copy.objects.sources : shown.label;
  const card = shown.kind !== "sources" && status === "done";
  return (
    <section
      data-slot="chat-object-view"
      data-kind={shown.kind}
      data-view-move="forward"
      aria-label={title}
      className="absolute inset-0 z-10 flex min-h-0 flex-col bg-(--gl-panel-bg)"
    >
      <div className="flex min-h-14 shrink-0 items-center px-3 pt-2 pb-1">
        <Button
          ref={back}
          variant="secondary"
          data-slot="chat-object-back"
          onClick={closeObject}
          className="pr-3.5 pl-2.5"
        >
          <ArrowLeftIcon size={18} aria-hidden="true" />
          {copy.objects.back}
        </Button>
        <span
          aria-hidden="true"
          className="mx-2 min-w-0 flex-1 truncate font-semibold text-[15px] text-ink-muted"
        >
          {card ? null : title}
        </span>
        <div ref={setActions} className="flex shrink-0 items-center" />
        {card ? (
          <Button
            variant="quiet"
            data-slot="chat-object-explore"
            onClick={openInExplore}
            className="h-auto min-h-target min-w-0 shrink whitespace-normal py-1 pr-2.5 pl-3 text-left leading-tight"
          >
            <span className="min-w-0 text-balance">{copy.objects.explore}</span>
            <ExternalLinkIcon size={16} aria-hidden="true" />
          </Button>
        ) : null}
      </div>
      <div className="flex min-h-0 flex-1 flex-col [&>.card-surface]:flex-auto [&>.card-surface]:rounded-none [&>.card-surface]:border-0 [&>.card-surface]:bg-transparent [&>.card-surface]:pt-0 [&>.card-surface]:shadow-none">
        {shown.kind === "sources" ? (
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-2 pb-6 [mask-image:linear-gradient(to_bottom,#000_calc(100%-16px),transparent)]">
            <SourceRows sources={shown.sources} />
          </div>
        ) : status === "loading" ? (
          <Waiting />
        ) : status === "done" ? (
          <PanelHostProvider value={host}>
            <Card shown={shown} />
          </PanelHostProvider>
        ) : (
          <Failed status={status} />
        )}
      </div>
    </section>
  );
}
