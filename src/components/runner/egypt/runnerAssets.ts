// Runner prototype art. Unlike the game's CDN ".asset.json" pointers these
// are small webp files bundled by Vite, so they need no assetUrl() rewrite.
import davidUrl from "@/assets/runner/egypt/david.webp";
import roadUrl from "@/assets/runner/egypt/road.webp";
import sandUrl from "@/assets/runner/egypt/sand.webp";
import farUrl from "@/assets/runner/egypt/far.webp";
import midUrl from "@/assets/runner/egypt/mid.webp";
import cloudsUrl from "@/assets/runner/egypt/clouds.webp";
import rockUrl from "@/assets/runner/egypt/rock.webp";
import beamUrl from "@/assets/runner/egypt/beam.webp";
import cartUrl from "@/assets/runner/egypt/cart.webp";
import gateUrl from "@/assets/runner/egypt/gate.webp";
import bannerUrl from "@/assets/runner/egypt/banner.webp";
import mannaUrl from "@/assets/runner/egypt/manna.webp";
import palmUrl from "@/assets/runner/egypt/palm.webp";
import obeliskUrl from "@/assets/runner/egypt/obelisk.webp";
import columnUrl from "@/assets/runner/egypt/column.webp";
import sphinxUrl from "@/assets/runner/egypt/sphinx.webp";
import shrubUrl from "@/assets/runner/egypt/shrub.webp";
import jarsUrl from "@/assets/runner/egypt/jars.webp";

const URLS = {
  david: davidUrl,
  road: roadUrl,
  sand: sandUrl,
  far: farUrl,
  mid: midUrl,
  clouds: cloudsUrl,
  rock: rockUrl,
  beam: beamUrl,
  cart: cartUrl,
  gate: gateUrl,
  banner: bannerUrl,
  manna: mannaUrl,
  palm: palmUrl,
  obelisk: obeliskUrl,
  column: columnUrl,
  sphinx: sphinxUrl,
  shrub: shrubUrl,
  jars: jarsUrl,
};

export type RunnerImages = Record<keyof typeof URLS, HTMLImageElement>;

/** A frame of the David atlas: source rect plus the anchor (between the feet). */
export interface AtlasFrame {
  x: number;
  y: number;
  w: number;
  h: number;
  ax: number;
  ay: number;
}

/**
 * Frames of david.webp. 0-5: run cycle (the stride's bob is baked in, all six
 * share one baseline); 6: jump take-off; 7: jump tuck; 8: slide; 9: hit.
 */
export const DAVID_FRAMES: readonly AtlasFrame[] = [
  { x: 4, y: 4, w: 179, h: 397, ax: 90, ay: 395 },
  { x: 187, y: 4, w: 165, h: 397, ax: 83, ay: 395 },
  { x: 356, y: 4, w: 169, h: 397, ax: 85, ay: 395 },
  { x: 529, y: 4, w: 162, h: 397, ax: 81, ay: 395 },
  { x: 695, y: 4, w: 157, h: 397, ax: 79, ay: 395 },
  { x: 856, y: 4, w: 165, h: 397, ax: 83, ay: 395 },
  { x: 1025, y: 4, w: 180, h: 516, ax: 90, ay: 513 },
  { x: 1209, y: 4, w: 301, h: 289, ax: 151, ay: 286 },
  { x: 1514, y: 4, w: 279, h: 239, ax: 140, ay: 236 },
  { x: 1797, y: 4, w: 262, h: 422, ax: 131, ay: 419 },
];
/** Height in atlas pixels of David standing in the run frames. */
export const DAVID_REF_H = 385;

let cache: Promise<RunnerImages> | null = null;

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Could not load ${src}`));
    img.src = src;
  });
}

/** Loads (once) and decodes every runner image. */
export function loadRunnerImages(): Promise<RunnerImages> {
  if (!cache) {
    const keys = Object.keys(URLS) as (keyof typeof URLS)[];
    cache = Promise.all(keys.map((k) => loadImage(URLS[k])))
      .then((imgs) => {
        const out = {} as RunnerImages;
        keys.forEach((k, i) => (out[k] = imgs[i]));
        return out;
      })
      .catch((err) => {
        cache = null; // allow a retry
        throw err;
      });
  }
  return cache;
}

/** URL of the manna art, for the HUD icon. */
export const MANNA_ICON_URL = mannaUrl;
