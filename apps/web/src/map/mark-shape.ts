import { type Layer, LayerExtension } from "@deck.gl/core";

/**
 * A mark is drawn facing the screen. Far up a tilted map the perspective would shrink it under a pixel, where it
 * flickers as the train or the camera moves; close to the camera it would swell. It follows the perspective only
 * between these two shares of its own size.
 */
export const FAR_MARK_SHARE = 0.8;
export const NEAR_MARK_SHARE = 1.25;
/** How far ahead on the ground, in pixels at the centre of the view, the direction of the track is read. */
const TRACK_STEP_PX = 16;

/** The share of its own size a mark is drawn at, for its distance from the camera in focal distances. */
export function markShare(depth: number): number {
  return Math.min(NEAR_MARK_SHARE, Math.max(FAR_MARK_SHARE, 1 / depth));
}

/**
 * The direction on screen (x right, y up, length 1) of a track that runs at `bearing` degrees clockwise from north:
 * where a short step along it on the ground lands, whatever the map's bearing and tilt. `ground` gives the screen
 * place of a step east and north of the mark.
 */
export function screenTip(
  bearing: number,
  ground: (east: number, north: number) => { readonly x: number; readonly y: number },
): { x: number; y: number } {
  const turn = (bearing * Math.PI) / 180;
  const east = Math.sin(turn);
  const north = Math.cos(turn);
  const from = ground(0, 0);
  const to = ground(east, north);
  const x = to.x - from.x;
  const y = to.y - from.y;
  const reach = Math.hypot(x, y);
  return reach > 1e-6 ? { x: x / reach, y: y / reach } : { x: east, y: north };
}

const glsl = (value: number): string => value.toFixed(4);

const SIZED = `
float markDepth = max(gl_Position.w / project.focalDistance, 0.0001);
size.xy *= clamp(1.0 / markDepth, ${glsl(FAR_MARK_SHARE)}, ${glsl(NEAR_MARK_SHARE)}) * markDepth;
`;

const ALIGNED = `
float markTurn = radians(-instanceTrackAngles);
vec2 markAlong = vec2(sin(markTurn), cos(markTurn));
vec4 markAhead = project_common_position_to_clipspace(
  geometry.position + vec4(markAlong * project_pixel_size(${glsl(TRACK_STEP_PX)}), 0.0, 0.0)
);
vec2 markDrawn = (markAhead.xy / markAhead.w - gl_Position.xy / gl_Position.w) * project.viewportSize;
float markReach = length(markDrawn);
vec2 markTip = markReach > 0.0001 && markAhead.w > 0.0 ? markDrawn / markReach : markAlong;
size.xy = size.x * vec2(markTip.y, -markTip.x) + size.y * markTip;
`;

/**
 * The shape of a train mark that faces the screen (`billboard`): its size keeps to `markShare` on a tilted map, and an
 * aligned mark points where the track runs on screen. The direction is found in the vertex shader from the ground under
 * the mark, so a turning or tilting camera costs the page nothing and no train's angle is ever a frame behind.
 */
export class MarkShapeExtension extends LayerExtension<{ readonly aligned: boolean }> {
  static override extensionName = "MarkShapeExtension";
  static override defaultProps = {
    getTrackAngle: { type: "accessor", value: 0 },
  };

  override getShaders(this: Layer, extension: this): unknown {
    return extension.opts.aligned
      ? {
          inject: {
            "vs:#decl": "in float instanceTrackAngles;",
            "vs:DECKGL_FILTER_SIZE": ALIGNED + SIZED,
          },
        }
      : { inject: { "vs:DECKGL_FILTER_SIZE": SIZED } };
  }

  override initializeState(this: Layer, _context: unknown, extension: this): void {
    if (!extension.opts.aligned) return;
    this.getAttributeManager()?.addInstanced({
      instanceTrackAngles: { size: 1, accessor: "getTrackAngle", defaultValue: 0 },
    });
  }
}

export const SCREEN_SIZED = [new MarkShapeExtension({ aligned: false })];
export const TRACK_ALIGNED = [new MarkShapeExtension({ aligned: true })];
