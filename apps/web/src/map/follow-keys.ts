const LETTERS: ReadonlySet<string> = new Set(["f", "o", "c", "n"]);
const TYPING =
  "input:not([type=radio]):not([type=checkbox]):not([type=range]), textarea, select, [contenteditable]";
const POPUPS = "[role=dialog], [role=menu], [role=listbox]";

/**
 * The Follow key a press anywhere on the page stands for (F follow, O circle, C behind, N north up), or null: not
 * while the reader types or a popup is open, not with a modifier, not a key held down. The arrows and the zoom keys
 * stay with the map, since lists and fields use them too.
 */
export function pageFollowKey(event: KeyboardEvent): string | null {
  if (event.defaultPrevented || event.repeat) return null;
  if (event.metaKey || event.ctrlKey || event.altKey) return null;
  const key = event.key.length === 1 ? event.key.toLowerCase() : "";
  if (!LETTERS.has(key)) return null;
  const { target } = event;
  if (target instanceof Element && (target.closest(TYPING) || target.closest(POPUPS))) return null;
  return key;
}
