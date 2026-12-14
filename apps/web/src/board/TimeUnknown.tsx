import { useBoardCopy } from "@gerlines/i18n/board";
import { Button, StateMessage } from "@gerlines/ui";
import { useWorldTimeUnknown } from "../state/world-clock.ts";

/** In place of a panel's answer when neither the map nor the API can name the time to ask for. */
export function TimeUnknown({ className }: { className?: string }) {
  const copy = useBoardCopy();
  const { retry } = useWorldTimeUnknown();
  return (
    <StateMessage
      kind="error"
      title={copy.timeUnknown}
      {...(className === undefined ? {} : { className })}
      action={
        <Button variant="secondary" onClick={retry}>
          {copy.retry}
        </Button>
      }
    />
  );
}
