// Loads the map's two GLB files (see src/assets/runner/david3d/CREDITS.md):
// the baked Kenney props (one vertex-coloured mesh per prop), parsed into
// flat-shaded geometries, and David (one skinned, textured mesh and his clips).

import { Mesh, type BufferGeometry } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import propsUrl from "@/assets/runner/david3d/props.glb?url";
import davidUrl from "@/assets/runner/david3d/david.glb?url";
import type { DavidModel } from "./david";
import { flatten } from "./geo";

export type PropName =
  | "tree_default"
  | "tree_oak"
  | "tree_fat"
  | "tree_detailed"
  | "tree_cone"
  | "tree_tall"
  | "tree_default_fall"
  | "tree_oak_fall"
  | "tree_fat_fall"
  | "bush"
  | "bush_large"
  | "bush_detailed"
  | "rock_large"
  | "rock_large2"
  | "rock_small"
  | "rock_small2"
  | "stone_tall"
  | "stone_large"
  | "fence_simple"
  | "fence_planks"
  | "log"
  | "log_large"
  | "log_stack"
  | "stump"
  | "stump_old"
  | "tent"
  | "tent_small"
  | "flower_red"
  | "flower_yellow"
  | "flower_purple"
  | "grass"
  | "grass_small"
  | "wheat"
  | "mushroom"
  | "pot"
  | "campfire"
  | "sign"
  | "cart"
  | "stall"
  | "wheel";

export type PropGeos = Map<string, BufferGeometry>;

export interface David3DFiles {
  props: ArrayBuffer;
  david: ArrayBuffer;
}

/** Everything the engine needs, parsed (each engine owns and disposes its own). */
export interface David3DAssets {
  props: PropGeos;
  david: DavidModel;
}

let cache: Promise<David3DFiles> | null = null;

const fetchBuffer = (url: string) =>
  fetch(url).then((r) => {
    if (!r.ok) throw new Error(`Failed to load ${url}`);
    return r.arrayBuffer();
  });

/** Fetches both files (cached; a failure can be retried). */
export function loadDavid3DAssets(): Promise<David3DFiles> {
  if (!cache) {
    cache = Promise.all([fetchBuffer(propsUrl), fetchBuffer(davidUrl)])
      .then(([props, david]) => ({ props, david }))
      .catch((err) => {
        cache = null;
        throw err;
      });
  }
  return cache;
}

/** Parses the fetched files into fresh props and a fresh David. */
export async function parseDavid3DAssets(files: David3DFiles): Promise<David3DAssets> {
  const [props, gltf] = await Promise.all([
    parseProps(files.props),
    new GLTFLoader().parseAsync(files.david.slice(0), ""),
  ]);
  return { props, david: { scene: gltf.scene, animations: gltf.animations } };
}

/** Parses the props into fresh geometries (each engine owns and disposes its own). */
async function parseProps(data: ArrayBuffer): Promise<PropGeos> {
  const gltf = await new GLTFLoader().parseAsync(data.slice(0), "");
  const out: PropGeos = new Map();
  gltf.scene.updateMatrixWorld(true);
  gltf.scene.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    const g = flatten(o.geometry as BufferGeometry);
    g.applyMatrix4(o.matrixWorld);
    g.computeBoundingBox();
    g.computeBoundingSphere();
    out.set(o.name || o.parent?.name || "", g);
    (o.geometry as BufferGeometry).dispose();
  });
  return out;
}
