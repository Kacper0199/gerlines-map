import { useAssistantCopy } from "@gerlines/i18n/assistant";
import { useLocale } from "@gerlines/i18n/react";
import { cn } from "@gerlines/ui";
import { CheckIcon, ChevronDownIcon, ErrorIcon, SpinnerIcon } from "@gerlines/ui/icons";
import { useId, useState } from "react";
import { currentStep, type Step } from "../chat/answer.ts";

function seconds(ms: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(ms / 1000);
}

function StepIcon({ state }: { state: Step["state"] }) {
  if (state === "running") return <SpinnerIcon size={14} className="animate-spin" />;
  if (state === "failed") return <ErrorIcon size={14} />;
  return <CheckIcon size={14} />;
}

/**
 * The work behind an answer on one line of constant height: the step that runs now, then how long it took. Pressing it
 * lists every step. The line never changes its height, so the answer below never moves.
 */
export function StepTrace({
  steps,
  working,
  totalMs,
}: {
  steps: readonly Step[];
  working: boolean;
  totalMs: number | null;
}) {
  const copy = useAssistantCopy();
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const list = useId();
  const label = working
    ? (currentStep(steps)?.label ?? copy.working)
    : totalMs === null
      ? copy.stepsDoneUntimed
      : copy.stepsDone(seconds(totalMs, locale));
  return (
    <div className="flex flex-col">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={list}
        disabled={steps.length === 0}
        onClick={() => setOpen(!open)}
        className="focus-ring -mx-1 flex h-7 max-w-full items-center gap-2 self-start rounded-md px-1 text-[13px] text-ink-muted transition-colors enabled:hover:text-ink"
      >
        {working ? <SpinnerIcon size={14} className="shrink-0 animate-spin" /> : null}
        <span
          key={label}
          data-slot="chat-step-label"
          className={cn(
            "min-w-0 truncate transition-opacity duration-200 starting:opacity-0",
            working && "motion-safe:animate-pulse",
          )}
        >
          {label}
        </span>
        {steps.length === 0 ? null : (
          <ChevronDownIcon
            size={12}
            className={cn("shrink-0 transition-transform", open && "rotate-180")}
          />
        )}
      </button>
      <ol
        id={list}
        hidden={!open}
        className="m-0 mt-1 flex list-none flex-col gap-1.5 border-hairline border-l pl-3 text-[13px] text-ink-muted"
      >
        {steps.map((step) => (
          <li key={step.id} className="flex items-start gap-2 leading-[1.35]">
            <span className="mt-0.5 shrink-0">
              <StepIcon state={step.state} />
            </span>
            <span className="min-w-0 flex-1">
              {step.label}
              {step.state === "failed" ? <span>, {copy.stepFailed}</span> : null}
            </span>
            {step.ms === null ? null : (
              <span className="num shrink-0 text-[12px]">{seconds(step.ms, locale)} s</span>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}
