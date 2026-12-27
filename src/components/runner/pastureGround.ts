// Ground textures of the pastoral David map for the pseudo-3D (mode 7) floor.
//
// Every ground chunk (meadow, stream with a bridge, village plaza) is painted
// once, at load, as palette indices: TEX_PU texels per world unit, TEX_UNITS
// units across (x = -TEX_UNITS/2 .. TEX_UNITS/2) and `len` units deep. Row 0
// is the near end of the chunk. Smaller mip levels (2x2 averages snapped back
// to the palette) keep the far field from crawling. The engine samples these
// per scanline and maps indices through palettes that add depth stripes and
// distance haze, so the floor stays hard-edged pixel art.

export const TEX_PU = 32; // texels per world unit
export const TEX_UNITS = 12; // texture width in world units
export const TEX_W = TEX_PU * TEX_UNITS;
export const PATH_HALF_U = 1.63; // half width of the dirt path, world units
/** Outside the texture, the meadow repeats this band (|x| in [3, 6]). */
export const BAND_IN = 3;
export const BAND_W = 3;
export const MIPS = 4;

const enum Seg {
  Meadow,
  Stream,
  Village,
}

export interface GroundTex {
  /** Mip levels; level L is (TEX_W >> L) x (h >> L). */
  mips: Uint8Array[];
  h: number;
}

const GRASS = "#b6c93c";
const GRASS_DARK = "#a4bb36";
const GRASS_LIGHT = "#c6d64a";
const GRASS_RIM = "#d4e05e";
const TUFT = "#7f9e2e";
const TUFT_LIGHT = "#dfe777";
const SAND = "#f8e591";
const SAND_LIGHT = "#fdf1b4";
const SAND_DARK = "#ecd06a";
const SAND_EDGE = "#e6c763";
const PEBBLE = "#d9b452";
const PEBBLE_GREY = "#c0ae89";
const WATER_DEEP = "#2a5a8c";
const WATER = "#3b7fb8";
const WATER_LIGHT = "#5aa7d6";
const FOAM = "#a6dcef";
const DIRT = "#a75934";
const DIRT_DARK = "#8b4e34";
const DIRT_DEEP = "#703a27";
const OUTLINE = "#4b271e";
const PLANK = "#c06d40";
const PLANK_DARK = "#a75934";
const PLANK_LIGHT = "#d88c57";
const CURB = "#948f71";
const CURB_DARK = "#6a6351";
const CURB_LINE = "#4a473e";
const FLOWERS = ["#fffaf0", "#fbd25a", "#f07fa0", "#fffaf0"];
const FLOWER_CORE = "#f8bd3a";

/** Grass overhang along the path edge, periodic every 16 rows. */
const FRINGE = [0, 1, 1, 2, 1, 0, 0, 1, 2, 2, 1, 0, 1, 1, 0, 0];

function hash2(x: number, y: number, seed: number) {
  let h = (x * 374761393 + y * 668265263 + seed * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Smooth value noise in 0..1, periodic every `px` cells along x. */
function pnoise(x: number, y: number, seed: number, px: number) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const x0 = ((ix % px) + px) % px;
  const x1 = (x0 + 1) % px;
  const a = hash2(x0, iy, seed);
  const b = hash2(x1, iy, seed);
  const c = hash2(x0, iy + 1, seed);
  const d = hash2(x1, iy + 1, seed);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

function seeded(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function hexInt(hex: string) {
  return parseInt(hex.slice(1, 7), 16);
}

export class GroundSet {
  /** Palette as 0xRRGGBB. */
  readonly palette: number[] = [];
  private index = new Map<number, number>();
  meadow: GroundTex[] = [];
  stream: GroundTex[] = [];
  village: GroundTex;

  constructor(cobble: ImageData | null, lens: { meadow: number; stream: number; village: number }) {
    for (let v = 0; v < 3; v++) this.meadow.push(this.paint(Seg.Meadow, v, lens.meadow, 0, null));
    for (let f = 0; f < 2; f++) this.stream.push(this.paint(Seg.Stream, 0, lens.stream, f, null));
    this.village = this.paint(Seg.Village, 0, lens.village, 0, cobble);
  }

  /** Palette index of a colour (added on first use). */
  col(rgb: number) {
    let i = this.index.get(rgb);
    if (i === undefined) {
      i = this.palette.length;
      if (i > 255) return 0;
      this.palette.push(rgb);
      this.index.set(rgb, i);
    }
    return i;
  }

  private nearCache = new Map<number, number>();

  private nearest(r: number, g: number, b: number) {
    const key = (r << 16) | (g << 8) | b;
    const hit = this.nearCache.get(key);
    if (hit !== undefined) return hit;
    let best = 0;
    let bd = Infinity;
    for (let i = 0; i < this.palette.length; i++) {
      const p = this.palette[i];
      const dr = ((p >> 16) & 255) - r;
      const dg = ((p >> 8) & 255) - g;
      const db = (p & 255) - b;
      const d = dr * dr * 3 + dg * dg * 4 + db * db * 2;
      if (d < bd) {
        bd = d;
        best = i;
      }
    }
    this.nearCache.set(key, best);
    return best;
  }

  private buildMips(base: Uint8Array, h: number): Uint8Array[] {
    const out = [base];
    let w = TEX_W;
    let hh = h;
    let src = base;
    for (let L = 1; L < MIPS; L++) {
      const nw = w >> 1;
      const nh = hh >> 1;
      const dst = new Uint8Array(nw * nh);
      for (let y = 0; y < nh; y++)
        for (let x = 0; x < nw; x++) {
          let r = 0;
          let g = 0;
          let b = 0;
          for (let k = 0; k < 4; k++) {
            const p = this.palette[src[(y * 2 + (k >> 1)) * w + x * 2 + (k & 1)]];
            r += (p >> 16) & 255;
            g += (p >> 8) & 255;
            b += p & 255;
          }
          dst[y * nw + x] = this.nearest(r >> 2, g >> 2, b >> 2);
        }
      out.push(dst);
      src = dst;
      w = nw;
      hh = nh;
    }
    return out;
  }

  private paint(
    kind: Seg,
    variant: number,
    lenUnits: number,
    frame: number,
    cobble: ImageData | null,
  ): GroundTex {
    const W = TEX_W;
    const H = lenUnits * TEX_PU;
    const d = new Uint8Array(W * H);
    const P = (hex: string) => this.col(hexInt(hex));
    const grass = P(GRASS);
    const grassDark = P(GRASS_DARK);
    const grassLight = P(GRASS_LIGHT);
    const rim = P(GRASS_RIM);
    const sand = P(SAND);
    const sandLight = P(SAND_LIGHT);
    const sandDark = P(SAND_DARK);
    const sandEdge = P(SAND_EDGE);
    const seed = 17 + variant * 101 + kind * 7;
    const rnd = seeded(seed * 31 + 5);
    const cx = W >> 1;
    const half = Math.round(PATH_HALF_U * TEX_PU);
    const period = Math.round((BAND_W * TEX_PU) / 12); // noise cells per meadow band
    const put = (x: number, y: number, c: number) => {
      if (x < 0 || y < 0 || x >= W || y >= H) return;
      d[y * W + x] = c;
    };

    // Stream rows (water band across the chunk) and the village plaza.
    const w0 = Math.round(TEX_PU * 2.5);
    const w1 = H - Math.round(TEX_PU * 2);
    const pz0 = Math.round(TEX_PU * 2);
    const pz1 = H - Math.round(TEX_PU * 2);
    const plazaHalf = half + 10;
    const water = [P(WATER_DEEP), P(WATER), P(WATER_LIGHT), P(FOAM)];
    const dirt = [P(DIRT), P(DIRT_DARK), P(DIRT_DEEP), P(OUTLINE)];
    const curb = [P(CURB), P(CURB_DARK), P(CURB_LINE)];

    for (let y = 0; y < H; y++) {
      const edge = Math.min(y, H - 1 - y);
      const fade = Math.min(1, Math.max(0, (edge - 6) / 14)); // patches never touch chunk edges
      const xl = cx - half - FRINGE[y & 15];
      const xr = cx + half + FRINGE[(y + 6) & 15];
      for (let x = 0; x < W; x++) {
        let p = grass;
        const onPath = x >= xl && x <= xr;
        if (onPath) {
          const n = pnoise(x / 10, y / 10, seed + 3, 1e6);
          p = sand;
          if ((n - 0.5) * fade > 0.2) p = sandLight;
          else if ((n - 0.5) * fade < -0.25) p = sandDark;
          if (x === xl || x === xr) p = sandEdge;
          if (hash2(x, y, seed + 9) < 0.012 * fade) p = sandDark;
        } else {
          // Periodic across x so the meadow band can repeat out to the horizon.
          const n = pnoise(x / 12, y / 12, seed, period);
          const m = (n - 0.5) * fade;
          if (m > 0.16) p = grassDark;
          else if (m < -0.19) p = grassLight;
          if (x === xl - 1 || x === xr + 1) p = rim;
        }
        if (kind === Seg.Village && y >= pz0 && y < pz1) {
          // Rounded cobbled plaza with a curb.
          const ax = Math.abs(x - cx + 0.5);
          const rr = 9;
          let inside = ax <= plazaHalf;
          let dEdge = plazaHalf - ax;
          const cyy = y < pz0 + rr ? pz0 + rr : y >= pz1 - rr ? pz1 - 1 - rr : -1;
          if (cyy >= 0 && ax > plazaHalf - rr) {
            const ddx = ax - (plazaHalf - rr);
            const ddy = y - cyy;
            const dd = Math.sqrt(ddx * ddx + ddy * ddy);
            inside = dd <= rr;
            dEdge = rr - dd;
          } else {
            dEdge = Math.min(dEdge, y - pz0, pz1 - 1 - y);
          }
          if (inside) {
            if (dEdge < 1) p = curb[2];
            else if (dEdge < 3) p = y < (pz0 + pz1) / 2 ? curb[1] : curb[0];
            else if (cobble) {
              const tx = x % cobble.width;
              const ty = y % cobble.height;
              const o = (ty * cobble.width + tx) * 4;
              p = this.col((cobble.data[o] << 16) | (cobble.data[o + 1] << 8) | cobble.data[o + 2]);
            } else p = curb[0];
          } else if (dEdge > -2 && dEdge < 0 && !onPath) {
            p = grassDark; // the curb's shadow on the grass
          }
        }
        if (kind === Seg.Stream && y >= w0 - 1 && y < w1) {
          // Rows grow away from the camera: near lip, water, then the far
          // bank's dirt face (which faces the camera) up to the grass.
          if (y === w0 - 1) p = dirt[3];
          else if (y >= w1 - 1) p = dirt[3];
          else if (y >= w1 - 2) p = dirt[0];
          else if (y >= w1 - 4) p = dirt[1];
          else if (y >= w1 - 5) p = dirt[2];
          else {
            // Water: shaded under the near bank, wavy highlights, sparkles.
            const wy = y - w0;
            p = wy < 4 ? water[0] : water[1];
            const ph = frame * 3;
            if (wy > 5 && wy % 6 === 2) {
              const s = x + ph + (wy % 2) * 7 + Math.floor(wy / 6) * 13;
              if (s % 13 < 5 && hash2(Math.floor(s / 13), wy, seed) < 0.7) p = water[2];
            }
            if (wy > 6 && hash2(x, y + frame * 3, seed + 1) < 0.006) p = water[3];
            if (y === w1 - 6) p = water[3]; // foam where the water meets the far bank
          }
        }
        put(x, y, p);
      }
    }

    // Tufts, tiny flowers and pebbles.
    const isPath = (x: number, y: number) => {
      const yy = ((y % 16) + 16) % 16;
      return x >= cx - half - 3 - FRINGE[yy] && x <= cx + half + 3 + FRINGE[(yy + 6) & 15];
    };
    const blocked = (x: number, y: number) => {
      if (kind === Seg.Stream && y > w0 - 10 && y < w1 + 8) return true;
      if (kind === Seg.Village && y > pz0 - 4 && y < pz1 + 4 && Math.abs(x - cx) < plazaHalf + 6)
        return true;
      return false;
    };
    const tuft = P(TUFT);
    const tuftLight = P(TUFT_LIGHT);
    const tufts = Math.round((W * H) / (variant === 1 ? 150 : 210));
    for (let i = 0; i < tufts; i++) {
      const x = Math.floor(rnd() * W);
      const y = 6 + Math.floor(rnd() * (H - 12));
      if (isPath(x, y) || isPath(x + 5, y) || blocked(x, y)) continue;
      const t = rnd();
      if (t < 0.55) {
        put(x, y, tuft);
        put(x, y + 1, tuft);
        put(x + 2, y - 1, tuft);
        put(x + 2, y, tuft);
        put(x + 2, y + 1, tuft);
        put(x + 4, y, tuft);
        put(x + 4, y + 1, tuft);
        put(x + 1, y + 2, tuft);
        put(x + 2, y + 2, tuft);
        put(x + 3, y + 2, tuft);
      } else if (t < 0.8) {
        put(x, y, tuft);
        put(x + 1, y + 1, tuft);
        put(x + 2, y, tuft);
      } else {
        put(x, y, tuftLight);
        put(x + 1, y, tuftLight);
        put(x + 3, y + 1, tuftLight);
      }
    }
    const core = P(FLOWER_CORE);
    const flowerCols = FLOWERS.map(P);
    const flowers = Math.round((W * H) / (variant === 2 ? 240 : 650));
    for (let i = 0; i < flowers; i++) {
      const x = 2 + Math.floor(rnd() * (W - 4));
      const y = 6 + Math.floor(rnd() * (H - 12));
      if (isPath(x, y) || blocked(x, y)) continue;
      const c = flowerCols[(rnd() * flowerCols.length) | 0];
      put(x - 1, y, c);
      put(x + 1, y, c);
      put(x, y - 1, c);
      put(x, y + 1, c);
      put(x, y, core);
    }
    const pebbles = Math.round(H / 6);
    const pb = [P(PEBBLE), P(PEBBLE_GREY)];
    for (let i = 0; i < pebbles; i++) {
      const x = cx - half + 6 + Math.floor(rnd() * (half * 2 - 12));
      const y = 4 + Math.floor(rnd() * (H - 8));
      if (blocked(x, y)) continue;
      const c = pb[rnd() < 0.5 ? 0 : 1];
      put(x, y, c);
      put(x + 1, y, c);
      put(x, y + 1, sandDark);
      put(x + 1, y + 1, sandDark);
    }
    // Twin cart ruts along the path: they stream past and sell the speed.
    if (kind !== Seg.Stream) {
      for (let y = 0; y < H; y++) {
        if (kind === Seg.Village && y >= pz0 - 2 && y < pz1 + 2) continue;
        for (const rx of [cx - 26, cx + 25]) {
          const wob = FRINGE[(y >> 2) & 15] > 1 ? 1 : 0;
          if (hash2(rx, y >> 3, seed + 21) < 0.85) put(rx + wob, y, sandDark);
        }
      }
    }

    if (kind === Seg.Stream) {
      // Bridge: planks across the travel direction, rails along both sides.
      const x0 = cx - half - 6;
      const x1 = cx + half + 6;
      const y0 = w0 - 8;
      const y1 = w1 + 6;
      const plank = [P(PLANK), P(PLANK_DARK), P(PLANK_LIGHT), P(DIRT_DEEP), P(OUTLINE)];
      for (let y = y0; y <= y1; y++) {
        const r = (y - y0) % 6;
        const band = Math.floor((y - y0) / 6);
        for (let x = x0; x <= x1; x++) {
          let c = band & 1 ? plank[0] : plank[1];
          if (r === 5) c = plank[3];
          else if (r === 0 && hash2(band, x >> 3, 5) < 0.4) c = plank[2];
          if (r === 2 && (x === x0 + 8 || x === x1 - 8)) c = plank[4]; // nails
          put(x, y, c);
        }
      }
      for (const rx of [x0 - 4, x1 + 1]) {
        for (let y = y0 - 6; y <= y1 + 6; y++) {
          const post = (y - y0 + 6) % 40 < 6;
          for (let k = 0; k < 4; k++) put(rx + k, y, post ? plank[3] : k === 0 || k === 3 ? plank[4] : plank[2]);
        }
      }
      // Shadow of the bridge on the water.
      for (let y = w0 + 2; y < w1 - 6; y++)
        for (let k = 1; k <= 3; k++) {
          put(x0 - 4 - k, y, water[0]);
          put(x1 + 4 + k, y, water[0]);
        }
    }

    return { mips: this.buildMips(d, H), h: H };
  }
}
