// David seen from behind and a little above, painted as pixel art at load
// time (no image file). A small part-based painter lays down legs, tunic,
// arms, head and sling, each part with its own dark outline, in the palette
// of the pastoral atlas. Everything is drawn at 1 game px per pixel, the same
// pixel size as the rest of the world.
//
// Frames sit side by side, DAVID_FW x DAVID_FH game px each; the soles touch
// row DAVID_FOOT and the body is centred on column DAVID_FW / 2.

export const DAVID_FW = 48;
export const DAVID_FH = 80;
export const DAVID_FOOT = 77; // last row of the soles

/** Frame indices in the strip. */
export const DF = {
  run: 0, // 8 frames: contact, down, pass, up, then the other leg
  jumpUp: 8,
  jumpFall: 9,
  land: 10,
  duck: 11, // 2 frames
  hit: 13,
} as const;
export const DAVID_FRAMES = 14;

const O = "#2e1a12"; // outline
const HAIR = ["#3a1f14", "#5a2f1f", "#7a4128", "#9c5832", "#bf7442"]; // crevice .. rim light
const SKIN = "#f2c296";
const SKIN_SH = "#d89468";
const SKIN_DEEP = "#b8734a";
const TUNIC_HI = "#fffaf0";
const TUNIC = "#f8f3e7";
const TUNIC_SH = "#e2cca8";
const TUNIC_DEEP = "#c0ae89";
const BELT = "#8b4e34";
const BELT_DARK = "#5e3322";
const BELT_LIGHT = "#a75934";
const STRAP = "#a75934";
const STRAP_LIGHT = "#c06d40";
const BAG = "#8b4e34";
const BAG_LIGHT = "#b0683e";
const BAG_DARK = "#6a3a26";
const SOLE = "#4b271e";
const SOLE_LIGHT = "#703a27";
const SANDAL = "#8b4e34";
const CORD = "#6a3a26";
const STONE = "#b3ae95";
const STONE_DARK = "#7d735b";

class Layer {
  px: (string | null)[];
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
  /** Filled ellipse; `shade(nx, ny)` (normalised offsets) picks the colour. */
  ellipse(
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    shade: (nx: number, ny: number) => string | null,
  ) {
    for (let y = Math.floor(cy - ry - 1); y <= Math.ceil(cy + ry + 1); y++)
      for (let x = Math.floor(cx - rx - 1); x <= Math.ceil(cx + rx + 1); x++) {
        const nx = (x + 0.5 - cx) / rx;
        const ny = (y + 0.5 - cy) / ry;
        if (nx * nx + ny * ny <= 1) {
          const c = shade(nx, ny);
          if (c) this.set(x, y, c);
        }
      }
  }
  /** 1 px line. */
  thin(x0: number, y0: number, x1: number, y1: number, c: string) {
    const n = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))));
    for (let i = 0; i <= n; i++) this.set(x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n, c);
  }
  /**
   * Tapered thick segment from radius r0 to r1. `shade(side, t)` gets the
   * signed sideways offset (-1 left edge .. 1 right edge) and the position
   * along the segment.
   */
  limb(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    r0: number,
    r1: number,
    shade: (side: number, t: number) => string,
  ) {
    const len = Math.hypot(x1 - x0, y1 - y0) || 1;
    const ux = (x1 - x0) / len;
    const uy = (y1 - y0) / len;
    const r = Math.max(r0, r1);
    for (let y = Math.floor(Math.min(y0, y1) - r - 1); y <= Math.ceil(Math.max(y0, y1) + r + 1); y++)
      for (let x = Math.floor(Math.min(x0, x1) - r - 1); x <= Math.ceil(Math.max(x0, x1) + r + 1); x++) {
        const px = x + 0.5 - x0;
        const py = y + 0.5 - y0;
        let t = (px * ux + py * uy) / len;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const cx = x0 + (x1 - x0) * t;
        const cy = y0 + (y1 - y0) * t;
        const dx = x + 0.5 - cx;
        const dy = y + 0.5 - cy;
        const rr = r0 + (r1 - r0) * t;
        const d2 = dx * dx + dy * dy;
        if (d2 > rr * rr) continue;
        // Sideways offset: cross product with the direction, normalised.
        const side = (dx * -uy + dy * ux) / rr;
        this.set(x, y, shade(uy >= 0 ? -side : side, t));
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

interface Leg {
  knee: [number, number];
  foot: [number, number];
  /** The sole faces the camera (foot kicked up behind). */
  sole: boolean;
}

interface Arm {
  elbow: [number, number];
  hand: [number, number];
  /** Hand swings in front of the body (drawn behind the tunic). */
  front: boolean;
}

interface Pose {
  /** Body drop in px (+ is down): the bounce. */
  b: number;
  /** Shoulder tilt: + raises the left shoulder. */
  tilt: number;
  /** Sideways lean of head and shoulders. */
  lean: number;
  legL: Leg;
  legR: Leg;
  armL: Arm;
  armR: Arm;
  /** Sling swing angle, radians from straight down (+ swings right). */
  sling: number;
  /** Extra head offset and hair lag. */
  headDy: number;
  hairLag: number;
  /** Tunic widening (squash) and hem sway. */
  squash: number;
  sway: number;
  /** Shorter torso (crouch). */
  hunch: number;
}

const CX = DAVID_FW / 2; // 24
const HIP_Y = 55;
const SHOULDER_Y = 37;
const HEAD_Y = 23;

// Shading helpers: light comes from the top left.
const skin = (side: number) => (side > 0.35 ? SKIN_SH : SKIN);
const skinDark = (side: number) => (side > -0.2 ? SKIN_SH : SKIN);

function paintLeg(dst: Layer, hx: number, hy: number, leg: Leg, side: number, far: boolean) {
  const l = new Layer(dst.w, dst.h);
  const [kx, ky] = leg.knee;
  const [fx, fy] = leg.foot;
  const shade = far ? skinDark : skin;
  l.limb(hx, hy, kx, ky, 2.8, 2.4, shade);
  if (leg.sole) {
    // Calf folds back up towards the camera: knee lower than the foot.
    l.limb(kx, ky, fx, fy + 2, 2.3, 1.9, (s) => (s > -0.1 ? SKIN_SH : SKIN));
    const x0 = Math.round(fx) - 2;
    const y0 = Math.round(fy) - 1;
    l.rect(x0, y0, 5, 4, SOLE);
    l.rect(x0 + 1, y0 + 1, 3, 2, SOLE_LIGHT);
    l.set(x0 + 2, y0 + 3, SOLE);
    l.rect(x0 + 1, y0 - 1, 3, 1, SANDAL); // heel strap
  } else {
    l.limb(kx, ky, fx, fy - 3, 2.3, 1.8, shade);
    // Heel and sandal seen from behind.
    const x0 = Math.round(fx) - 2;
    const y0 = Math.round(fy);
    l.rect(x0, y0 - 3, 5, 3, far ? SKIN_SH : SKIN);
    l.rect(x0 + (side > 0 ? 3 : 0), y0 - 3, 2, 3, SKIN_SH);
    l.rect(x0, y0 - 2, 5, 1, SANDAL); // ankle strap
    l.rect(x0, y0, 5, 1, SOLE);
    l.set(x0 + 2, y0 - 4, SANDAL);
  }
  stamp(dst, l);
}

function paintTorso(dst: Layer, p: Pose) {
  const t = new Layer(dst.w, dst.h);
  const top = SHOULDER_Y - 2 + p.b + p.hunch;
  const hem = HIP_Y + 4 + p.b;
  const waist = Math.round(top + (hem - top) * 0.5);
  const sq = p.squash;
  for (let y = top; y <= hem; y++) {
    const k = (y - top) / Math.max(1, hem - top);
    let hw: number;
    if (y === top) hw = 6;
    else if (y === top + 1) hw = 8.5;
    else if (y < waist) hw = 9.5 - 1.2 * k;
    else hw = 8.6 + (y - waist) * 0.32;
    hw += sq * (y < waist ? 0.5 : 1);
    const cx = CX - 0.5 + p.lean * (1 - k) + (y > waist + 3 ? p.sway * ((y - waist - 3) / 6) : 0);
    // Shoulders tilt with the arm swing.
    const tiltY = y < top + 3 ? 0 : 0;
    void tiltY;
    const xl = Math.round(cx - hw);
    const xr = Math.round(cx + hw);
    for (let x = xl; x <= xr; x++) {
      const rx = (x - xl) / Math.max(1, xr - xl); // 0 left .. 1 right
      let c = TUNIC;
      if (rx < 0.22 && y < waist) c = TUNIC_HI;
      if (rx > 0.7) c = TUNIC_SH;
      if (rx > 0.88 && y > top + 1) c = TUNIC_DEEP;
      if (y >= hem - 1) c = rx > 0.55 ? TUNIC_DEEP : TUNIC_SH;
      t.set(x, y, c);
    }
    // Shoulder tilt: trim the low shoulder's top row.
    if (y === top + 1) {
      if (p.tilt > 0) t.set(xr, y, null as unknown as string);
      if (p.tilt < 0) t.set(xl, y, null as unknown as string);
    }
  }
  // Ragged hem.
  for (let x = CX - 10; x <= CX + 10; x += 3) t.set(x + p.sway, hem + 1, TUNIC_SH);
  // Spine fold and side folds below the belt.
  for (let y = top + 3; y < waist - 1; y++) t.set(CX + Math.round(p.lean * 0.5), y, TUNIC_SH);
  for (let y = waist + 3; y < hem - 1; y++) {
    t.set(CX - 4 + Math.round(p.sway * 0.5), y, TUNIC_SH);
    if (y > waist + 4) t.set(CX + 3 + Math.round(p.sway * 0.7), y, TUNIC_SH);
  }
  // Nape and collar.
  const L = Math.round(p.lean);
  t.rect(CX - 2 + L, top, 4, 1, TUNIC_SH);
  // Belt with a hanging knot.
  const bl = Math.round(p.lean * 0.5);
  for (let x = CX - 10 - sq + bl; x <= CX + 9 + sq + bl; x++) {
    if (t.get(x, waist)) t.set(x, waist, x < CX - 4 ? BELT_LIGHT : BELT);
    if (t.get(x, waist + 1)) t.set(x, waist + 1, BELT_DARK);
  }
  t.rect(CX - 6 + bl, waist + 2, 1, 4, BELT);
  t.rect(CX - 4 + bl, waist + 2, 1, 3, BELT_DARK);
  t.set(CX - 5 + bl, waist + 1, BELT_LIGHT);
  // Bag strap from the left shoulder to the right hip.
  const sy0 = top + 1;
  const n = waist - sy0;
  for (let i = 0; i <= n; i++) {
    const y = sy0 + i;
    const x = Math.round(CX - 6 + L + (i * 15) / n);
    t.set(x, y, STRAP);
    t.set(x + 1, y, STRAP_LIGHT);
    t.set(x + 2, y, STRAP);
  }
  stamp(dst, t);
  // Shepherd's bag on the right hip, its own outline over the tunic.
  const bag = new Layer(dst.w, dst.h);
  const bx = CX + 6 + bl + Math.round(p.sway * 0.4);
  const by = waist;
  bag.rect(bx, by, 7, 7, BAG);
  bag.rect(bx, by, 7, 2, BAG_LIGHT);
  bag.rect(bx + 5, by + 2, 2, 5, BAG_DARK);
  bag.rect(bx + 1, by + 6, 5, 1, BAG_DARK);
  bag.set(bx + 3, by + 2, BELT_DARK);
  stamp(dst, bag);
  return { top, hem, waist };
}

function paintArm(dst: Layer, p: Pose, arm: Arm, side: number) {
  const a = new Layer(dst.w, dst.h);
  const sx = CX + side * 8.5 + p.lean - 0.5 + (side > 0 ? 0.5 : 0);
  const sy = SHOULDER_Y + p.b + p.hunch - (side < 0 ? p.tilt : -p.tilt) * 0.5;
  const [ex, ey] = arm.elbow;
  const [hx, hy] = arm.hand;
  const shaded = side > 0 || arm.front;
  // Short sleeve over the upper arm, then skin.
  a.limb(sx, sy, ex, ey, 2.6, 2.1, (s, t) => {
    if (t < 0.42) return s > 0.3 || shaded ? TUNIC_SH : TUNIC;
    return s > 0.3 || shaded ? SKIN_SH : SKIN;
  });
  a.limb(ex, ey, hx, hy, 2.0, 1.7, (s) => (s > 0.2 || shaded ? SKIN_SH : SKIN));
  a.ellipse(hx, hy + 0.5, 2.2, 2.2, (nx, ny) => (nx + ny > 0.5 ? SKIN_DEEP : nx + ny > -0.2 ? SKIN_SH : SKIN));
  stamp(dst, a);
  return [hx, hy] as const;
}

function paintSling(dst: Layer, hx: number, hy: number, ang: number) {
  // Two cords from the hand to a leather pouch with a stone.
  const len = 11;
  const px = hx + Math.sin(ang) * len;
  const py = hy + 1 + Math.cos(ang) * len;
  const s = new Layer(dst.w, dst.h);
  s.thin(hx - 0.5, hy + 1.5, px - 1, py, CORD);
  s.thin(hx + 0.5, hy + 1.5, px + 1, py, CORD);
  stamp(dst, s, false);
  const pouch = new Layer(dst.w, dst.h);
  pouch.ellipse(px + 0.5, py + 0.8, 2.6, 2, (nx, ny) => (ny > 0.3 ? BAG_DARK : BAG));
  pouch.set(px, py, STONE);
  pouch.set(px + 1, py, STONE_DARK);
  stamp(dst, pouch);
}

function paintHead(dst: Layer, p: Pose, top: number) {
  const cx = CX - 0.5 + p.lean;
  const cy = HEAD_Y + 2 + p.b + p.headDy + p.hunch;
  const h = new Layer(dst.w, dst.h);
  // Nape of the neck between the curls and the collar.
  const ny = Math.round(cy + 5);
  h.rect(Math.round(cx - 2), ny, 5, Math.max(1, top - ny + 1), SKIN_SH);
  h.rect(Math.round(cx - 2), ny, 2, 1, SKIN);
  // Ears peek out under the curls.
  h.rect(Math.round(cx - 8), Math.round(cy), 2, 4, SKIN);
  h.set(Math.round(cx - 8), Math.round(cy + 2), SKIN_SH);
  h.rect(Math.round(cx + 7), Math.round(cy), 2, 4, SKIN_SH);
  stamp(dst, h);

  // Curly mop built from overlapping round curls, painted from the crown
  // down so lower curls overlap the ones above. Each curl has a dark
  // underside, a mid body and a bright crescent on its top left.
  const hair = new Layer(dst.w, dst.h);
  const lag = p.hairLag;
  const rows: [number, number, number][] = [
    // y offset, half width, count
    [-6.5, 3.6, 3],
    [-3.8, 6.0, 4],
    [-0.8, 6.8, 5],
    [2.2, 6.4, 4],
    [4.6, 4.6, 3],
  ];
  // Bottom row first: each curl's dark underside then overlaps the bright
  // top of the curl below, which separates them.
  for (let i = rows.length - 1; i >= 0; i--) {
    const [ry, half, n] = rows[i];
    for (let k = 0; k < n; k++) {
      const ux = Math.round(cx + (n === 1 ? 0 : -half + (k / (n - 1)) * half * 2) + (i === 4 ? lag * 0.5 : 0));
      const uy = Math.round(cy + ry + (i >= 3 ? lag * 0.5 : 0) + ((k + i) % 2) * 0.5);
      const r = i === 4 ? 2.4 : 2.8;
      const g = (ux - cx) * 0.5 + (uy - cy) * 0.6; // + is the shadow side
      const mid = g < -2.5 ? HAIR[3] : g < 2.5 ? HAIR[2] : HAIR[1];
      const lit = g < -2.5 ? HAIR[4] : g < 2.5 ? HAIR[3] : HAIR[2];
      const dark = g < 0 ? HAIR[1] : HAIR[0];
      for (let y = uy - 3; y <= uy + 3; y++)
        for (let x = ux - 3; x <= ux + 3; x++) {
          const dx = x - ux;
          const dy = y - uy;
          if (dx * dx + dy * dy > r * r) continue;
          let c = mid;
          if (dy >= 2 || (dx >= 2 && dy >= 0) || (dx >= 1 && dy >= 1)) c = dark;
          else if ((dx === -1 && dy === -1) || (dx === 0 && dy === -2) || (dx === -2 && dy === 0)) c = lit;
          hair.set(x, y, c);
        }
    }
  }
  stamp(dst, hair);
}

function paintFrame(p: Pose): Layer {
  const f = new Layer(DAVID_FW, DAVID_FH);
  const hipY = HIP_Y + p.b;
  const hl = CX - 3.5 + p.lean * 0.2;
  const hr = CX + 2.5 + p.lean * 0.2;
  // Back to front. The leg reaching forward is farther away and goes first;
  // an arm swinging forward is hidden in front of the body.
  const lFar = p.legL.foot[1] < p.legR.foot[1];
  const legs: [Leg, number, number][] = lFar
    ? [
        [p.legL, hl, -1],
        [p.legR, hr, 1],
      ]
    : [
        [p.legR, hr, 1],
        [p.legL, hl, -1],
      ];
  if (p.armL.front) paintArm(f, p, p.armL, -1);
  let hand: readonly [number, number] | null = null;
  if (p.armR.front) {
    hand = paintArm(f, p, p.armR, 1);
    paintSling(f, hand[0], hand[1], p.sling);
  }
  paintLeg(f, legs[0][1], hipY, legs[0][0], legs[0][2], true);
  paintLeg(f, legs[1][1], hipY, legs[1][0], legs[1][2], false);
  const { top } = paintTorso(f, p);
  // A foot kicked up behind passes in front of the hem.
  for (const [leg, hx, side] of legs)
    if (leg.sole && leg.foot[1] < HIP_Y + 6 + p.b) paintLeg(f, hx, hipY, leg, side, false);
  if (!p.armL.front) paintArm(f, p, p.armL, -1);
  paintHead(f, p, top);
  if (!p.armR.front) {
    hand = paintArm(f, p, p.armR, 1);
    paintSling(f, hand[0], hand[1], p.sling);
  }
  return f;
}

// ----- Poses -----

const F = DAVID_FOOT;
const SL = CX - 9; // shoulder columns
const SR = CX + 9;

/** A leg planted under the hip; `bend` pushes the knee out. */
function plant(hx: number, b: number, bend = 0, lift = 0): Leg {
  return { knee: [hx + bend * 0.6, HIP_Y + b + 10], foot: [hx + bend * 0.3, F - lift], sole: false };
}

/** A foot kicked up behind (sole to the camera) at height `h` above the ground. */
function kick(hx: number, b: number, h: number, out: number): Leg {
  return { knee: [hx + out * 0.6, Math.min(F - 6, HIP_Y + b + 12)], foot: [hx + out, F - h], sole: true };
}

/** A leg swinging forward, away from the camera: short, foot higher on screen. */
function reach(hx: number, b: number, h: number): Leg {
  return { knee: [hx, HIP_Y + b + 8], foot: [hx, F - h], sole: false };
}

/** Arm swung back towards the camera: low hand beside the hip. */
function armBack(side: number, b: number, amt = 1): Arm {
  const sx = side < 0 ? SL : SR;
  return {
    elbow: [sx + side * (2.5 + amt), SHOULDER_Y + b + 7],
    hand: [sx + side * (1 + amt * 1.5), SHOULDER_Y + b + 13 + amt],
    front: false,
  };
}

/** Arm swung forward: elbow out, hand hidden in front of the chest. */
function armFwd(side: number, b: number): Arm {
  const sx = side < 0 ? SL : SR;
  return { elbow: [sx + side * 2.5, SHOULDER_Y + b + 5], hand: [sx - side * 2, SHOULDER_Y + b + 3], front: true };
}

function armMid(side: number, b: number): Arm {
  const sx = side < 0 ? SL : SR;
  return { elbow: [sx + side * 2.5, SHOULDER_Y + b + 6], hand: [sx + side * 1.5, SHOULDER_Y + b + 11], front: false };
}

const HL = CX - 3.5;
const HR = CX + 2.5;

const BASE = {
  tilt: 0,
  lean: 0,
  headDy: 0,
  hairLag: 0,
  squash: 0,
  sway: 0,
  hunch: 0,
};

function runPose(i: number): Pose {
  // i in 0..3 is the left leg's stride; mirrored for 4..7.
  const m = i >= 4;
  const k = i % 4;
  let p: Pose;
  switch (k) {
    case 0: // contact: front foot down, back foot kicked high
      p = {
        ...BASE,
        b: 1,
        legL: plant(HL, 1, 0, 1),
        legR: kick(HR, 1, 15, 1),
        armL: armFwd(-1, 1),
        armR: armBack(1, 1, 1.2),
        sling: -0.35,
        tilt: 1,
        hairLag: -1,
        sway: 1,
      };
      break;
    case 1: // down: knee bends, body lowest and a little wider
      p = {
        ...BASE,
        b: 3,
        legL: plant(HL, 3, -1.5),
        legR: kick(HR, 3, 10, 0.5),
        armL: armMid(-1, 3),
        armR: armBack(1, 3, 0.6),
        sling: 0.1,
        tilt: 0,
        hairLag: 1,
        squash: 1,
        sway: 0,
      };
      break;
    case 2: // pass: the back leg swings through
      p = {
        ...BASE,
        b: 0,
        legL: plant(HL, 0, 0),
        legR: reach(HR, 0, 6),
        armL: armMid(-1, 0),
        armR: armMid(1, 0),
        sling: 0.4,
        tilt: -1,
        hairLag: 1,
        sway: -1,
      };
      break;
    default: // up: push off, both feet in the air, body highest
      p = {
        ...BASE,
        b: -2,
        legL: kick(HL, -2, 7, -0.5),
        legR: reach(HR, -2, 8),
        armL: armBack(-1, -2, 0.8),
        armR: armFwd(1, -2),
        sling: 0.7,
        tilt: -1,
        hairLag: 0,
        sway: -1,
      };
  }
  if (m) p = mirror(p);
  return p;
}

/** Swaps the two sides of a pose (the sling stays in the right hand). */
function mirror(p: Pose): Pose {
  const mx = (x: number) => DAVID_FW - 1 - x;
  const leg = (l: Leg): Leg => ({ knee: [mx(l.knee[0]), l.knee[1]], foot: [mx(l.foot[0]), l.foot[1]], sole: l.sole });
  const arm = (a: Arm): Arm => ({ elbow: [mx(a.elbow[0]), a.elbow[1]], hand: [mx(a.hand[0]), a.hand[1]], front: a.front });
  return {
    ...p,
    legL: leg(p.legR),
    legR: leg(p.legL),
    armL: arm(p.armR),
    armR: arm(p.armL),
    tilt: -p.tilt,
    lean: -p.lean,
    sway: -p.sway,
    sling: -p.sling,
  };
}

function poses(): Pose[] {
  const list: Pose[] = [];
  for (let i = 0; i < 8; i++) list.push(runPose(i));
  // Jump, rising: knees tucked, arms up and out, sling flying.
  list.push({
    ...BASE,
    b: -3,
    legL: { knee: [HL - 2, HIP_Y + 5], foot: [HL - 3, F - 14], sole: true },
    legR: { knee: [HR + 2, HIP_Y + 5], foot: [HR + 3, F - 14], sole: true },
    armL: { elbow: [SL - 5, SHOULDER_Y - 4], hand: [SL - 7, SHOULDER_Y - 10], front: false },
    armR: { elbow: [SR + 5, SHOULDER_Y - 4], hand: [SR + 7, SHOULDER_Y - 10], front: false },
    sling: 2.7,
    hairLag: 2,
    headDy: 0,
  });
  // Jump, falling: legs reach for the ground, arms out for balance.
  list.push({
    ...BASE,
    b: -2,
    legL: { knee: [HL - 1.5, HIP_Y + 9], foot: [HL - 2, F - 6], sole: false },
    legR: { knee: [HR + 1.5, HIP_Y + 9], foot: [HR + 2, F - 6], sole: false },
    armL: { elbow: [SL - 5, SHOULDER_Y + 2], hand: [SL - 9, SHOULDER_Y - 1], front: false },
    armR: { elbow: [SR + 5, SHOULDER_Y + 2], hand: [SR + 9, SHOULDER_Y - 1], front: false },
    sling: 2.2,
    hairLag: -2,
  });
  // Landing squash: knees bent out, body low and wide.
  list.push({
    ...BASE,
    b: 6,
    legL: { knee: [HL - 4, HIP_Y + 14], foot: [HL - 3, F], sole: false },
    legR: { knee: [HR + 4, HIP_Y + 14], foot: [HR + 3, F], sole: false },
    armL: { elbow: [SL - 4, SHOULDER_Y + 12], hand: [SL - 4, SHOULDER_Y + 18], front: false },
    armR: { elbow: [SR + 4, SHOULDER_Y + 12], hand: [SR + 4, SHOULDER_Y + 18], front: false },
    sling: 0.3,
    hairLag: 2,
    squash: 2,
  });
  // Duck: a deep crouch, head tucked, hands on the knees (two frames).
  for (let i = 0; i < 2; i++) {
    const b = 10 + i;
    const sh = SHOULDER_Y + b + 6;
    list.push({
      ...BASE,
      b,
      hunch: 6,
      legL: { knee: [HL - 7, F - 5], foot: [HL - 4, F], sole: false },
      legR: { knee: [HR + 7, F - 5], foot: [HR + 4, F], sole: false },
      armL: { elbow: [SL - 4, sh + 6], hand: [SL - 2, sh + 11 - i], front: false },
      armR: { elbow: [SR + 4, sh + 6], hand: [SR + 2, sh + 11 - i], front: false },
      sling: 0.9 - i * 0.3,
      squash: 2,
      hairLag: i,
      headDy: 2,
    });
  }
  // Hit: knocked sideways, arms flung up, one foot off the ground.
  list.push({
    ...BASE,
    b: 0,
    lean: 3,
    legL: { knee: [HL - 1, HIP_Y + 10], foot: [HL - 2, F], sole: false },
    legR: { knee: [HR + 4, HIP_Y + 8], foot: [HR + 6, F - 9], sole: true },
    armL: { elbow: [SL - 4, SHOULDER_Y - 3], hand: [SL - 6, SHOULDER_Y - 10], front: false },
    armR: { elbow: [SR + 6, SHOULDER_Y - 1], hand: [SR + 10, SHOULDER_Y - 6], front: false },
    sling: 2.4,
    headDy: 1,
    hairLag: -2,
    tilt: -2,
  });
  return list;
}

/** Paints every frame; colours as CSS hex strings (null = transparent). */
export function paintDavid(): (string | null)[][] {
  return poses().map((p) => paintFrame(p).px);
}

/** Paints the frames into one strip canvas. */
export function bakeDavid(): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = DAVID_FW * DAVID_FRAMES;
  c.height = DAVID_FH;
  const g = c.getContext("2d");
  if (!g) return c;
  paintDavid().forEach((px, i) => {
    for (let y = 0; y < DAVID_FH; y++)
      for (let x = 0; x < DAVID_FW; x++) {
        const col = px[y * DAVID_FW + x];
        if (!col) continue;
        g.fillStyle = col;
        g.fillRect(i * DAVID_FW + x, y, 1, 1);
      }
  });
  return c;
}
