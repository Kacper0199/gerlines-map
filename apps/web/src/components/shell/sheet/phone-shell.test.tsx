// @vitest-environment happy-dom
import { changeLocale } from "@gerlines/i18n";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePlaybackStore } from "../../../playback/store.ts";
import { resetPanelStore } from "../../../state/panel-store.ts";
import { resetPlaceStore, usePlaceStore } from "../../../state/place-store.ts";
import { useSideStore } from "../../../state/side-store.ts";
import { initialState, useAppStore } from "../../../state/store.ts";
import { HOME_PEEK, PhoneShell, VIEW_PEEK } from "../PhoneShell.tsx";
import { PhoneSheet } from "./PhoneSheet.tsx";

beforeEach(async () => {
  await changeLocale("en", { persist: false });
  useAppStore.setState(initialState());
  resetPanelStore();
  resetPlaceStore();
  usePlaybackStore.setState({ panelOpen: false });
  useSideStore.getState().setSide("explore");
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 503 }));
  vi.stubGlobal("innerHeight", 844);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const sheet = () => document.querySelector("[data-slot=phone-sheet]") as HTMLElement;
const handle = () => document.querySelector("[data-slot=sheet-handle]") as HTMLElement;
const float = () => document.querySelector("[data-slot=phone-float]") as HTMLElement;

function pointer(type: string, y: number, timeStamp: number, target: EventTarget = window) {
  const event = new Event(type, { bubbles: true }) as Event & Record<string, unknown>;
  Object.defineProperties(event, {
    pointerId: { value: 1 },
    button: { value: 0 },
    clientX: { value: 195 },
    clientY: { value: y },
    timeStamp: { value: timeStamp },
  });
  act(() => {
    target.dispatchEvent(event);
  });
}

describe("PhoneShell", () => {
  it("is one sheet at its peek with the switch inside, under the floating search, entries, dock and credits", () => {
    render(<PhoneShell />);
    expect(document.querySelectorAll("[data-slot=phone-sheet]")).toHaveLength(1);
    expect(sheet().getAttribute("data-detent")).toBe("peek");
    expect(sheet().style.height).toBe(`${HOME_PEEK}px`);
    expect(sheet().querySelector("[data-slot=side-switch]")).not.toBeNull();
    expect(sheet().querySelector("[data-slot=now-in-germany]")).not.toBeNull();
    const top = document.querySelector("[data-slot=phone-top]") as HTMLElement;
    expect(top.querySelector("[role=combobox]")).not.toBeNull();
    expect(top.querySelector("nav")?.getAttribute("aria-label")).toBe("Quick entries");
    expect(float().querySelector("[data-slot=time-dock]")).not.toBeNull();
    expect(float().querySelector("[data-slot=attribution]")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Zoom in" })).toBeNull();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  });

  it("puts the sheet right after the search and the entries in page order, before the dock, map buttons and credits", () => {
    render(<PhoneShell />);
    const top = document.querySelector("[data-slot=phone-top]") as HTMLElement;
    const follows = (a: Node, b: Node) =>
      (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    expect(follows(top, sheet())).toBe(true);
    expect(follows(sheet(), float())).toBe(true);
    expect(top.nextElementSibling).toBe(sheet());
  });

  it("steps peek, half, full and back with the handle, named for what a press does", async () => {
    const user = userEvent.setup();
    render(<PhoneShell />);
    expect(handle().getAttribute("aria-label")).toBe("Show more of the panel");
    expect(handle().getAttribute("aria-expanded")).toBe("false");
    await user.click(handle());
    expect(sheet().getAttribute("data-detent")).toBe("half");
    expect(sheet().style.height).toBe("473px");
    expect(handle().getAttribute("aria-label")).toBe("Show at full height");
    await user.click(handle());
    expect(sheet().getAttribute("data-detent")).toBe("full");
    expect(sheet().style.height).toBe("776px");
    expect(handle().getAttribute("aria-label")).toBe("Show less of the panel");
    await user.click(handle());
    expect(sheet().getAttribute("data-detent")).toBe("peek");
  });

  it("steps one detent with the arrow keys on the handle", () => {
    render(<PhoneShell />);
    fireEvent.keyDown(handle(), { key: "ArrowUp" });
    expect(sheet().getAttribute("data-detent")).toBe("half");
    fireEvent.keyDown(handle(), { key: "ArrowDown" });
    fireEvent.keyDown(handle(), { key: "ArrowDown" });
    expect(sheet().getAttribute("data-detent")).toBe("peek");
  });

  it("follows the finger and settles by where and how fast it lets go", () => {
    render(<PhoneShell />);
    sheet().getBoundingClientRect = () => ({ height: HOME_PEEK }) as DOMRect;
    pointer("pointerdown", 700, 1, handle());
    pointer("pointermove", 696, 10);
    expect(sheet().hasAttribute("data-dragging")).toBe(false);
    pointer("pointermove", 600, 200);
    expect(sheet().hasAttribute("data-dragging")).toBe(true);
    expect(sheet().style.height).toBe(`${HOME_PEEK + 100}px`);
    expect(document.documentElement.style.getPropertyValue("--gl-sheet-h")).toBe(
      `${HOME_PEEK + 100}px`,
    );
    pointer("pointermove", 500, 400);
    pointer("pointerup", 500, 700);
    expect(sheet().hasAttribute("data-dragging")).toBe(false);
    expect(sheet().getAttribute("data-detent")).toBe("half");
  });

  it("returns to the height of its detent when a slow drag ends where it began", () => {
    render(<PhoneShell />);
    sheet().getBoundingClientRect = () => ({ height: HOME_PEEK }) as DOMRect;
    pointer("pointerdown", 700, 1, handle());
    pointer("pointermove", 660, 300);
    pointer("pointermove", 690, 900);
    pointer("pointerup", 690, 1500);
    expect(sheet().getAttribute("data-detent")).toBe("peek");
    expect(sheet().style.height).toBe(`${HOME_PEEK}px`);
  });

  it("throws the sheet to the full height on a fast flick upwards and back down on one downwards", () => {
    render(<PhoneShell />);
    sheet().getBoundingClientRect = () => ({ height: HOME_PEEK }) as DOMRect;
    pointer("pointerdown", 700, 500, handle());
    pointer("pointermove", 640, 520);
    pointer("pointermove", 560, 540);
    pointer("pointerup", 520, 550);
    expect(sheet().getAttribute("data-detent")).toBe("full");
    sheet().getBoundingClientRect = () => ({ height: 776 }) as DOMRect;
    pointer("pointerdown", 80, 1000, handle());
    pointer("pointermove", 130, 1020);
    pointer("pointermove", 200, 1040);
    pointer("pointerup", 240, 1050);
    expect(sheet().getAttribute("data-detent")).not.toBe("full");
  });

  it("lets a list that asks for it scroll at the half while it overflows, and drags the sheet from it once it fits", () => {
    const labels = { expand: "Expand", full: "Full", collapse: "Collapse" };
    render(
      <PhoneSheet
        label="Panel"
        labels={labels}
        peek={HOME_PEEK}
        detent="half"
        onDetentChange={() => undefined}
      >
        <div data-sheet-scroll="" data-slot="list">
          <p>Answer</p>
        </div>
      </PhoneSheet>,
    );
    const list = sheet().querySelector("[data-slot=list]") as HTMLElement;
    Object.defineProperties(list, {
      scrollHeight: { configurable: true, value: 800 },
      clientHeight: { configurable: true, value: 233 },
    });
    pointer("pointerdown", 600, 1, list.firstElementChild as HTMLElement);
    pointer("pointermove", 400, 100);
    expect(sheet().hasAttribute("data-dragging")).toBe(false);
    pointer("pointerup", 400, 200);
    Object.defineProperty(list, "scrollHeight", { configurable: true, value: 233 });
    pointer("pointerdown", 600, 300, list);
    pointer("pointermove", 400, 400);
    expect(sheet().hasAttribute("data-dragging")).toBe(true);
    pointer("pointerup", 400, 500);
  });

  it("does not start a drag from the content at full height, where the content scrolls", () => {
    render(<PhoneShell />);
    fireEvent.keyDown(handle(), { key: "ArrowUp" });
    fireEvent.keyDown(handle(), { key: "ArrowUp" });
    const body = sheet().querySelector("[data-slot=now-in-germany]") as HTMLElement;
    pointer("pointerdown", 300, 1, body);
    pointer("pointermove", 500, 100);
    expect(sheet().hasAttribute("data-dragging")).toBe(false);
    pointer("pointerup", 500, 200);
    expect(sheet().getAttribute("data-detent")).toBe("full");
  });

  it("takes what floats above the sheet out of reach under a sheet at full height", () => {
    render(<PhoneShell />);
    expect(float().inert).toBe(false);
    fireEvent.keyDown(handle(), { key: "ArrowUp" });
    fireEvent.keyDown(handle(), { key: "ArrowUp" });
    expect(float().inert).toBe(true);
  });

  it("raises a sheet at its peek to the half for a control that takes the keyboard focus below its edge, and never to the full height", () => {
    render(<PhoneShell />);
    const below = () => {
      const target = sheet().querySelector("[data-slot=sheet-body] button") as HTMLElement;
      const height = Number.parseFloat(sheet().style.height);
      sheet().getBoundingClientRect = () => ({ top: 844 - height, height }) as DOMRect;
      target.getBoundingClientRect = () => ({ top: 900, bottom: 944, height: 44 }) as DOMRect;
      Object.defineProperty(target, "matches", {
        configurable: true,
        value: (selector: string) => selector === ":focus-visible",
      });
      fireEvent.focus(target);
    };
    below();
    expect(sheet().getAttribute("data-detent")).toBe("half");
    below();
    expect(sheet().getAttribute("data-detent")).toBe("half");
    expect(float().inert).toBe(false);
  });

  it("lowers a sheet at the full height to the half on Tab from its last control and hands the focus to the dock", () => {
    render(<PhoneShell />);
    fireEvent.keyDown(handle(), { key: "ArrowUp" });
    fireEvent.keyDown(handle(), { key: "ArrowUp" });
    expect(float().inert).toBe(true);
    const stops = [...sheet().querySelectorAll<HTMLElement>("button, a[href], input")].filter(
      (element) => element.tabIndex >= 0 && !element.closest("[inert]"),
    );
    const last = stops.at(-1) as HTMLElement;
    last.focus();
    const first = stops[0] as HTMLElement;
    fireEvent.keyDown(first, { key: "Tab" });
    expect(sheet().getAttribute("data-detent")).toBe("full");
    fireEvent.keyDown(last, { key: "Tab", shiftKey: true });
    expect(sheet().getAttribute("data-detent")).toBe("full");
    fireEvent.keyDown(last, { key: "Tab" });
    expect(sheet().getAttribute("data-detent")).toBe("half");
    expect(float().inert).toBe(false);
    expect(float().contains(document.activeElement)).toBe(true);
    expect(document.activeElement?.closest("[data-slot=time-dock]")).not.toBeNull();
  });

  it("raises a sheet at its peek to the half when a card opens, with Back and Close in place of the switch, and lowers it again at home", () => {
    render(<PhoneShell />);
    act(() => usePlaceStore.getState().markStationMissing("8000207", "not-found"));
    expect(sheet().getAttribute("data-detent")).toBe("half");
    expect(sheet().querySelector("[data-slot=side-switch]")).toBeNull();
    expect(screen.getByRole("button", { name: "Back to Explore" })).toBeTruthy();
    fireEvent.keyDown(handle(), { key: "ArrowDown" });
    expect(sheet().style.height).toBe(`${VIEW_PEEK}px`);
    fireEvent.keyDown(handle(), { key: "ArrowUp" });
    fireEvent.click(screen.getByRole("button", { name: "Back to Explore" }));
    expect(sheet().getAttribute("data-detent")).toBe("peek");
    expect(sheet().querySelector("[data-slot=side-switch]")).not.toBeNull();
  });

  it("keeps a sheet the visitor raised where it is when a card opens and closes", () => {
    render(<PhoneShell />);
    fireEvent.keyDown(handle(), { key: "ArrowUp" });
    fireEvent.keyDown(handle(), { key: "ArrowUp" });
    act(() => usePlaceStore.getState().markStationMissing("8000207", "not-found"));
    expect(sheet().getAttribute("data-detent")).toBe("full");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(sheet().getAttribute("data-detent")).toBe("full");
  });

  it("lowers the sheet to its peek while the History dock is open and raises it back when it closes", () => {
    render(<PhoneShell />);
    act(() => usePlaceStore.getState().markStationMissing("8000207", "not-found"));
    expect(sheet().getAttribute("data-detent")).toBe("half");
    act(() => usePlaybackStore.setState({ panelOpen: true }));
    expect(sheet().getAttribute("data-detent")).toBe("peek");
    act(() => usePlaybackStore.setState({ panelOpen: false }));
    expect(sheet().getAttribute("data-detent")).toBe("half");
  });

  it("keeps the sheet at its peek when a card opens while the History dock is open, and raises it once the dock shrinks", () => {
    render(<PhoneShell />);
    act(() => usePlaybackStore.setState({ panelOpen: true }));
    act(() => usePlaceStore.getState().markStationMissing("8000207", "not-found"));
    expect(sheet().getAttribute("data-detent")).toBe("peek");
    act(() => usePlaybackStore.setState({ panelOpen: false }));
    expect(sheet().getAttribute("data-detent")).toBe("half");
  });

  it("keeps the History dock slim while a train card is open, so the train stays in the map above the sheet", () => {
    render(<PhoneShell />);
    const dock = () => document.querySelector("[data-slot=time-dock]") as HTMLElement;
    act(() => usePlaybackStore.setState({ panelOpen: true }));
    expect(dock().getAttribute("data-slim")).toBe("false");
    act(() => useAppStore.getState().select("f11c9606-0337-5731-b27e-92f3a0ca129d"));
    expect(dock().getAttribute("data-slim")).toBe("true");
    act(() => useAppStore.getState().select(null));
    expect(dock().getAttribute("data-slim")).toBe("false");
  });

  it("leaves a sheet the visitor moved while the History dock was open where it is", () => {
    render(<PhoneShell />);
    act(() => usePlaceStore.getState().markStationMissing("8000207", "not-found"));
    act(() => usePlaybackStore.setState({ panelOpen: true }));
    fireEvent.keyDown(handle(), { key: "ArrowUp" });
    fireEvent.keyDown(handle(), { key: "ArrowUp" });
    act(() => usePlaybackStore.setState({ panelOpen: false }));
    expect(sheet().getAttribute("data-detent")).toBe("full");
  });

  it("settles where a drag was left when the finger stood still before it lifted", () => {
    render(<PhoneShell />);
    fireEvent.keyDown(handle(), { key: "ArrowUp" });
    fireEvent.keyDown(handle(), { key: "ArrowUp" });
    sheet().getBoundingClientRect = () => ({ height: 776 }) as DOMRect;
    pointer("pointerdown", 68, 0, handle());
    for (let i = 1; i <= 20; i++) pointer("pointermove", 68 + 20 * i, 20 * i);
    pointer("pointerup", 468, 700);
    expect(sheet().getAttribute("data-detent")).toBe("half");
  });

  it("shows the assistant side in the same sheet", () => {
    render(<PhoneShell />);
    act(() => useSideStore.getState().setSide("assistant"));
    expect(sheet().querySelector("[data-slot=side-switch]")).not.toBeNull();
    expect(document.querySelector("[data-slot=chat-panel]")).toBeTruthy();
  });
});
