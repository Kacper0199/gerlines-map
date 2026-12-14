import { useTrainCardCopy } from "@gerlines/i18n/train-card";
import { InfoTip, TextWithInfo } from "@gerlines/ui";
import type { ReactNode } from "react";

/** A heading of the card with its info tip in the one fixed slot after the last word, named by the title alone. */
export function TitleInfo({
  title,
  level,
  className,
  children,
}: {
  title: string;
  level: 3 | 4;
  className: string;
  children: ReactNode;
}) {
  const card = useTrainCardCopy();
  const Heading = level === 3 ? "h3" : "h4";
  return (
    <Heading className={className} aria-label={title}>
      <TextWithInfo text={title}>
        <InfoTip label={card.depthAbout(title)} align="start" className="-my-1 font-normal">
          {children}
        </InfoTip>
      </TextWithInfo>
    </Heading>
  );
}
