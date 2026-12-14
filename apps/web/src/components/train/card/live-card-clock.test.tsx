// @vitest-environment happy-dom
import { changeLocale } from "@gerlines/i18n";
import { TooltipProvider } from "@gerlines/ui";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { initialState, useAppStore } from "../../../state/store.ts";
import { testDetail } from "../test-detail.ts";
import { LiveTrainCard } from "./LiveTrainCard.tsx";

const DETAIL = testDetail({ tripInstanceId: "6f1c2a7e-6c3b-5d55-9a43-2f6b8e0c1d11" });

beforeEach(async () => {
  await changeLocale("en");
  useAppStore.setState(initialState());
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse("2026-12-11T10:00:00Z"));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("places the train at its answer's instant, not the device's, while the map has no instant", async () => {
  const fetch = vi.fn(
    async () =>
      new Response(JSON.stringify(DETAIL), {
        status: 200,
        headers: { "content-type": "application/json", etag: '"1"' },
      }),
  );
  render(
    <TooltipProvider>
      <LiveTrainCard
        tripInstanceId={DETAIL.tripInstanceId}
        phone={false}
        onClose={() => undefined}
        fetch={fetch}
      />
    </TooltipProvider>,
  );
  expect(await screen.findByText("About 16 min to the next stop")).toBeTruthy();
});
