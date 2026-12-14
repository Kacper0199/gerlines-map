import { describe, expect, it, vi } from "vitest";
import { closeOnOtherOverlay, overlayOpened } from "./overlay.ts";

describe("corner overlays", () => {
  it("closes the layers card when the settings open, and leaves it when it opens itself", () => {
    const close = vi.fn();
    const stop = closeOnOtherOverlay("layers", close);
    overlayOpened("layers");
    expect(close).not.toHaveBeenCalled();
    overlayOpened("settings");
    expect(close).toHaveBeenCalledTimes(1);
    stop();
    overlayOpened("language");
    expect(close).toHaveBeenCalledTimes(1);
  });
});
