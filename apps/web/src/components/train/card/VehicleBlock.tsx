import type { Copy, Locale } from "@gerlines/i18n";
import { useCopy, useLocale } from "@gerlines/i18n/react";
import { useVehicleCopy } from "@gerlines/i18n/vehicle";
import type { TrainPhoto, VehicleIdentity } from "@gerlines/schema";
import { Badge, cn } from "@gerlines/ui";
import type { ReactNode } from "react";
import {
  type BodyTable,
  IDENTICAL_BODY_TABLE,
  relatedBody,
} from "../../../cars/identical-bodies.ts";
import { formatDay } from "../../../stats/format.ts";
import { seriesDisplayName, sourceDisplayName, vehicleFactParts } from "./vehicle-labels.ts";

export function confidenceLabel(confidence: number, copy: Copy["train"]): string {
  if (confidence >= 0.9) {
    return copy.confidence.high;
  }
  return confidence >= 0.6 ? copy.confidence.medium : copy.confidence.low;
}

export function seriesLabel(vehicle: VehicleIdentity, locale: Locale): string {
  const name = seriesDisplayName(vehicle, locale);
  return vehicle.variant ? `${name} ${vehicle.variant}` : name;
}

const CREDIT_LINK = "focus-ring rounded-sm underline decoration-1 underline-offset-2";

export function focusPosition(photo: TrainPhoto): string {
  const percent = (value: number) => `${Math.round(value * 100)}%`;
  return `${percent(photo.focus.x)} ${percent(photo.focus.y)}`;
}

/** The Commons file title as the work's title, without the file extension. */
export function photoTitle(photo: Pick<TrainPhoto, "title">): string {
  return photo.title.replace(/\.(jpe?g|png)$/i, "");
}

export function photoSources(photo: TrainPhoto): string {
  return `${photo.small.url} ${photo.small.width}w, ${photo.large.url} ${photo.large.width}w`;
}

function Photo({ photo, alt, wide }: { photo: TrainPhoto; alt: string; wide: boolean }) {
  const copy = useCopy();
  return (
    <figure className={cn("flex flex-col gap-1", wide ? "w-full" : "w-24 shrink-0")}>
      <img
        src={photo.small.url}
        srcSet={photoSources(photo)}
        sizes={wide ? "(max-width: 480px) 100vw, 380px" : "96px"}
        width={photo.small.width}
        height={photo.small.height}
        alt={alt}
        loading="lazy"
        decoding="async"
        style={{ objectPosition: focusPosition(photo) }}
        className="aspect-[3/2] w-full rounded-md bg-raised object-cover"
      />
      <figcaption className="type-caption break-words text-ink-muted">
        <a href={photo.sourceUrl} className={CREDIT_LINK} target="_blank" rel="noreferrer">
          {photoTitle(photo)}
        </a>
        {`. ${copy.train.photoBy(photo.author)}, `}
        {photo.licenceUrl ? (
          <a
            href={photo.licenceUrl}
            className={cn(CREDIT_LINK, "whitespace-nowrap")}
            target="_blank"
            rel="license noreferrer"
          >
            {photo.licence}
          </a>
        ) : (
          <span className="whitespace-nowrap">{photo.licence}</span>
        )}
        {`. ${copy.photos.cropped}.`}
      </figcaption>
    </figure>
  );
}

function Facts({
  vehicle,
  bodies,
  operator,
}: {
  vehicle: VehicleIdentity;
  bodies: BodyTable;
  operator: string | null;
}) {
  const train = useCopy().train;
  const vehicleCopy = useVehicleCopy();
  const related = relatedBody(vehicle.seriesId, bodies);
  const locale = useLocale();
  const parts = vehicleFactParts(vehicle, locale);
  const source = sourceDisplayName(vehicle, vehicleCopy);
  const confidence = confidenceLabel(vehicle.confidence, train);
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="type-body-strong min-w-0">
          {operator === null
            ? seriesLabel(vehicle, locale)
            : `${seriesLabel(vehicle, locale)}, ${operator}`}
        </span>
        <Badge
          variant="default"
          data-slot="confidence-chip"
          className="h-[22px] rounded-md px-2 font-semibold text-[12px]"
        >
          {confidence}
        </Badge>
      </span>
      {parts.length > 0 ? (
        <span className="num type-data-small text-ink-muted">{parts.join(", ")}</span>
      ) : null}
      {source === null ? null : (
        <span className="type-caption text-ink-muted">{train.vehicleSource(source)}</span>
      )}
      {vehicle.ruleEnded ? (
        <span data-slot="rule-carried" className="type-caption text-ink-muted">
          {vehicleCopy.ruleCarried(formatDay(vehicle.ruleEnded, locale))}
        </span>
      ) : null}
      {related ? (
        <span className="type-caption text-ink-muted">
          {train.vehicleRelatedModel(related.relatedName)}
        </span>
      ) : null}
    </div>
  );
}

export function VehicleBlock({
  vehicle,
  photo,
  wide,
  operator = null,
  stage = null,
  bodies = IDENTICAL_BODY_TABLE,
  pending = false,
}: {
  vehicle: VehicleIdentity | null;
  /** The fleet data has not answered yet, so nothing is said about the vehicle. */
  pending?: boolean;
  photo: TrainPhoto | null;
  wide: boolean;
  /** Named beside the series where the stage shows the model in this operator's livery. */
  operator?: string | null;
  /** The model of the train, between the facts and the photo; a typical vehicle where the series is a guess or unknown. */
  stage?: ReactNode;
  bodies?: BodyTable;
}) {
  const train = useCopy().train;
  const locale = useLocale();
  return (
    <section aria-label={train.vehicle} className="flex flex-col gap-2 border-t px-4 pt-3 pb-3">
      <h3 className="type-label text-ink-muted">{train.vehicle}</h3>
      {vehicle === null ? (
        <>
          <div className="flex flex-col gap-0.5">
            <span className="type-body-strong">
              {pending ? train.vehicleLoading : train.vehicleMissing}
            </span>
            <span className="type-caption text-ink-muted">
              {pending ? train.vehicleLoadingNote : train.vehicleMissingNote}
            </span>
          </div>
          {stage}
        </>
      ) : (
        <div className={cn("flex gap-3", wide ? "flex-col" : "items-start justify-between")}>
          <Facts vehicle={vehicle} bodies={bodies} operator={operator} />
          {stage}
          {photo ? (
            <Photo photo={photo} alt={seriesLabel(vehicle, locale)} wide={wide} />
          ) : (
            <span className="type-caption text-ink-muted">{train.photoMissing}</span>
          )}
        </div>
      )}
    </section>
  );
}
