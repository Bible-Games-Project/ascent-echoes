// Runner prototype art. Unlike the game's CDN ".asset.json" pointers these
// are small webp files bundled by Vite, so they need no assetUrl() rewrite.
import davidUrl from "@/assets/runner/david.webp";
import roadUrl from "@/assets/runner/road.webp";
import skyUrl from "@/assets/runner/sky.webp";
import palmUrl from "@/assets/runner/palm.webp";
import pyramidUrl from "@/assets/runner/pyramid.webp";
import duneUrl from "@/assets/runner/dune.webp";
import rockUrl from "@/assets/runner/rock.webp";
import beamUrl from "@/assets/runner/beam.webp";
import cartUrl from "@/assets/runner/cart.webp";
import mannaUrl from "@/assets/runner/manna.webp";
import gateUrl from "@/assets/runner/gate.webp";

const URLS = {
  david: davidUrl,
  road: roadUrl,
  sky: skyUrl,
  palm: palmUrl,
  pyramid: pyramidUrl,
  dune: duneUrl,
  rock: rockUrl,
  beam: beamUrl,
  cart: cartUrl,
  manna: mannaUrl,
  gate: gateUrl,
};

export type RunnerImages = Record<keyof typeof URLS, HTMLImageElement>;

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
