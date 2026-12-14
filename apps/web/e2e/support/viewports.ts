export interface Viewport {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly touch: boolean;
  /** The spec files this viewport runs: the flows run on one desktop, the panels on every shell, the select flow on all five. */
  readonly specs: readonly string[];
}

const FLOWS = [
  "badges",
  "keyboard",
  "vehicle",
  "deep-link",
  "journeys",
  "marks",
  "modes",
  "profile",
  "terrain",
  "terrain-relief",
  "style-switch",
  "camera",
  "rotate",
  "route-join",
  "copy",
  "motion",
];
const PANELS = ["axe", "overlap", "panels", "station", "lines", "outlook", "transitions"];
/** Failing feeds and APIs, and the edges of the flows: run on the phone and the desktop shell. */
const EDGES = ["resilience", "flows-edge"];

export const VIEWPORTS: readonly Viewport[] = [
  {
    name: "phone",
    width: 390,
    height: 844,
    touch: true,
    specs: ["select", "shell", "visual", "sheet", "phone-home", "glass", ...PANELS, ...EDGES],
  },
  {
    name: "tablet-portrait",
    width: 834,
    height: 1194,
    touch: true,
    specs: ["select", "visual", "glass", ...PANELS],
  },
  { name: "tablet-landscape", width: 1194, height: 834, touch: true, specs: ["select"] },
  {
    name: "desktop",
    width: 1440,
    height: 900,
    touch: false,
    specs: ["select", "shell", "visual", "phone-home", "glass", ...PANELS, ...EDGES, ...FLOWS],
  },
  { name: "large", width: 2560, height: 1440, touch: false, specs: ["select"] },
];
