import { useLocale } from "@gerlines/i18n/react";
import { useTrainCardCopy } from "@gerlines/i18n/train-card";
import type { VehicleIdentity } from "@gerlines/schema";
import { IconButton } from "@gerlines/ui";
import { PauseIcon, PlayIcon } from "@gerlines/ui/icons";
import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from "react";
import { IDENTICAL_BODY_TABLE } from "../../../cars/identical-bodies.ts";
import { useMediaQuery } from "../../../hooks/use-media-query.ts";
import { useAppStore } from "../../../state/store.ts";
import { seriesLabel } from "../card/VehicleBlock.tsx";
import { loadStageAssets } from "./stage-assets.ts";
import { wholeTurn } from "./stage-camera.ts";
import { type StageSubject, type StageTrain, stageNote, stageTrain } from "./stage-model.ts";
import { createStageRenderer, type StageRenderer } from "./stage-renderer.ts";

const START_DEG = 34;
const DEGREES_PER_SECOND = 8;
const DEGREES_PER_PIXEL = 0.5;
const KEY_STEP_DEG = 15;
const LONGEST_STEP_S = 0.1;

type Phase = "loading" | "ready" | "missing";

/**
 * The picture of the stage in the container: one canvas per train and theme, drawn only while it is in sight, at each
 * step of the slow turn or when a drag or a key moved it.
 */
function useStage(subject: StageSubject, turning: boolean) {
  const container = useRef<HTMLDivElement>(null);
  const renderer = useRef<StageRenderer | null>(null);
  const turn = useRef(START_DEG);
  const moving = useRef(turning);
  const [phase, setPhase] = useState<Phase>("loading");
  const [train, setTrain] = useState<StageTrain | null>(null);
  const [seen, setSeen] = useState(false);
  const theme = useAppStore((state) => state.theme);
  const { seriesId, category, typical, units, operatorId, line, day } = subject;
  moving.current = turning;

  useEffect(() => {
    const host = container.current;
    if (!host) return;
    let left = false;
    const canvas = document.createElement("canvas");
    canvas.className = "absolute inset-0 size-full";
    canvas.setAttribute("aria-hidden", "true");
    const fit = () => {
      renderer.current?.resize(host.clientWidth, host.clientHeight, window.devicePixelRatio);
      renderer.current?.draw(turn.current);
    };
    const size = new ResizeObserver(fit);
    const sight = new IntersectionObserver(([entry]) => setSeen(entry?.isIntersecting === true));
    const start = async () => {
      const assets = await loadStageAssets();
      const found = stageTrain(assets.catalog, IDENTICAL_BODY_TABLE, {
        seriesId,
        category,
        typical,
        units,
        operatorId,
        line,
        day,
      });
      if (!found) throw new Error(`no model of ${seriesId ?? category}`);
      const made = await createStageRenderer(canvas, assets, found, theme);
      if (left) {
        made.destroy();
        return;
      }
      renderer.current = made;
      host.append(canvas);
      fit();
      size.observe(host);
      sight.observe(host);
      setTrain(found);
      setPhase("ready");
    };
    setPhase((before) => (before === "ready" ? before : "loading"));
    start().catch(() => {
      if (!left) setPhase("missing");
    });
    return () => {
      left = true;
      size.disconnect();
      sight.disconnect();
      renderer.current?.destroy();
      renderer.current = null;
      canvas.remove();
    };
  }, [seriesId, category, typical, units, operatorId, line, day, theme]);

  useEffect(() => {
    if (!(turning && seen && phase === "ready")) return;
    let last = performance.now();
    let frame = requestAnimationFrame(function step(now) {
      turn.current += Math.min((now - last) / 1000, LONGEST_STEP_S) * DEGREES_PER_SECOND;
      last = now;
      renderer.current?.draw(turn.current);
      frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [turning, seen, phase]);

  return {
    container,
    phase,
    train,
    turn,
    turnBy(degrees: number) {
      turn.current += degrees;
      renderer.current?.draw(turn.current);
    },
  };
}

/**
 * The train's model as GerLines draws it, on a track, turning slowly until somebody takes it: a drag or the arrow keys
 * turn it, the button stops it and starts it again. Under reduced motion it stands still. A guessed series or the
 * generic model of the category says in its caption that it is a typical vehicle. Nothing is shown where the build has
 * no model at all or the browser cannot draw it.
 */
export default function VehicleStage({
  vehicle,
  subject,
}: {
  vehicle: VehicleIdentity | null;
  subject: StageSubject;
}) {
  const card = useTrainCardCopy();
  const locale = useLocale();
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const [wanted, setWanted] = useState(true);
  const [degrees, setDegrees] = useState(START_DEG);
  const turning = wanted && !reduced;
  const { container, phase, train, turn, turnBy } = useStage(subject, turning);
  const dragged = useRef<number | null>(null);
  if (phase === "missing") return null;
  const name = vehicle === null ? card.stageTypicalName : seriesLabel(vehicle, locale);

  const take = () => {
    setWanted(false);
    setDegrees(wholeTurn(turn.current));
  };
  const drag = {
    onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
      dragged.current = event.clientX;
      event.currentTarget.setPointerCapture(event.pointerId);
      take();
    },
    onPointerMove: (event: PointerEvent<HTMLDivElement>) => {
      if (dragged.current === null) return;
      turnBy((dragged.current - event.clientX) * DEGREES_PER_PIXEL);
      dragged.current = event.clientX;
    },
    onPointerUp: () => {
      dragged.current = null;
      take();
    },
    onPointerCancel: () => {
      dragged.current = null;
    },
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const steps: Record<string, number> = {
      ArrowLeft: -KEY_STEP_DEG,
      ArrowDown: -KEY_STEP_DEG,
      ArrowRight: KEY_STEP_DEG,
      ArrowUp: KEY_STEP_DEG,
    };
    const step = steps[event.key];
    if (step === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    turnBy(step);
    take();
  };

  return (
    <figure data-slot="vehicle-stage" data-phase={phase} className="m-0 flex flex-col gap-1.5">
      <div className="relative aspect-[9/4] overflow-hidden rounded-xl bg-raised">
        <div
          ref={container}
          role="slider"
          tabIndex={0}
          aria-label={`${card.stageLabel(name)}. ${card.stageTurn}`}
          aria-valuemin={0}
          aria-valuemax={359}
          aria-valuenow={degrees}
          aria-valuetext={card.stageDegrees(degrees)}
          onKeyDown={onKeyDown}
          {...drag}
          className="focus-ring absolute inset-0 cursor-grab touch-pan-y rounded-xl focus-visible:outline-offset-[-2px]! active:cursor-grabbing"
        />
        {reduced || phase !== "ready" ? null : (
          <div className="absolute right-1 bottom-1">
            <IconButton
              label={wanted ? card.stagePause : card.stagePlay}
              onClick={() => (wanted ? take() : setWanted(true))}
            >
              {wanted ? <PauseIcon aria-hidden="true" /> : <PlayIcon aria-hidden="true" />}
            </IconButton>
          </div>
        )}
      </div>
      <figcaption
        className="type-caption text-ink-muted"
        data-typical={train?.typical ?? subject.typical}
      >
        {stageNote(
          train ?? {
            typical: subject.typical,
            generic: subject.seriesId === null,
            unmodelled: false,
          },
          card,
        )}
        {train && train.shownCars < train.cars
          ? ` ${card.stageCars(train.shownCars, train.cars)}`
          : ""}
      </figcaption>
    </figure>
  );
}
