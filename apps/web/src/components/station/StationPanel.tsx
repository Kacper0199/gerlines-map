import { useReachCopy } from "@gerlines/i18n/reach";
import { useCopy } from "@gerlines/i18n/react";
import { useShellWords } from "@gerlines/i18n/shell-words";
import { BottomSheet, Button, cn, IconButton, Skeleton } from "@gerlines/ui";
import {
  ArrowLeftIcon,
  CheckIcon,
  CloseIcon,
  DepartureBoardIcon,
  RouteIcon,
  ShareIcon,
} from "@gerlines/ui/icons";
import {
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { returnToMap } from "../../a11y/focus.ts";
import { hallFromAddress, useHallAddress } from "../../board/hall-address.ts";
import { type StationView, useBoardStore } from "../../board/store.ts";
import { useAutoRetry } from "../../hooks/use-auto-retry.ts";
import { useEscape } from "../../hooks/use-escape.ts";
import { PHONE_QUERY, useMediaQuery } from "../../hooks/use-media-query.ts";
import { journeyStopIdOf } from "../../journeys/planner-address.ts";
import { useReachStore } from "../../reach/store.ts";
import {
  type MissingStation,
  type StationSelection,
  usePlaceStore,
} from "../../state/place-store.ts";
import { useSheetHeight } from "../../stats/sheet-height.ts";
import { loadStation } from "../../url/apply-view.ts";
import { browserApplyStores } from "../../url/store-target.ts";
import { HeldSwap } from "../shell/HeldSwap.tsx";
import { PanelNavActions, StandaloneOnly } from "../shell/panel/host.tsx";
import { Segmented } from "../shell/Segmented.tsx";
import type { ShareOutcome } from "../train/card/CardActions.tsx";
import { browserShareTarget, shareLink } from "../train/card/share.ts";

const BoardView = lazy(() =>
  import("../../board/BoardView.tsx").then(({ BoardView }) => ({ default: BoardView })),
);
const StationSections = lazy(() =>
  import("./StationSections.tsx").then(({ StationSections }) => ({ default: StationSections })),
);
const ReachSection = lazy(() =>
  import("../../reach/ReachSection.tsx").then(({ ReachSection }) => ({ default: ReachSection })),
);
const HallDisplay = lazy(() =>
  import("../../board/hall/HallDisplay.tsx").then(({ HallDisplay }) => ({ default: HallDisplay })),
);

const SHEET_PEEK = 420;
const SHEET_HALF = "62dvh";

function ShareStation({ name }: { name: string }) {
  const copy = useCopy();
  const [outcome, setOutcome] = useState<ShareOutcome | null>(null);
  const said =
    outcome === "failed"
      ? copy.train.shareFailed
      : outcome === "copied"
        ? copy.train.shareCopied
        : "";
  return (
    <>
      <IconButton
        label={copy.search.stationShare}
        variant="secondary"
        tooltip
        tooltipSide="bottom"
        onClick={async () => {
          setOutcome(
            await shareLink(
              window.location.href,
              copy.train.shareTitle(name),
              browserShareTarget(),
            ),
          );
        }}
      >
        {outcome === "copied" ? <CheckIcon aria-hidden="true" /> : <ShareIcon aria-hidden="true" />}
      </IconButton>
      <span role="status" className={outcome === "failed" ? "type-caption text-ink" : "sr-only"}>
        {said}
      </span>
    </>
  );
}

function HallButton() {
  const copy = useShellWords().board;
  const setHall = useBoardStore((state) => state.setHall);
  return (
    <IconButton
      label={copy.hallOpen}
      variant="secondary"
      tooltip
      tooltipSide="bottom"
      data-slot="hall-button"
      onClick={() => setHall(true)}
    >
      <DepartureBoardIcon aria-hidden="true" />
    </IconButton>
  );
}

function CardBody({
  phone,
  title,
  subtitle,
  actions,
  children,
}: {
  phone: boolean;
  title: string;
  subtitle: string | null;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const body = useRef<HTMLDivElement>(null);
  useSheetHeight(body, phone);
  useEffect(() => {
    if (phone || useBoardStore.getState().openedKey !== null) return;
    heading.current?.focus({ preventScroll: true });
  }, [phone]);
  return (
    <div ref={body} className="flex flex-col gap-3 px-4 pb-4">
      <header className="flex items-start gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h2
            ref={heading}
            tabIndex={-1}
            className="type-headline wrap-break-word m-0 text-[24px] outline-none sm:text-[28px]"
          >
            {title}
          </h2>
          {subtitle === null ? null : (
            <p className="m-0 text-[13px] text-ink-muted leading-[1.35]">{subtitle}</p>
          )}
        </div>
        {actions ? <PanelNavActions>{actions}</PanelNavActions> : null}
      </header>
      {children}
    </div>
  );
}

function MissingStationBody({
  missing,
  loading,
  phone,
  retry,
}: {
  missing: MissingStation;
  loading: boolean;
  phone: boolean;
  retry: (id: string) => void;
}) {
  const copy = useCopy();
  const { id, reason } = missing;
  const again = useCallback(() => retry(id), [retry, id]);
  useAutoRetry(loading ? null : { kind: reason }, false, again);
  if (reason === "not-found") {
    return (
      <CardBody
        phone={phone}
        title={copy.search.stationMissing}
        subtitle={copy.search.stationMissingBody}
      >
        {null}
      </CardBody>
    );
  }
  return (
    <CardBody phone={phone} title={copy.search.stationFailed} subtitle={null}>
      <Button variant="secondary" className="self-start" disabled={loading} onClick={again}>
        {loading ? copy.search.stationLoading : copy.search.retry}
      </Button>
    </CardBody>
  );
}

function ReachButton({ station, open }: { station: StationSelection; open: boolean }) {
  const copy = useReachCopy();
  const { open: openReach, close } = useReachStore.getState();
  if (journeyStopIdOf(station) === null) return null;
  return (
    <Button
      variant="secondary"
      data-slot="reach-button"
      className="self-start"
      onClick={() => (open ? close() : openReach(station.id))}
    >
      {open ? <ArrowLeftIcon aria-hidden="true" /> : <RouteIcon aria-hidden="true" />}
      {open ? copy.close : copy.open}
    </Button>
  );
}

function StationBody({ station, phone }: { station: StationSelection; phone: boolean }) {
  const copy = useCopy();
  const board = useShellWords().board;
  const held = useBoardStore((state) => state.stationId === station.id);
  const view = useBoardStore((state) => state.view);
  const hall = useBoardStore((state) => state.hall);
  const narrow = useMediaQuery(PHONE_QUERY) || phone;
  const setView = useBoardStore((state) => state.setView);
  const reaching = useReachStore((state) => state.stationId === station.id);
  const [intent, setIntent] = useState<StationView | null>(null);
  useEffect(
    () => () => {
      const shown = usePlaceStore.getState().station?.id;
      const { stationId, close } = useReachStore.getState();
      if (stationId === station.id && shown !== station.id) close();
    },
    [station.id],
  );
  useLayoutEffect(() => {
    const store = useBoardStore.getState();
    store.enter(station.id);
    const asked = hallFromAddress(window.location.search);
    if (asked !== null) {
      store.setView(asked);
      store.setHall(true);
    }
    return () => useBoardStore.getState().setHall(false);
  }, [station.id]);
  useHallAddress(hall, view);
  const options: { value: StationView; label: string }[] = [
    { value: "departures", label: board.departures },
    { value: "arrivals", label: board.arrivals },
    { value: "station", label: board.about },
  ];
  return (
    <CardBody
      phone={phone}
      title={station.name}
      subtitle={copy.search.trainsToday(station.trainsToday)}
      actions={
        <div className="flex items-center">
          <ShareStation name={station.name} />
          {narrow ? null : <HallButton />}
        </div>
      }
    >
      <ReachButton station={station} open={reaching} />
      <div className={cn("sticky top-0 z-10 -mx-4 bg-surface px-4 py-1", reaching && "hidden")}>
        <Segmented
          value={view}
          onValueChange={setView}
          onOptionIntent={setIntent}
          options={options}
          label={board.views}
        />
      </div>
      {held ? (
        <>
          <HeldSwap
            view={reaching ? "reach" : view}
            warm={reaching ? null : intent}
            fallback={<Skeleton className="h-80 rounded-2xl" />}
            render={(shown) =>
              shown === "reach" ? (
                <ReachSection station={station} />
              ) : shown === "station" ? (
                <StationSections station={station} />
              ) : (
                <BoardView
                  station={station}
                  direction={shown === "arrivals" ? "arrivals" : "departures"}
                />
              )
            }
          />
          {hall && !narrow ? (
            <Suspense fallback={null}>
              <HallDisplay station={station} />
            </Suspense>
          ) : null}
        </>
      ) : null}
    </CardBody>
  );
}

function retryFromBrowser(id: string): void {
  loadStation(id, { fly: true }, browserApplyStores());
}

/**
 * The card of a station picked in search, on the map or named by a link: its departures and arrivals at the instant
 * the map shows, and what is known about the place. A station from a link that did not load says so, with Try again
 * when it may load later.
 */
export function StationPanel({
  phone,
  retry = retryFromBrowser,
}: {
  phone: boolean;
  retry?: (id: string) => void;
}) {
  const copy = useCopy();
  const station = usePlaceStore((state) => state.station);
  const missing = usePlaceStore((state) => state.missingStation);
  const loading = usePlaceStore(
    (state) =>
      state.pendingStationId !== null && state.pendingStationId === state.missingStation?.id,
  );
  const selectStation = usePlaceStore((state) => state.selectStation);
  const close = useCallback(() => {
    selectStation(null);
    returnToMap();
  }, [selectStation]);
  useEscape(close);
  if (station === null && missing === null) return null;
  const body =
    station !== null ? (
      <StationBody station={station} phone={phone} />
    ) : missing !== null ? (
      <MissingStationBody missing={missing} loading={loading} phone={phone} retry={retry} />
    ) : null;
  const closeButton = (
    <IconButton label={copy.search.stationClose} variant="secondary" onClick={close}>
      <CloseIcon aria-hidden="true" />
    </IconButton>
  );
  if (phone) {
    return (
      <BottomSheet
        label={copy.train.station.label}
        expandLabel={copy.card.expand}
        collapseLabel={copy.card.collapse}
        expandable={station !== null}
        peekHeight={SHEET_PEEK}
        halfHeight={SHEET_HALF}
        leading={<span className="type-label text-ink-muted">{copy.train.station.label}</span>}
        trailing={closeButton}
        className="pointer-events-auto z-20"
      >
        {body}
      </BottomSheet>
    );
  }
  return (
    <article
      aria-label={copy.train.station.label}
      className="card-surface card-enter pointer-events-auto flex min-h-0 flex-col overflow-y-auto pt-2"
    >
      <StandaloneOnly>
        <div className="flex min-h-target items-center justify-between gap-2 pl-4 pr-1">
          <span className="type-label text-ink-muted">{copy.train.station.label}</span>
          {closeButton}
        </div>
      </StandaloneOnly>
      {body}
    </article>
  );
}
