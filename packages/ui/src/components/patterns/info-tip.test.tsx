// @vitest-environment happy-dom
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { InfoTip } from "./info-tip.tsx";

function Harness() {
  return (
    <div>
      <h3>
        Delay distribution
        <InfoTip label="About the delay distribution" title="Delay distribution">
          The scale is stretched above 15 minutes.
        </InfoTip>
      </h3>
      <button type="button">Elsewhere</button>
    </div>
  );
}

describe("InfoTip", () => {
  it("is a named button that says it opens a dialog and is closed at first", () => {
    render(<Harness />);
    const trigger = screen.getByRole("button", { name: "About the delay distribution" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(trigger.getAttribute("data-slot")).toBe("info-tip-trigger");
    expect(screen.queryByText("The scale is stretched above 15 minutes.")).toBeNull();
  });

  it("opens on press with its title and text, and closes on a second press", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const trigger = screen.getByRole("button", { name: "About the delay distribution" });
    await user.click(trigger);
    const popup = await screen.findByRole("dialog");
    expect(popup.textContent).toContain("Delay distribution");
    expect(popup.textContent).toContain("The scale is stretched above 15 minutes.");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    await user.click(trigger);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("opens from the keyboard and closes on Escape with the focus back on the trigger", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const trigger = screen.getByRole("button", { name: "About the delay distribution" });
    trigger.focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(trigger);
  });

  it("closes when the pointer presses outside", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "About the delay distribution" }));
    await screen.findByRole("dialog");
    await user.click(screen.getByRole("button", { name: "Elsewhere" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});
