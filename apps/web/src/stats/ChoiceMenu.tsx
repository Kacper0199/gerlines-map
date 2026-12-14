import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@gerlines/ui";
import { ChevronDownIcon } from "@gerlines/ui/icons";

export interface Choice<T extends string> {
  readonly value: T;
  readonly label: string;
}

/**
 * A one-of choice as a raised pill that names the chosen option and opens a menu of all of them (DESIGN.md, one
 * chooser style): two of these share one row under the view switch instead of two rows of pills.
 */
export function ChoiceMenu<T extends string>({
  name,
  value,
  choices,
  onChoose,
  slot,
  placeholder,
  className,
}: {
  /** The accessible name with the chosen option, such as Area: Germany. */
  name: string;
  value: T | null;
  choices: readonly Choice<T>[];
  onChoose: (value: T) => void;
  slot: string;
  /** Shown muted while nothing is chosen yet. */
  placeholder?: string;
  className?: string;
}) {
  const chosen = choices.find((choice) => choice.value === value);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        data-slot={slot}
        aria-label={name}
        className={cn(
          "focus-ring group/choice inline-flex h-target min-w-0 items-center justify-between gap-1.5 rounded-pill bg-raised pr-2.5 pl-3.5 font-semibold text-[13px] text-ink shadow-[inset_0_0_0_1px_var(--gl-control-ring-hover)] press-feedback hover:bg-raised-hover hover:shadow-[inset_0_0_0_1px_var(--gl-ink-muted)] data-popup-open:bg-raised-active",
          className,
        )}
      >
        <span className={cn("min-w-0 truncate", chosen === undefined && "text-ink-muted")}>
          {chosen?.label ?? placeholder}
        </span>
        <ChevronDownIcon
          aria-hidden="true"
          className="size-4 shrink-0 text-ink-muted transition-transform group-data-popup-open/choice:rotate-180 motion-reduce:transition-none"
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent className="min-w-(--anchor-width) [&_[data-slot=dropdown-menu-radio-item]]:text-[14px]">
        <DropdownMenuRadioGroup
          value={value ?? ""}
          onValueChange={(next) => {
            const picked = choices.find((choice) => choice.value === next);
            if (picked) onChoose(picked.value);
          }}
        >
          {choices.map((choice) => (
            <DropdownMenuRadioItem key={choice.value} value={choice.value} closeOnClick>
              {choice.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
