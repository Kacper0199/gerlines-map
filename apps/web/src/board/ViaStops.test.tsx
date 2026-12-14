// @vitest-environment happy-dom
import { boardCopyFor } from "@gerlines/i18n/board";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ViaStops } from "./ViaStops.tsx";

const LINE = 16;
const ELLIPSIS_WIDTH = 12;
let glyph = 1;

function widthOf(child: Element, boxWidth: number): number {
  if (child.hasAttribute("data-via-none")) return boxWidth;
  return child.hasAttribute("data-via-more")
    ? ELLIPSIS_WIDTH
    : (child.textContent ?? "").length * glyph;
}

/** The top of each child of a one-line flex row that wraps, each child as wide as its text in px, a gap the full width. */
function tops(box: HTMLElement, boxWidth: number): Map<Element, number> {
  const placed = new Map<Element, number>();
  let used = 0;
  let wrapped = false;
  for (const child of box.children) {
    wrapped ||= used + widthOf(child, boxWidth) > boxWidth;
    if (!wrapped) used += widthOf(child, boxWidth);
    placed.set(child, wrapped ? LINE : 0);
  }
  return placed;
}

function layOut(boxWidth: number) {
  return vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    const box = this.closest<HTMLElement>("[data-slot=via-stops]");
    if (box === this) return DOMRect.fromRect({ x: 0, y: 0, width: boxWidth, height: LINE });
    const top = box ? tops(box, boxWidth).get(this) : undefined;
    return DOMRect.fromRect({ x: 0, y: top ?? 0, width: widthOf(this, boxWidth), height: LINE });
  });
}

const en = boardCopyFor("en");
const de = boardCopyFor("de");
const STOPS = ["Köln Messe/Deutz", "Düsseldorf Hbf", "Duisburg Hbf", "Essen Hbf", "Dortmund Hbf"];
const [FIRST, SECOND] = STOPS as [string, string];

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(document, "fonts");
  glyph = 1;
});

function visibleText(): string {
  const box = document.querySelector<HTMLElement>("[data-slot=via-stops]");
  if (!box) return "";
  return [...box.children]
    .filter((child) => child.getBoundingClientRect().y === 0)
    .map((child) => child.textContent)
    .join("");
}

describe("ViaStops", () => {
  it("adds no ellipsis when every name fits, and ends a cut line on a whole name and an ellipsis", () => {
    layOut(500);
    const { unmount } = render(<ViaStops stops={STOPS} copy={en} className="" />);
    expect(document.querySelector("[data-via-more]")).toBeNull();
    unmount();
    layOut(60);
    render(<ViaStops stops={STOPS} copy={en} className="" />);
    expect(document.querySelector("[data-via-more]")?.getBoundingClientRect().y).toBe(0);
    expect(visibleText()).toBe(`${en.via(FIRST)}, ${SECOND} …`);
  });

  it("hides the ellipsis from a screen reader and keeps every cut name in the reading order", () => {
    layOut(60);
    render(<ViaStops stops={STOPS} copy={en} className="" />);
    const box = document.querySelector<HTMLElement>("[data-slot=via-stops]");
    const more = box?.querySelector("[data-via-more]");
    expect(more?.getAttribute("aria-hidden")).toBe("true");
    const read = [...(box?.children ?? [])]
      .filter((child) => child.getAttribute("aria-hidden") !== "true")
      .map((child) => child.textContent)
      .join("");
    expect(read).toBe(`${en.via(FIRST)}, ${STOPS.slice(1).join(", ")}`);
  });

  it("drops one more name when the ellipsis itself would not fit", () => {
    layOut(`${en.via(FIRST)}, ${SECOND}`.length + 4);
    render(<ViaStops stops={STOPS} copy={en} className="" />);
    expect(visibleText()).toBe(`${en.via(FIRST)} …`);
  });

  it("leaves the line empty when not even the first name fits, never a bare via and an ellipsis", () => {
    layOut(en.via(FIRST).length - 2);
    render(<ViaStops stops={STOPS} copy={en} className="" />);
    expect(visibleText()).toBe("");
    expect(document.querySelector("[data-via-more]")).toBeNull();
  });

  it("leaves the line empty when the first name fits but not with the ellipsis after it", () => {
    layOut(en.via(FIRST).length + 4);
    render(<ViaStops stops={STOPS} copy={en} className="" />);
    expect(visibleText()).toBe("");
    expect(document.querySelector("[data-via-more]")).toBeNull();
  });

  it("measures again when the language changes the prefix", () => {
    layOut(`${en.via(FIRST)}, ${SECOND}`.length + ELLIPSIS_WIDTH);
    const { rerender } = render(<ViaStops stops={STOPS} copy={en} className="" />);
    expect(visibleText()).toBe(`${en.via(FIRST)}, ${SECOND} …`);
    rerender(<ViaStops stops={STOPS} copy={de} className="" />);
    expect(visibleText()).toBe(`${de.via(FIRST)} …`);
  });

  it("measures again once the web fonts are loaded", async () => {
    let loaded: () => void = () => {};
    const ready = new Promise<void>((resolve) => {
      loaded = resolve;
    });
    Object.defineProperty(document, "fonts", { configurable: true, value: { ready } });
    layOut(110);
    render(<ViaStops stops={STOPS} copy={en} className="" />);
    expect(document.querySelector("[data-via-more]")).toBeNull();
    glyph = 2;
    await act(async () => {
      loaded();
      await ready;
    });
    expect(document.querySelector("[data-via-more]")?.getBoundingClientRect().y).toBe(0);
  });
});
