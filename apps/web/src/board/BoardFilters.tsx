import { type BoardCopy, useBoardCopy } from "@gerlines/i18n/board";
import type { StationBoardRow } from "@gerlines/schema/station-board";
import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@gerlines/ui";
import { ChevronDownIcon } from "@gerlines/ui/icons";
import { BOARD_GROUPS, type BoardGroup, groupsIn, tracksOf } from "./model.ts";
import { useBoardStore } from "./store.ts";

const CHIP =
  "focus-ring control-ring press-feedback inline-flex h-10 shrink-0 items-center rounded-pill bg-raised px-3 font-semibold text-[13px] text-ink-muted transition-colors hover:bg-raised-hover hover:text-ink max-sm:h-target";

const ALL_TRACKS = "all";

export const groupName = (group: BoardGroup, copy: BoardCopy): string =>
  ({
    long: copy.groupLong,
    regional: copy.groupRegional,
    sbahn: copy.groupSbahn,
    other: copy.groupOther,
  })[group];

/**
 * Chips for the kinds of train the board holds and a choice of the platform. A station with one kind and one platform
 * has nothing to filter, so nothing is drawn.
 */
export function BoardFilters({ rows }: { rows: readonly StationBoardRow[] }) {
  const copy = useBoardCopy();
  const filter = useBoardStore((state) => state.filter);
  const toggleGroup = useBoardStore((state) => state.toggleGroup);
  const setTrack = useBoardStore((state) => state.setTrack);
  const present = groupsIn(rows);
  const groups = BOARD_GROUPS.filter(
    (group) => present.includes(group) || filter.groups.includes(group),
  );
  const tracks = tracksOf(rows);
  if (filter.track !== null && !tracks.includes(filter.track)) tracks.push(filter.track);
  if (groups.length < 2 && tracks.length < 2) return null;
  return (
    <fieldset className="m-0 flex min-w-0 flex-wrap gap-1.5 border-0 p-0 py-1">
      <legend className="sr-only">{copy.filter}</legend>
      {groups.length < 2
        ? null
        : groups.map((group) => (
            <button
              key={group}
              type="button"
              aria-pressed={filter.groups.includes(group)}
              onClick={() => toggleGroup(group)}
              className={cn(CHIP, "aria-pressed:bg-ink aria-pressed:text-on-ink")}
            >
              {groupName(group, copy)}
            </button>
          ))}
      {tracks.length < 2 ? null : (
        <DropdownMenu>
          <DropdownMenuTrigger
            data-slot="board-track"
            aria-label={`${copy.colPlatform}, ${filter.track === null ? copy.trackAll : copy.track(filter.track)}`}
            className={cn(
              CHIP,
              "group/track gap-1 pr-2.5 data-popup-open:bg-raised-active",
              filter.track !== null && "bg-ink text-on-ink hover:bg-ink hover:text-on-ink",
            )}
          >
            {filter.track === null ? copy.colPlatform : copy.track(filter.track)}
            <ChevronDownIcon
              aria-hidden="true"
              size={14}
              className="transition-transform group-data-popup-open/track:rotate-180 motion-reduce:transition-none"
            />
          </DropdownMenuTrigger>
          <DropdownMenuContent className="max-h-[min(60vh,420px)] min-w-44 overflow-y-auto">
            <DropdownMenuRadioGroup
              value={filter.track ?? ALL_TRACKS}
              onValueChange={(next) => {
                if (next === ALL_TRACKS) setTrack(null);
                else if (typeof next === "string" && tracks.includes(next)) setTrack(next);
              }}
            >
              <DropdownMenuRadioItem value={ALL_TRACKS} closeOnClick>
                {copy.trackAll}
              </DropdownMenuRadioItem>
              {tracks.map((track) => (
                <DropdownMenuRadioItem key={track} value={track} closeOnClick>
                  {copy.track(track)}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </fieldset>
  );
}
