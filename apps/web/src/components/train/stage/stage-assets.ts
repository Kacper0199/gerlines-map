import { TRAIN_MODELS_URL } from "../../../cars/car-layers.ts";
import { type CarCatalog, parseCatalog } from "../../../cars/catalog.ts";
import { type CarMesh, type MeshoptDecode, readCarMesh } from "../../../cars/glb.ts";

export interface StageAssets {
  readonly catalog: CarCatalog;
  readonly palette: ImageBitmap;
  readonly decode: MeshoptDecode;
}

/** The finest level of detail whose cars stay light enough for a second picture beside the map. */
const STAGE_LOD = 0;

let assets: Promise<StageAssets> | undefined;
const meshes = new Map<string, Promise<CarMesh>>();

async function get(file: string): Promise<Response> {
  const response = await fetch(`${TRAIN_MODELS_URL}${file}`);
  if (!response.ok) throw new Error(`${file} ${response.status}`);
  return response;
}

/** The forge's manifest, palette and decoder, kept for the next train; a failed load is tried again when asked again. */
export function loadStageAssets(): Promise<StageAssets> {
  assets ??= Promise.all([
    get("manifest.json").then((response) => response.json() as Promise<unknown>),
    get("palette.png")
      .then((response) => response.blob())
      .then((blob) => createImageBitmap(blob, { premultiplyAlpha: "none" })),
    import("meshoptimizer/decoder").then(async ({ MeshoptDecoder }) => {
      await MeshoptDecoder.ready;
      return MeshoptDecoder.decodeGltfBuffer;
    }),
  ])
    .then(([manifest, palette, decode]) => ({ catalog: parseCatalog(manifest), palette, decode }))
    .catch((error: unknown) => {
      assets = undefined;
      throw error;
    });
  return assets;
}

export function loadStageMesh({ catalog, decode }: StageAssets, key: string): Promise<CarMesh> {
  const held = meshes.get(key);
  if (held) return held;
  const file = catalog.meshes.get(key)?.files[STAGE_LOD];
  if (!file) return Promise.reject(new Error(`no file for ${key}`));
  const loading = get(file)
    .then((response) => response.arrayBuffer())
    .then((data) => readCarMesh(data, decode))
    .catch((error: unknown) => {
      meshes.delete(key);
      throw error;
    });
  meshes.set(key, loading);
  return loading;
}
