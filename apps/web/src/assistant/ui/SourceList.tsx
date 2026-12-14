import { useAssistantCopy } from "@gerlines/i18n/assistant";
import { useFormatters } from "@gerlines/i18n/react";
import { ChevronRightIcon, DatabaseIcon } from "@gerlines/ui/icons";
import type { Sources } from "../chat/answer.ts";
import { showSources, useObjectView } from "../chat/object-view.ts";
import { readableLicence } from "./licence.ts";

/** The sources of an answer as one pill under it; the list opens over the conversation, like an object. */
export function SourceList({ sources, chip }: { sources: Sources; chip: string }) {
  const copy = useAssistantCopy();
  const format = useFormatters();
  const open = useObjectView((state) => state.shown?.chip === chip);
  const newest = sources.dataTimes.at(-1);
  const time = newest === undefined ? null : Date.parse(newest);
  if (sources.items.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-ink-muted leading-[1.45]">
      <button
        type="button"
        data-slot="chat-sources"
        data-chip={chip}
        data-open={open || undefined}
        onClick={() => showSources(sources, chip)}
        className="focus-ring control-ring press-feedback inline-flex h-7 items-center gap-1.5 rounded-pill bg-raised pr-2 pl-2.5 font-semibold text-ink-muted transition-colors duration-150 hover:bg-raised-hover hover:text-ink data-open:bg-raised-active data-returned:outline-2 data-returned:outline-(--gl-focus) data-returned:outline-offset-2"
      >
        <DatabaseIcon size={14} aria-hidden="true" className="block" />
        <span>{copy.objects.sourcesCount(String(sources.items.length))}</span>
        <ChevronRightIcon size={12} aria-hidden="true" className="block" />
      </button>
      {time === null ? null : (
        <span>{copy.dataTime(`${format.clock(time)}, ${format.day(time)}`)}</span>
      )}
    </div>
  );
}

function Licence({ name, url }: { name: string; url: string | null }) {
  return url === null ? (
    <span>{name}</span>
  ) : (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className="focus-ring self-start rounded-[4px] underline underline-offset-2 hover:text-ink"
    >
      {name}
    </a>
  );
}

/** Every source of an answer with its licence, as the service named them. */
export function SourceRows({ sources }: { sources: Sources }) {
  const copy = useAssistantCopy();
  return (
    <ul className="m-0 flex list-none flex-col gap-3 p-0 text-[13px] text-ink-muted leading-[1.45]">
      {sources.items.map((item) => (
        <li key={`${item.role} ${item.name}`} className="flex flex-col gap-0.5">
          <span className="font-semibold text-ink">{item.name}</span>
          {item.attribution === null ? null : <span>{item.attribution}</span>}
          <Licence
            name={readableLicence(item.licence) ?? copy.objects.licenceUnknown}
            url={item.licenceUrl}
          />
        </li>
      ))}
    </ul>
  );
}
