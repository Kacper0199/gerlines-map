export interface SplitRoute {
  readonly passed: Float32Array;
  readonly ahead: Float32Array;
}

export interface RouteJoin {
  /** The last vertex of the passed path, before the train. */
  readonly last: number;
  /** The first vertex of the route ahead, after the train. */
  readonly first: number;
}

/**
 * Where a route of longitude and latitude pairs parts at the train. `vertex` is the segment the train's place on
 * the track lies on, but the train is drawn at its marker, which can lie metres off that place: a train gliding
 * onto a shape that has just loaded in full, or one rounded to the 32-bit path. The join moves by whole vertices
 * until neither path turns back at the train: the last passed vertex lies behind the train along the segment that
 * leads to it, and the first vertex ahead lies in front of it along the segment that leaves it. A vertex that is
 * neither, beside the train, is left out of both. The join only moves across vertices no farther from the train
 * than the train lies off its segment, plus half a metre: a train on its track keeps a terminus where the route
 * really turns back (A to B and back to A), and only a train drawn off its track moves the join.
 */
export function routeJoin(path: Float32Array, vertex: number, lon: number, lat: number): RouteJoin {
  const count = Math.floor(path.length / 2);
  if (count < 2) return { last: 0, first: count };
  const scale = Math.cos((lat * Math.PI) / 180);
  const headX = Math.fround(lon) * scale;
  const headY = Math.fround(lat);
  const x = (i: number) => (path[2 * i] as number) * scale;
  const y = (i: number) => path[2 * i + 1] as number;
  const reached = (i: number) =>
    (x(i) - x(i - 1)) * (headX - x(i)) + (y(i) - y(i - 1)) * (headY - y(i)) > 0;
  const passedBy = (i: number) =>
    (x(i + 1) - x(i)) * (x(i) - headX) + (y(i + 1) - y(i)) * (y(i) - headY) <= 0;
  const index = Math.max(0, Math.min(Math.floor(vertex), count - 2));
  const reach = offTrack(x(index), y(index), x(index + 1), y(index + 1), headX, headY) + JOIN_SLACK;
  const near = (i: number) => Math.hypot(x(i) - headX, y(i) - headY) <= reach;
  let last = index;
  let first = index + 1;
  while (first < count - 1 && passedBy(first) && near(first)) first += 1;
  while (last > 0 && !reached(last) && near(last)) last -= 1;
  while (first - 1 > last && !passedBy(first - 1)) first -= 1;
  while (last + 1 < first && reached(last + 1)) last += 1;
  return { last, first };
}

/** Half a metre in degrees of latitude: what the join may move beyond the train's offset from its track. */
const JOIN_SLACK = 0.5 / 111_195;

/** How far a point lies from the segment from a to b, in the units of its coordinates. */
function offTrack(ax: number, ay: number, bx: number, by: number, px: number, py: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const length = dx * dx + dy * dy;
  const share =
    length > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / length)) : 0;
  return Math.hypot(px - ax - share * dx, py - ay - share * dy);
}

export function splitRoute(
  path: Float32Array,
  vertex: number,
  lon: number,
  lat: number,
): SplitRoute {
  const { last, first } = routeJoin(path, vertex, lon, lat);
  const passedEnd = 2 * (last + 1);
  const passed = new Float32Array(passedEnd + 2);
  passed.set(path.subarray(0, passedEnd));
  passed[passedEnd] = lon;
  passed[passedEnd + 1] = lat;
  const rest = path.subarray(2 * first);
  const ahead = new Float32Array(rest.length + 2);
  ahead[0] = lon;
  ahead[1] = lat;
  ahead.set(rest, 2);
  return { passed, ahead };
}

/**
 * The same split with a height on every point, as XYZ triples for a 3D path: `heights` holds one
 * height per vertex of `path` (none means sea level), `z` the height of the train and `liftM` what
 * the vertices are raised by.
 */
export function splitRoute3d(
  path: Float32Array,
  heights: Float32Array | undefined,
  vertex: number,
  lon: number,
  lat: number,
  z: number,
  liftM = 0,
): SplitRoute {
  return splitAt(path, heights, routeJoin(path, vertex, lon, lat), lon, lat, z, liftM);
}

/**
 * The same split as `splitRoute3d` for a train that moves every frame: the buffers are built when
 * the join moves to another vertex, the lift changes or the route changes, and between those only the
 * train point at their join is rewritten.
 */
export class RouteSplitter {
  private cache:
    | {
        readonly path: Float32Array;
        readonly heights: Float32Array | undefined;
        readonly join: RouteJoin;
        readonly liftM: number;
        readonly route: SplitRoute;
      }
    | undefined;

  split(
    path: Float32Array,
    heights: Float32Array | undefined,
    vertex: number,
    lon: number,
    lat: number,
    z: number,
    liftM = 0,
  ): SplitRoute {
    const join = routeJoin(path, vertex, lon, lat);
    const cached = this.cache;
    if (
      cached &&
      cached.path === path &&
      cached.heights === heights &&
      cached.join.last === join.last &&
      cached.join.first === join.first &&
      cached.liftM === liftM
    ) {
      const { passed, ahead } = cached.route;
      writePoint(passed, passed.length / 3 - 1, lon, lat, z);
      writePoint(ahead, 0, lon, lat, z);
      return cached.route;
    }
    const route = splitAt(path, heights, join, lon, lat, z, liftM);
    this.cache = { path, heights, join, liftM, route };
    return route;
  }
}

function splitAt(
  path: Float32Array,
  heights: Float32Array | undefined,
  join: RouteJoin,
  lon: number,
  lat: number,
  z: number,
  liftM: number,
): SplitRoute {
  const vertexCount = path.length / 2;
  const passedCount = Math.min(join.last + 1, vertexCount);
  const passed = new Float32Array(3 * (passedCount + 1));
  writeVertices(passed, 0, path, heights, 0, passedCount, liftM);
  writePoint(passed, passedCount, lon, lat, z);
  const restCount = Math.max(0, vertexCount - join.first);
  const ahead = new Float32Array(3 * (restCount + 1));
  writePoint(ahead, 0, lon, lat, z);
  writeVertices(ahead, 1, path, heights, join.first, vertexCount, liftM);
  return { passed, ahead };
}

function writePoint(target: Float32Array, at: number, lon: number, lat: number, z: number): void {
  target[3 * at] = lon;
  target[3 * at + 1] = lat;
  target[3 * at + 2] = z;
}

function writeVertices(
  target: Float32Array,
  at: number,
  path: Float32Array,
  heights: Float32Array | undefined,
  from: number,
  to: number,
  liftM: number,
): void {
  for (let i = from; i < to; i++) {
    writePoint(
      target,
      at + i - from,
      path[2 * i] as number,
      path[2 * i + 1] as number,
      (heights?.[i] ?? 0) + liftM,
    );
  }
}

/** The west, south, east and north corners around a path of longitude and latitude pairs. */
export function routeBounds(
  path: Float32Array,
): [[west: number, south: number], [east: number, north: number]] | null {
  if (path.length < 2) return null;
  let west = Number.POSITIVE_INFINITY;
  let south = Number.POSITIVE_INFINITY;
  let east = Number.NEGATIVE_INFINITY;
  let north = Number.NEGATIVE_INFINITY;
  for (let i = 0; i + 1 < path.length; i += 2) {
    const lon = path[i] as number;
    const lat = path[i + 1] as number;
    west = Math.min(west, lon);
    east = Math.max(east, lon);
    south = Math.min(south, lat);
    north = Math.max(north, lat);
  }
  return [
    [west, south],
    [east, north],
  ];
}
