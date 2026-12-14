import { Children, type ReactNode } from "react";

/**
 * Wraps the bare text of a control in a span that trims its line box to the caps (`control-label` in index.css), so the
 * caps sit on the centre of the control and not on a line box rounded to whole pixels. Elements pass through as given.
 */
export function controlLabel(children: ReactNode): ReactNode {
  return Children.map(children, (child) =>
    (typeof child === "string" && child.trim() !== "") || typeof child === "number" ? (
      <span className="control-label">{child}</span>
    ) : (
      child
    ),
  );
}
