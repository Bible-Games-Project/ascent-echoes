// Pixel-art backdrop of the pastoral David map: a dithered sky, drifting
// clouds, distant blue-green hills with little Bethlehem on a hilltop, and a
// nearer row of green hills with trees. Painted procedurally once per screen
// size; every layer tiles horizontally so the engine can scroll it for
// parallax without allocating.

export const HAZE = "#dcebd2"; // horizon haze, shared with the ground fog

const SKY = ["#6cb6dc", "#7fc2e3", "#93cde8", "#a6dcef", "#bce5ee", "#d0ecea", HAZE];
const CLOUD = "#fffaf0";
const CLOUD_SHADE = "#e3f1f2";
const CLOUD_EDGE = "#c4e1ea";
const FAR = ["#a9cdbb", "#97c0ad", "#86b2a0"]; // light, mid, shadow
const TOWN = ["#f4ead2", "#dccaa6", "#a58d6c", "#7d6a55"];
const MID = ["#a7c64a", "#93b842", "#7ea53a", "#6a9233", "#56802e"];
const MID_RIM = "#c0d65a";

const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

export interface Backdrop {
  sky: HTMLCanvasElement;
  far: HTMLCanvasElement;
  mid: HTMLCanvasElement;
  clouds: HTMLCanvasElement;
}

function canvas(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

function ctx(c: HTMLCanvasElement) {
  const g = c.getContext("2d");
  if (!g) throw new Error("Canvas 2D is not available");
  g.imageSmoothingEnabled = false;
  return g;
}

function seeded(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Periodic ridge line: sum of sines whose periods divide the layer width. */
function ridge(x: number, w: number, waves: readonly number[][]) {
  let y = 0;
  for (const [n, amp, ph] of waves) y += Math.sin(((x * n) / w) * Math.PI * 2 + ph) * amp;
  return y;
}

/**
 * Bakes the backdrop for a low-res buffer `lw` px wide whose horizon sits at
 * row `hy`. Layers are twice as wide as the buffer and tile seamlessly.
 */
export function bakeBackdrop(lw: number, hy: number): Backdrop {
  const W = lw * 2;
  const H = Math.max(8, Math.ceil(hy) + 1);

  // Sky: banded gradient with ordered dithering between bands.
  const sky = canvas(lw, H);
  {
    const g = ctx(sky);
    const im = g.createImageData(lw, H);
    const d = im.data;
    const cols = SKY.map((h) => [
      parseInt(h.slice(1, 3), 16),
      parseInt(h.slice(3, 5), 16),
      parseInt(h.slice(5, 7), 16),
    ]);
    const n = cols.length - 1;
    for (let y = 0; y < H; y++) {
      // Bands get thinner towards the horizon.
      const t = Math.pow(y / Math.max(1, H - 1), 1.6) * n;
      const i0 = Math.min(n - 1, Math.floor(t));
      const f = t - i0;
      for (let x = 0; x < lw; x++) {
        const c = f * 16 > BAYER4[(y & 3) * 4 + (x & 3)] + 0.5 ? cols[i0 + 1] : cols[i0];
        const o = (y * lw + x) * 4;
        d[o] = c[0];
        d[o + 1] = c[1];
        d[o + 2] = c[2];
        d[o + 3] = 255;
      }
    }
    g.putImageData(im, 0, 0);
  }

  // Clouds: puffy pixel clouds on a transparent strip above the hills.
  const cloudH = Math.max(10, Math.round(H * 0.62));
  const clouds = canvas(W, cloudH);
  {
    const g = ctx(clouds);
    const rnd = seeded(7);
    const count = Math.max(3, Math.round(W / 70));
    for (let i = 0; i < count; i++) {
      const cx = ((i + rnd() * 0.6) / count) * W;
      const cy = 6 + rnd() * (cloudH - 22);
      const size = 0.7 + rnd() * 0.7;
      paintCloud(g, cx, cy, size, rnd, W);
    }
  }

  // Far hills with Bethlehem.
  const farH = Math.max(12, Math.round(H * 0.42));
  const far = canvas(W, farH);
  {
    const g = ctx(far);
    const waves = [
      [2, farH * 0.12, 0.4],
      [3, farH * 0.09, 2.1],
      [7, farH * 0.04, 1.3],
    ];
    const base = farH * 0.62;
    // Bethlehem sits on the highest point of the ridge.
    let townX = 0;
    let townY = Infinity;
    for (let x = 0; x < W; x++) {
      const top = Math.round(base - ridge(x, W, waves) - farH * 0.18);
      if (top < townY) {
        townY = top;
        townX = x;
      }
      for (let y = Math.max(0, top); y < farH; y++) {
        // Lit western slopes, shaded hollows.
        const slope = ridge(x + 1, W, waves) - ridge(x - 1, W, waves);
        let c = slope > 0.25 ? FAR[0] : slope < -0.35 ? FAR[2] : FAR[1];
        if (y === top) c = FAR[0];
        g.fillStyle = c;
        g.fillRect(x, y, 1, 1);
      }
    }
    paintTown(g, townX, townY, Math.max(1, Math.round(farH / 40)));
    // A few far cypress dots along the ridge.
    const rnd = seeded(23);
    for (let i = 0; i < Math.round(W / 22); i++) {
      const x = Math.floor(rnd() * W);
      if (Math.abs(x - townX) < 26) continue;
      const top = Math.round(base - ridge(x, W, waves) - farH * 0.18) + 2 + Math.floor(rnd() * 6);
      g.fillStyle = FAR[2];
      g.fillRect(x, top - 3, 2, 4);
      g.fillRect(x - 1, top - 1, 4, 2);
    }
  }

  // Mid hills with round trees, fading into the haze at their feet.
  const midH = Math.max(10, Math.round(H * 0.3));
  const mid = canvas(W, midH);
  {
    const g = ctx(mid);
    const waves = [
      [3, midH * 0.16, 1.7],
      [5, midH * 0.1, 0.2],
      [11, midH * 0.04, 2.9],
    ];
    const base = midH * 0.55;
    const haze = HAZE;
    for (let x = 0; x < W; x++) {
      const top = Math.round(base - ridge(x, W, waves));
      for (let y = Math.max(0, top); y < midH; y++) {
        const slope = ridge(x + 1, W, waves) - ridge(x - 1, W, waves);
        let c = slope > 0.3 ? MID[0] : slope < -0.3 ? MID[2] : MID[1];
        if (y === top) c = MID_RIM;
        // Lower rows dissolve into the haze with ordered dithering.
        const f = (y - (midH - 7)) / 7;
        if (f > 0 && f * 16 > BAYER4[(y & 3) * 4 + (x & 3)]) c = haze;
        g.fillStyle = c;
        g.fillRect(x, y, 1, 1);
      }
    }
    // Tree clumps along the ridge.
    const rnd = seeded(41);
    for (let i = 0; i < Math.round(W / 9); i++) {
      const x = Math.floor(rnd() * W);
      const top = Math.round(base - ridge(x, W, waves));
      const r = 2 + Math.floor(rnd() * 3);
      const y = top + Math.floor(rnd() * 3) - 1;
      paintTree(g, x, y, r, W, rnd() < 0.16);
    }
  }

  return { sky, far, mid, clouds };
}

function dot(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, W: number) {
  g.fillRect(x, y, w, h);
  if (x + w > W) g.fillRect(x - W, y, w, h);
  if (x < 0) g.fillRect(x + W, y, w, h);
}

function paintCloud(
  g: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
  rnd: () => number,
  W: number,
) {
  // A cloud is a row of overlapping circles with a flat-ish bottom.
  const puffs: number[][] = [];
  const n = 3 + Math.floor(rnd() * 3);
  const span = 26 * size;
  for (let i = 0; i < n; i++) {
    const t = n === 1 ? 0.5 : i / (n - 1);
    const r = (4 + rnd() * 3 + Math.sin(t * Math.PI) * 4) * size;
    puffs.push([cx - span / 2 + t * span, cy - Math.sin(t * Math.PI) * 2 * size, r]);
  }
  const bottom = Math.round(cy + 3 * size);
  const inCloud = (x: number, y: number) => {
    if (y > bottom) return false;
    for (const [px, py, r] of puffs) {
      const dx = x - px;
      const dy = y - py;
      if (dx * dx + dy * dy <= r * r) return true;
    }
    return false;
  };
  const x0 = Math.floor(cx - span / 2 - 12 * size);
  const x1 = Math.ceil(cx + span / 2 + 12 * size);
  const y0 = Math.floor(cy - 14 * size);
  for (let y = y0; y <= bottom + 1; y++)
    for (let x = x0; x <= x1; x++) {
      const inside = inCloud(x, y);
      if (inside) {
        g.fillStyle = y >= bottom - 1 ? CLOUD_SHADE : CLOUD;
        dot(g, x, y, 1, 1, W);
      } else if (
        inCloud(x, y - 1) ||
        (y <= bottom && (inCloud(x - 1, y) || inCloud(x + 1, y)) && y > cy)
      ) {
        g.fillStyle = CLOUD_EDGE;
        dot(g, x, y, 1, 1, W);
      }
    }
}

function paintTree(
  g: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  W: number,
  autumn: boolean,
) {
  const dark = autumn ? "#c9762a" : MID[4];
  const body = autumn ? "#e9952b" : MID[3];
  const lit = autumn ? "#f5b247" : MID[2];
  g.fillStyle = "#5d4a32";
  dot(g, x, y + r - 1, 1, 3, W);
  for (let dy = -r; dy <= r; dy++)
    for (let dx = -r; dx <= r; dx++) {
      const d = dx * dx + dy * dy;
      if (d > r * r + r * 0.6) continue;
      g.fillStyle = d > (r - 1) * (r - 1) + 1 && dy > -1 ? dark : dx < 0 && dy < 0 ? lit : body;
      dot(g, x + dx, y + dy - 1, 1, 1, W);
    }
}

/** Little Bethlehem: cream walls, flat roofs, a tower. `s` is the pixel size. */
function paintTown(g: CanvasRenderingContext2D, x: number, y: number, s: number) {
  const P = (px: number, py: number, w: number, h: number, c: string) => {
    g.fillStyle = c;
    g.fillRect(x + px * s, y + py * s, w * s, h * s);
  };
  // Houses stepping up the hill (offsets from the hilltop).
  const houses = [
    [-13, -3, 6, 4],
    [-8, -6, 7, 6],
    [-2, -9, 5, 8],
    [2, -7, 8, 7],
    [9, -4, 6, 5],
  ];
  for (const [hx, hy, w, h] of houses) {
    P(hx, hy, w, h, TOWN[0]);
    P(hx + w - 2, hy, 2, h, TOWN[1]);
    P(hx, hy, w, 1, TOWN[1]);
    P(hx + 1, hy + 2, 1, 1, TOWN[3]);
    if (w > 5) P(hx + 3, hy + 2, 1, 1, TOWN[3]);
  }
  // Tower with a little dome.
  P(-1, -14, 3, 6, TOWN[0]);
  P(1, -14, 1, 6, TOWN[1]);
  P(-1, -15, 3, 1, TOWN[2]);
  P(0, -16, 1, 1, TOWN[2]);
  P(0, -12, 1, 1, TOWN[3]);
  // Town wall along the hill.
  P(-15, 0, 32, 2, TOWN[1]);
  P(-15, 0, 32, 1, TOWN[0]);
  for (let i = -15; i < 17; i += 3) P(i, -1, 1, 1, TOWN[1]);
}
