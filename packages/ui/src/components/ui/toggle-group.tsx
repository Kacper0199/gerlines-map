import { Toggle as TogglePrimitive } from "@base-ui/react/toggle";
import { ToggleGroup as ToggleGroupPrimitive } from "@base-ui/react/toggle-group";
import { cn } from "../../lib/cn.ts";
import { controlLabel } from "../../lib/control-label.tsx";
import { toggleVariants } from "./toggle.tsx";

function ToggleGroup({ className, ...props }: ToggleGroupPrimitive.Props) {
  return (
    <ToggleGroupPrimitive
      data-slot="toggle-group"
      className={cn("flex w-fit items-center gap-0.5 rounded-pill bg-raised p-0.5", className)}
      {...props}
    />
  );
}

function ToggleGroupItem({ className, children, ...props }: TogglePrimitive.Props) {
  return (
    <TogglePrimitive
      data-slot="toggle-group-item"
      className={cn(
        toggleVariants(),
        "aria-pressed:bg-switch-thumb aria-pressed:text-ink aria-pressed:shadow-thumb",
        className,
      )}
      {...props}
    >
      {controlLabel(children)}
    </TogglePrimitive>
  );
}

export { ToggleGroup, ToggleGroupItem };
