import { useCopy } from "@gerlines/i18n/react";
import { Button, cn } from "@gerlines/ui";
import { useEffect } from "react";
import { useBaseMap } from "../../map/base-map-watch.ts";

export const BASE_MAP_RETRY_MS = 30_000;

/** Says once that the ground of the map is missing while its tiles do not come, and asks for them again by itself. */
export function BaseMapNotice({ className }: { className?: string }) {
  const { map, search } = useCopy();
  const missing = useBaseMap((state) => state.missing);
  const failures = useBaseMap((state) => state.failures);
  const retry = useBaseMap((state) => state.retry);
  useEffect(() => {
    if (!missing) return;
    void failures;
    const timer = setInterval(retry, BASE_MAP_RETRY_MS);
    return () => clearInterval(timer);
  }, [missing, failures, retry]);
  if (!missing) return null;
  return (
    <div
      role="status"
      data-slot="base-map-notice"
      className={cn(
        "float-surface pointer-events-auto flex items-center gap-3 rounded-2xl py-1.5 pr-1.5 pl-4",
        className,
      )}
    >
      <p className="type-label m-0 text-ink">{map.baseMissing}</p>
      <Button variant="secondary" onClick={retry} className="shrink-0">
        {search.retry}
      </Button>
    </div>
  );
}
