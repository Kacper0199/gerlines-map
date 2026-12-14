export interface NotedSource {
  readonly key: string;
  /** The line that stands beside the data, word for word. */
  readonly text: string;
  readonly link: string | null;
  readonly licence: string | null;
}

const LICENCE_NAMES: Readonly<Record<string, string>> = {
  "CC-BY-4.0": "CC BY 4.0",
  "CC-BY-SA-4.0": "CC BY-SA 4.0",
  "LicenseRef-dcat-ap-de-cc-by-sa": "CC BY-SA",
  "LicenseRef-amtliche-Warnmeldung-UrhG-5-2": "UrhG § 5",
};

/** The attribution lines of an answer with their licences, each once. */
export function SourceNote({
  label,
  sources,
}: {
  /** Left out where the lines name themselves as sources (`Quelle: Deutscher Wetterdienst`). */
  label?: string;
  sources: readonly NotedSource[];
}) {
  const seen = new Set<string>();
  const lines = sources.filter(({ text }) => !seen.has(text) && seen.add(text));
  if (lines.length === 0) return null;
  return (
    <p className="type-caption m-0 text-ink-muted">
      {label === undefined ? null : `${label}: `}
      {lines.map(({ key, text, link, licence }, index) => (
        <span key={key}>
          {index > 0 ? ", " : ""}
          {link === null ? (
            text
          ) : (
            <a
              href={link}
              target="_blank"
              rel="noreferrer"
              className="focus-ring rounded-sm underline decoration-hairline-strong underline-offset-2 hover:text-ink"
            >
              {text}
            </a>
          )}
          {licence === null ? "" : ` (${LICENCE_NAMES[licence] ?? licence})`}
        </span>
      ))}
    </p>
  );
}
