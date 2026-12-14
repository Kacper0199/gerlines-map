import { useEffect, useRef } from "react";
import { create } from "zustand";

interface ScreenChanges {
  /** How many screen actions of the assistant changed the map in this visit. */
  readonly count: number;
}

const useChanges = create<ScreenChanges>()(() => ({ count: 0 }));

export function reportScreenChange(): void {
  useChanges.setState(({ count }) => ({ count: count + 1 }));
}

/** Calls `onChange` each time an action of the assistant changed the map, so a sheet over the map can make room. */
export function useScreenChanges(onChange: () => void): void {
  const latest = useRef(onChange);
  useEffect(() => {
    latest.current = onChange;
  });
  useEffect(() => useChanges.subscribe(() => latest.current()), []);
}
