import { FINDING_CLIPS } from "./finding.mjs";
import { INSIGHT_CLIPS } from "./insight.mjs";
import { MAP_CLIPS } from "./map.mjs";
import { PHONE_CLIPS } from "./phone.mjs";
import { STATION_CLIPS } from "./stations.mjs";
import { TRAIN_CLIPS } from "./trains.mjs";
import { VIEW_CLIPS } from "./views.mjs";

export const CLIPS = [
  ...MAP_CLIPS,
  ...TRAIN_CLIPS,
  ...STATION_CLIPS,
  ...FINDING_CLIPS,
  ...INSIGHT_CLIPS,
  ...VIEW_CLIPS,
  ...PHONE_CLIPS,
].sort((a, b) => a.id.localeCompare(b.id));
