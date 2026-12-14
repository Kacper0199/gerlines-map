import { Tabs as TabsPrimitive } from "@base-ui/react/tabs";
import { cn } from "../../lib/cn.ts";

function Tabs({ className, orientation = "horizontal", ...props }: TabsPrimitive.Root.Props) {
  return (
    <TabsPrimitive.Root
      data-slot="tabs"
      data-orientation={orientation}
      orientation={orientation}
      className={cn("flex flex-col gap-2", className)}
      {...props}
    />
  );
}

function TabsList({ className, ...props }: TabsPrimitive.List.Props) {
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      className={cn("-m-1 flex items-center gap-4 overflow-x-auto p-1", className)}
      {...props}
    />
  );
}

/** Tabs of equal width on a track, the chosen one on a thumb that slides to it. */
function TabsSegments({ className, children, ...props }: TabsPrimitive.List.Props) {
  return (
    <TabsPrimitive.List
      data-slot="tabs-segments"
      className={cn(
        "relative isolate grid auto-cols-fr grid-flow-col rounded-pill bg-raised p-0.5",
        className,
      )}
      {...props}
    >
      <TabsPrimitive.Indicator
        renderBeforeHydration
        className="absolute inset-y-0.5 left-0 -z-10 w-(--active-tab-width) translate-x-(--active-tab-left) rounded-pill bg-switch-thumb shadow-thumb transition-[translate] duration-(--gl-duration-switch) ease-out motion-reduce:transition-none"
      />
      {children}
    </TabsPrimitive.List>
  );
}

function TabsSegment({ className, ...props }: TabsPrimitive.Tab.Props) {
  return (
    <TabsPrimitive.Tab
      data-slot="tabs-segment"
      className={cn(
        "type-label focus-ring min-h-target min-w-0 truncate rounded-pill px-3 text-ink-muted transition-colors focus-visible:outline-offset-[-2px]!",
        "hover:text-ink data-active:text-ink aria-disabled:pointer-events-none aria-disabled:opacity-60",
        "forced-colors:data-active:underline forced-colors:data-active:decoration-2 forced-colors:data-active:underline-offset-4",
        className,
      )}
      {...props}
    />
  );
}

function TabsTrigger({ className, ...props }: TabsPrimitive.Tab.Props) {
  return (
    <TabsPrimitive.Tab
      data-slot="tabs-trigger"
      className={cn(
        "type-label focus-ring relative inline-flex min-h-target min-w-target shrink-0 items-center justify-center whitespace-nowrap rounded-md px-2 text-ink-muted transition-colors",
        "hover:text-ink data-active:text-ink",
        "after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-ink after:opacity-0 after:transition-opacity data-active:after:opacity-100",
        "aria-disabled:pointer-events-none aria-disabled:opacity-60 disabled:pointer-events-none disabled:opacity-60",
        className,
      )}
      {...props}
    />
  );
}

function TabsContent({ className, ...props }: TabsPrimitive.Panel.Props) {
  return (
    <TabsPrimitive.Panel
      data-slot="tabs-content"
      className={cn("focus-ring flex-1 text-sm", className)}
      {...props}
    />
  );
}

export { Tabs, TabsContent, TabsList, TabsSegment, TabsSegments, TabsTrigger };
