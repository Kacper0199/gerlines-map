// @vitest-environment happy-dom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Button } from "../ui/button.tsx";
import { SkeletonRows, StateMessage } from "./state-message.tsx";

describe("StateMessage", () => {
  it("says an empty state politely with one strong line, one muted line and one action", () => {
    render(
      <StateMessage
        kind="empty"
        title="No trains match"
        description="Clear a filter to see more."
        action={<Button>Clear filters</Button>}
      />,
    );
    const status = screen.getByRole("status");
    expect(status.getAttribute("data-kind")).toBe("empty");
    expect(screen.getByText("No trains match").tagName).toBe("P");
    expect(screen.getByText("Clear a filter to see more.")).toBeTruthy();
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(status.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("announces an error as an alert in the error tone", () => {
    render(<StateMessage kind="error" title="Statistics did not load" />);
    const alert = screen.getByRole("alert");
    expect(alert.getAttribute("data-kind")).toBe("error");
    expect(alert.querySelector("[data-slot=state-icon]")?.className).toContain("text-error");
  });

  it("takes a custom icon", () => {
    render(<StateMessage kind="empty" title="Nothing yet" icon={<svg data-testid="own" />} />);
    expect(screen.getByTestId("own")).toBeTruthy();
  });
});

describe("SkeletonRows", () => {
  it("draws the given number of rows of the real row height and names the wait once", () => {
    render(<SkeletonRows rows={4} rowHeight={46} label="Loading departures" />);
    const status = screen.getByRole("status");
    expect(status.textContent).toBe("Loading departures");
    const rows = status.querySelectorAll("[data-slot=skeleton-row]");
    expect(rows).toHaveLength(4);
    expect((rows[0] as HTMLElement).style.height).toBe("46px");
  });
});
