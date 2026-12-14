import type { RtAlert } from "../../gtfs-rt/decode.ts";
import { classifyAlert, namesPersonEvent } from "../alert-causes.ts";
import { NEUTRAL_CAUSE, openBoardsDisruptionCause } from "../causes.ts";

/** A disruption's description in one language as the answer gives it; read here and nowhere kept. */
export interface DisruptionText {
  readonly text?: string | undefined;
  readonly textShort?: string | undefined;
  readonly links?: readonly { readonly label?: string | undefined }[] | undefined;
}

/** The GTFS-RT cause numbers of the two OpenBoards causes that name none (gtfs-realtime.proto). */
const NO_CAUSE: Readonly<Record<string, number>> = { UNKNOWN_CAUSE: 1, OTHER_CAUSE: 2 };

const present = (value: string | undefined): value is string =>
  value !== undefined && value.trim().length > 0;

/**
 * The cause code of one OpenBoards disruption; the texts are read in memory and never returned, so a board keeps
 * cause codes only:
 * - a text or link label that the persons word list matches (`namesPersonEvent`) makes it neutral, whatever the enum
 *   says;
 * - a named cause keeps its code through `OPENBOARDS_DISRUPTION_CAUSE_MAP` unless that word list vetoed it, as the
 *   IRIS HIM categories do (persons causes and values the map does not know are neutral). Residual risk: a persons
 *   phrasing outside the word list under a named harmless cause reads as that cause, a wrong cause but no disclosure;
 * - without a cause (UNKNOWN_CAUSE, OTHER_CAUSE or none) the gtfs.de classifier decides (`classifyAlert`, D-101): a
 *   cause only when every text is a known harmless cause text, else neutral.
 */
export function disruptionCause(
  cause: string | undefined,
  descriptions: readonly DisruptionText[],
): string {
  const texts = descriptions.flatMap((item) => [item.textShort, item.text].filter(present));
  const links = descriptions
    .flatMap((item) => (item.links ?? []).map((link) => link.label))
    .filter(present);
  if ([...texts, ...links].some(namesPersonEvent)) return NEUTRAL_CAUSE;
  const noCause =
    cause === undefined
      ? NO_CAUSE.UNKNOWN_CAUSE
      : Object.hasOwn(NO_CAUSE, cause)
        ? NO_CAUSE[cause]
        : undefined;
  if (noCause === undefined) return openBoardsDisruptionCause(cause);
  const alert: RtAlert = {
    activePeriods: [],
    informedEntities: [],
    cause: noCause,
    url: links.map((text) => ({ text })),
    headerText: texts.map((text) => ({ text })),
    descriptionText: [],
  };
  const classified = classifyAlert(alert);
  return classified.kind === "cause" && classified.causeCode !== null
    ? classified.causeCode
    : NEUTRAL_CAUSE;
}
