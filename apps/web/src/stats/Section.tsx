import { useStatsCopy } from "@gerlines/i18n/stats";
import { InfoTip, TextWithInfo, textWithInfoLabel } from "@gerlines/ui";
import { type ReactNode, useId } from "react";

/**
 * One question of the panel: its title, at most one muted qualifier line, and the chart. The explanation of how
 * to read it sits behind the info button at the end of the title (DESIGN.md, Info toggletip).
 */
export function Section({
  title,
  note,
  info,
  infoLabel,
  children,
}: {
  title: string;
  note?: string | undefined;
  info?: ReactNode;
  infoLabel?: string;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3 border-t pt-4" aria-label={title}>
      <div className="flex flex-col gap-1">
        <SectionTitle title={title} info={info} infoLabel={infoLabel} />
        {note === undefined ? null : <p className="type-caption text-ink-muted">{note}</p>}
      </div>
      {children}
    </section>
  );
}

/**
 * A section title with its info button right after the last word, also when the title wraps. The heading is named by
 * its words alone, so the button's name does not join it.
 */
export function SectionTitle({
  title,
  info,
  infoLabel,
  level = 3,
  className = "type-title text-[18px]",
}: {
  title: string;
  info?: ReactNode;
  infoLabel?: string | undefined;
  level?: 3 | 4;
  className?: string;
}) {
  const copy = useStatsCopy();
  const id = useId();
  const Heading = level === 3 ? "h3" : "h4";
  if (info === undefined || info === null) return <Heading className={className}>{title}</Heading>;
  return (
    <Heading className={className} aria-labelledby={textWithInfoLabel(id)}>
      <TextWithInfo id={id} text={title}>
        <InfoTip
          label={infoLabel ?? copy.stats.ui.about(title)}
          align="start"
          className="font-normal"
        >
          {info}
        </InfoTip>
      </TextWithInfo>
    </Heading>
  );
}

/** Several short notes in one info popover, each its own paragraph. */
export function InfoText({ lines }: { lines: readonly (string | null | undefined | false)[] }) {
  const shown = lines.filter((line): line is string => typeof line === "string" && line !== "");
  return (
    <span className="flex flex-col gap-1.5">
      {shown.map((line) => (
        <span key={line} className="block">
          {line}
        </span>
      ))}
    </span>
  );
}
