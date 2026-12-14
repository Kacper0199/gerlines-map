import { useA11yCopy } from "@gerlines/i18n/a11y";
import { useCopy, useLocale } from "@gerlines/i18n/react";
import {
  cn,
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
  ToggleGroup,
  ToggleGroupItem,
} from "@gerlines/ui";
import { LanguageIcon as Globe, SettingsIcon } from "@gerlines/ui/icons";
import { useId, useState } from "react";
import { useShortcutsStore } from "../../a11y/shortcuts.ts";
import { SOURCES_PATH, withLanguage } from "../../legal/path.ts";
import { themeForStyle } from "../../map/style/map-styles.ts";
import { useAppStore } from "../../state/store.ts";
import { useGlassStore } from "../../theme/glass.ts";
import {
  clearStoredTheme,
  readStoredStyle,
  readStoredTheme,
  storeMapStyle,
  styleFromSearch,
  systemTheme,
  themeFromSearch,
} from "../../theme/preference.ts";
import { LocaleSwitch } from "./LocaleSwitch.tsx";
import { overlayOpened } from "./overlay.ts";
import { SwitchRow } from "./StyleControls.tsx";

type ThemeChoice = "system" | "light" | "dark";

/** A theme is chosen when the address names one or the visitor stored one; only then is System not selected. */
function storedChoice(): boolean {
  const search = window.location.search;
  if (themeFromSearch(search) !== undefined || styleFromSearch(search) !== undefined) return true;
  try {
    return (
      readStoredStyle(window.localStorage) !== undefined ||
      readStoredTheme(window.localStorage) !== undefined
    );
  } catch {
    return false;
  }
}

function ThemeRow() {
  const { shell } = useCopy();
  const labelId = useId();
  const mapStyle = useAppStore((state) => state.mapStyle);
  const [pinned, setPinned] = useState(storedChoice);
  const value: ThemeChoice = pinned ? themeForStyle(mapStyle) : "system";
  const choose = (next: ThemeChoice) => {
    const store = useAppStore.getState();
    if (next === "system") {
      clearStoredTheme(window.localStorage);
      setPinned(false);
      const system = systemTheme();
      if (themeForStyle(mapStyle) !== system) store.setMapStyle(system);
      return;
    }
    const style = themeForStyle(mapStyle) === next ? mapStyle : next;
    store.setMapStyle(style);
    storeMapStyle(window.localStorage, style);
    setPinned(true);
  };
  return (
    <div className="flex flex-col gap-2">
      <span id={labelId} className="type-label text-ink-muted">
        {shell.settingsTheme}
      </span>
      <ToggleGroup
        aria-labelledby={labelId}
        className="w-full [&>*]:flex-1"
        value={[value]}
        onValueChange={(group: readonly string[]) => {
          const next = group[0];
          if (next === "system" || next === "light" || next === "dark") choose(next);
        }}
      >
        <ToggleGroupItem value="system">{shell.themeSystem}</ToggleGroupItem>
        <ToggleGroupItem value="light">{shell.themeLight}</ToggleGroupItem>
        <ToggleGroupItem value="dark">{shell.themeDark}</ToggleGroupItem>
      </ToggleGroup>
    </div>
  );
}

function ShortcutsRow() {
  const a11y = useA11yCopy();
  const id = useId();
  const enabled = useShortcutsStore((state) => state.enabled);
  const setEnabled = useShortcutsStore((state) => state.setEnabled);
  return (
    <div className="-mx-3">
      <SwitchRow
        id={id}
        label={a11y.shortcuts}
        hint={a11y.shortcutsHint}
        checked={enabled}
        onChange={setEnabled}
      />
    </div>
  );
}

/** The glass switch, offered only where the device can draw the material at all. */
function GlassRow() {
  const { shell } = useCopy();
  const id = useId();
  const available = useGlassStore((state) => state.available);
  const wanted = useGlassStore((state) => state.wanted);
  const setWanted = useGlassStore((state) => state.setWanted);
  if (!available) return null;
  return (
    <div className="-mx-3" data-slot="glass-setting">
      <SwitchRow
        id={id}
        label={shell.settingsGlass}
        hint={shell.settingsGlassHint}
        checked={wanted}
        onChange={setWanted}
      />
    </div>
  );
}

function SourcesBlock() {
  const { shell, legal } = useCopy();
  return (
    <div className="flex flex-col gap-1 border-hairline border-t pt-3">
      <span className="type-label text-ink-muted">{shell.settingsSources}</span>
      <p className="type-caption m-0 text-ink-muted">{shell.settingsSourcesBody}</p>
      <p className="type-caption m-0 text-ink-muted">{legal.notAffiliatedShort}</p>
      <a
        className="type-label self-start whitespace-nowrap text-ink underline underline-offset-2"
        href={withLanguage(SOURCES_PATH)}
      >
        {legal.sourcesLink}
      </a>
    </div>
  );
}

/**
 * The globe button and its menu (DESIGN.md): language, theme, keyboard shortcuts and the data sources, in place
 * of the floating language switch.
 */
const GLASS_TRIGGER =
  "glass-chrome-icon glass-hover focus-ring pointer-events-auto flex h-11 shrink-0 items-center rounded-pill font-semibold text-[14px] text-ink transition-[scale] active:scale-[0.97] motion-reduce:transition-none focus-visible:outline-offset-[-2px]!";

/** The globe button of the desktop: the language of the interface, one press away. */
export function LanguageMenu({ className }: { className?: string }) {
  const copy = useCopy();
  const locale = useLocale();
  return (
    <Popover
      onOpenChange={(open) => {
        if (open) overlayOpened("language");
      }}
    >
      <PopoverTrigger
        data-slot="language-button"
        aria-label={`${copy.language.label}, ${locale.toUpperCase()}`}
        className={cn(GLASS_TRIGGER, "gap-1.5 pr-3.5 pl-3", className)}
      >
        <Globe aria-hidden="true" className="size-5" />
        <span aria-hidden="true" className="control-label">
          {locale.toUpperCase()}
        </span>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 gap-2">
        <PopoverTitle>{copy.language.label}</PopoverTitle>
        <LocaleSwitch />
      </PopoverContent>
    </Popover>
  );
}

export function SettingsMenu({
  compact = false,
  language = true,
  className,
}: {
  /** The phone: one round button inside the search pill. */
  compact?: boolean;
  /** False where the language has its own button beside this one: the trigger is then the gear alone. */
  language?: boolean;
  className?: string;
}) {
  const copy = useCopy();
  const locale = useLocale();
  const title = language ? copy.shell.settingsOpen : copy.shell.settingsOnly;
  return (
    <Popover
      onOpenChange={(open) => {
        if (open) overlayOpened("settings");
      }}
    >
      <PopoverTrigger
        data-slot="settings-button"
        aria-label={language ? `${title}, ${locale.toUpperCase()}` : title}
        className={cn(
          compact
            ? "focus-ring pointer-events-auto flex size-target shrink-0 items-center justify-center rounded-pill bg-raised font-semibold text-[14px] text-ink hover:bg-raised-hover active:bg-raised-active"
            : cn(GLASS_TRIGGER, language ? "gap-1.5 pr-3.5 pl-3" : "w-11 justify-center"),
          className,
        )}
      >
        {language ? (
          <Globe aria-hidden="true" className="size-5" />
        ) : (
          <SettingsIcon aria-hidden="true" className="size-5" />
        )}
        {compact || !language ? null : (
          <span aria-hidden="true" className="control-label">
            {locale.toUpperCase()}
          </span>
        )}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 gap-4">
        <PopoverTitle>{title}</PopoverTitle>
        {language ? (
          <div className="flex flex-col gap-2">
            <span className="type-label text-ink-muted">{copy.language.label}</span>
            <LocaleSwitch />
          </div>
        ) : null}
        <ThemeRow />
        <GlassRow />
        <ShortcutsRow />
        <SourcesBlock />
      </PopoverContent>
    </Popover>
  );
}
