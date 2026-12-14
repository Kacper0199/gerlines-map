// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initialState, useAppStore } from "../../state/store.ts";
import { TRAIN_FIXTURES } from "./fixtures/index.ts";
import { SelectedTrain } from "./SelectedTrain.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SelectedTrain with an id of no train of ours", () => {
  it("shows no card for an id that is neither a frame key nor a trip instance", () => {
    useAppStore.setState({ ...initialState(), selectedId: "20261023_17:32_de-DELFI_1" });

    render(<SelectedTrain phone={false} />);

    expect(screen.queryByRole("article", { name: "Selected train" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Selected train" })).toBeNull();
  });
});

describe("SelectedTrain with a trip instance id", () => {
  const fixture = TRAIN_FIXTURES["ice-delay"];
  if (!fixture) throw new Error("missing the ice-delay fixture");
  const id = fixture.detail.tripInstanceId;

  function serve() {
    const fetch = vi.fn(
      async () =>
        new Response(JSON.stringify(fixture?.detail), {
          status: 200,
          headers: { "content-type": "application/json", etag: '"1"' },
        }),
    );
    vi.stubGlobal("fetch", fetch);
    return fetch;
  }

  it("closes from the loading frame before the card code arrives (runs first, React.lazy caches the module)", () => {
    serve();
    useAppStore.setState({ ...initialState(), selectedId: id });
    render(<SelectedTrain phone />);

    expect(screen.getByRole("region", { name: "Selected train" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close train card" }));

    expect(useAppStore.getState().selectedId).toBeNull();
  });

  it("closes with the Escape key and ignores other keys", () => {
    serve();
    useAppStore.setState({ ...initialState(), selectedId: id });
    render(<SelectedTrain phone={false} />);

    fireEvent.keyDown(window, { key: "a" });
    expect(useAppStore.getState().selectedId).toBe(id);
    fireEvent.keyDown(window, { key: "Escape" });

    expect(useAppStore.getState().selectedId).toBeNull();
  });

  it("ends Follow with the first Escape and keeps the card and the focus, the next Escape closes the card", () => {
    serve();
    useAppStore.setState({ ...initialState(), selectedId: id, following: true });
    render(
      <>
        <button type="button">Follow</button>
        <SelectedTrain phone={false} />
      </>,
    );
    const follow = screen.getByRole("button", { name: "Follow" });
    follow.focus();

    const first = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    window.dispatchEvent(first);

    expect(useAppStore.getState().following).toBe(false);
    expect(useAppStore.getState().selectedId).toBe(id);
    expect(first.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(follow);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(useAppStore.getState().selectedId).toBeNull();
  });

  it("leaves an Escape another layer has used alone, also while following", () => {
    serve();
    useAppStore.setState({ ...initialState(), selectedId: id, following: true });
    render(<SelectedTrain phone={false} />);
    const used = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    used.preventDefault();

    window.dispatchEvent(used);

    expect(useAppStore.getState().following).toBe(true);
    expect(useAppStore.getState().selectedId).toBe(id);
  });

  it("shows the loading frame while the card code loads, then the live card", async () => {
    const fetch = serve();
    useAppStore.setState({ ...initialState(), selectedId: id });

    render(<SelectedTrain phone={false} />);

    expect(screen.getByRole("article", { name: "Selected train" }).getAttribute("aria-label")).toBe(
      "Selected train",
    );
    expect(screen.getByRole("status").textContent).toBe("Loading train");
    expect(screen.getByRole("button", { name: "Close train card" })).toBeTruthy();
    expect(await screen.findByText("Line 42", {}, { timeout: 5000 })).toBeTruthy();
    expect(fetch).toHaveBeenCalledWith(`/api/v1/trains/${id}`, expect.anything());
  });
});

describe("SelectedTrain with a trip the live data no longer or not yet holds", () => {
  const fixture = TRAIN_FIXTURES["ice-delay"];
  if (!fixture) throw new Error("missing the ice-delay fixture");
  const id = "0b7d3c51-2f0e-5a8e-9c41-7d2e6a9f3b20";
  const unknownId = "0b7d3c51-2f0e-5a8e-9c41-7d2e6a9f3b21";
  const detail = { ...fixture.detail, tripInstanceId: id };
  const shownMs = Date.parse("2026-11-13T16:09:42Z");

  function serve(recordedStatus: number) {
    const fetch = vi.fn(async (input: string) => {
      if (!input.includes("?at=")) return Response.json({ error: "not_found" }, { status: 404 });
      return recordedStatus === 200
        ? Response.json(detail, { status: 200, headers: { etag: '"1"' } })
        : Response.json({ error: "not_found" }, { status: recordedStatus });
    });
    vi.stubGlobal("fetch", fetch);
    return fetch;
  }

  function select(selectedId = id) {
    const state = initialState();
    useAppStore.setState({
      ...state,
      selectedId,
      status: { ...state.status, dataTimeMs: shownMs },
    });
  }

  it("opens the train as recorded at the minute the map shows, not as Train not found", {
    timeout: 10_000,
  }, async () => {
    const fetch = serve(200);
    select();
    render(<SelectedTrain phone={false} />);

    expect(await screen.findByText("Line 42", {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByText("Train not found")).toBeNull();
    expect(useAppStore.getState().missingTrain).toBeNull();
    expect(fetch).toHaveBeenCalledWith(
      `/api/v1/trains/${id}?at=${encodeURIComponent("2026-11-13T16:09:00.000Z")}`,
      expect.anything(),
    );
  });

  it("waits for the map's instant when the live miss comes before it, then reads the recorded train", {
    timeout: 10_000,
  }, async () => {
    const fetch = serve(200);
    const pendingId = "0b7d3c51-2f0e-5a8e-9c41-7d2e6a9f3b22";
    fetch.mockImplementation(async (input: string) =>
      input.includes("?at=")
        ? Response.json({ ...detail, tripInstanceId: pendingId }, { status: 200 })
        : Response.json({ error: "not_found" }, { status: 404 }),
    );
    useAppStore.setState({ ...initialState(), selectedId: pendingId });
    render(<SelectedTrain phone={false} />);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1), { timeout: 5000 });
    await act(async () => {
      await fetch.mock.results[0]?.value;
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(useAppStore.getState().missingTrain).toBeNull();
    expect(screen.queryByText("Train not found")).toBeNull();

    act(() => {
      const state = useAppStore.getState();
      useAppStore.setState({ status: { ...state.status, dataTimeMs: shownMs } });
    });

    expect(await screen.findByText("Line 42", {}, { timeout: 5000 })).toBeTruthy();
    expect(useAppStore.getState().missingTrain).toBeNull();
    expect(fetch).toHaveBeenCalledWith(
      `/api/v1/trains/${pendingId}?at=${encodeURIComponent("2026-11-13T16:09:00.000Z")}`,
      expect.anything(),
    );
  });

  it("says Train not found and marks the link when the recorded history does not know it either", {
    timeout: 10_000,
  }, async () => {
    const fetch = serve(404);
    select(unknownId);
    render(<SelectedTrain phone={false} />);

    expect(await screen.findByText("Train not found", {}, { timeout: 5000 })).toBeTruthy();
    await vi.waitFor(() => expect(useAppStore.getState().missingTrain).toBe(unknownId));
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
