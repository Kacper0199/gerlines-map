import type { CameraCopy } from "@gerlines/i18n/signature";
import { useSignatureCopy } from "@gerlines/i18n/signature";
import { InfoTip, TextWithInfo } from "@gerlines/ui";
import { useMediaQuery } from "../../../hooks/use-media-query.ts";
import type { FollowView } from "../../../map/follow-controller.ts";
import { FOLLOW_VIEWS } from "../../../signature/follow-policy.ts";
import { chooseFollowView } from "../../../state/follow-choice.ts";
import { useAppStore } from "../../../state/store.ts";
import { Segmented } from "../../shell/Segmented.tsx";

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";
const HOVER_QUERY = "(hover: hover)";
const APPLE = /mac|iphone|ipad/i;

function onApple(): boolean {
  const hints = navigator as Navigator & { userAgentData?: { platform?: string } };
  return APPLE.test(hints.userAgentData?.platform ?? navigator.platform ?? "");
}

/**
 * What steers the camera of Follow, as pairs of what changes and how, for the pointer and the motion at hand: the
 * mouse and the keys where a pointer hovers, two fingers elsewhere, no turning under reduced motion.
 */
function helpRows(
  help: CameraCopy["help"],
  hover: boolean,
  reduced: boolean,
): readonly (readonly [string, string])[] {
  const turning: (readonly [string, string])[] = hover
    ? [
        [help.turn, onApple() ? help.turnMac : help.turnOther],
        [help.views, help.viewsHow],
      ]
    : [[help.turn, help.turnTouch]];
  return [
    [help.distance, hover ? help.distanceHow : help.distanceTouch],
    ...(reduced ? [] : turning),
    [help.end, help.endHow],
  ];
}

/**
 * Under the actions while Follow is on: a short heading that names the camera, the three views as one radio group, and
 * the steering help behind an info button beside the heading. Under reduced motion Follow stays north up, so only the
 * help is left.
 */
export function FollowViewRow() {
  const { camera } = useSignatureCopy();
  const view = useAppStore((state) => state.followView);
  const reduced = useMediaQuery(REDUCED_MOTION_QUERY);
  const hover = useMediaQuery(HOVER_QUERY);
  const help = (align: "start" | "end") => (
    <InfoTip label={camera.helpLabel} side="bottom" align={align}>
      <dl className="m-0 flex flex-col gap-2">
        {helpRows(camera.help, hover, reduced).map(([what, how]) => (
          <div key={what}>
            <dt className="font-semibold text-ink">{what}</dt>
            <dd className="m-0 text-ink-muted">{how}</dd>
          </div>
        ))}
      </dl>
    </InfoTip>
  );
  const options = FOLLOW_VIEWS.map((value: FollowView) => ({ value, label: camera.views[value] }));
  if (reduced) {
    return (
      <div data-slot="follow-view" className="mt-1 flex items-center gap-2">
        <span className="type-caption min-w-0 flex-1 text-ink-muted">
          <TextWithInfo text={camera.helpLabel}>{help("start")}</TextWithInfo>
        </span>
      </div>
    );
  }
  return (
    <div data-slot="follow-view" className="mt-1 flex flex-col gap-1">
      <div className="flex min-h-8 items-center justify-between gap-2">
        <span data-slot="follow-view-heading" className="type-label text-ink-muted">
          {camera.viewLabel}
        </span>
        {help("end")}
      </div>
      <Segmented
        value={view}
        onValueChange={chooseFollowView}
        options={options}
        label={camera.viewLabel}
        className="w-full"
      />
    </div>
  );
}
