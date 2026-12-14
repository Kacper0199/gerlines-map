import { type Layer, LayerExtension } from "@deck.gl/core";
import { BADGE_RIM, BADGE_RIM_PX, badgeRgb } from "./badge-look.ts";
import { SCREEN_SIZED } from "./mark-shape.ts";

const glsl = (value: number): string => value.toFixed(4);

/**
 * Depth, in normalised device units, of the badges: in front of everything else in the depth buffer, the lowest badge on
 * screen nearest. A badge's plate and its letters share one depth, so where two badges overlap the lower one hides the
 * other's plate and letters alike, whatever order the plates and letters are drawn in.
 */
export const BADGE_DEPTH_FAR = -0.98;
export const BADGE_DEPTH_SPAN = 0.0199;

/**
 * The row of the badge's middle: its anchor and its own offset, so a badge fanned out behind another in a stack stands behind
 * it even when the two trains stand on one row. The plate and the letters name their offset attribute differently.
 */
const ordered = (offset: string): string => `
vec4 badgeAnchor = project_common_position_to_clipspace(geometry.position);
float badgeLift = project_pixel_size_to_clipspace(vec2(0.0, -${offset}.y)).y;
float badgeRow = clamp(0.5 - 0.5 * (badgeAnchor.y + badgeLift) / badgeAnchor.w, 0.0, 1.0);
gl_Position.z = (${glsl(BADGE_DEPTH_FAR)} - badgeRow * ${glsl(BADGE_DEPTH_SPAN)}) * gl_Position.w;
`;

const [rimR, rimG, rimB] = badgeRgb(BADGE_RIM).map((v) => v / 255) as [number, number, number];

/**
 * The plate: a dark rim at the very edge, then the keyline (the layer's border colour and width), then the fill. Distances are
 * in the plate's own pixels, so the lines stay thin while the badge grows with the zoom. Not in the picking pass, whose colour
 * names the badge.
 */
const RINGS = `
if (picking.isActive < 0.5) {
float badgeInside = round_rect(uv, dimensions, textBackground.borderRadius);
float badgeRim = 1.0 - smoothstep(${glsl(BADGE_RIM_PX - 0.5)}, ${glsl(BADGE_RIM_PX + 0.5)}, badgeInside);
float badgeKey = 1.0 - smoothstep(${glsl(BADGE_RIM_PX - 0.5)} + vLineWidth, ${glsl(BADGE_RIM_PX + 0.5)} + vLineWidth, badgeInside);
vec3 badgeColour = mix(vFillColor.rgb, vLineColor.rgb, badgeKey);
badgeColour = mix(badgeColour, vec3(${glsl(rimR)}, ${glsl(rimG)}, ${glsl(rimB)}), badgeRim);
fragColor.rgb = badgeColour;
}
`;

/**
 * A badge drawn at no opacity (waiting behind a chip, the selected train's own copy in the stack, a held train) draws
 * nothing: neither its keyline, which has a colour of its own, nor its place in the picking pass, where a clear badge in front
 * of another would take the click.
 */
const unseen = (colour: string): string => `
if (${colour}.a == 0.0) discard;
`;

function isPlate(layer: Layer): boolean {
  return (layer.constructor as { layerName?: string }).layerName === "TextBackgroundLayer";
}

/**
 * The look and order of train badges, for both parts of a text layer: the plate gets its rim and keyline, and with `ordered`
 * every badge writes a depth from its place on screen, so overlapping badges stack lowest in front and never swap while
 * the trains hold their places.
 */
export class BadgeShapeExtension extends LayerExtension<{ readonly ordered: boolean }> {
  static override extensionName = "BadgeShapeExtension";

  override getShaders(this: Layer, extension: this): unknown {
    const inject: Record<string, string> = {};
    if (extension.opts.ordered) {
      inject["vs:#main-end"] = ordered(
        isPlate(this) ? "instancePixelOffsets" : "instancePixelOffset",
      );
    }
    if (isPlate(this)) inject["fs:#main-end"] = RINGS;
    inject["fs:#main-start"] = unseen(isPlate(this) ? "vFillColor" : "vColor");
    return { inject };
  }
}

export const BADGE_STACKED = [...SCREEN_SIZED, new BadgeShapeExtension({ ordered: true })];
export const BADGE_ON_TOP = [...SCREEN_SIZED, new BadgeShapeExtension({ ordered: false })];
