// @vitest-environment happy-dom
import { changeLocale } from "@gerlines/i18n";
import { TooltipProvider } from "@gerlines/ui";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { initialState, useAppStore } from "../../../state/store.ts";
import { testDetail } from "../test-detail.ts";
import { LiveTrainCard } from "./LiveTrainCard.tsx";

const ID = "6f1c2a7e-6c3b-5d55-9a43-2f6b8e0c1d12";

beforeEach(async () => {
  await changeLocale("en");
  useAppStore.setState(initialState());
});

afterEach(cleanup);

function card(status: number, onNotFound: () => void) {
  const fetch = vi.fn(async () => Response.json({ error: "x" }, { status }));
  render(
    <TooltipProvider>
      <LiveTrainCard
        tripInstanceId={ID}
        phone={false}
        onClose={() => undefined}
        fetch={fetch}
        onNotFound={onNotFound}
      />
    </TooltipProvider>,
  );
}

it("says a train the API never knew is not found and tells the page so", async () => {
  const onNotFound = vi.fn();
  card(404, onNotFound);
  expect(await screen.findByText("Train not found")).toBeTruthy();
  expect(screen.queryByText("This train is no longer in the data.")).toBeNull();
  await vi.waitFor(() => expect(onNotFound).toHaveBeenCalledTimes(1));
});

it("keeps a train whose read failed for a moment: no not found", async () => {
  const onNotFound = vi.fn();
  card(503, onNotFound);
  expect(await screen.findByText("This train could not be loaded.")).toBeTruthy();
  expect(onNotFound).not.toHaveBeenCalled();
});

it("says a train shown earlier in this visit is no longer in the data, also on a new card for it", async () => {
  const id = "6f1c2a7e-6c3b-5d55-9a43-2f6b8e0c1d15";
  const ready = vi.fn(async () =>
    Response.json(testDetail({ tripInstanceId: id }), { status: 200, headers: { etag: '"1"' } }),
  );
  const first = render(
    <TooltipProvider>
      <LiveTrainCard tripInstanceId={id} phone={false} onClose={() => undefined} fetch={ready} />
    </TooltipProvider>,
  );
  await screen.findAllByText(/Train|RE|RB|ICE/);
  await vi.waitFor(() => expect(ready).toHaveBeenCalled());
  await vi.waitFor(() => expect(screen.queryByText("Loading train")).toBeNull());
  first.unmount();
  const onNotFound = vi.fn();
  const gone = vi.fn(async () => Response.json({ error: "not_found" }, { status: 404 }));
  render(
    <TooltipProvider>
      <LiveTrainCard
        tripInstanceId={id}
        phone={false}
        onClose={() => undefined}
        fetch={gone}
        onNotFound={onNotFound}
      />
    </TooltipProvider>,
  );
  expect(await screen.findByText("This train is no longer in the data.")).toBeTruthy();
  expect(onNotFound).not.toHaveBeenCalled();
});
