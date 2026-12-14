import type { ScreenAction } from "@gerlines/assistant-contract";
import { type AssistantCopy, useAssistantCopy } from "@gerlines/i18n/assistant";
import { Button } from "@gerlines/ui";
import { CheckIcon, ErrorIcon, ShowIcon, SpinnerIcon } from "@gerlines/ui/icons";
import { useEffect, useRef, useState } from "react";
import { showExplore } from "../../a11y/focus.ts";
import { usePlaceStore } from "../../state/place-store.ts";
import { useAppStore } from "../../state/store.ts";
import type { ChatObject, OfferedAction } from "../chat/answer.ts";
import { showObject } from "../chat/object-view.ts";
import { leaveForExplore } from "../object-return.ts";
import type { ActionFailure } from "../screen/run.ts";
import { type ActionTrace as Trace, useScreenActions } from "../screen/store.ts";

/**
 * A phone sheet that made room for the map scrolls to a trace the reader pressed, so the undo is in sight; an action the
 * answer ran by itself leaves the answer at its start.
 */
const LOW_SHEET = "[data-slot=phone-sheet]";
const SETTLE_MS = 300;

function opensCard(action: ScreenAction): boolean {
  return (
    action.type === "openTrain" ||
    action.type === "openStation" ||
    action.type === "openJourney" ||
    (action.type === "flyTo" && action.target.kind !== "land")
  );
}

/** A card action that the reader pressed leads to its card; one that the answer ran by itself stays beside the text. */
function leadsToCard(action: ScreenAction): boolean {
  return opensCard(action) && action.type !== "flyTo";
}

/** The train or station an action shows, as an object the view over the conversation can open. */
function objectOf(action: ScreenAction, label: string): ChatObject | null {
  const target = action.type === "flyTo" ? action.target : null;
  if (action.type === "openTrain") return { kind: "train", id: action.trainId, label, at: null };
  if (action.type === "openStation") {
    return { kind: "station", id: action.stationId, label, at: null };
  }
  if (target?.kind === "train") return { kind: "train", id: target.trainId, label, at: null };
  if (target?.kind === "station") {
    return { kind: "station", id: target.stationId, label, at: null };
  }
  return null;
}

/** Details of what an action showed: a train or station over the conversation, a journey in Explore with the way back. */
function openDetails(action: ScreenAction, label: string, chip: string): void {
  const object = objectOf(action, label);
  if (object !== null) {
    void showObject(object, chip);
    return;
  }
  leaveForExplore();
  showExplore();
}

function failureText(copy: AssistantCopy, reason: ActionFailure): string {
  if (reason === "missing") return copy.actionMissing;
  return reason === "time" ? copy.actionTime : copy.actionError;
}

function traceNote(copy: AssistantCopy, trace: Exclude<Trace, { status: "running" }>): string {
  if (trace.status === "failed") return failureText(copy, trace.reason);
  return trace.status === "done" ? copy.shown : copy.undone;
}

/** What the map selects now, to tell when a shown train or station was replaced by another. */
function useSelectionKey(): string {
  const train = useAppStore((state) => state.selectedId);
  const station = usePlaceStore((state) => state.station?.id ?? null);
  return `${train ?? ""}|${station ?? ""}`;
}

/** True once the selection moved on from what this card action showed: its Shown on the map no longer holds. */
function useReplaced(done: boolean, card: boolean): boolean {
  const now = useSelectionKey();
  const [shown, setShown] = useState<string | null>(null);
  useEffect(() => {
    setShown(done && card ? now : null);
  }, [done, card]);
  return shown !== null && shown !== now;
}

/** What the assistant did or offers to do on the screen: the label on top, its state and the actions below. */
export function ActionTrace({ offered }: { offered: OfferedAction }) {
  const copy = useAssistantCopy();
  const { action, label, key } = offered;
  const trace = useScreenActions((state) => state.traces[key]);
  const run = useScreenActions((state) => state.run);
  const undo = useScreenActions((state) => state.undo);

  const line = useRef<HTMLDivElement>(null);
  const pressed = useRef(false);
  const done = trace?.status === "done";
  const replaced = useReplaced(done, opensCard(action));
  useEffect(() => {
    if (!(done && pressed.current && line.current?.closest(LOW_SHEET))) return;
    const timer = setTimeout(() => line.current?.scrollIntoView({ block: "nearest" }), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [done]);

  const rerun = () => {
    pressed.current = true;
    return run(key, action);
  };

  const press = async () => {
    await rerun();
    const now = useScreenActions.getState().traces[key];
    if (now?.status === "done" && leadsToCard(action)) openDetails(action, label, key);
  };

  if (trace === undefined) {
    return (
      <Button onClick={() => void press()} className="max-w-full">
        <ShowIcon />
        <span className="truncate">{label}</span>
      </Button>
    );
  }
  const status = replaced ? "undone" : trace.status;
  const icon = {
    running: <SpinnerIcon size={16} className="animate-spin" />,
    done: opensCard(action) ? (
      <span className="size-2.5 rounded-full bg-selection" />
    ) : (
      <CheckIcon size={16} />
    ),
    undone: null,
    failed: <ErrorIcon size={16} className="text-error" />,
  }[status];
  const note = trace.status === "running" || replaced ? null : traceNote(copy, trace);
  return (
    <div
      ref={line}
      data-slot="action-trace"
      data-status={status}
      className="flex w-full flex-col gap-0.5 rounded-2xl bg-platter pt-2.5 pr-1.5 pb-1 pl-3"
    >
      <div role="status" className="flex min-w-0 items-start gap-2.5 pr-1.5">
        <span className="grid h-5 w-4 shrink-0 place-items-center">{icon}</span>
        <span className="flex min-w-0 flex-col">
          <span
            className={
              status === "undone" ? "text-[14px] text-ink-muted" : "font-semibold text-[14px]"
            }
          >
            {label}
          </span>
          {note === null ? null : <span className="type-caption text-ink-muted">{note}</span>}
        </span>
      </div>
      <div className="flex flex-wrap pl-[14px]">
        {status === "done" && opensCard(action) ? (
          <Button
            variant="quiet"
            data-chip={key}
            className="h-9"
            onClick={() => openDetails(action, label, key)}
          >
            {copy.details}
          </Button>
        ) : null}
        {status === "done" ? (
          <Button variant="quiet" className="h-9" onClick={() => undo(key, action)}>
            {copy.undo}
          </Button>
        ) : null}
        {status === "undone" || status === "failed" ? (
          <Button variant="quiet" className="h-9" onClick={() => void rerun()}>
            {status === "undone" ? copy.redo : copy.retry}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
