// Loads the baked Kenney props (one GLB, one vertex-coloured mesh per prop;
// see src/assets/runner/david3d/CREDITS.md) into flat-shaded geometries.

import { Mesh, type BufferGeometry } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import propsUrl from "@/assets/runner/david3d/props.glb?url";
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

let cache: Promise<ArrayBuffer> | null = null;

/** Fetches the props file (cached; a failure can be retried). */
export function loadDavid3DAssets(): Promise<ArrayBuffer> {
  if (!cache) {
    cache = fetch(propsUrl)
      .then((r) => {
        if (!r.ok) throw new Error(`Failed to load ${propsUrl}`);
        return r.arrayBuffer();
      })
      .catch((err) => {
        cache = null;
        throw err;
      });
  }
  return cache;
}

/** Parses the props into fresh geometries (each engine owns and disposes its own). */
export async function parseProps(data: ArrayBuffer): Promise<PropGeos> {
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
