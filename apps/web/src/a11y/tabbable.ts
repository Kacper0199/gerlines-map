const CANDIDATES =
  "a[href], area[href], button, input, select, textarea, summary, iframe, [tabindex], [contenteditable=true]";

function shown(element: HTMLElement): boolean {
  if (element.closest("[inert], [hidden]")) return false;
  return typeof element.checkVisibility === "function"
    ? element.checkVisibility({ visibilityProperty: true })
    : true;
}

function radioTakesTab(radio: HTMLInputElement, all: readonly HTMLElement[]): boolean {
  if (!radio.name) return true;
  const group = all.filter(
    (other): other is HTMLInputElement =>
      other instanceof HTMLInputElement &&
      other.type === "radio" &&
      other.name === radio.name &&
      other.form === radio.form,
  );
  const checked = group.find((other) => other.checked);
  return checked ? checked === radio : group[0] === radio;
}

/** The elements inside `root` that Tab stops at, in page order: one per radio group, none inert, hidden or disabled. */
export function tabbables(root: Element): HTMLElement[] {
  const all = [...root.querySelectorAll<HTMLElement>(CANDIDATES)].filter(
    (element) => element.tabIndex >= 0 && !element.matches(":disabled") && shown(element),
  );
  return all.filter(
    (element) =>
      !(element instanceof HTMLInputElement && element.type === "radio") ||
      radioTakesTab(element, all),
  );
}

/** True when Tab from `from` would leave `root`: no element inside it that Tab stops at follows `from`. */
export function isLastStop(root: Element, from: Element): boolean {
  return !tabbables(root).some(
    (element) =>
      element !== from &&
      (from.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
  );
}
