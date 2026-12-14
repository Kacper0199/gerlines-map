import type { TrainCategory, VehicleIdentity } from "@gerlines/schema";
import { type CarCatalog, type CarModel, MAX_COUPLED_UNITS } from "../../../cars/catalog.ts";
import { type BodyTable, bodyOf } from "../../../cars/identical-body-rules.ts";
import { NEUTRAL_ROW } from "../../../cars/livery.ts";

/** From this confidence the card calls an identity medium or high; below it the series is one of several. */
export const IDENTIFIED_FROM = 0.6;
/** The stage shows the cars from the front that fit this length, so a 350 m train is not a thin line. */
export const STAGE_LENGTH_M = 72;

/**
 * Whether the series of the train is known well enough to show its model as this train's: observed, or named by a
 * rule that leaves one series. The fleet's most common series (L3) and the generic model of a category (L4) are
 * guesses, shown as a typical vehicle.
 */
export function isIdentified(
  vehicle: Pick<VehicleIdentity, "layer" | "confidence"> | null,
): boolean {
  if (vehicle === null || vehicle.layer === "L3" || vehicle.layer === "L4") return false;
  return vehicle.confidence >= IDENTIFIED_FROM;
}

/** A mesh on the stage: metres along the track from the nose (x falls towards the tail) and its direction. */
export interface StagePart {
  readonly mesh: string;
  readonly x: number;
  readonly reversed: boolean;
}

export interface StageTrain {
  readonly parts: readonly StagePart[];
  /** The model is a typical vehicle, not one identified for this train: a guessed series or a generic model. */
  readonly typical: boolean;
  /** The model is the generic one of a kind of train, not of a series. */
  readonly generic: boolean;
  /** The train's series is named but the build has no model of it, so the generic one stands in. */
  readonly unmodelled: boolean;
  readonly liveryRow: number;
  readonly lengthM: number;
  readonly shownCars: number;
  readonly cars: number;
}

export interface StageSubject {
  /** The series or the generic model the fleet rules name; null where they name none. */
  readonly seriesId: string | null;
  readonly category: TrainCategory;
  /** The series is a guess (the operator's usual series, a generic model, a low confidence) or not known. */
  readonly typical: boolean;
  readonly units: number | null;
  readonly operatorId: string | null;
  readonly line: string | null;
  /** The service day, which chooses the livery. */
  readonly day: string;
}

/**
 * The generic model the stage draws for a train of a category whose series the forge has no model of, the same as
 * the category rules of the fleet; none for a bus, which is not a train.
 */
export const STAGE_MODEL_OF: Readonly<Record<TrainCategory, string | null>> = {
  hsr: "generic-hsr",
  ld: "generic-ld",
  night: "generic-ld",
  rfast: "generic-reg-dd",
  reg: "generic-reg-emu",
  sbahn: "generic-sbahn",
  urban: "generic-sbahn",
  bus: null,
  other: "generic-reg-emu",
};

function carCentre({ consist }: CarModel, car: number): number {
  const front = consist.bogieOffsets[consist.carFront[car] as number] as number;
  const rear = consist.bogieOffsets[consist.carRear[car] as number] as number;
  return front + (consist.carCentreFraction[car] as number) * (rear - front);
}

/** The ends of each car behind the nose: half way between the centres of neighbours, the train's end for the last. */
function carEnds(model: CarModel): number[] {
  const { consist } = model;
  return Array.from({ length: consist.carCount }, (_, car) =>
    car === consist.carCount - 1
      ? consist.length
      : (carCentre(model, car) + carCentre(model, car + 1)) / 2,
  );
}

/** The model of the series, or of the one whose body is identical to it, with its units; null without either. */
function seriesModel(
  catalog: CarCatalog,
  bodies: BodyTable,
  { seriesId, units }: StageSubject,
): { readonly model: CarModel; readonly own: boolean } | null {
  if (seriesId === null) return null;
  const own = catalog.bySeries.get(seriesId);
  const related = own ? undefined : bodyOf(bodies, seriesId);
  const variants = own ?? (related && catalog.bySeries.get(related.relatedSeriesId));
  const model = variants?.[Math.min(Math.max(units ?? 1, 1), MAX_COUPLED_UNITS) - 1];
  return model ? { model, own: own !== undefined } : null;
}

/** The generic model a category rule named as the series, else the one of the category. */
function genericModel(catalog: CarCatalog, { seriesId, category }: StageSubject): CarModel | null {
  const id = STAGE_MODEL_OF[category];
  if (id === null) return null;
  const named = seriesId === null ? undefined : catalog.models.get(seriesId);
  if (named?.generic) return named;
  return catalog.models.get(id) ?? null;
}

/** What the caption says of the model: this train's series, a typical series of the service, or a typical kind. */
export function stageNote(
  train: Pick<StageTrain, "typical" | "generic" | "unmodelled">,
  card: {
    readonly stageNote: string;
    readonly stageTypicalSeries: string;
    readonly stageTypicalKind: string;
    readonly stageTypicalUnmodelled: string;
  },
): string {
  if (train.unmodelled) return card.stageTypicalUnmodelled;
  if (!train.typical) return card.stageNote;
  return train.generic ? card.stageTypicalKind : card.stageTypicalSeries;
}

/**
 * The model of the train on a straight track, cut behind the last car that fits the stage: the model of its series or
 * of the one whose body is identical to it, else the generic model of its category, which is always typical; null for
 * a bus or when the build lacks every one of them.
 */
export function stageTrain(
  catalog: CarCatalog,
  bodies: BodyTable,
  subject: StageSubject,
  maxLengthM = STAGE_LENGTH_M,
): StageTrain | null {
  const series = seriesModel(catalog, bodies, subject);
  const model = series?.model ?? genericModel(catalog, subject);
  if (!model) return null;
  const ends = carEnds(model);
  const shownCars = Math.max(1, ends.filter((end) => end <= maxLengthM).length);
  const lastPivot = model.consist.carRear[shownCars - 1] as number;
  const row =
    series === null
      ? null
      : catalog.liveries.rowFor(
          { series: subject.seriesId, operator: subject.operatorId, line: subject.line },
          subject.day,
        );
  return {
    parts: [
      ...model.cars.slice(0, shownCars).map((car, index) => ({
        mesh: model.carMeshes[index] as string,
        x: -carCentre(model, index),
        reversed: car.reversed,
      })),
      ...model.pivotMeshes.slice(0, lastPivot + 1).map((mesh, index) => ({
        mesh,
        x: -(model.consist.bogieOffsets[index] as number),
        reversed: false,
      })),
    ],
    typical: subject.typical || series === null,
    generic: series === null,
    unmodelled:
      series === null &&
      subject.seriesId !== null &&
      catalog.models.get(subject.seriesId)?.generic !== true,
    liveryRow: row ?? (series === null || series.own ? model.liveryRow : NEUTRAL_ROW),
    lengthM: ends[shownCars - 1] as number,
    shownCars,
    cars: model.consist.carCount,
  };
}
