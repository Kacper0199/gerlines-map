import { useCopy } from "@gerlines/i18n/react";
import { cn } from "@gerlines/ui";
import type { ReactNode } from "react";
import { IMPRINT_PATH, PRIVACY_PATH, SOURCES_PATH, withLanguage } from "../../legal/path.ts";
import { useAppStore } from "../../state/store.ts";

const BKG_NOTE = "© BKG (2026)";
const BKG_LICENCE = "dl-de/by-2-0";
const BKG_CHANGED = "(Daten verändert)";
const VERSATILES = "VersaTiles";
const MAPTERHORN = "© Mapterhorn";
const CREDIT_LINK =
  "whitespace-nowrap text-ink-muted no-underline hover:text-ink hover:underline focus-visible:text-ink focus-visible:underline";
/** Padded to the 24 px a target needs (WCAG 2.5.8) while the line keeps its height; the row gap keeps wrapped rows apart. */
const SITE_LINK =
  "-my-1 py-1 whitespace-nowrap font-semibold text-ink no-underline hover:underline focus-visible:underline";

/** The words around the names, and the train sources: shown where the line has the room, from 1536 px wide. */
const WIDE_ONLY = "hidden min-[1536px]:inline";
/**
 * Up to 1100 px wide the free map area is narrow: Privacy and the Impressum are left to the Sources page, which links
 * both, as on the phone, so the credits keep to two rows above the map.
 */
const NARROW_HIDDEN = "flex max-[1100px]:hidden";

function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={CREDIT_LINK}>
      {children}
    </a>
  );
}

function SiteLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={withLanguage(href)} className={SITE_LINK}>
      {children}
    </a>
  );
}

/**
 * The credit line (DESIGN.md, Attribution), visible from the first paint at every size and never folded away, as the
 * OpenStreetMap attribution guidelines ask. It always names OpenStreetMap, carries the BKG note in the line itself
 * (the outline and the mask are BKG data), credits the elevation, or the imagery in the Satellite style, and links
 * every source and licence. On desktop and tablet OpenMapTiles and OpenFreeMap stand in it at every width, as their
 * licence asks for a visible credit; from 1536 px wide it names the train sources too. The phone leaves the tiles,
 * Privacy and Impressum to the Sources page, and its link stands beside the first credit, so the line takes two rows.
 * A DWD credit belongs to the DWD element itself, never only here.
 */
export function Attribution({ phone = false, className }: { phone?: boolean; className?: string }) {
  const { attribution: text, legal } = useCopy();
  const style = useAppStore((state) => state.mapStyle);
  return (
    <aside
      aria-label={text.label}
      data-slot="attribution"
      className={cn(
        "pointer-events-auto flex flex-wrap items-center gap-y-1 glass-strip border border-hairline px-3 py-[3px] text-[11px] text-ink-muted leading-4",
        phone
          ? "justify-start gap-x-2 rounded-lg"
          : "justify-end gap-x-3 rounded-[11px] max-[1100px]:gap-x-2 max-[1100px]:px-1.5",
        className,
      )}
    >
      <span className="flex flex-wrap gap-x-1">
        <span>
          <span className={phone ? "hidden" : WIDE_ONLY}>{text.mapData} </span>©{" "}
          <ExternalLink href="https://www.openstreetmap.org/copyright">
            {text.openStreetMap}
          </ExternalLink>
          {phone ? null : ","}
        </span>
        {phone ? null : (
          <span>
            <ExternalLink href="https://openmaptiles.org">{text.openMapTiles}</ExternalLink>,{" "}
            <ExternalLink href="https://openfreemap.org">{text.openFreeMap}</ExternalLink>
          </span>
        )}
      </span>
      <span className={phone ? "hidden" : WIDE_ONLY}>
        {text.trains} <ExternalLink href="https://www.delfi.de">{text.delfi}</ExternalLink>,{" "}
        <ExternalLink href="https://gtfs.de">{text.gtfsDe}</ExternalLink>
      </span>
      <span className={phone ? "order-2" : undefined}>
        <ExternalLink href="https://www.bkg.bund.de">{BKG_NOTE}</ExternalLink>{" "}
        <ExternalLink href="https://www.govdata.de/dl-de/by-2-0">{BKG_LICENCE}</ExternalLink>{" "}
        {BKG_CHANGED}
      </span>
      {style === "satellite" ? (
        <span className={phone ? "order-3" : undefined}>
          {text.imagery}{" "}
          <ExternalLink href="https://versatiles.org/sources/">{VERSATILES}</ExternalLink>,{" "}
          {text.imageryProviders}
        </span>
      ) : (
        <span className={phone ? "order-3" : undefined}>
          <span className={phone ? "hidden" : WIDE_ONLY}>{text.elevation} </span>
          <ExternalLink href="https://mapterhorn.com/attribution/">{MAPTERHORN}</ExternalLink>
        </span>
      )}
      <span className={cn("flex flex-wrap gap-x-3", phone && "order-1")}>
        <SiteLink href={SOURCES_PATH}>{legal.sourcesLink}</SiteLink>
        {phone ? null : (
          <>
            <span className={NARROW_HIDDEN}>
              <SiteLink href={PRIVACY_PATH}>{legal.privacyLink}</SiteLink>
            </span>
            <span className={NARROW_HIDDEN}>
              <SiteLink href={IMPRINT_PATH}>{legal.imprintLink}</SiteLink>
            </span>
          </>
        )}
      </span>
    </aside>
  );
}
