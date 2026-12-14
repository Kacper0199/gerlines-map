// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDragRelease } from "./drag-release.ts";

function pointer(
  type: string,
  target: EventTarget,
  init: Partial<PointerEventInit> = {},
): PointerEvent {
  const event = new MouseEvent(type, {
    button: 0,
    clientX: 40,
    clientY: 50,
    bubbles: true,
    ...init,
  });
  Object.defineProperty(event, "pointerType", { value: init.pointerType ?? "mouse" });
  Object.defineProperty(event, "target", { value: target });
  return event as PointerEvent;
}

function setup() {
  const canvas = document.createElement("div");
  const map = document.createElement("canvas");
  canvas.append(map);
  const dock = document.createElement("div");
  document.body.append(canvas, dock);
  const ups: MouseEvent[] = [];
  canvas.addEventListener("mouseup", (event) => ups.push(event));
  const windowUps = vi.fn();
  window.addEventListener("mouseup", windowUps);
  return { canvas, map, dock, ups, windowUps, release: createDragRelease(canvas) };
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("createDragRelease", () => {
  it("hands a release over another element to the map as its own mouseup, at the same button and point", () => {
    const { map, dock, ups, windowUps, release } = setup();
    release.down(pointer("pointerdown", map, { button: 2 }));
    release.up(pointer("pointerup", dock, { button: 2, clientX: 300, clientY: 880 }));
    expect(ups).toHaveLength(1);
    expect(ups[0]).toMatchObject({ button: 2, clientX: 300, clientY: 880 });
    expect(windowUps).not.toHaveBeenCalled();
  });

  it("leaves a release over the map to MapLibre", () => {
    const { map, ups, release } = setup();
    release.down(pointer("pointerdown", map));
    release.up(pointer("pointerup", map));
    expect(ups).toHaveLength(0);
  });

  it("hands nothing over for a press that began outside the map", () => {
    const { dock, ups, release } = setup();
    release.down(pointer("pointerdown", dock));
    release.up(pointer("pointerup", dock));
    expect(ups).toHaveLength(0);
  });

  it("hands one release over once, and none for touch or pen", () => {
    const { map, dock, ups, release } = setup();
    release.down(pointer("pointerdown", map));
    release.up(pointer("pointerup", dock));
    release.up(pointer("pointerup", dock));
    release.down(pointer("pointerdown", map, { pointerType: "touch" }));
    release.up(pointer("pointerup", dock, { pointerType: "touch" }));
    release.down(pointer("pointerdown", map, { pointerType: "pen" }));
    release.up(pointer("pointerup", dock, { pointerType: "pen" }));
    expect(ups).toHaveLength(1);
  });

  it("ends a drag whose pointer capture is lost outside the map", () => {
    const { map, dock, ups, release } = setup();
    release.down(pointer("pointerdown", map));
    release.up(pointer("lostpointercapture", dock, { button: -1 }));
    expect(ups).toHaveLength(1);
    expect(ups[0]?.button).toBe(0);
  });
});
