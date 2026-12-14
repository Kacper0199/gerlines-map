import { createRailIcon } from "./create-icon.tsx";

export const CancelledIcon = /* @__PURE__ */ createRailIcon("CancelledIcon", [
  "M128 32a96 96 0 1 0 0 192 96 96 0 0 0 0-192Z",
  "M60 196 196 60",
]);

export const CouplingIcon = /* @__PURE__ */ createRailIcon("CouplingIcon", [
  "M24 64h48a24 24 0 0 1 24 24v80H24",
  "M232 64h-48a24 24 0 0 0-24 24v80h72",
  "M96 132h64",
  "M24 208h208",
]);

const BOARD_FRAME =
  "M52 48h152a20 20 0 0 1 20 20v120a20 20 0 0 1-20 20H52a20 20 0 0 1-20-20V68a20 20 0 0 1 20-20Z";

export const DepartureBoardIcon = /* @__PURE__ */ createRailIcon(
  "DepartureBoardIcon",
  [BOARD_FRAME, "M68 104h64", "M168 104h20", "M68 152h44", "M168 152h20"],
  BOARD_FRAME,
);

export const EscalatorIcon = /* @__PURE__ */ createRailIcon("EscalatorIcon", [
  "M48 216a24 24 0 0 1 0-48h24l80-88h56a24 24 0 0 1 0 48h-34l-80 88Z",
  "M72 112V40",
  "M44 68l28-28 28 28",
]);

export const HighSpeedTrainIcon = /* @__PURE__ */ createRailIcon("HighSpeedTrainIcon", [
  "M128 24c46 0 76 58 76 116v28a40 40 0 0 1-40 40H92a40 40 0 0 1-40-40v-28c0-58 30-116 76-116Z",
  "M88 120c4-36 18-56 40-56s36 20 40 56c-26 8-54 8-80 0Z",
  "M88 168h12",
  "M156 168h12",
  "M84 208l-16 24",
  "M172 208l16 24",
]);

export const LiftIcon = /* @__PURE__ */ createRailIcon("LiftIcon", [
  "M64 32h128a16 16 0 0 1 16 16v160a16 16 0 0 1-16 16H64a16 16 0 0 1-16-16V48a16 16 0 0 1 16-16Z",
  "M96 108l32-32 32 32",
  "M96 148l32 32 32-32",
]);

export const NewChatIcon = /* @__PURE__ */ createRailIcon("NewChatIcon", [
  "M79.93 211.11a96 96 0 1 0-35-35l-11.38 34.13a8 8 0 0 0 10.12 10.12Z",
  "M128 92v72",
  "M92 128h72",
]);

export const NightTrainIcon = /* @__PURE__ */ createRailIcon("NightTrainIcon", [
  "M24 88v128",
  "M24 184h208v32",
  "M232 184v-16a32 32 0 0 0-32-32h-88v48",
  "M68 124a20 20 0 1 0 0 40 20 20 0 0 0 0-40Z",
  "M172 24a40 40 0 1 0 48 48 34 34 0 0 1-48-48Z",
]);

const PLATFORM_EDGE = "M24 208v-24a8 8 0 0 1 8-8h192a8 8 0 0 1 8 8v24Z";

export const PlatformIcon = /* @__PURE__ */ createRailIcon("PlatformIcon", [
  "M40 48l88 24 88-24",
  "M128 72v104",
  PLATFORM_EDGE,
]);

export const PlatformChangedIcon = /* @__PURE__ */ createRailIcon("PlatformChangedIcon", [
  "M56 136v-32a24 24 0 0 1 24-24h116",
  "M160 40l40 40-40 40",
  PLATFORM_EDGE,
]);

export const RegionalTrainIcon = /* @__PURE__ */ createRailIcon("RegionalTrainIcon", [
  "M80 24h96a32 32 0 0 1 32 32v120a32 32 0 0 1-32 32H80a32 32 0 0 1-32-32V56a32 32 0 0 1 32-32Z",
  "M92 64h72",
  "M48 100h160",
  "M48 148h160",
  "M84 178h8",
  "M164 178h8",
  "M84 208l-16 24",
  "M172 208l16 24",
]);

export const ReplacementBusIcon = /* @__PURE__ */ createRailIcon("ReplacementBusIcon", [
  "M52 184H24V80a16 16 0 0 1 16-16h152a24 24 0 0 1 23 18l17 46v56h-28",
  "M92 184h72",
  "M24 124h206",
  "M92 64v60",
  "M160 64v60",
  "M72 164a20 20 0 1 0 0 40 20 20 0 0 0 0-40Z",
  "M184 164a20 20 0 1 0 0 40 20 20 0 0 0 0-40Z",
]);

export const StationIcon = /* @__PURE__ */ createRailIcon("StationIcon", [
  "M16 208h224",
  "M36 208v-76a92 92 0 0 1 184 0v76",
  "M128 80a24 24 0 1 0 0 48 24 24 0 0 0 0-48Z",
  "M92 208v-40h72v40",
]);

export const SuburbanTrainIcon = /* @__PURE__ */ createRailIcon("SuburbanTrainIcon", [
  "M82 40h92a32 32 0 0 1 31 25l19 79v32a32 32 0 0 1-32 32H64a32 32 0 0 1-32-32v-32l19-79a32 32 0 0 1 31-25Z",
  "M32 140h192",
  "M112 76h32",
  "M76 174h8",
  "M172 174h8",
  "M84 208l-16 24",
  "M172 208l16 24",
]);

export const TerminusIcon = /* @__PURE__ */ createRailIcon("TerminusIcon", [
  "M216 48v160",
  "M216 88h-32",
  "M216 168h-32",
  "M32 128h112",
  "M108 92l36 36-36 36",
]);

export const TrackIcon = /* @__PURE__ */ createRailIcon("TrackIcon", [
  "M100 32 56 224",
  "M156 32l44 192",
  "M80 64h96",
  "M64 120h128",
  "M48 180h160",
]);

export const TransferIcon = /* @__PURE__ */ createRailIcon("TransferIcon", [
  "M24 72h104",
  "M152 48a24 24 0 1 0 0 48 24 24 0 0 0 0-48Z",
  "M142 94l-28 68",
  "M104 160a24 24 0 1 0 0 48 24 24 0 0 0 0-48Z",
  "M128 184h96",
  "M196 152l32 32-32 32",
]);

export const WorksIcon = /* @__PURE__ */ createRailIcon("WorksIcon", [
  "M112 40h32l44 168H68Z",
  "M98 96h60",
  "M84 152h88",
  "M32 208h192",
]);
