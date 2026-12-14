import type { CarMesh } from "../../../cars/glb.ts";
import { colorValue, hexToRgb, type ThemeName } from "../../../theme/tokens.ts";
import { loadStageMesh, type StageAssets } from "./stage-assets.ts";
import { stageView } from "./stage-camera.ts";
import type { StageTrain } from "./stage-model.ts";
import {
  CAR_VERTEX,
  carFragment,
  GROUND_FRAGMENT,
  GROUND_VERTEX,
  SOLID_FRAGMENT,
  SOLID_VERTEX,
} from "./stage-shaders.ts";
import { SOLID_STRIDE, type TrackColours, trackGeometry } from "./stage-track.ts";

/** The map's plain roof of a followed train, so the colour mode band does not paint the model. */
const ROOF_BAND = [0.29, 0.302, 0.322] as const;
const TRACK_BEYOND_M = 34;
const MAX_PIXEL_RATIO = 2;
const FLOAT = Float32Array.BYTES_PER_ELEMENT;

type Triple = [number, number, number];

const unit = (hex: string): Triple => hexToRgb(hex).map((part) => part / 255) as Triple;

const mixed = (a: Triple, b: Triple, share: number): Triple =>
  a.map((part, index) => part + ((b[index] as number) - part) * share) as Triple;

function trackColours(theme: ThemeName): TrackColours {
  const ink = unit(colorValue("ink", theme));
  const muted = unit(colorValue("ink-muted", theme));
  const surface = unit(colorValue("surface", theme));
  return theme === "dark"
    ? { bed: mixed(surface, muted, 0.42), sleeper: mixed(surface, muted, 0.72), rail: ink }
    : { bed: mixed(muted, surface, 0.42), sleeper: mixed(muted, surface, 0.12), rail: muted };
}

/** The key light a little over the viewer's left shoulder, so the side that is seen is never the dark one. */
function keyLight(turnDeg: number): Triple {
  const turn = ((turnDeg - 38) * Math.PI) / 180;
  return [Math.cos(turn) * 0.75, Math.sin(turn) * 0.75, 0.66];
}

function program(
  gl: WebGL2RenderingContext,
  vertex: string,
  fragment: string,
  attributes: readonly string[],
): WebGLProgram {
  const made = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type) as WebGLShader;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(made, shader);
    gl.deleteShader(shader);
  }
  attributes.forEach((name, index) => {
    gl.bindAttribLocation(made, index, name);
  });
  gl.linkProgram(made);
  if (!gl.getProgramParameter(made, gl.LINK_STATUS) && !gl.isContextLost()) {
    throw new Error(`stage shader: ${gl.getProgramInfoLog(made) ?? ""}`);
  }
  return made;
}

function attribute(
  gl: WebGL2RenderingContext,
  index: number,
  size: number,
  stride = 0,
  offset = 0,
): void {
  gl.enableVertexAttribArray(index);
  gl.vertexAttribPointer(index, size, gl.FLOAT, false, stride * FLOAT, offset * FLOAT);
}

interface Drawn {
  readonly array: WebGLVertexArrayObject;
  readonly count: number;
}

function carBuffers(gl: WebGL2RenderingContext, mesh: CarMesh): Drawn {
  const array = gl.createVertexArray();
  gl.bindVertexArray(array);
  [[mesh.positions, 3] as const, [mesh.normals, 3] as const, [mesh.texCoords, 2] as const].forEach(
    ([values, size], index) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, values, gl.STATIC_DRAW);
      attribute(gl, index, size);
    },
  );
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);
  gl.bindVertexArray(null);
  return { array, count: mesh.indices.length };
}

function solidBuffers(gl: WebGL2RenderingContext, vertices: Float32Array): Drawn {
  const array = gl.createVertexArray();
  gl.bindVertexArray(array);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
  for (const index of [0, 1, 2]) attribute(gl, index, 3, SOLID_STRIDE, 3 * index);
  gl.bindVertexArray(null);
  return { array, count: vertices.length / SOLID_STRIDE };
}

function cornerBuffers(gl: WebGL2RenderingContext): Drawn {
  const array = gl.createVertexArray();
  gl.bindVertexArray(array);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, Float32Array.of(-1, -1, 1, -1, -1, 1, 1, 1), gl.STATIC_DRAW);
  attribute(gl, 0, 2);
  gl.bindVertexArray(null);
  return { array, count: 4 };
}

function paletteTexture(gl: WebGL2RenderingContext, image: ImageBitmap): WebGLTexture {
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
  for (const [name, value] of [
    [gl.TEXTURE_MIN_FILTER, gl.NEAREST],
    [gl.TEXTURE_MAG_FILTER, gl.NEAREST],
    [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
    [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
  ] as const) {
    gl.texParameteri(gl.TEXTURE_2D, name, value);
  }
  return texture;
}

export interface StageRenderer {
  draw(turnDeg: number): void;
  resize(width: number, height: number, pixelRatio: number): void;
  destroy(): void;
}

/**
 * Draws a train of the forge on a straight track in a canvas of its own: the same meshes and palette as the map's
 * cars, with one small WebGL 2 program each for the cars, the track and the shadow on the ground. Nothing is drawn
 * between two calls of `draw`.
 */
export async function createStageRenderer(
  canvas: HTMLCanvasElement,
  assets: StageAssets,
  train: StageTrain,
  theme: ThemeName,
): Promise<StageRenderer> {
  const keys = [...new Set(train.parts.map((part) => part.mesh))];
  const loaded = await Promise.all(keys.map((key) => loadStageMesh(assets, key)));
  const gl = canvas.getContext("webgl2", { antialias: true, alpha: true });
  if (!gl) throw new Error("no WebGL 2");
  const half = train.lengthM / 2;
  const reach = half + TRACK_BEYOND_M;
  const cars = program(gl, CAR_VERTEX, carFragment(assets.catalog.palette, train.liveryRow), [
    "aPosition",
    "aNormal",
    "aUv",
  ]);
  const solids = program(gl, SOLID_VERTEX, SOLID_FRAGMENT, ["aPosition", "aNormal", "aColour"]);
  const ground = program(gl, GROUND_VERTEX, GROUND_FRAGMENT, ["aCorner"]);
  const meshes = new Map(
    keys.map((key, index) => [key, carBuffers(gl, loaded[index] as CarMesh)] as const),
  );
  const track = solidBuffers(gl, trackGeometry(reach, trackColours(theme)));
  const corners = cornerBuffers(gl);
  const texture = paletteTexture(gl, assets.palette);
  const at = (of: WebGLProgram, name: string) => gl.getUniformLocation(of, name);
  const shadow = theme === "dark" ? 0.5 : 0.2;
  let aspect = 2;
  return {
    resize(width, height, pixelRatio) {
      const ratio = Math.min(pixelRatio, MAX_PIXEL_RATIO);
      canvas.width = Math.max(1, Math.round(width * ratio));
      canvas.height = Math.max(1, Math.round(height * ratio));
      aspect = canvas.width / canvas.height;
    },
    draw(turnDeg) {
      if (gl.isContextLost()) return;
      const { clip, eye } = stageView(turnDeg, train.lengthM, aspect);
      const key = keyLight(turnDeg);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.disable(gl.DEPTH_TEST);
      gl.useProgram(ground);
      gl.uniformMatrix4fv(at(ground, "uClip"), false, clip);
      gl.uniform1f(at(ground, "uReach"), reach);
      gl.uniform1f(at(ground, "uHalf"), half);
      gl.uniform1f(at(ground, "uShadow"), shadow);
      gl.bindVertexArray(corners.array);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, corners.count);
      gl.enable(gl.DEPTH_TEST);
      gl.useProgram(solids);
      gl.uniformMatrix4fv(at(solids, "uClip"), false, clip);
      gl.uniform3fv(at(solids, "uKey"), key);
      gl.uniform1f(at(solids, "uReach"), reach);
      gl.uniform1f(at(solids, "uHalf"), half);
      gl.bindVertexArray(track.array);
      gl.drawArrays(gl.TRIANGLES, 0, track.count);
      gl.useProgram(cars);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.uniformMatrix4fv(at(cars, "uClip"), false, clip);
      gl.uniform3fv(at(cars, "uKey"), key);
      gl.uniform3fv(at(cars, "uEye"), eye as Triple);
      gl.uniform3fv(at(cars, "uBand"), ROOF_BAND);
      train.parts.forEach((part, index) => {
        const mesh = meshes.get(part.mesh);
        if (!mesh) return;
        gl.uniform1f(at(cars, "uX"), part.x + half);
        gl.uniform1f(at(cars, "uTurned"), part.reversed ? -1 : 1);
        gl.uniform1f(at(cars, "uHeadLamps"), index === 0 ? 1 : 0);
        gl.bindVertexArray(mesh.array);
        gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_INT, 0);
      });
      gl.bindVertexArray(null);
    },
    destroy() {
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}
