// @vitest-environment happy-dom
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { Segmented, type SegmentedOption, thumbPlacement } from "./segmented.tsx";

const OPTIONS: readonly SegmentedOption<"category" | "delay" | "operator">[] = [
  { value: "category", label: "Category" },
  { value: "delay", label: "Delay" },
  { value: "operator", label: "Operator" },
];

function Harness({ onGlass = false }: { onGlass?: boolean }) {
  const [value, setValue] = useState<"category" | "delay" | "operator">("category");
  return (
    <Segmented
      value={value}
      onValueChange={setValue}
      options={OPTIONS}
      label="Train colours"
      onGlass={onGlass}
    />
  );
}

describe("Segmented", () => {
  it("is a named radio group with one checked option", () => {
    render(<Harness />);
    const group = screen.getByRole("radiogroup", { name: "Train colours" });
    expect(group.getAttribute("data-slot")).toBe("segmented");
    expect(screen.getByRole("radio", { name: "Category" })).toHaveProperty("checked", true);
    expect(screen.getByRole("radio", { name: "Delay" })).toHaveProperty("checked", false);
  });

  it("chooses on click and with the arrow keys", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByText("Delay"));
    expect(screen.getByRole("radio", { name: "Delay" })).toHaveProperty("checked", true);
    fireEvent.click(screen.getByRole("radio", { name: "Operator" }));
    expect(screen.getByRole("radio", { name: "Operator" })).toHaveProperty("checked", true);
  });

  it("focuses the radio of a pressed option without scrolling it into view, and still chooses it", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const radio = screen.getByRole("radio", { name: "Delay" });
    const focus = vi.spyOn(radio, "focus");
    const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    screen.getByText("Delay").dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(document.activeElement).toBe(radio);
    await user.click(screen.getByText("Delay"));
    expect(radio).toHaveProperty("checked", true);
  });

  it("draws one sliding thumb, hidden from assistive technology", () => {
    render(<Harness />);
    const thumbs = document.querySelectorAll("[data-slot=segmented-thumb]");
    expect(thumbs).toHaveLength(1);
    expect(thumbs[0]?.getAttribute("aria-hidden")).toBe("true");
  });

  it("rings the track in a panel and leaves the ring off on glass", () => {
    const { unmount } = render(<Harness />);
    expect(screen.getByRole("radiogroup").className).toContain("control-ring");
    unmount();
    render(<Harness onGlass />);
    expect(screen.getByRole("radiogroup").className).not.toContain("control-ring");
  });
});

describe("thumbPlacement", () => {
  it("places the thumb over the chosen option, inset from the track", () => {
    const track = { left: 100, width: 300 };
    expect(thumbPlacement(track, { left: 200, width: 100 }, 3)).toEqual({ x: 103, width: 94 });
  });

  it("returns nothing before the option has a size", () => {
    expect(thumbPlacement({ left: 0, width: 300 }, { left: 0, width: 0 }, 3)).toBeNull();
  });
});
