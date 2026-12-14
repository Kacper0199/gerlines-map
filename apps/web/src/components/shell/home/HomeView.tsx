import { useCopy } from "@gerlines/i18n/react";
import { cn, Wordmark } from "@gerlines/ui";
import { ColoursIcon, LineIcon, StationIcon, TrainIcon } from "@gerlines/ui/icons";
import { Fragment } from "react";
import { COLOUR_MODES, isColourMode } from "../../../modes/colour-mode.ts";
import { SearchBox } from "../../../search/SearchBox.tsx";
import { useAppStore } from "../../../state/store.ts";
import { QuickEntries } from "../QuickEntries.tsx";
import { Segmented } from "../Segmented.tsx";
import { Drawer, DrawerGroup } from "./Drawer.tsx";
import { NowInGermany } from "./NowInGermany.tsx";
import { HOME_DRAWERS, type HomeDrawerId } from "./slots.ts";

/** The search field as the 48 px pill of the panel, styled from outside so the search keeps its own markup. */
const SEARCH_PILL = [
  "[&_[data-slot=input-group]]:h-12",
  "[&_[data-slot=input-group]]:rounded-pill",
  "[&_[data-slot=input-group]:hover]:bg-raised-hover",
  "[&_[data-slot=input-group-control]]:pl-12",
  "[&_[data-slot=input-group-control]]:text-[15px]",
  "[&_[data-slot=input-group-addon][data-align=inline-start]]:left-4",
  "[&_[data-slot=input-group-addon][data-align=inline-end]]:pr-1.5",
].join(" ");

function Search() {
  const { search, searchField } = useCopy();
  return (
    <div data-slot="search-card">
      <SearchBox
        className={SEARCH_PILL}
        placeholder={[
          search.placeholder,
          searchField.placeholderMedium,
          search.placeholderShort,
          searchField.placeholderTiny,
        ]}
      />
    </div>
  );
}

function TrainColours() {
  const { mode } = useCopy();
  const colourMode = useAppStore((state) => state.colourMode);
  const setColourMode = useAppStore((state) => state.setColourMode);
  return (
    <Drawer
      id="colours"
      icon={ColoursIcon}
      title={mode.label}
      summary={mode[colourMode]}
      defaultOpen
    >
      <Segmented
        label={mode.label}
        value={colourMode}
        onValueChange={(value) => {
          if (isColourMode(value)) setColourMode(value);
        }}
        options={COLOUR_MODES.map((value) => ({ value, label: mode[value] }))}
      />
    </Drawer>
  );
}

function SlotDrawer({
  id,
  icon,
  title,
}: {
  id: HomeDrawerId;
  icon: Parameters<typeof Drawer>[0]["icon"];
  title: string;
}) {
  const slot = HOME_DRAWERS[id];
  if (slot === undefined) return <Drawer id={id} icon={icon} title={title} />;
  const { Body, Summary } = slot;
  return (
    <Drawer id={id} icon={icon} title={title} summary={Summary ? <Summary /> : undefined}>
      <Body />
    </Drawer>
  );
}

/** The promise wraps only after a comma: each part holds together, so no line ends on a short word. */
/** Words that stay together: a one-letter word goes with the word after it, as Polish and Czech set type. */
function unbrokenWords(text: string): string[] {
  const pieces: string[] = [];
  let pending = "";
  for (const word of text.split(" ").filter(Boolean)) {
    const joined = pending ? `${pending} ${word}` : word;
    if ([...word].length === 1) pending = joined;
    else {
      pieces.push(joined);
      pending = "";
    }
  }
  if (pending) pieces.push(pending);
  return pieces;
}

/**
 * The promise in pieces that never break inside: it breaks after its comma, and when the part after the comma is one word,
 * that word stays with the one before it and the first part breaks between its words instead, so no line holds one word.
 */
export function taglinePieces(text: string): string[] {
  const [head = "", ...rest] = text.split(/(?<=,) /);
  const tail = rest.join(" ");
  if (!tail || tail.includes(" ")) return [head, tail].filter(Boolean);
  const words = unbrokenWords(head);
  const last = words.pop() ?? "";
  return [...words, `${last} ${tail}`];
}

function Tagline({ text }: { text: string }) {
  const parts = taglinePieces(text);
  return (
    <p className="type-caption m-0 text-balance text-right text-ink-muted">
      {parts.map((part, index) => (
        <Fragment key={part}>
          {index > 0 ? " " : null}
          <span className="whitespace-nowrap">{part}</span>
        </Fragment>
      ))}
    </p>
  );
}

function Footer({ phone = false }: { phone?: boolean }) {
  const { brand } = useCopy();
  return (
    <footer
      data-slot="panel-footer"
      className={cn(
        "flex shrink-0 items-center justify-between gap-3 border-hairline border-t py-3",
        phone ? "-mx-4 mt-auto px-4 pb-1" : "px-4",
      )}
    >
      <Wordmark height={18} />
      <Tagline text={brand.tagline} />
    </footer>
  );
}

/**
 * The home of the side panel: search, the quick entries, how many trains run now and the drawers. On the phone the
 * search and the quick entries float at the top of the screen instead, and the sheet starts with the count.
 */
export function HomeView({ phone = false }: { phone?: boolean }) {
  const { shell } = useCopy();
  return (
    <>
      <div
        data-slot="panel-home-scroll"
        className={cn(
          "flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain p-4",
          "[&:has([data-slot=search-results]:not(.hidden))>:not([data-slot=search-card])]:hidden",
          phone && "pt-1 pb-2",
        )}
      >
        {phone ? null : (
          <>
            <Search />
            <QuickEntries />
          </>
        )}
        <NowInGermany />
        <DrawerGroup>
          <TrainColours />
          <SlotDrawer id="pickTrain" icon={TrainIcon} title={shell.drawers.pickTrain} />
          <SlotDrawer id="pickStation" icon={StationIcon} title={shell.drawers.pickStation} />
          <SlotDrawer id="lines" icon={LineIcon} title={shell.quickLines} />
        </DrawerGroup>
        {phone ? <Footer phone /> : null}
      </div>
      {phone ? null : <Footer />}
    </>
  );
}
