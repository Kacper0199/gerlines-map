import { useOutlookCopy } from "@gerlines/i18n/outlook";
import { ChevronDownIcon } from "@gerlines/ui/icons";
import { createContext, type ReactNode, useContext, useState } from "react";
import { createPortal } from "react-dom";

export const METHOD_SECTIONS = ["network", "transfer", "weather", "duration"] as const;
export type MethodSection = (typeof METHOD_SECTIONS)[number];

type Slots = Readonly<Partial<Record<MethodSection, HTMLElement>>>;

const SlotsContext = createContext<Slots | null>(null);

/** Where the method and the sources of `section` are written, null outside the Outlook tab. */
export function useMethodSlot(section: MethodSection): HTMLElement | null | undefined {
  const slots = useContext(SlotsContext);
  return slots === null ? null : slots[section];
}

/** Writes `children` into the part of the tab's one method disclosure that belongs to `section`. */
export function InMethods({ section, children }: { section: MethodSection; children: ReactNode }) {
  const slot = useMethodSlot(section);
  return slot ? createPortal(children, slot) : null;
}

const SUMMARY =
  "focus-ring type-label flex min-h-target cursor-pointer list-none items-center gap-1.5 rounded-md text-ink [&::-webkit-details-marker]:hidden";

/**
 * The Outlook tab with one disclosure at its end that holds how every section was counted and tested and its sources,
 * a part for each section under its title, instead of a disclosure and a sources line under every section.
 */
export function MethodsProvider({ children }: { children: ReactNode }) {
  const { outlook } = useOutlookCopy();
  const [slots, setSlots] = useState<Slots>({});
  const titles: Record<MethodSection, string> = {
    network: outlook.fan.title,
    transfer: outlook.transfer.title,
    weather: outlook.weather.title,
    duration: outlook.duration.title,
  };
  const keep = (section: MethodSection) => (node: HTMLElement | null) => {
    if (node === null) return;
    setSlots((now) => (now[section] === node ? now : { ...now, [section]: node }));
  };
  return (
    <SlotsContext.Provider value={slots}>
      {children}
      <details
        data-slot="outlook-methods"
        className="group/method type-caption border-t pt-3 text-ink-muted"
      >
        <summary className={SUMMARY}>
          {outlook.method}
          <ChevronDownIcon
            aria-hidden="true"
            className="size-4 text-ink-muted transition-transform group-open/method:rotate-180 motion-reduce:transition-none"
          />
        </summary>
        <div className="flex flex-col gap-4 pb-2">
          {METHOD_SECTIONS.map((section) => (
            <section
              key={section}
              aria-label={titles[section]}
              className="flex flex-col gap-1.5 [&:not(:has(>div>*))]:hidden"
            >
              <h4 className="type-label text-ink">{titles[section]}</h4>
              <div ref={keep(section)} className="flex flex-col gap-1.5" />
            </section>
          ))}
        </div>
      </details>
    </SlotsContext.Provider>
  );
}
