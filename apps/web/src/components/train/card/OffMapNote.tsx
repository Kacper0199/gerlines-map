import { useCopy } from "@gerlines/i18n/react";
import { cn } from "@gerlines/ui";
import { InfoIcon } from "@gerlines/ui/icons";
import type { NotDrawnReason, TrainCardModel } from "../model.ts";

type CardCopy = ReturnType<typeof useCopy>["card"];

function notDrawnText(reason: NotDrawnReason, card: CardCopy): string {
  switch (reason) {
    case "arrived":
      return card.arrivedOffMap;
    case "not-yet":
      return card.notYetOnMap;
    case "no-track":
      return card.notDrawn;
    default:
      return card.notInHour;
  }
}

/** Why the train is not on the map, in the card's words; null for a train that is on it. */
export function offMapText(
  model: Pick<TrainCardModel, "notDrawnReason" | "noFrame" | "noGeometry">,
  card: CardCopy,
): string | null {
  if (model.notDrawnReason !== null) return notDrawnText(model.notDrawnReason, card);
  if (!model.noFrame) return null;
  return model.noGeometry ? card.notDrawn : card.noFrame;
}

/**
 * Under the actions, where Follow and Route would stand: one muted line that says the train is not on the map and
 * why. It names no buttons; what is missing is seen in the row above it.
 */
export function OffMapNote({ model, className }: { model: TrainCardModel; className?: string }) {
  const { card } = useCopy();
  const text = offMapText(model, card);
  if (text === null) return null;
  return (
    <p
      data-slot="card-off-map"
      className={cn("type-caption flex items-start gap-1.5 px-4 text-ink-muted", className)}
    >
      <InfoIcon aria-hidden="true" className="mt-px size-3.5 shrink-0" />
      <span className="min-w-0">{text}</span>
    </p>
  );
}
