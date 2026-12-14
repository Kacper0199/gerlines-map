import type { Locale } from "./locale.ts";
import { m } from "./paraglide/messages.js";

/**
 * The few words of the board, the lines and the assistant that the first load needs. The whole copy objects of these
 * parts come with their own lazy views, so a module of the first load reads from here.
 */
export function createShellWords(locale: Locale) {
  const o = { locale };
  return {
    assistant: {
      connecting: m.chat_connecting({}, o),
      unreachableTitle: m.chat_unreachable_title({}, o),
      unreachableBody: m.chat_unreachable_body({}, o),
      retry: m.chat_retry({}, o),
      returnTo: m.assistant_objects_return({}, o),
    },
    board: {
      views: m.board_views({}, o),
      departures: m.board_departures({}, o),
      arrivals: m.board_arrivals({}, o),
      about: m.board_about({}, o),
      hallOpen: m.board_hall_open({}, o),
      searchStation: m.board_search_station({}, o),
    },
    lines: {
      line: m.lines_line({}, o),
      trainsRunning: (count: string) => m.lines_pick_train_summary({ count }, o),
      trainsLoading: m.lines_pick_train_loading({}, o),
      stationsLoading: m.lines_pick_station_loading({}, o),
      linesLoading: m.lines_list_loading({}, o),
      stationSorts: {
        size: m.lines_pick_station_size({}, o),
        name: m.lines_pick_station_name({}, o),
      },
    },
  };
}

export type ShellWords = ReturnType<typeof createShellWords>;

const cache = new Map<Locale, ShellWords>();

export function shellWordsFor(locale: Locale): ShellWords {
  let words = cache.get(locale);
  if (words === undefined) {
    words = createShellWords(locale);
    cache.set(locale, words);
  }
  return words;
}
