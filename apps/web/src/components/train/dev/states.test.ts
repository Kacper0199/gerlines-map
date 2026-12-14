import { expect, it } from "vitest";
import { TRAIN_FIXTURES } from "../fixtures/index.ts";
import { buildCardModel, standsAtStation } from "../model.ts";
import { availableStates, nowFor } from "./states.ts";

it("has a state of a train that stands between two stops", () => {
  const spec = availableStates().find(({ name }) => name === "still-between-stops");
  expect(spec?.speedMps).toBe(0);
  const detail = TRAIN_FIXTURES[spec?.fixture ?? ""]?.detail;
  if (!detail) throw new Error("no fixture");
  const { position } = buildCardModel(detail, nowFor(detail));
  expect(position.kind).toBe("between");
  expect(standsAtStation(position)).toBe(false);
});
