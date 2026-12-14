// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CloseIcon, DepartureBoardIcon, JourneyIcon, PlatformIcon } from "./index.ts";

afterEach(cleanup);

describe("icon", () => {
  it("is hidden from assistive technology unless it carries a label", () => {
    const { container, rerender } = render(<CloseIcon />);
    expect(container.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    rerender(<PlatformIcon aria-label="Platform" />);
    expect(screen.getByRole("img", { name: "Platform" })).toBeDefined();
  });

  it("draws the weight it is asked for", () => {
    const { container, rerender } = render(<CloseIcon />);
    const regular = container.querySelector("path")?.getAttribute("d");
    rerender(<CloseIcon weight="bold" />);
    expect(container.querySelector("path")?.getAttribute("d")).not.toBe(regular);
  });

  it("tints the area of a duotone glyph, Phosphor and rail alike", () => {
    for (const Icon of [JourneyIcon, DepartureBoardIcon]) {
      const { container, unmount } = render(<Icon weight="duotone" />);
      expect(container.querySelectorAll('path[opacity="0.2"]')).toHaveLength(1);
      unmount();
    }
  });
});
