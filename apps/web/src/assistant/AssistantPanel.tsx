import { useCopy } from "@gerlines/i18n/react";
import { useShellWords } from "@gerlines/i18n/shell-words";
import { Button, Skeleton } from "@gerlines/ui";
import {
  Component,
  type ComponentType,
  type LazyExoticComponent,
  lazy,
  type ReactNode,
  Suspense,
  useEffect,
  useState,
} from "react";
import { showExplore, showSearch } from "../a11y/focus.ts";
import { useShortcutsStore } from "../a11y/shortcuts.ts";

type BodyModule = { default: ComponentType };

const CHUNK_FAILURE =
  /dynamically imported module|Importing a module script failed|Failed to fetch|Unable to preload/i;

/**
 * Loads the chat code, and once more when the first try fails to fetch it, as after a new deploy or a dev server that
 * optimised its dependencies again; any other failure is not retried.
 */
export function bodyLoader(load: () => Promise<BodyModule>): () => Promise<BodyModule> {
  return () =>
    load().catch((error: unknown) => {
      if (error instanceof Error && CHUNK_FAILURE.test(error.message)) return load();
      throw error;
    });
}

const loadBody = bodyLoader(() => import("./ui/AssistantBody.tsx"));
const lazyBody = (): LazyExoticComponent<ComponentType> => lazy(loadBody);

const TYPING = "input, textarea, select, [contenteditable=true]";

/** The slash key reaches the search from this side too, before the hidden search field of Explore takes it. */
function useSlashToSearch(): void {
  const enabled = useShortcutsStore((state) => state.enabled);
  useEffect(() => {
    if (!enabled) return;
    const onKey = (event: KeyboardEvent) => {
      const typing = event.target instanceof Element && event.target.closest(TYPING) !== null;
      if (event.key !== "/" || typing || event.metaKey || event.ctrlKey || event.altKey) return;
      event.preventDefault();
      showSearch()?.focus();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [enabled]);
}

function Unavailable({ onRetry }: { onRetry: () => void }) {
  const copy = useShellWords().assistant;
  const { shell } = useCopy();
  return (
    <div role="alert" className="flex flex-col items-start gap-3 p-4">
      <h2 className="type-title m-0">{copy.unreachableTitle}</h2>
      <p className="type-body m-0 text-ink-muted">{copy.unreachableBody}</p>
      <div className="flex flex-wrap gap-2">
        <Button onClick={onRetry}>{copy.retry}</Button>
        <Button variant="quiet" onClick={showExplore}>
          {shell.assistantBack}
        </Button>
      </div>
    </div>
  );
}

class AssistantBoundary extends Component<
  { children: ReactNode; onRetry: () => void },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override render(): ReactNode {
    return this.state.failed ? (
      <Unavailable
        onRetry={() => {
          this.props.onRetry();
          this.setState({ failed: false });
        }}
      />
    ) : (
      this.props.children
    );
  }
}

function Loading() {
  const copy = useShellWords().assistant;
  return (
    <div role="status" aria-label={copy.connecting} className="flex flex-1 flex-col gap-3 p-4">
      <Skeleton className="mt-14 h-6 w-4/5" />
      <Skeleton className="h-4 w-3/5" />
      <span className="flex-1" />
      <Skeleton className="h-13 w-full rounded-pill" />
    </div>
  );
}

/**
 * The AI Assistant side of the panel. It fills the flex column it is mounted in and brings its own scrolling; the chat
 * code loads when the side is first shown, and the conversation lives outside the component, so leaving the side does
 * not stop an answer.
 */
export function AssistantPanel() {
  useSlashToSearch();
  const [AssistantBody, setBody] = useState(lazyBody);
  return (
    <div data-slot="chat-panel" className="relative flex min-h-0 flex-1 flex-col">
      <AssistantBoundary onRetry={() => setBody(() => lazyBody())}>
        <Suspense fallback={<Loading />}>
          <AssistantBody />
        </Suspense>
      </AssistantBoundary>
    </div>
  );
}
