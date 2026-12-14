// Loaded with `node --import` before the API of the local world: the process reads the replay's time as now, so data
// of a recorded day is not called stale and every route without `at` answers for the moment the map shows. The
// replay's state is read again every few seconds (about 3 ms a read, measured), so a pause, seek or speed change of
// the replay does not leave the API on another instant.
import { dateAt, followReplay } from "./clock.mjs";

const FOLLOW_EVERY_MS = 5_000;
const url = process.env.WORLD_REPLAY_URL;
if (!url) throw new Error("WORLD_REPLAY_URL must name the replay server");
const WallDate = Date;
const read = async () => {
  const response = await fetch(`${url}/replay/state`);
  if (!response.ok) throw new Error(`the replay server answered ${response.status}`);
  return response.json();
};
const first = await read();
const clock = followReplay(
  {
    read,
    perf: () => performance.now(),
    everyMs: FOLLOW_EVERY_MS,
    schedule: (run, everyMs) => {
      const timer = setInterval(run, everyMs);
      timer.unref();
      return () => clearInterval(timer);
    },
  },
  first,
);
globalThis.Date = dateAt(clock.now, WallDate);
