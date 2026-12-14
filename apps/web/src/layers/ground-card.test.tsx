// @vitest-environment happy-dom
import { changeLocale } from "@gerlines/i18n";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScreenPoint } from "./anchor.ts";
import { type GroundAnchor, GroundCard } from "./WarningCard.tsx";

function fakeAnchor(start: ScreenPoint | null) {
  let point = start;
  const listeners = new Set<() => void>();
  const anchor: GroundAnchor = {
    point: () => point,
    watch: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    anchor,
    /** The map drew a frame with the place at this pixel. */
    draw: (next: ScreenPoint | null) => {
      point = next;
      for (const listener of listeners) listener();
    },
    watching: () => listeners.size,
  };
}

function open(anchor: GroundAnchor, onAway = vi.fn(), onClose = vi.fn()) {
  render(
    <GroundCard
      anchor={anchor}
      slot="warning-card"
      heading="Warnings here"
      closeLabel="Close the warnings"
      closeShort="Close"
      onClose={onClose}
      onAway={onAway}
    >
      <li>Gale</li>
    </GroundCard>,
  );
  const card = screen.getByRole("dialog", { name: "Warnings here" });
  const pin = document.querySelector<HTMLElement>("[data-slot=ground-pin]");
  if (!pin) throw new Error("the card drew no pin");
  return { card, pin, onAway, onClose };
}

beforeEach(async () => {
  await changeLocale("en");
  vi.stubGlobal("innerWidth", 1440);
  vi.stubGlobal("innerHeight", 900);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("a card tied to a place on the map", () => {
  it("stands beside the place before the first paint, with the pin on it, and takes the focus", () => {
    const place = fakeAnchor({ x: 600, y: 400 });
    const { card, pin } = open(place.anchor);
    expect(pin.style.translate).toBe("600px 400px");
    expect(card.style.translate).toBe("616px 360px");
    expect(card.dataset.side).toBe("right");
    expect(card.dataset.away).toBe("false");
    expect(document.activeElement).toBe(card);
  });

  it("rides with the place on every frame the map draws", () => {
    const place = fakeAnchor({ x: 600, y: 400 });
    const { card, pin } = open(place.anchor);
    place.draw({ x: 480, y: 460 });
    expect(pin.style.translate).toBe("480px 460px");
    expect(card.style.translate).toBe("496px 420px");
    place.draw({ x: 481, y: 460 });
    expect(card.style.translate).toBe("497px 420px");
  });

  it("hides while the map does not show the place, gives the focus back once, and returns with the place", () => {
    const place = fakeAnchor({ x: 600, y: 400 });
    const { card, pin, onAway } = open(place.anchor);
    place.draw({ x: 600, y: -40 });
    expect(card.dataset.away).toBe("true");
    expect(pin.dataset.away).toBe("true");
    expect(onAway).toHaveBeenCalledTimes(1);
    place.draw(null);
    place.draw({ x: 600, y: -80 });
    expect(onAway).toHaveBeenCalledTimes(1);
    place.draw({ x: 600, y: 300 });
    expect(card.dataset.away).toBe("false");
    expect(card.style.translate).toBe("616px 260px");
  });

  it("does not take the focus from elsewhere when the place leaves", () => {
    const place = fakeAnchor({ x: 600, y: 400 });
    const { onAway } = open(place.anchor);
    (document.activeElement as HTMLElement | null)?.blur();
    place.draw(null);
    expect(onAway).not.toHaveBeenCalled();
  });

  it("starts hidden for a place the map does not show, and stops watching the map when it closes", () => {
    const place = fakeAnchor(null);
    const { card } = open(place.anchor);
    expect(card.dataset.away).toBe("true");
    expect(place.watching()).toBe(1);
    cleanup();
    expect(place.watching()).toBe(0);
  });

  it("stays beside the side panel and above the time dock", () => {
    const panel = document.createElement("div");
    panel.dataset.slot = "side-panel";
    panel.getBoundingClientRect = () => new DOMRect(12, 68, 400, 720);
    const dock = document.createElement("div");
    dock.dataset.slot = "time-dock";
    dock.getBoundingClientRect = () => new DOMRect(690, 808, 410, 52);
    document.body.append(panel, dock);
    try {
      const place = fakeAnchor({ x: 300, y: 880 });
      const { card } = open(place.anchor);
      const [left, top] = card.style.translate.split(" ").map((part) => Number.parseFloat(part));
      expect(left).toBeGreaterThanOrEqual(412 + 12);
      expect(top).toBeLessThanOrEqual(808 - 8 - 12);
    } finally {
      panel.remove();
      dock.remove();
    }
  });

  it("closes on Escape and on its button", async () => {
    const place = fakeAnchor({ x: 600, y: 400 });
    const { card, onClose } = open(place.anchor);
    card.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    screen.getByRole("button", { name: "Close the warnings" }).click();
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
