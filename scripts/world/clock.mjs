// The replayed instant at a process time, from what `GET /replay/state` answered at `askedAt` (both in ms).
export function worldNow(state, askedAt, wall) {
  const span = state.last - state.first + 1;
  const position = state.virtualNow - state.first + ((wall - askedAt) / 1000) * state.speed;
  return Math.floor((state.first + (((position % span) + span) % span)) * 1000);
}

// A Date whose "now" is `now()`; dates built from arguments, and instances of either Date, behave as before.
export function dateAt(now, Original = Date) {
  return new Proxy(Original, {
    apply: () => new Original(now()).toString(),
    construct: (target, args) => (args.length === 0 ? new target(now()) : new target(...args)),
    get: (target, key) => (key === "now" ? now : Reflect.get(target, key)),
  });
}

// The replayed instant, read again from `GET /replay/state` every `everyMs`, so a pause, a seek or a new speed of the
// replay moves the API's clock too. A read that fails keeps the last state, which runs on as before.
export function followReplay({ read, perf, everyMs, schedule }, first) {
  let held = { state: first, askedAt: perf() };
  const refresh = async () => {
    try {
      const state = await read();
      if (state) held = { state, askedAt: perf() };
    } catch {}
  };
  const stop = schedule(() => void refresh(), everyMs);
  return { now: () => worldNow(held.state, held.askedAt, perf()), refresh, stop };
}
