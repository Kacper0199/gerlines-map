import type { TransitLeg } from "@gerlines/schema/journeys";
import type { ComponentType } from "react";
import { TransferChance } from "./TransferChance.tsx";

export type TransferGroup = "long_distance" | "regional" | "sbahn";

const GROUP_OF: Readonly<Partial<Record<TransitLeg["category"], TransferGroup>>> = {
  hsr: "long_distance",
  ld: "long_distance",
  night: "long_distance",
  rfast: "regional",
  reg: "regional",
  sbahn: "sbahn",
};

/** One change as the transfer forecast asks for it: planned whole minutes, the kinds of the two trains, the station. */
export interface TransferQuestion {
  readonly plannedMinutes: number;
  readonly from: TransferGroup;
  readonly to: TransferGroup;
  readonly stopId: string | null;
}

/** The change between two trains as a question, or null for one the forecast does not cover (a bus, two stations). */
export function transferQuestion(arrive: TransitLeg, depart: TransitLeg): TransferQuestion | null {
  const from = GROUP_OF[arrive.category];
  const to = GROUP_OF[depart.category];
  const plannedMinutes = Math.round(
    (Date.parse(depart.scheduledDeparture) - Date.parse(arrive.scheduledArrival)) / 60_000,
  );
  if (!(from && to) || plannedMinutes < 1 || arrive.to.name !== depart.from.name) return null;
  return { plannedMinutes, from, to, stopId: arrive.to.stopId };
}

/**
 * Where the transfer forecast (`GET /api/v1/forecasts/transfer`) joins the change bands: a component that renders the
 * chance of one change, or nothing where its cell may not be shown.
 */
export const TRANSFER_CHANCE_SLOT: { Chance: ComponentType<TransferQuestion> | null } = {
  Chance: TransferChance,
};
