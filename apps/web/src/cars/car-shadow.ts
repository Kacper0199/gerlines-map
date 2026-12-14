import { LayerExtension } from "@deck.gl/core";
import type { DeckMesh, FleetDraw } from "./fleet-layer.ts";

/** How far the soft edge of a car's shadow reaches beyond its body and how far it begins inside it, metres. */
const SHADOW_OUTSIDE_M = 1.5;
const SHADOW_INSIDE_M = 0.5;
/** Alpha of the shadow under the body; its edge fades to nothing. */
const SHADOW_STRENGTH = 0.5;

const shadows = new WeakMap<DeckMesh, DeckMesh>();

function reach(positions: Float32Array, axis: 0 | 1): [number, number] {
  let low = Infinity;
  let high = -Infinity;
  for (let i = axis; i < positions.length; i += 3) {
    low = Math.min(low, positions[i] as number);
    high = Math.max(high, positions[i] as number);
  }
  return [low, high];
}

/**
 * The shadow of a car body on the ground: a rectangle with a soft rim, 16 vertices whose first texture coordinate is
 * how dark the ground is there.
 */
export function shadowMesh(mesh: DeckMesh): DeckMesh {
  const known = shadows.get(mesh);
  if (known) return known;
  const [tail, nose] = reach(mesh.attributes.positions.value, 0);
  const [right, left] = reach(mesh.attributes.positions.value, 1);
  const stops = (low: number, high: number) => [
    low - SHADOW_OUTSIDE_M,
    low + SHADOW_INSIDE_M,
    high - SHADOW_INSIDE_M,
    high + SHADOW_OUTSIDE_M,
  ];
  const along = stops(tail, nose);
  const across = stops(right, left);
  const inner = (index: number) => (index === 1 || index === 2 ? 1 : 0);
  const positions: number[] = [];
  const texCoords: number[] = [];
  const indices: number[] = [];
  along.forEach((x, i) => {
    across.forEach((y, j) => {
      positions.push(x, y, 0);
      texCoords.push(inner(i) * inner(j), 0);
      if (i === 3 || j === 3) return;
      const at = 4 * i + j;
      indices.push(at, at + 4, at + 1, at + 1, at + 4, at + 5);
    });
  });
  const shadow: DeckMesh = {
    attributes: {
      positions: { value: Float32Array.from(positions), size: 3 },
      normals: {
        value: Float32Array.from(positions, (_, index) => (index % 3 === 2 ? 1 : 0)),
        size: 3,
      },
      texCoords: { value: Float32Array.from(texCoords), size: 2 },
    },
    indices: { value: Uint32Array.from(indices), size: 1 },
  };
  shadows.set(mesh, shadow);
  return shadow;
}

/** The draws of the shadows: one per car body, none for a bogie, which stands in the shadow of its car. */
export function shadowDraws(draws: readonly FleetDraw[]): FleetDraw[] {
  return draws.flatMap((draw) =>
    draw.id.includes("/bogie") ? [] : [{ ...draw, mesh: shadowMesh(draw.mesh) }],
  );
}

/** Paints the shadow mesh: black, as dark as its first texture coordinate and the train's crossfade say. */
export class CarShadowExtension extends LayerExtension {
  static override extensionName = "CarShadowExtension";

  override getShaders(): unknown {
    return {
      inject: {
        "fs:DECKGL_FILTER_COLOR": `
if (picking.isActive < 0.5) {
  color = vec4(0.0, 0.0, 0.0, color.a * ${SHADOW_STRENGTH} * geometry.uv.x * geometry.uv.x);
}
`,
      },
    };
  }
}
