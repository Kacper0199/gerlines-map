// @vitest-environment happy-dom
import { changeLocale } from "@gerlines/i18n";
import type { Journey } from "@gerlines/schema/journeys";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FIXTURES } from "./fixtures.ts";
import { JourneyDetail } from "./JourneyDetail.tsx";
import { usePlannerStore } from "./planner-store.ts";

const journey = FIXTURES.bremenHamburg.journeys[0] as Journey;
const initial = usePlannerStore.getState();

beforeEach(async () => {
  await changeLocale("en");
  usePlannerStore.setState(initial, true);
});
afterEach(cleanup);

describe("JourneyDetail", () => {
  it("lets go of the train it pointed at when the details close under the pointer", () => {
    const { container, unmount } = render(<JourneyDetail journey={journey} headed={false} />);
    const train = container.querySelector("[data-slot=journey-train]");
    if (!train) throw new Error("the journey has a train");
    fireEvent.pointerEnter(train);
    expect(usePlannerStore.getState().hoveredLeg).not.toBeNull();
    unmount();
    expect(usePlannerStore.getState().hoveredLeg).toBeNull();
  });
});
