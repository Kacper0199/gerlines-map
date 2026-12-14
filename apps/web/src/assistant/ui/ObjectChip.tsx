import { useAssistantCopy } from "@gerlines/i18n/assistant";
import { cn } from "@gerlines/ui";
import { LineIcon, StationIcon, StatisticsIcon, TrainIcon } from "@gerlines/ui/icons";
import type { ComponentType } from "react";
import type { ChatObject } from "../chat/answer.ts";
import { showObject, useObjectView } from "../chat/object-view.ts";

export const OBJECT_ICONS: Readonly<
  Record<ChatObject["kind"], ComponentType<{ size?: number; className?: string }>>
> = {
  train: TrainIcon,
  station: StationIcon,
  line: LineIcon,
  stat: StatisticsIcon,
};

/**
 * A train, station, line or statistic the answer names, in the answer's own words: one press opens it over the
 * conversation. `chip` names it, so the focus comes back to it when the view closes. Inside the text (`text` given) it
 * reads as a word on a quiet fill and wraps like one; on its own it carries the icon of its kind.
 */
export function ObjectChip({
  object,
  chip,
  text,
}: {
  object: ChatObject;
  chip: string;
  text?: string;
}) {
  const copy = useAssistantCopy();
  const open = useObjectView((state) => state.shown?.chip === chip);
  const Icon = OBJECT_ICONS[object.kind];
  const inline = text !== undefined;
  return (
    <button
      type="button"
      data-slot="chat-object"
      data-chip={chip}
      data-kind={object.kind}
      data-open={open || undefined}
      onClick={() => void showObject(object, chip)}
      className={cn(
        "focus-ring control-ring cursor-pointer rounded-[6px] bg-raised font-semibold text-ink",
        inline
          ? "-mx-[3px] box-decoration-clone px-[3px] py-px"
          : "inline-flex h-7 items-center gap-1.5 px-2 text-[13px] leading-none",
        "transition-[background-color,box-shadow,translate] duration-150 ease-(--gl-ease-out) hover:bg-raised-hover active:translate-y-px active:bg-raised-active data-open:bg-raised-active data-returned:outline-2 data-returned:outline-(--gl-focus) data-returned:outline-offset-2",
      )}
    >
      {inline ? null : (
        <Icon size={14} aria-hidden="true" className="block shrink-0 text-ink-muted" />
      )}
      <span>{text ?? object.at?.text ?? object.label}</span>
      <span className="sr-only">, {copy.objects.kinds[object.kind]}</span>
    </button>
  );
}
