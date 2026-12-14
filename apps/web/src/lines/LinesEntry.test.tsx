// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetPanelStore, usePanelStore } from "../state/panel-store.ts";
import { LinesHost } from "./LinesEntry.tsx";
import { closeLines, openExplorer, openLine, resetLinesStore, useLinesStore } from "./store.ts";

vi.mock("./LineRuntime.tsx", () => ({ default: () => null }));

const handle = { current: null };

function at(search: string): void {
  window.history.replaceState(null, "", `/${search}`);
}

beforeEach(() => {
  resetPanelStore();
  resetLinesStore();
});
afterEach(() => {
  cleanup();
  at("");
});

describe("the lines views and the address", () => {
  it("opens the line a link names", () => {
    at("?theme=dark&line=re1.ostdeutsche-eisenbahn-gmbh");
    render(<LinesHost handle={handle} />);
    expect(useLinesStore.getState().lineId).toBe("re1.ostdeutsche-eisenbahn-gmbh");
    expect(usePanelStore.getState().active).toBe("line");
  });

  it("opens the explorer a link names", () => {
    at("?lines=1");
    render(<LinesHost handle={handle} />);
    expect(usePanelStore.getState().active).toBe("lines");
  });

  it("opens nothing for a link without them and ignores what is no line id", () => {
    at("?line=..%2Fsecret");
    render(<LinesHost handle={handle} />);
    expect(useLinesStore.getState().lineId).toBeNull();
    expect(usePanelStore.getState().active).toBeNull();
  });

  it("writes what is open into the address and keeps the other parameters", () => {
    at("?theme=dark&map=6.00,51.00000,10.00000");
    render(<LinesHost handle={handle} />);
    act(() => openExplorer());
    expect(window.location.search).toBe("?theme=dark&map=6.00,51.00000,10.00000&lines=1");
    act(() => openLine("s3.s-bahn-hamburg", true));
    expect(window.location.search).toBe(
      "?theme=dark&map=6.00,51.00000,10.00000&line=s3.s-bahn-hamburg",
    );
    act(() => closeLines());
    expect(window.location.search).toBe("?theme=dark&map=6.00,51.00000,10.00000");
  });

  it("keeps the line in the address while a train card covers its view", () => {
    render(<LinesHost handle={handle} />);
    act(() => openLine("s3.s-bahn-hamburg"));
    act(() => usePanelStore.getState().suspend());
    expect(window.location.search).toBe("?line=s3.s-bahn-hamburg");
  });
});
