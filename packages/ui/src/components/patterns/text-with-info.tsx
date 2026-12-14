import type { ReactNode } from "react";

/** The ids that name a heading holding `TextWithInfo` by its words alone, without the button's name. */
export function textWithInfoLabel(id: string): string {
  return `${id}-head ${id}-last`;
}

/**
 * A heading's text with its info button in the one fixed slot (DESIGN.md, polish rules of 2026-12-07): right after the
 * last word, the last word and the button bound in one span that never wraps, so the icon never stands alone on a
 * line. Pass `id` and name the heading with `textWithInfoLabel(id)` to keep the button's name out of the heading's.
 */
export function TextWithInfo({
  text,
  id,
  children,
}: {
  text: string;
  id?: string;
  children: ReactNode;
}) {
  const trimmed = text.trimEnd();
  const cut = trimmed.lastIndexOf(" ");
  const head = cut < 0 ? "" : trimmed.slice(0, cut + 1);
  const last = cut < 0 ? trimmed : trimmed.slice(cut + 1);
  return (
    <>
      {head === "" ? null : <span id={id && `${id}-head`}>{head}</span>}
      <span className="whitespace-nowrap">
        <span id={id && `${id}-last`}>{last}</span> {children}
      </span>
    </>
  );
}
