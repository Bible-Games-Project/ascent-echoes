// Pixel-art backdrop of the pastoral David map, shown above the horizon:
// a banded sky, puffy clouds, blue-green far hills with little Bethlehem on
// a hilltop, nearer green hills and a dark treeline along the horizon. Every
// layer is painted once per buffer size at 1 game px per pixel (the same
// pixel size as the sprites) and tiles horizontally, so the engine can
// scroll each layer at its own parallax rate without allocating.
//
// There is no haze band: the treeline is a clean dark edge, and the bright
// crest of the meadow in front of it marks the horizon.

const SKY = ["#5aaedb", "#68b6df", "#78bfe4", "#8bc9e8", "#9fd3ec", "#b4ddef", "#c6e6ef"];
const CLOUD = "#fffaf0";
const CLOUD_SHADE = "#e3f1f2";
const CLOUD_EDGE = "#b9dcea";
const FAR = ["#a8cfbb", "#96c2ad", "#83b29d", "#739f8c"]; // rim, light, mid, shadow
const MID = ["#a9cf58", "#94bf4c", "#80ae44", "#6c9a3c", "#5a8735"]; // rim .. shadow
const WOOD = ["#5e8f36", "#4d7c2e", "#3f6a28", "#325a22", "#26461b"]; // treeline, lit .. deep
const TRUNK = "#4b3a26";

export interface Backdrop {
  /** Sky gradient, `lw` x `hz`. */
  sky: HTMLCanvasElement;
  /** The other layers are twice the buffer width and tile seamlessly. */
  clouds: HTMLCanvasElement;
  far: HTMLCanvasElement;
  mid: HTMLCanvasElement;
  wood: HTMLCanvasElement;
  /** Row of each layer's top edge in the buffer. */
  cloudsY: number;
  farY: number;
  midY: number;
  woodY: number;
}

export interface TownArt {
  img: CanvasImageSource;
  x: number;
  y: number;
  w: number;
  h: number;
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

/** Fills one pixel, wrapping around the tile width. */
function dot(g: CanvasRenderingContext2D, x: number, y: number, W: number) {
  const xx = ((Math.round(x) % W) + W) % W;
  g.fillRect(xx, Math.round(y), 1, 1);
}

/**
 * Bakes the backdrop for a low-res buffer `lw` px wide whose horizon (the
 * first ground row) is row `hz`.
 */
export function bakeBackdrop(lw: number, hz: number, town: TownArt | null): Backdrop {
  const W = lw * 2;
  const H = Math.max(16, hz);

  // Sky: flat bands that get thinner towards the horizon. No dithering.
  const sky = canvas(lw, H);
  {
    const g = ctx(sky);
    const n = SKY.length;
    let y0 = 0;
    for (let i = 0; i < n; i++) {
      const y1 = Math.round(Math.pow((i + 1) / n, 0.7) * H);
      g.fillStyle = SKY[i];
      g.fillRect(0, y0, lw, Math.max(1, y1 - y0));
      y0 = y1;
    }
  }

  // Clouds on a transparent strip in the upper sky.
  const cloudsY = Math.round(H * 0.06);
  const cloudH = Math.max(12, Math.round(H * 0.5));
  const clouds = canvas(W, cloudH);
  {
    const g = ctx(clouds);
    const rnd = seeded(7);
    const count = Math.max(3, Math.round(W / 64));
    for (let i = 0; i < count; i++) {
      const cx = ((i + rnd() * 0.5) / count) * W;
      const size = 0.65 + rnd() * 0.6;
      const cy = 8 * size + 2 + rnd() * Math.max(1, cloudH - 16 * size - 6);
      paintCloud(g, cx, cy, size, rnd, W);
    }
  }

  // Far hills with Bethlehem on the highest hilltop.
  const farH = Math.max(14, Math.round(H * 0.5));
  const farY = H - farH;
  const far = canvas(W, farH);
  {
    const g = ctx(far);
    const waves = [
      [2, farH * 0.14, 0.4],
      [3, farH * 0.08, 2.1],
      [7, farH * 0.035, 1.3],
    ];
    const base = farH * 0.42;
    let townX = 0;
    let townY = Infinity;
    for (let x = 0; x < W; x++) {
      const top = Math.round(base - ridge(x, W, waves));
      if (top < townY) {
        townY = top;
        townX = x;
      }
      const slope = ridge(x + 2, W, waves) - ridge(x - 2, W, waves);
      for (let y = Math.max(0, top); y < farH; y++) {
        let c = slope > 0.5 ? FAR[1] : slope < -0.6 ? FAR[3] : FAR[2];
        if (y === top) c = FAR[0];
        g.fillStyle = c;
        g.fillRect(x, y, 1, 1);
      }
    }
    // Far cypress and olive dots along the slopes.
    const rnd = seeded(23);
    for (let i = 0; i < Math.round(W / 14); i++) {
      const x = Math.floor(rnd() * W);
      if (Math.abs(x - townX) < 34) continue;
      const top = Math.round(base - ridge(x, W, waves)) + 2 + Math.floor(rnd() * farH * 0.3);
      g.fillStyle = FAR[3];
      if (rnd() < 0.5) {
        dot(g, x, top - 3, W);
        g.fillRect(x, top - 2, 2, 3);
        dot(g, x + 1, top - 3, W);
      } else {
        g.fillRect(x - 1, top - 1, 4, 2);
        g.fillRect(x, top - 2, 2, 1);
      }
    }
    if (town) paintTown(g, town, townX, townY, W);
  }

  // Nearer green hills.
  const midH = Math.max(12, Math.round(H * 0.34));
  const midY = H - midH;
  const mid = canvas(W, midH);
  {
    const g = ctx(mid);
    const waves = [
      [3, midH * 0.13, 1.7],
      [5, midH * 0.08, 0.2],
      [11, midH * 0.03, 2.9],
    ];
    const base = midH * 0.36;
    for (let x = 0; x < W; x++) {
      const top = Math.round(base - ridge(x, W, waves));
      const slope = ridge(x + 2, W, waves) - ridge(x - 2, W, waves);
      for (let y = Math.max(0, top); y < midH; y++) {
        let c = slope > 0.45 ? MID[1] : slope < -0.45 ? MID[3] : MID[2];
        if (y === top) c = MID[0];
        // Field strips: a darker furrow line every few rows down the slope.
        else if ((y - top) % 7 === 5 && slope > -0.45) c = MID[3];
        g.fillStyle = c;
        g.fillRect(x, y, 1, 1);
      }
    }
    // Hedgerow trees along the ridges.
    const rnd = seeded(41);
    for (let i = 0; i < Math.round(W / 11); i++) {
      const x = Math.floor(rnd() * W);
      const top = Math.round(base - ridge(x, W, waves));
      const r = 2 + Math.floor(rnd() * 2);
      paintBlob(g, x, top + 1 + Math.floor(rnd() * 3), r, W, MID[3], MID[4], MID[2]);
    }
  }

  // Treeline right on the horizon: overlapping round crowns and a few
  // cypresses, darkest at the bottom so the bright meadow crest reads cleanly.
  const woodH = Math.max(14, Math.round(H * 0.2));
  const woodY = H - woodH;
  const wood = canvas(W, woodH);
  {
    const g = ctx(wood);
    const rnd = seeded(77);
    g.fillStyle = WOOD[4];
    g.fillRect(0, woodH - 3, W, 3);
    let x = 0;
    while (x < W) {
      const r = 4 + Math.floor(rnd() * 4);
      const cypress = rnd() < 0.14;
      if (cypress) {
        paintCypress(g, x, woodH - 1, Math.min(woodH - 1, 9 + Math.floor(rnd() * 5)), W);
        x += 4 + Math.floor(rnd() * 3);
      } else {
        const cy = woodH - 2 - r + Math.floor(rnd() * 3) - Math.floor(rnd() * Math.max(1, woodH - 2 * r - 2));
        paintBlob(g, x, Math.max(r, cy), r, W, WOOD[1], WOOD[3], WOOD[0]);
        g.fillStyle = WOOD[3];
        for (let yy = Math.max(r, cy) + r; yy < woodH; yy++) g.fillRect(((x % W) + W) % W, yy, 1, 1);
        x += r + 1 + Math.floor(rnd() * 3);
      }
    }
    // Deepen the base so the ground meets a clean dark line.
    g.fillStyle = WOOD[4];
    g.fillRect(0, woodH - 1, W, 1);
    g.fillStyle = TRUNK;
    for (let i = 0; i < W; i += 7 + Math.floor(rnd() * 9)) g.fillRect(i, woodH - 2, 1, 1);
  }

  return { sky, clouds, far, mid, wood, cloudsY, farY, midY, woodY };
}

function paintCloud(
  g: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
  rnd: () => number,
  W: number,
) {
  // A cloud is a row of overlapping circles with a flat bottom.
  const puffs: number[][] = [];
  const n = 3 + Math.floor(rnd() * 3);
  const span = 28 * size;
  for (let i = 0; i < n; i++) {
    const t = n === 1 ? 0.5 : i / (n - 1);
    const r = (3.5 + rnd() * 2.5 + Math.sin(t * Math.PI) * 4.5) * size;
    puffs.push([cx - span / 2 + t * span, cy - Math.sin(t * Math.PI) * 2.5 * size, r]);
  }
  const bottom = Math.round(cy + 3 * size);
  const inCloud = (x: number, y: number) => {
    if (y > bottom) return false;
    for (const [px, py, r] of puffs) {
      const dx = x + 0.5 - px;
      const dy = y + 0.5 - py;
      if (dx * dx + dy * dy <= r * r) return true;
    }
    return false;
  };
  const x0 = Math.floor(cx - span / 2 - 12 * size);
  const x1 = Math.ceil(cx + span / 2 + 12 * size);
  const y0 = Math.floor(cy - 15 * size);
  for (let y = y0; y <= bottom + 1; y++)
    for (let x = x0; x <= x1; x++) {
      if (inCloud(x, y)) {
        // Shade the underside and the right flank of each puff.
        g.fillStyle = y >= bottom - 1 || (!inCloud(x + 2, y) && y > cy - 2) ? CLOUD_SHADE : CLOUD;
        dot(g, x, y, W);
      } else if (inCloud(x, y - 1)) {
        g.fillStyle = CLOUD_EDGE;
        dot(g, x, y, W);
      }
    }
}

/** Round tree crown: lit top left, dark rim at the bottom right. */
function paintBlob(
  g: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  W: number,
  body: string,
  dark: string,
  lit: string,
) {
  for (let dy = -r; dy <= r; dy++)
    for (let dx = -r; dx <= r; dx++) {
      const d = dx * dx + dy * dy;
      if (d > r * r + r * 0.5) continue;
      const rim = d > (r - 1) * (r - 1) && dx + dy > 0;
      g.fillStyle = rim ? dark : dx + dy < -r * 0.6 ? lit : body;
      dot(g, x + dx, y + dy, W);
    }
}

function paintCypress(g: CanvasRenderingContext2D, x: number, base: number, h: number, W: number) {
  for (let i = 0; i < h; i++) {
    const t = i / h; // 0 at the base
    const half = t > 0.85 ? 0 : t > 0.6 ? 1 : 2;
    for (let dx = -half; dx <= half; dx++) {
      g.fillStyle = dx > 0 ? WOOD[3] : dx < 0 ? WOOD[1] : WOOD[2];
      dot(g, x + dx, base - i, W);
    }
  }
}

/**
 * Draws the town sprite on the far ridge, softened towards the far-hill
 * colours (atmospheric distance, but still crisp pixels).
 */
function paintTown(g: CanvasRenderingContext2D, t: TownArt, cx: number, top: number, W: number) {
  const c = canvas(t.w, t.h);
  const tg = ctx(c);
  tg.drawImage(t.img, t.x, t.y, t.w, t.h, 0, 0, t.w, t.h);
  let im: ImageData;
  try {
    im = tg.getImageData(0, 0, t.w, t.h);
  } catch {
    return;
  }
  const d = im.data;
  const tint = [150, 194, 173];
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue;
    d[i] = Math.round(d[i] * 0.62 + tint[0] * 0.38);
    d[i + 1] = Math.round(d[i + 1] * 0.62 + tint[1] * 0.38);
    d[i + 2] = Math.round(d[i + 2] * 0.62 + tint[2] * 0.38);
  }
  tg.putImageData(im, 0, 0);
  // The hill base of the sprite sinks into the ridge.
  const x = Math.round(cx - t.w / 2);
  const y = Math.round(top - t.h * 0.72);
  g.drawImage(c, x, y);
  if (x < 0) g.drawImage(c, x + W, y);
  if (x + t.w > W) g.drawImage(c, x - W, y);
}
