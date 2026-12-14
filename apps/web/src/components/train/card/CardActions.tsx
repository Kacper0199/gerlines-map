import { useCopy } from "@gerlines/i18n/react";
import { Button, cn } from "@gerlines/ui";
import { CheckIcon, FollowIcon, RouteIcon, ShareIcon } from "@gerlines/ui/icons";
import { useEffect, useRef, useState } from "react";
import { FollowViewRow } from "./FollowViewRow.tsx";

export type ShareOutcome = "shared" | "copied" | "failed";

export interface TrainActionHandlers {
  readonly following?: boolean;
  readonly onFollowChange?: (following: boolean) => void;
  readonly onRoute?: () => void;
  readonly onShare?: () => Promise<ShareOutcome>;
}

const FEEDBACK_MS = 2500;

function useShare(onShare: TrainActionHandlers["onShare"]) {
  const [feedback, setFeedback] = useState<ShareOutcome | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  async function share() {
    if (!onShare) {
      return;
    }
    const outcome = await onShare();
    setFeedback(outcome);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setFeedback(null), FEEDBACK_MS);
  }
  return { feedback, share };
}

function ShareStatus({ feedback }: { feedback: ShareOutcome | null }) {
  const train = useCopy().train;
  const failed = feedback === "failed";
  const text = feedback === "copied" ? train.shareCopied : failed ? train.shareFailed : "";
  return (
    <p
      role="status"
      className={cn("type-caption items-center gap-1.5 text-ink", failed ? "flex" : "sr-only")}
    >
      {failed ? <span aria-hidden="true" className="size-1.5 rounded-full bg-error" /> : null}
      {text}
    </p>
  );
}

export function CardActions({
  onMap,
  handlers,
  share: withShare = true,
  className,
}: {
  onMap: boolean;
  handlers: TrainActionHandlers;
  /** A card without a link to share (a train known from the frames only) leaves Share out. */
  share?: boolean;
  className?: string;
}) {
  const train = useCopy().train;
  const { feedback, share } = useShare(handlers.onShare);
  const following = handlers.following ?? false;
  const copied = feedback === "copied";
  return (
    <div data-slot="card-actions" className={cn("flex flex-col gap-1 px-4", className)}>
      <div className="flex gap-2">
        {onMap && handlers.onFollowChange ? (
          <Button
            variant="selection"
            className="min-w-0 flex-1 aria-pressed:bg-selection-active"
            aria-pressed={following}
            onClick={() => handlers.onFollowChange?.(!following)}
          >
            {following ? <CheckIcon aria-hidden="true" /> : <FollowIcon aria-hidden="true" />}
            {train.follow}
          </Button>
        ) : null}
        {onMap && handlers.onRoute ? (
          <Button
            variant="secondary"
            className="min-w-0 flex-1"
            onClick={() => handlers.onRoute?.()}
          >
            <RouteIcon aria-hidden="true" />
            {train.route}
          </Button>
        ) : null}
        {withShare ? (
          <Button variant="secondary" className="min-w-0 flex-1" onClick={() => void share()}>
            {copied ? <CheckIcon aria-hidden="true" /> : <ShareIcon aria-hidden="true" />}
            {copied ? train.shareCopied : train.share}
          </Button>
        ) : null}
      </div>
      {onMap && following && handlers.onFollowChange ? <FollowViewRow /> : null}
      {withShare ? <ShareStatus feedback={feedback} /> : null}
    </div>
  );
}
