// @vitest-environment happy-dom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Segmented } from "../components/patterns/segmented.tsx";
import { Badge } from "../components/ui/badge.tsx";
import { Button } from "../components/ui/button.tsx";
import { Toggle } from "../components/ui/toggle.tsx";
import { ToggleGroup, ToggleGroupItem } from "../components/ui/toggle-group.tsx";
import { controlLabel } from "./control-label.tsx";

function labels(root: HTMLElement): string[] {
  return [...root.querySelectorAll(".control-label")].map((node) => node.textContent ?? "");
}

describe("controlLabel", () => {
  it("wraps bare text and numbers and passes elements and blank space through", () => {
    const { container } = render(
      <div>{controlLabel(["Follow", " ", <svg key="icon" data-icon="" />, 12])}</div>,
    );
    expect(labels(container)).toEqual(["Follow", "12"]);
    expect(container.querySelector("[data-icon]")?.parentElement?.tagName).toBe("DIV");
  });

  it("is the label of every button, badge, toggle and segmented option", () => {
    const { container } = render(
      <div>
        <Button>Follow</Button>
        <Badge>RE 7</Badge>
        <Toggle>Map</Toggle>
        <ToggleGroup>
          <ToggleGroupItem value="en">EN</ToggleGroupItem>
        </ToggleGroup>
        <Segmented
          label="Train colours"
          value="type"
          onValueChange={() => {}}
          options={[{ value: "type", label: "Type" }]}
        />
      </div>,
    );
    expect(labels(container)).toEqual(["Follow", "RE 7", "Map", "EN", "Type"]);
    expect(screen.getByRole("button", { name: "Follow" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Type" })).toBeTruthy();
  });
});
