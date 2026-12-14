import { useLinesCopy } from "@gerlines/i18n/lines";
import { useFormatters } from "@gerlines/i18n/react";
import type { LineProfile, LineTrips } from "@gerlines/schema/line-runs";
import type { LineDetail } from "@gerlines/schema/lines";
import { Button, IconButton, Notice, Skeleton } from "@gerlines/ui";
import { RouteIcon, SwapIcon } from "@gerlines/ui/icons";
import { useEffect, useId, useMemo, useRef } from "react";
import { PanelNavActions, usePanelHosted } from "../components/shell/panel/host.tsx";
import { useEscape } from "../hooks/use-escape.ts";
import { usePanelStore } from "../state/panel-store.ts";
import { AlongLine } from "./AlongLine.tsx";
import { BandControls } from "./BandControls.tsx";
import { type BandSet, bandsOf } from "./bands.ts";
import { lineFrame, lineSide, runsAgainstFirst } from "./camera.ts";
import { LineHead } from "./LineHead.tsx";
import { LineSources, SectionList, Underway } from "./LineLists.tsx";
import { useLineData } from "./line-data.ts";
import type { LinesFailure } from "./lines-client.ts";
import { axisStopsOf, directionAxisOf, runningAt, secondsOfDay } from "./marey.ts";
import { closeLine, NO_HOVER, useLinesStore } from "./store.ts";
import { type AnswerWithRetry, dataOf } from "./use-answer.ts";
import { useWorldNow } from "./use-world.ts";

function failureText(failure: LinesFailure, copy: ReturnType<typeof useLinesCopy>): string {
  if (failure === "not-found") return copy.notFound;
  if (failure === "not-configured") return copy.notConfigured;
  if (failure === "rate-limited") return copy.rateLimited;
  return copy.failed;
}

function Failed({ text, retry }: { text: string; retry: (() => void) | null }) {
  const copy = useLinesCopy();
  return (
    <div className="px-4 py-2">
      <Notice
        tone="error"
        role="alert"
        action={
          retry ? (
            <Button variant="secondary" onClick={retry}>
              {copy.retry}
            </Button>
          ) : undefined
        }
      >
        {text}
      </Notice>
    </div>
  );
}

function Loading({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label} className="flex flex-col gap-3 px-4 py-2">
      <Skeleton className="h-9 w-28" />
      <Skeleton className="h-5 w-64" />
      <Skeleton className="h-16 w-full rounded-2xl" />
      <Skeleton className="h-10 w-full rounded-pill" />
      <Skeleton className="h-64 w-full rounded-lg" />
    </div>
  );
}

function Period({ profile }: { profile: LineProfile }) {
  const copy = useLinesCopy();
  const { day, count } = useFormatters();
  const date = (iso: string) => day(Date.parse(`${iso}T12:00:00Z`));
  return (
    <p className="type-caption m-0 px-4 text-[12px] text-ink-muted">
      {copy.bands.period(
        date(profile.days.from),
        date(profile.days.to),
        count(profile.days.observed),
      )}
    </p>
  );
}

function CappedNote({ trips }: { trips: LineTrips }) {
  const copy = useLinesCopy();
  const { count } = useFormatters();
  if (trips.total <= trips.trips.length) return null;
  return (
    <p className="type-caption m-0 px-4 text-[12px] text-ink-muted">
      {copy.diagram.capped(count(trips.trips.length), count(trips.total))}
    </p>
  );
}

function BandHead({
  bands,
  profile,
  noFigures,
}: {
  bands: BandSet | null;
  profile: AnswerWithRetry<LineProfile>;
  noFigures: boolean;
}) {
  const copy = useLinesCopy();
  const { count } = useFormatters();
  const profileData = dataOf(profile);
  if (noFigures) {
    return (
      <p role="status" data-slot="line-no-figures" className="type-caption m-0 px-4 text-ink-muted">
        {copy.bands.noProfile(count(profileData?.minRuns ?? 0))}
      </p>
    );
  }
  return (
    <>
      <BandControls set={bands} />
      {bands && bands.known < bands.bands.length ? (
        <p data-slot="line-known" className="type-caption m-0 px-4 text-[12px] text-ink-muted">
          {copy.bands.known(count(bands.known), count(bands.bands.length))}{" "}
          {copy.bands.minRuns(count(profileData?.minRuns ?? 0))}
        </p>
      ) : null}
      {profile.status === "failed" && !profileData ? (
        <Failed text={copy.bands.failed} retry={profile.retry} />
      ) : null}
    </>
  );
}

function Runs({
  detail,
  direction,
  trips,
  bands,
  profile,
}: {
  detail: LineDetail;
  direction: LineDetail["directions"][number]["direction"];
  trips: AnswerWithRetry<LineTrips>;
  bands: BandSet | null;
  profile: AnswerWithRetry<LineProfile>;
}) {
  const copy = useLinesCopy();
  const onMap = useLineData((state) => state.onMap);
  const flipped = useLinesStore((state) => state.flipped);
  const mirrored = useMemo(() => {
    const frame = lineFrame(detail);
    return onMap === true && frame !== null && lineSide(frame, flipped).mirrored;
  }, [detail, onMap, flipped]);
  const nowMs = useWorldNow();
  const data = dataOf(trips);
  const stops = useMemo(() => (data ? axisStopsOf(data) : null), [data]);
  const along = useMemo(() => {
    const shown = detail.directions.find((entry) => entry.direction === direction);
    return shown ? directionAxisOf(shown, runsAgainstFirst(detail, direction)) : null;
  }, [detail, direction]);
  const nowS = data && nowMs !== null ? secondsOfDay(data, nowMs) : null;
  const running = useMemo(
    () => (data && nowS !== null ? runningAt(data, Math.floor(nowS / 5) * 5) : []),
    [data, nowS],
  );
  if (!data || !stops) {
    return trips.status === "failed" ? (
      <Failed text={copy.diagram.failed} retry={trips.retry} />
    ) : (
      <div role="status" aria-label={copy.diagram.loading} className="px-4">
        <Skeleton className="h-64 w-full rounded-lg" />
      </div>
    );
  }
  const profileData = dataOf(profile);
  const noFigures = profileData !== undefined && (bands === null || bands.known === 0);
  return (
    <>
      <AlongLine
        stops={along ?? stops}
        bands={noFigures ? null : bands}
        mirrored={mirrored}
        loading={profileData === undefined && profile.status !== "failed"}
        controls={<BandHead bands={bands} profile={profile} noFigures={noFigures} />}
      />
      {profileData && !noFigures ? <Period profile={profileData} /> : null}
      <Underway
        stops={stops}
        running={running}
        nowMs={nowMs}
        placed={onMap !== false && data.axisKind === "measured"}
      />
      <CappedNote trips={data} />
    </>
  );
}

/**
 * The view of one line in the side panel: its head, the bands along it, the runs under way and the sections in words. The map beside it shows the same bands on the track, seen from the side.
 */
export function LineView() {
  const copy = useLinesCopy();
  const hosted = usePanelHosted();
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement | null>(null);
  const direction = useLinesStore((state) => state.direction);
  const metric = useLinesStore((state) => state.metric);
  const detail = useLineData((state) => state.detail);
  const profile = useLineData((state) => state.profile);
  const trips = useLineData((state) => state.trips);
  const onMap = useLineData((state) => state.onMap);
  const detailData = dataOf(detail);
  const profileData = dataOf(profile);
  const loaded = detailData !== undefined;
  useEscape(closeLine);
  useEffect(() => () => useLinesStore.getState().setHover(NO_HOVER), []);
  useEffect(() => {
    if (loaded && !usePanelStore.getState().resumed) heading.current?.focus();
  }, [loaded]);
  const shown =
    detailData?.directions.find((entry) => entry.direction === direction)?.direction ??
    detailData?.directions[0]?.direction ??
    0;
  const bands = useMemo(() => {
    const figures = profileData?.directions.find((entry) => entry.direction === shown);
    return figures ? bandsOf(figures, metric) : null;
  }, [profileData, shown, metric]);
  if (!detailData) {
    return detail.status === "failed" ? (
      <Failed
        text={failureText(detail.failure, copy)}
        retry={detail.failure === "not-found" ? null : detail.retry}
      />
    ) : (
      <Loading label={copy.loading} />
    );
  }
  const actions = (
    <>
      <IconButton
        label={copy.flip}
        variant="secondary"
        disabled={onMap !== true}
        onClick={() => useLinesStore.getState().flip()}
      >
        <SwapIcon size={20} />
      </IconButton>
      <IconButton
        label={copy.frame}
        variant="secondary"
        disabled={onMap !== true}
        onClick={() => useLinesStore.getState().frame()}
      >
        <RouteIcon size={20} />
      </IconButton>
    </>
  );
  const sources = [
    ...(detailData.sources ?? []),
    ...(profileData?.sources ?? []),
    ...(dataOf(trips)?.sources ?? []),
  ];
  return (
    <article
      aria-labelledby={headingId}
      data-slot="line-view"
      className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pb-2"
    >
      <PanelNavActions>{hosted ? actions : null}</PanelNavActions>
      <LineHead
        detail={detailData}
        direction={shown}
        headingRef={heading}
        headingId={headingId}
        actions={hosted ? null : actions}
      />
      {onMap === false ? (
        <div className="px-4">
          <Notice role="status">{copy.bands.noMap}</Notice>
        </div>
      ) : null}
      <Runs detail={detailData} direction={shown} trips={trips} bands={bands} profile={profile} />
      {bands && bands.known > 0 ? <SectionList set={bands} /> : null}
      <LineSources sources={sources} />
    </article>
  );
}
