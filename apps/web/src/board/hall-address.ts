import type { BoardDirection } from "@gerlines/schema/station-board";
import { useEffect, useRef } from "react";
import type { StationView } from "./store.ts";

export const HALL_PARAM = "hall";

/** The direction of a full-screen board the address asks for (`hall=arrivals`), so a wall display can open by a link. */
export function hallFromAddress(search: string): BoardDirection | null {
  const value = new URLSearchParams(search).get(HALL_PARAM);
  return value === "departures" || value === "arrivals" ? value : null;
}

export function withHall(search: string, direction: BoardDirection | null): string {
  const params = new URLSearchParams(search);
  params.delete(HALL_PARAM);
  if (direction !== null) params.set(HALL_PARAM, direction);
  const query = params.toString().replaceAll("%2C", ",");
  return query === "" ? "" : `?${query}`;
}

function write(direction: BoardDirection | null): void {
  const { pathname, search, hash } = window.location;
  if (hallFromAddress(search) === direction) return;
  window.history.replaceState(null, "", `${pathname}${withHall(search, direction)}${hash}`);
}

/**
 * Writes the open full-screen board into the address and takes it out again when it closes. A board that was never
 * open leaves the address alone, so a link that asks for one is still there to be read.
 */
export function useHallAddress(open: boolean, view: StationView): void {
  const direction = open ? (view === "arrivals" ? "arrivals" : "departures") : null;
  const written = useRef(false);
  useEffect(() => {
    if (direction === null && !written.current) return;
    written.current = direction !== null;
    write(direction);
  }, [direction]);
  useEffect(
    () => () => {
      if (written.current) write(null);
      written.current = false;
    },
    [],
  );
}
