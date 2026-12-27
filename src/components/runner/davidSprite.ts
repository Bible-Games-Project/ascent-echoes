// David seen from behind, painted as pixel art at load time (no image file):
// a small part-based painter lays down legs, tunic, arms, head and sling,
// each part with its own dark outline, in the palette of the pastoral atlas.
//
// Seven frames side by side: run x4, jump, duck, hit. Each frame is
// DAVID_FW x DAVID_FH game px; the feet touch row DAVID_FOOT and are centred
// on column DAVID_FW / 2.

export const DAVID_FW = 34;
export const DAVID_FH = 50;
export const DAVID_FOOT = 48; // last row of the soles
export const DAVID_FRAMES = 7;

const O = "#2e1a12"; // outline
const HAIR = ["#4b271e", "#703a27", "#8b4e34", "#a75934"]; // dark .. light
const SKIN = "#f2c296";
const SKIN_SH = "#d89468";
const SKIN_DEEP = "#c06d40";
const TUNIC = "#f8f3e7";
const TUNIC_SH = "#e2cca8";
const TUNIC_DEEP = "#c0ae89";
const BELT = "#8b4e34";
const BELT_DARK = "#703a27";
const STRAP = "#a75934";
const STRAP_LIGHT = "#c06d40";
const BAG = "#8b4e34";
const BAG_LIGHT = "#a75934";
const SOLE = "#4b271e";
const SANDAL = "#703a27";
const CORD = "#d88c57";
const STONE = "#b3ae95";
const STONE_DARK = "#7d735b";

type Grid = (string | null)[];

class Layer {
  px: Grid;
  constructor(
    public w: number,
    public h: number,
  ) {
    this.px = new Array(w * h).fill(null);
  }
  set(x: number, y: number, c: string) {
    x = Math.round(x);
    y = Math.round(y);
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    this.px[y * this.w + x] = c;
  }
  get(x: number, y: number) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return null;
    return this.px[y * this.w + x];
  }
  rect(x: number, y: number, w: number, h: number, c: string) {
    for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) this.set(xx, yy, c);
  }
  span(y: number, x0: number, x1: number, c: string) {
    for (let x = Math.round(x0); x <= Math.round(x1); x++) this.set(x, y, c);
  }
  /** Filled ellipse; `shade(dx, dy)` (normalised offsets) picks the colour. */
  ellipse(cx: number, cy: number, rx: number, ry: number, shade: (nx: number, ny: number) => string) {
    for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++)
      for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
        const nx = (x + 0.5 - cx) / rx;
        const ny = (y + 0.5 - cy) / ry;
        if (nx * nx + ny * ny <= 1) this.set(x, y, shade(nx, ny));
      }
  }
  /** 1 px line. */
  thin(x0: number, y0: number, x1: number, y1: number, c: string) {
    const n = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))));
    for (let i = 0; i <= n; i++) this.set(x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n, c);
  }
  /** Thick line between two points (round caps). */
  line(x0: number, y0: number, x1: number, y1: number, r: number, c: (t: number) => string) {
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 2));
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const x = x0 + (x1 - x0) * t;
      const y = y0 + (y1 - y0) * t;
      for (let yy = Math.floor(y - r); yy <= Math.ceil(y + r); yy++)
        for (let xx = Math.floor(x - r); xx <= Math.ceil(x + r); xx++) {
          const dx = xx + 0.5 - (x + 0.5);
          const dy = yy + 0.5 - (y + 0.5);
          if (dx * dx + dy * dy <= r * r + 0.25) this.set(xx, yy, c(t));
        }
    }
  }
}

/** Composites `part` onto `dst` with a 1 px outline around its silhouette. */
function stamp(dst: Layer, part: Layer, outline = true) {
  const { w, h } = part;
  if (outline) {
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        if (part.get(x, y)) continue;
        if (part.get(x - 1, y) || part.get(x + 1, y) || part.get(x, y - 1) || part.get(x, y + 1))
          dst.set(x, y, O);
      }
  }
  for (let i = 0; i < part.px.length; i++) if (part.px[i]) dst.px[i] = part.px[i];
}

type ArmPose = "back" | "fwd" | "mid" | "up" | "fling" | "knee";
type LegPose = "plant" | "kick" | "pass" | "lift" | "tuck" | "crouch" | "splay";

interface Pose {
  b: number; // body offset (bounce, + is down)
  lean: number; // extra x shift of head and shoulders
  armL: ArmPose;
  armR: ArmPose;
  legL: LegPose;
  legR: LegPose;
  sling: number; // sling swing angle, radians from straight down
  headDx: number;
  headDy: number;
  crouch: boolean;
}

const CX = DAVID_FW / 2; // 17

function paintLegs(f: Layer, p: Pose, hipY: number) {
  const legs = new Layer(f.w, f.h);
  for (const side of [-1, 1] as const) {
    const pose = side < 0 ? p.legL : p.legR;
    const hx = CX + side * 3 - (side < 0 ? 1 : 0);
    const skin = (t: number) => (t > 0.5 && side > 0 ? SKIN_SH : SKIN);
    let foot: [number, number, boolean] = [hx, DAVID_FOOT, false]; // x, sole row, sole facing camera
    switch (pose) {
      case "plant":
        legs.line(hx, hipY, hx, DAVID_FOOT - 2, 1.5, skin);
        foot = [hx, DAVID_FOOT, false];
        break;
      case "pass":
        legs.line(hx, hipY, hx + side * 0.5, DAVID_FOOT - 4, 1.5, skin);
        foot = [hx + side * 0.5, DAVID_FOOT - 2, true];
        break;
      case "kick": // foot kicked up behind: short leg, sole towards the camera
        legs.line(hx, hipY, hx + side * 0.5, hipY + 6, 1.5, skin);
        legs.line(hx + side * 0.5, hipY + 6, hx + side, hipY + 8, 1.5, () => SKIN_SH);
        foot = [hx + side, hipY + 11, true];
        break;
      case "lift":
        legs.line(hx, hipY, hx + side * 0.5, hipY + 8, 1.5, skin);
        foot = [hx + side * 0.5, hipY + 11, true];
        break;
      case "tuck":
        legs.line(hx, hipY, hx + side * 2.5, hipY + 4, 1.7, skin);
        legs.line(hx + side * 2.5, hipY + 4, hx + side * 1.5, hipY + 6, 1.5, () => SKIN_SH);
        foot = [hx + side * 1.5, hipY + 8, true];
        break;
      case "crouch":
        legs.line(hx, hipY, hx + side * 4, hipY + 3, 1.8, skin);
        legs.line(hx + side * 4, hipY + 3, hx + side * 3.5, DAVID_FOOT - 2, 1.6, skin);
        foot = [hx + side * 3.5, DAVID_FOOT, false];
        break;
      case "splay":
        legs.line(hx, hipY, hx + side * 4, hipY + 7, 1.5, skin);
        foot = [hx + side * 4.5, hipY + 10, true];
        break;
    }
    const [fx, fy, sole] = foot;
    const x0 = Math.round(fx) - 2;
    if (sole) {
      // Sole of the sandal seen from behind.
      legs.rect(x0, fy - 2, 4, 3, SOLE);
      legs.rect(x0 + 1, fy - 2, 2, 1, SANDAL);
    } else {
      legs.rect(x0, fy - 2, 4, 2, SKIN);
      legs.rect(x0, fy - 2, 4, 1, SANDAL); // strap
      legs.rect(x0, fy, 4, 1, SOLE);
      legs.set(x0 + (side > 0 ? 3 : 0), fy - 1, SKIN_SH);
    }
  }
  stamp(f, legs);
}

function paintTorso(f: Layer, p: Pose, top: number, hem: number) {
  const t = new Layer(f.w, f.h);
  const L = p.lean;
  const waist = Math.round(top + (hem - top) * 0.55);
  for (let y = top; y <= hem; y++) {
    const k = (y - top) / Math.max(1, hem - top);
    // Shoulders, a slight waist, then the skirt of the tunic flares out.
    let hw = y === top ? 6 : y === top + 1 ? 7.5 : y < waist ? 7.5 - 0.6 * k : 7 + (y - waist) * 0.35;
    if (y === hem) hw -= (y & 1) * 0.5;
    const cx = CX - 0.5 + L * (1 - k);
    for (let x = Math.round(cx - hw); x <= Math.round(cx + hw); x++) {
      const rx = (x - (cx - hw)) / (hw * 2); // 0 left .. 1 right
      let c = TUNIC;
      if (rx > 0.74) c = TUNIC_SH;
      if (rx > 0.9 && y > top + 1) c = TUNIC_DEEP;
      if (y >= hem - 1) c = rx > 0.6 ? TUNIC_DEEP : TUNIC_SH;
      t.set(x, y, c);
    }
  }
  // Ragged hem.
  for (let x = CX - 9; x <= CX + 9; x += 3) t.set(x, hem + 1, TUNIC_SH);
  // Folds below the belt.
  for (let y = waist + 3; y < hem - 1; y++) {
    t.set(CX - 4, y, TUNIC_SH);
    if (y > waist + 4) t.set(CX + 2, y, TUNIC_SH);
  }
  // Nape and collar.
  t.span(top, CX - 2 + L, CX + 1 + L, SKIN_SH);
  t.span(top + 1, CX - 1 + L, CX + L, TUNIC_SH);
  // Belt with a hanging knot.
  const bx = (y: number) => L * (1 - (y - top) / Math.max(1, hem - top));
  t.span(waist, CX - 8 + bx(waist), CX + 7 + bx(waist), BELT);
  t.span(waist + 1, CX - 8 + bx(waist), CX + 7 + bx(waist), BELT_DARK);
  t.rect(Math.round(CX - 5 + bx(waist)), waist + 2, 1, 3, BELT);
  t.set(CX - 4 + bx(waist), waist + 2, BELT_DARK);
  // Bag strap from the left shoulder to the right hip.
  for (let i = 0; i <= 12; i++) {
    const y = top + 1 + Math.round(i * ((waist - top - 1) / 12));
    const x = CX - 5 + L + i;
    t.set(x, y, STRAP);
    t.set(x + 1, y, STRAP_LIGHT);
  }
  // Shepherd's bag on the right hip.
  t.rect(CX + 5, waist - 1, 5, 6, BAG);
  t.rect(CX + 5, waist - 1, 5, 2, BAG_LIGHT);
  t.set(CX + 7, waist + 1, BELT_DARK);
  t.rect(CX + 9, waist + 1, 1, 4, BELT_DARK);
  stamp(f, t);
}

function armTarget(pose: ArmPose, side: number, sx: number, sy: number) {
  // Returns elbow and hand positions for one arm.
  switch (pose) {
    case "back":
      return [sx + side * 2, sy + 6, sx + side * 2.5, sy + 11];
    case "fwd":
      return [sx + side * 2.5, sy + 6, sx + side * 0.5, sy + 4];
    case "mid":
      return [sx + side * 2, sy + 6, sx + side * 1.5, sy + 9];
    case "up":
      return [sx + side * 4, sy - 1, sx + side * 4, sy - 7];
    case "fling":
      return [sx + side * 5, sy + side * 1, sx + side * 8, sy - 3 + side * 2];
    case "knee":
      return [sx + side * 2, sy + 5, sx + side * 3, sy + 9];
  }
}

function paintArm(f: Layer, p: Pose, side: number, sx: number, sy: number) {
  const a = new Layer(f.w, f.h);
  const pose = side < 0 ? p.armL : p.armR;
  const [ex, ey, hx, hy] = armTarget(pose, side, sx, sy);
  const sh = side > 0;
  // Upper arm starts in the sleeve.
  a.line(sx, sy, ex, ey, 1.6, (t) => (t < 0.45 ? (sh ? TUNIC_SH : TUNIC) : sh ? SKIN_SH : SKIN));
  a.line(ex, ey, hx, hy, 1.3, () => (sh ? SKIN_SH : SKIN));
  a.ellipse(hx, hy, 1.6, 1.6, (nx, ny) => (nx + ny > 0.6 ? SKIN_SH : SKIN));
  if (pose === "fwd") a.set(ex + side, ey, SKIN_DEEP); // elbow
  stamp(f, a);
  return [hx, hy] as const;
}

function paintSling(f: Layer, hx: number, hy: number, ang: number) {
  // Two cords from the hand to a pouch with a stone.
  const len = 8;
  const px = hx + Math.sin(ang) * len;
  const py = hy + Math.cos(ang) * len;
  const s = new Layer(f.w, f.h);
  s.thin(hx, hy + 1, px - 1, py, CORD);
  s.thin(hx + 1, hy + 1, px + 1, py, CORD);
  stamp(f, s, false);
  const pouch = new Layer(f.w, f.h);
  pouch.ellipse(px + 0.5, py + 0.5, 2, 1.6, () => BAG);
  pouch.set(px, py, STONE);
  pouch.set(px + 1, py, STONE_DARK);
  stamp(f, pouch);
}

function paintHead(f: Layer, p: Pose, cy: number) {
  const cx = CX - 0.5 + p.lean + p.headDx;
  cy += p.headDy;
  const h = new Layer(f.w, f.h);
  // Ears peek out under the curls.
  h.rect(Math.round(cx - 7.5), Math.round(cy + 1), 2, 3, SKIN);
  h.rect(Math.round(cx + 6.5), Math.round(cy + 1), 2, 3, SKIN_SH);
  // Curly mop: a dark mass covered in small shaded curls. Each pixel takes
  // the nearest curl; light comes from the top left, crevices stay dark.
  const curls: [number, number][] = [];
  const rows = [-5.6, -2.2, 1.2, 4.4];
  rows.forEach((ry, i) => {
    const half = Math.sqrt(Math.max(0, 1 - (ry / 7.8) ** 2)) * 7.4;
    const n = Math.max(2, Math.round((half * 2) / 3.7));
    for (let k = 0; k <= n; k++) {
      const jx = Math.sin(k * 2.7 + i * 1.3) * 0.6;
      const jy = Math.cos(k * 1.9 + i * 2.1) * 0.5;
      curls.push([-half + (k / n) * half * 2 + (i & 1 ? 0.9 : -0.3) + jx, ry + jy]);
    }
  });
  for (let y = Math.floor(cy - 9); y <= Math.ceil(cy + 8); y++)
    for (let x = Math.floor(cx - 9); x <= Math.ceil(cx + 9); x++) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      let best = 99;
      let lx = 0;
      let ly = 0;
      for (const [ux, uy] of curls) {
        const d = (dx - ux) ** 2 + (dy - uy) ** 2;
        if (d < best) {
          best = d;
          lx = dx - ux;
          ly = dy - uy;
        }
      }
      const inMass = (dx / 7) ** 2 + (dy / 6.6) ** 2 <= 1;
      if (!inMass && (best > 4.4 || (dx / 8.3) ** 2 + (dy / 7.6) ** 2 > 1)) continue;
      if (dy > 6.2) continue; // tidy nape
      const g = dx * 0.5 + dy * 0.8; // global light: top left bright
      const l = lx * 0.7 + ly * 0.9; // local curl light
      let c: string;
      if (best > 4.2 || l > 1.35) c = HAIR[0];
      else if (l < -1.1 && best > 0.8) c = g < 0 ? HAIR[3] : g < 4 ? HAIR[2] : HAIR[1];
      else c = g < -1 ? HAIR[2] : g < 4.5 ? HAIR[1] : HAIR[0];
      h.set(x, y, c);
    }
  stamp(f, h);
}

function paintFrame(p: Pose): Layer {
  const f = new Layer(DAVID_FW, DAVID_FH);
  const crouch = p.crouch;
  const drop = crouch ? 11 : 0;
  const b = p.b + drop;
  const hipY = 34 + b - (crouch ? 3 : 0);
  const top = 17 + b;
  const hem = crouch ? hipY + 2 : 34 + b;
  const headY = 10 + b;
  const shoulderY = top + 2;
  const slx = CX - 7 + p.lean;
  const srx = CX + 7 + p.lean;

  // Back to front: a raised far arm would go first, but from behind both arms
  // sit beside the body, so: legs, tunic, arms, head, sling.
  paintLegs(f, p, hipY);
  paintTorso(f, p, top, hem);
  paintArm(f, p, -1, slx, shoulderY);
  const [hx, hy] = paintArm(f, p, 1, srx, shoulderY);
  paintHead(f, p, headY);
  paintSling(f, hx, hy, p.sling);
  return f;
}

const BASE: Pose = {
  b: 0,
  lean: 0,
  armL: "mid",
  armR: "mid",
  legL: "plant",
  legR: "plant",
  sling: 0,
  headDx: 0,
  headDy: 0,
  crouch: false,
};

const POSES: Pose[] = [
  // Run: contact left, passing, contact right, passing (body rises on the passes).
  { ...BASE, b: 1, armL: "back", armR: "fwd", legL: "plant", legR: "kick", sling: -0.5 },
  { ...BASE, b: -1, armL: "mid", armR: "mid", legL: "lift", legR: "pass", sling: 0.15 },
  { ...BASE, b: 1, armL: "fwd", armR: "back", legL: "kick", legR: "plant", sling: 0.6 },
  { ...BASE, b: -1, armL: "mid", armR: "mid", legL: "pass", legR: "lift", sling: 0.1 },
  // Jump: arms up, knees tucked.
  { ...BASE, b: -3, armL: "up", armR: "up", legL: "tuck", legR: "tuck", sling: 2.6 },
  // Duck: low crouch, hands on knees.
  { ...BASE, armL: "knee", armR: "knee", legL: "crouch", legR: "crouch", sling: 0.4, crouch: true },
  // Hit: knocked sideways, arms flung out.
  {
    ...BASE,
    b: 0,
    lean: 2,
    armL: "fling",
    armR: "fling",
    legL: "plant",
    legR: "splay",
    sling: 1.9,
    headDx: 1,
    headDy: 1,
  },
];

/** Paints the seven frames into one strip canvas. */
export function bakeDavid(): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = DAVID_FW * DAVID_FRAMES;
  c.height = DAVID_FH;
  const g = c.getContext("2d");
  if (!g) return c;
  POSES.forEach((p, i) => {
    const f = paintFrame(p);
    for (let y = 0; y < f.h; y++)
      for (let x = 0; x < f.w; x++) {
        const col = f.get(x, y);
        if (!col) continue;
        g.fillStyle = col;
        g.fillRect(i * DAVID_FW + x, y, 1, 1);
      }
  });
  return c;
}
