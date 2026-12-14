/** A small repeatable random source, so a clip moves the same way on every take. */
export function randomFrom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

/** How long a hand takes for a distance: longer ways take longer, and no two moves take the same time. */
export function glideTime(distance, random, quick = false) {
  const calm = clamp(560 + distance * 0.95, 620, 1500) * (0.9 + random() * 0.28);
  if (!quick) return Math.round(Math.max(calm, distance * 1.25));
  return Math.round(Math.max(440, distance * 0.8, calm * 0.64));
}

/** A gentle arc to one side or the other, with its bulge nearer the start or the end. */
export function planGlide(from, to, random, { quick = false, ms } = {}) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const distance = Math.hypot(dx, dy);
  const side = random() < 0.5 ? -1 : 1;
  const bend = side * Math.min(60, distance * (0.07 + random() * 0.07));
  const apex = 0.38 + random() * 0.27;
  const length = distance || 1;
  return {
    from: { ...from },
    to: { ...to },
    control: {
      x: from.x + dx * apex - (dy / length) * bend,
      y: from.y + dy * apex + (dx / length) * bend,
    },
    ms: ms ?? glideTime(distance, random, quick),
    soft: quick,
  };
}

/** The place on an arc at a share of its time, slow at both ends. Runs in the page too, so it uses nothing outside. */
export function pointOnGlide({ from, to, control, soft }, share) {
  const cubic = share < 0.5 ? 4 * share ** 3 : 1 - (-2 * share + 2) ** 3 / 2;
  const t = soft ? (1 - Math.cos(Math.PI * share)) / 2 : cubic;
  const rest = 1 - t;
  return {
    x: rest * rest * from.x + 2 * rest * t * control.x + t * t * to.x,
    y: rest * rest * from.y + 2 * rest * t * control.y + t * t * to.y,
  };
}
