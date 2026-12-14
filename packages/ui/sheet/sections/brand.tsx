import { THEME_NAMES, Wordmark } from "../../src/index.ts";
import { Section } from "../layout.tsx";

const HEIGHTS = [64, 28, 20, 14] as const;

export function Brand() {
  return (
    <Section
      id="brand"
      title="Logo"
      note="G black, E red, R gold, LINES and the train in the text colour. The light edge of the G on dark lies inside the letter, so the G is as large as its neighbours."
    >
      <div className="grid gap-4 xl:grid-cols-2">
        {THEME_NAMES.map((theme) => (
          <div
            key={theme}
            data-theme={theme}
            className="flex flex-col items-start gap-6 rounded-xl border bg-surface p-6 text-ink"
          >
            {HEIGHTS.map((height) => (
              <Wordmark key={height} height={height} label={`GerLines, ${height} px, ${theme}`} />
            ))}
            <Wordmark compact height={20} label={`GerLines letters, ${theme}`} />
          </div>
        ))}
      </div>
    </Section>
  );
}
