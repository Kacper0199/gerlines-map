import { Skeleton, SkeletonRows } from "@gerlines/ui";

/** A drawer opens with this many rows, so it grows by a screen and not by 30 rows at once; More shows the rest. */
export const FIRST_ROWS = 10;
/** A picker row: 52 px and the 1 px hairline under it. */
export const PICKER_ROW_HEIGHT = 53;

/**
 * Picker rows that wait for their data, as many and as high as the rows that replace them, with the room of the More
 * button that follows a full first screen.
 */
export function PickerRows({ label }: { label: string }) {
  return (
    <div className="flex flex-col">
      <SkeletonRows
        rows={FIRST_ROWS}
        rowHeight={PICKER_ROW_HEIGHT}
        label={label}
        className="gap-0"
      />
      <div aria-hidden="true" className="mt-2 h-target" />
    </div>
  );
}

/**
 * A picker before its code has loaded: the field, the order track, the column note and the rows in their final size,
 * so the drawer opens once to its height and the real picker replaces the shape without moving anything.
 */
export function PickerShape({ label, column = false }: { label: string; column?: boolean }) {
  return (
    <div data-slot="picker-shape" className="flex flex-col gap-2">
      <Skeleton className="h-target w-full rounded-lg" />
      <Skeleton className="h-9 w-full rounded-pill" />
      {column ? <div aria-hidden="true" className="h-4" /> : null}
      <PickerRows label={label} />
    </div>
  );
}

/** The lines explorer opens with a section for each of its six categories, four lines in each. */
const LINE_SECTIONS = 6;
const SECTION_ROWS = 4;
/** A line row: two lines of 14 px text in a 56 px row and the hairline under it. */
export const LINE_ROW_HEIGHT = 57;

/** The lines explorer before its code has loaded, in the shape it opens with: field, categories, selects, sections. */
export function LinesShape({ label }: { label: string }) {
  return (
    <div data-slot="lines-shape" role="status" className="flex flex-col gap-2">
      <span className="sr-only">{label}</span>
      <Skeleton className="h-target w-full rounded-lg" />
      <div className="flex h-11 items-center gap-1.5">
        {["w-16", "w-20", "w-24", "w-14"].map((width) => (
          <Skeleton key={width} className={`h-9 ${width} rounded-pill`} />
        ))}
      </div>
      <Skeleton className="h-9 w-full rounded-pill" />
      <div aria-hidden="true" className="h-[21px]" />
      {Array.from({ length: LINE_SECTIONS }, (_, section) => `section-${section}`).map((key) => (
        <div key={key} className="flex flex-col">
          <div className="flex h-target items-center">
            <Skeleton className="h-3 w-24" />
          </div>
          {Array.from({ length: SECTION_ROWS }, (_, row) => `${key}-${row}`).map((rowKey) => (
            <div
              key={rowKey}
              className="flex items-center"
              style={{ height: `${LINE_ROW_HEIGHT}px` }}
            >
              <Skeleton className="h-11 w-full rounded-lg" />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
