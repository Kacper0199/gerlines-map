// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FOLLOW_VIEW_STORAGE_KEY } from "../../../signature/follow-policy.ts";
import { initialState, useAppStore } from "../../../state/store.ts";
import { FollowViewRow } from "./FollowViewRow.tsx";

function media(matches: (query: string) => boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: matches(query),
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}

beforeEach(() => {
  window.localStorage.clear();
  useAppStore.setState(initialState());
  media((query) => query.includes("hover: hover"));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("FollowViewRow", () => {
  it("offers the three views as one radio group, with the view of the Follow that is on chosen", () => {
    useAppStore.setState({ selectedId: "live:5", following: true, followView: "north" });
    render(<FollowViewRow />);
    const group = screen.getByRole("radiogroup", { name: "Camera view" });
    const options = within(group).getAllByRole("radio");
    expect(options.map((option) => option.parentElement?.textContent)).toEqual([
      "Behind",
      "Around",
      "North up",
    ]);
    expect(
      (within(group).getByRole("radio", { name: "North up" }) as HTMLInputElement).checked,
    ).toBe(true);
  });

  it("shows the view picked and keeps it as the reader's choice for the next Follow", () => {
    useAppStore.setState({ selectedId: "live:5", following: true });
    render(<FollowViewRow />);
    fireEvent.click(screen.getByRole("radio", { name: "Around" }));
    expect(useAppStore.getState()).toMatchObject({
      followView: "around",
      followViewChoice: "around",
    });
    expect(window.localStorage.getItem(FOLLOW_VIEW_STORAGE_KEY)).toBe("around");
  });

  it("opens the steering help from an info button instead of printing it", () => {
    render(<FollowViewRow />);
    expect(screen.queryByText("Turn and tilt")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "How to steer the camera" }));
    expect(screen.getByText("Scroll or pinch")).toBeTruthy();
    expect(screen.getByText("Turn and tilt")).toBeTruthy();
    expect(screen.getByText("O circles, C goes back behind, N turns north up")).toBeTruthy();
    expect(screen.getByText("Drag the map")).toBeTruthy();
  });

  it("says all of it in about thirty words", () => {
    render(<FollowViewRow />);
    fireEvent.click(screen.getByRole("button", { name: "How to steer the camera" }));
    const words = document.querySelector("dl")?.textContent?.split(/\s+/).filter(Boolean) ?? [];
    expect(words.length).toBeLessThanOrEqual(36);
  });

  it("names the modifier of the platform", () => {
    vi.stubGlobal("navigator", { platform: "MacIntel" });
    render(<FollowViewRow />);
    fireEvent.click(screen.getByRole("button", { name: "How to steer the camera" }));
    expect(screen.getByText(/^Drag with Command or the right button/)).toBeTruthy();
    cleanup();
    vi.stubGlobal("navigator", { platform: "Win32" });
    render(<FollowViewRow />);
    fireEvent.click(screen.getByRole("button", { name: "How to steer the camera" }));
    expect(screen.getByText(/^Drag with Ctrl or the right button/)).toBeTruthy();
  });

  it("leaves keys and mouse out of the help where there is no pointer that hovers", () => {
    media(() => false);
    render(<FollowViewRow />);
    fireEvent.click(screen.getByRole("button", { name: "How to steer the camera" }));
    expect(screen.getByText("Pinch")).toBeTruthy();
    expect(screen.getByText("Twist two fingers. Move both up or down to tilt.")).toBeTruthy();
    expect(screen.queryByText("Views")).toBeNull();
    expect(screen.queryByText(/Ctrl|Command/)).toBeNull();
  });

  it("offers no views under reduced motion, where Follow stays north up, only the help", () => {
    media((query) => query.includes("reduced-motion") || query.includes("hover: hover"));
    render(<FollowViewRow />);
    expect(screen.queryByRole("radiogroup")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "How to steer the camera" }));
    expect(screen.getByText("Distance")).toBeTruthy();
    expect(screen.queryByText("Turn and tilt")).toBeNull();
  });
});
