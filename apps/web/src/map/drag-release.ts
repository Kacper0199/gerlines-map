export interface DragRelease {
  down(event: PointerEvent): void;
  up(event: PointerEvent): void;
}

/**
 * MapLibre ends a mouse drag only at a mouseup on its canvas container, so a drag let go over a floating panel kept
 * the map moving until the pointer moved again. A mouse press that began on the map and ends anywhere else is handed
 * to the container as its own mouseup, with the pressed button and the point of release.
 */
export function createDragRelease(canvasContainer: HTMLElement): DragRelease {
  let pressed: number | null = null;
  return {
    down(event) {
      if (event.pointerType !== "mouse") return;
      if (event.target instanceof Node && canvasContainer.contains(event.target))
        pressed = event.button;
    },
    up(event) {
      if (event.pointerType !== "mouse" || pressed === null) return;
      const button = pressed;
      pressed = null;
      if (event.target instanceof Node && canvasContainer.contains(event.target)) return;
      canvasContainer.dispatchEvent(
        new MouseEvent("mouseup", {
          button,
          clientX: event.clientX,
          clientY: event.clientY,
          screenX: event.screenX,
          screenY: event.screenY,
          altKey: event.altKey,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          shiftKey: event.shiftKey,
        }),
      );
    },
  };
}
