import { useAssistantCopy } from "@gerlines/i18n/assistant";
import { Button, Notice } from "@gerlines/ui";
import { ErrorIcon } from "@gerlines/ui/icons";
import { useEffect, useState } from "react";
import { canRetry, failureOf, failureText } from "../chat/errors.ts";

function useCountdown(seconds: number): number {
  const [left, setLeft] = useState(seconds);
  useEffect(() => {
    if (left <= 0) return;
    const timer = setTimeout(() => setLeft(left - 1), 1000);
    return () => clearTimeout(timer);
  }, [left]);
  return left;
}

export function Failure({ error, onRetry }: { error: Error; onRetry: () => void }) {
  const copy = useAssistantCopy();
  const failure = failureOf(error);
  const left = useCountdown(failure.retryAfterSeconds ?? 0);
  return (
    <Notice tone="error" role="alert" icon={<ErrorIcon />}>
      <div className="flex flex-col items-start gap-2">
        <p className="m-0">{failureText(copy, failure.code)}</p>
        {canRetry(failure.code) ? (
          <Button disabled={left > 0} onClick={onRetry}>
            {left > 0 ? copy.retryIn(String(left)) : copy.retry}
          </Button>
        ) : null}
      </div>
    </Notice>
  );
}
