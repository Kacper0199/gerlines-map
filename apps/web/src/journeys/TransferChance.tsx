import { useJourneysCopy } from "@gerlines/i18n/journeys";
import { useLocale } from "@gerlines/i18n/react";
import { TRANSFER_SUCCESS_PATH, TransferSuccess } from "@gerlines/schema/outlooks";
import { InfoTip } from "@gerlines/ui";
import { useEffect, useState } from "react";
import { SourceNote } from "../board/SourceNote.tsx";
import { formatDay } from "../stats/format.ts";
import { fetchResource } from "../stats/use-resource.ts";
import type { TransferQuestion } from "./transfer-chance.ts";

/** The question in the words of the route; null for a change whose station has no id to find its size by. */
export function transferUrl({ plannedMinutes, from, to, stopId }: TransferQuestion): string | null {
  if (stopId === null) return null;
  return `${TRANSFER_SUCCESS_PATH}?${new URLSearchParams({
    planned: String(plannedMinutes),
    from,
    to,
    stop: stopId,
  })}`;
}

export interface ShownChance {
  readonly outOf100: number;
  readonly firstDay: string;
  readonly lastDay: string;
  readonly sources: TransferSuccess["sources"];
}

/** The chance of an answer that may be shown: the registry says so and the cell has passed its own check. */
export function shownChance(answer: TransferSuccess): ShownChance | null {
  const { available, model, lookup, table, sources } = answer;
  if (!available || model.state !== "may_be_shown" || !table) return null;
  if (lookup?.chance === null || lookup?.chance === undefined) return null;
  return { outOf100: Math.round(lookup.chance * 100), ...table.window, sources };
}

const ANSWERS_MAX = 100;
const answers = new Map<string, Promise<ShownChance | null>>();

/** One question is asked once a visit; a failed read is asked again by the next change that needs it. */
function ask(url: string): Promise<ShownChance | null> {
  const held = answers.get(url);
  if (held) return held;
  const asked = fetchResource(url, TransferSuccess).then((answer) => {
    if (answer.kind === "ok") return shownChance(answer.data);
    answers.delete(url);
    return null;
  });
  answers.set(url, asked);
  if (answers.size > ANSWERS_MAX) answers.delete(answers.keys().next().value as string);
  return asked;
}

/** The chances of these questions that may be shown, in their order; empty while the answers load. */
function useChances(questions: readonly TransferQuestion[]): readonly (ShownChance | null)[] {
  const key = questions.map((question) => transferUrl(question) ?? "").join(" ");
  const [found, setFound] = useState<{
    readonly key: string;
    readonly chances: readonly (ShownChance | null)[];
  } | null>(null);
  useEffect(() => {
    let left = false;
    Promise.all(key.split(" ").map((url) => (url === "" ? null : ask(url)))).then(
      (chances) => {
        if (!left) setFound({ key, chances });
      },
      () => undefined,
    );
    return () => {
      left = true;
    };
  }, [key]);
  return found?.key === key ? found.chances : [];
}

/**
 * The chance of one change from past days, in the words of its rule: the second train left at least 3 minutes after
 * the first arrived. Nothing stands here while the answer loads, fails or may not be shown.
 */
export function TransferChance(question: TransferQuestion) {
  const { journeys } = useJourneysCopy();
  const locale = useLocale();
  const [chance] = useChances([question]);
  if (!chance) return null;
  return (
    <p data-slot="transfer-chance" className="type-caption m-0 text-ink">
      {journeys.chance(chance.outOf100)}{" "}
      <InfoTip label={journeys.chanceAbout} side="top" className="-my-1">
        {journeys.chanceNote(formatDay(chance.firstDay, locale), formatDay(chance.lastDay, locale))}
      </InfoTip>
    </p>
  );
}

/** The sources the chances of a journey rest on, once under its changes; what they mean sits behind each chance's info. */
export function TransferChanceNote({ questions }: { questions: readonly TransferQuestion[] }) {
  const chance = useChances(questions).find((one) => one !== null);
  if (!chance) return null;
  return (
    <div data-slot="transfer-chance-note" className="flex flex-col gap-1 pt-3">
      <SourceNote
        sources={chance.sources.flatMap(({ id, attribution, link, licence }) =>
          attribution === null ? [] : [{ key: id, text: attribution, link, licence: licence.id }],
        )}
      />
    </div>
  );
}
