// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Wordmark } from "./wordmark.tsx";

afterEach(cleanup);

describe("Wordmark", () => {
  it("is an image named by its label", () => {
    render(<Wordmark label="GerLines" />);
    expect(screen.getByRole("img", { name: "GerLines" })).toBeDefined();
  });

  it("is hidden when no label is given", () => {
    const { container } = render(<Wordmark />);
    expect(container.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("leaves the train out when compact", () => {
    const { container, rerender } = render(<Wordmark />);
    const full = container.querySelectorAll("path").length;
    const width = Number(container.querySelector("svg")?.getAttribute("width"));
    rerender(<Wordmark compact />);
    expect(container.querySelectorAll("path")).toHaveLength(full - 1);
    expect(Number(container.querySelector("svg")?.getAttribute("width"))).toBeLessThan(width);
  });
});
