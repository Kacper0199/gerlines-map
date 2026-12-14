import { changeLocale, isLocale, LOCALE_NAMES, locales } from "@gerlines/i18n";
import { useCopy, useLocale } from "@gerlines/i18n/react";
import { cn, ToggleGroup, ToggleGroupItem } from "@gerlines/ui";

/** Every language in its own name, English and German first, three to a row. */
export function LocaleSwitch({ className }: { className?: string }) {
  const copy = useCopy();
  const locale = useLocale();
  return (
    <ToggleGroup
      aria-label={copy.language.label}
      data-slot="locale-switch"
      className={cn("grid w-full grid-cols-3 rounded-xl", className)}
      value={[locale]}
      onValueChange={(group: readonly string[]) => {
        const next = group[0];
        if (next !== undefined && isLocale(next)) {
          void changeLocale(next);
        }
      }}
    >
      {locales.map((code) => (
        <ToggleGroupItem key={code} value={code} lang={code} className="min-w-0 px-2">
          {LOCALE_NAMES[code]}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
