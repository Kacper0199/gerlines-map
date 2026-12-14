import type { PaletteLayout } from "../../../cars/catalog.ts";
import { GROUND_M } from "./stage-track.ts";

const float = (value: number) => (Number.isInteger(value) ? `${value}.0` : String(value));

/** A key light over the viewer's left shoulder and a sky that is brighter than the ground. */
const LIGHT = `
uniform vec3 uKey;
vec3 lit(vec3 colour, vec3 normal) {
  float key = max(dot(normal, uKey), 0.0);
  float sky = 0.5 + 0.5 * normal.z;
  return colour * (0.46 + 0.22 * sky + 0.5 * key);
}
`;

export const CAR_VERTEX = `#version 300 es
in vec3 aPosition;
in vec3 aNormal;
in vec2 aUv;
uniform mat4 uClip;
uniform float uX;
uniform float uTurned;
out vec3 vNormal;
out vec3 vWorld;
out vec2 vUv;
flat out float vForward;
void main() {
  vec3 turn = vec3(uTurned, uTurned, 1.0);
  vWorld = aPosition * turn + vec3(uX, 0.0, 0.0);
  vNormal = aNormal * turn;
  vUv = aUv;
  vForward = aPosition.x;
  gl_Position = uClip * vec4(vWorld, 1.0);
}
`;

/** The forge's palette as the map paints it (`cars/car-paint.ts`): the livery's row, a plain roof band, white lamps. */
export function carFragment(palette: PaletteLayout, row: number): string {
  const logoHidden = palette.logoRows[row] === false && palette.logoColumns.length > 0;
  const logo = palette.logoColumns.map((column) => `column == ${float(column)}`).join(" || ");
  return `#version 300 es
precision highp float;
in vec3 vNormal;
in vec3 vWorld;
in vec2 vUv;
flat in float vForward;
uniform sampler2D uPalette;
uniform vec3 uEye;
uniform vec3 uBand;
uniform float uHeadLamps;
out vec4 fragColor;
${LIGHT}
void main() {
  float column = floor(vUv.x * ${float(palette.columns)});
  ${logoHidden ? `if (${logo}) discard;` : ""}
  vec3 paint = texture(uPalette, vec2(vUv.x, ${float((row + 0.5) / palette.rows)})).rgb;
  vec3 normal = normalize(vNormal);
  vec3 toEye = normalize(uEye - vWorld);
  if (column == ${float(palette.modeColumn)}) paint = uBand;
  vec3 colour = lit(paint, normal);
  vec3 halfway = normalize(uKey + toEye);
  colour += 0.16 * pow(max(dot(normal, halfway), 0.0), 40.0);
  if (column == ${float(palette.lightColumn)} && vForward > 0.0 && uHeadLamps > 0.5) colour = vec3(1.0);
  colour *= mix(0.72, 1.0, smoothstep(-0.1, 1.3, vWorld.z));
  fragColor = vec4(colour, 1.0);
}
`;
}

export const SOLID_VERTEX = `#version 300 es
in vec3 aPosition;
in vec3 aNormal;
in vec3 aColour;
uniform mat4 uClip;
out vec3 vNormal;
out vec3 vWorld;
out vec3 vColour;
void main() {
  vWorld = aPosition;
  vNormal = aNormal;
  vColour = aColour;
  gl_Position = uClip * vec4(aPosition, 1.0);
}
`;

/** How dark the ground is under and beside the train: a box shadow with a soft edge, deepest between the wheels. */
const SHADE = `
uniform float uHalf;
float shade(vec2 at) {
  vec2 outside = vec2(abs(at.x) - uHalf + 0.6, abs(at.y) - 1.25);
  float distance = length(max(outside, 0.0)) + min(max(outside.x, outside.y), 0.0);
  return 1.0 - smoothstep(-0.9, 1.5, distance);
}
`;

export const SOLID_FRAGMENT = `#version 300 es
precision highp float;
in vec3 vNormal;
in vec3 vWorld;
in vec3 vColour;
uniform float uReach;
out vec4 fragColor;
${LIGHT}
${SHADE}
void main() {
  vec3 colour = lit(vColour, normalize(vNormal)) * (1.0 - 0.62 * shade(vWorld.xy));
  float alpha = 1.0 - smoothstep(uHalf + 2.0, uReach, abs(vWorld.x));
  fragColor = vec4(colour * alpha, alpha);
}
`;

export const GROUND_VERTEX = `#version 300 es
in vec2 aCorner;
uniform mat4 uClip;
uniform float uReach;
out vec2 vAt;
void main() {
  vAt = aCorner * vec2(uReach, 9.0);
  gl_Position = uClip * vec4(vAt, ${float(GROUND_M)}, 1.0);
}
`;

export const GROUND_FRAGMENT = `#version 300 es
precision highp float;
in vec2 vAt;
uniform float uHalf;
uniform float uShadow;
out vec4 fragColor;
void main() {
  vec2 outside = max(vec2(abs(vAt.x) - uHalf, abs(vAt.y) - 1.4), 0.0);
  float alpha = uShadow * (1.0 - smoothstep(0.0, 5.0, length(outside)));
  fragColor = vec4(0.0, 0.0, 0.0, alpha);
}
`;
