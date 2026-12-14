import type { ComponentType } from "react";
import * as set from "../../src/icons/index.ts";
import * as phosphor from "../../src/icons/phosphor.generated.ts";
import * as rail from "../../src/icons/rail.tsx";
import { Section, Specimen } from "../layout.tsx";

type AnyIcon = ComponentType<{ readonly size?: number }>;

const ENTRIES = [
  set.JourneyIcon,
  set.DepartureBoardIcon,
  set.LineIcon,
  set.StatisticsIcon,
  set.HistoryIcon,
] as const;

function IconGrid({ icons, sizes }: { icons: object; sizes: readonly number[] }) {
  return (
    <ul className="grid w-full grid-cols-[repeat(auto-fill,minmax(112px,1fr))] gap-x-3 gap-y-5">
      {Object.entries(icons as Readonly<Record<string, AnyIcon>>).map(([name, Glyph]) => (
        <li key={name} className="flex min-w-0 flex-col gap-2">
          <span className="flex items-end gap-2">
            {sizes.map((size) => (
              <Glyph key={size} size={size} />
            ))}
          </span>
          <span className="type-caption truncate text-ink-muted">{name.replace(/Icon$/, "")}</span>
        </li>
      ))}
    </ul>
  );
}

export function Icons() {
  return (
    <Section
      id="icons"
      title="Icons"
      note="Named by meaning, never by shape. Regular for controls, fill for the active state, duotone for the quick entries only."
    >
      <Specimen label="Rail glyphs of our own at 16, 20 and 32 px">
        <IconGrid icons={rail} sizes={[16, 20, 32]} />
      </Specimen>
      <Specimen label="Quick entries, regular and duotone">
        {ENTRIES.map((Entry) => (
          <span key={Entry.displayName} className="flex gap-1">
            <Entry size={20} />
            <Entry size={20} weight="duotone" />
          </span>
        ))}
      </Specimen>
      <Specimen label="Active state, regular and fill">
        {[set.FollowIcon, set.LayersIcon, set.LiveIcon, set.PlayIcon, set.AssistantIcon].map(
          (Toggled) => (
            <span key={Toggled.displayName} className="flex gap-1">
              <Toggled size={20} />
              <Toggled size={20} weight="fill" />
            </span>
          ),
        )}
      </Specimen>
      <Specimen label="Phosphor, regular">
        <IconGrid icons={phosphor} sizes={[20]} />
      </Specimen>
    </Section>
  );
}
