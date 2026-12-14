import { type TrainCardCopy, trainCardCopyFor } from "./copy-train-card.ts";
import { useLocale } from "./react.ts";

export { type TrainCardCopy, trainCardCopyFor } from "./copy-train-card.ts";

export function useTrainCardCopy(): TrainCardCopy {
  return trainCardCopyFor(useLocale());
}
