// Answer doors of the 3D David map: one closed wooden double door per lane in
// a little gabled frame, with the answer sign above the lintel. The right
// door swings open (sprung, with a bounce) in a burst of golden light; a
// wrong door is smashed and its planks fly as pooled debris with simple
// physics (gravity, spin, bounces, shrink-out). No allocation per frame.

import {
  AdditiveBlending,
  BoxGeometry,
  CanvasTexture,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DoubleSide,
  DynamicDrawUsage,
  Euler,
  Group,
  IcosahedronGeometry,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  PlaneGeometry,
  Quaternion,
  SphereGeometry,
  SRGBColorSpace,
  TorusGeometry,
  Vector3,
  type BufferGeometry,
  type Texture,
} from "three";
import { GeoBuilder, rng } from "./geo";
import { P } from "./palette";

export const SIGN_W = 1.44;
export const SIGN_H = 0.74;
/** Doorway (between the posts). */
export const DOOR_W = 1.2;
export const DOOR_H = 1.95;
const LINTEL_Y = 2.06;
export const SIGN_Y = LINTEL_Y + 0.09 + SIGN_H / 2 + 0.05;
const LEAF_W = DOOR_W / 2;
const PLANKS = 3;
const PLANK_W = LEAF_W / PLANKS;
const OPEN_ANGLE = 1.72;

const IRON = "#4a3a30";
const PLANK_COLS = [P.plank, P.plankDark, P.wood];

const box = (w: number, h: number, d: number) => new BoxGeometry(w, h, d);

/** The frame: posts, lintel, sign board, gable roof, threshold and flowers. */
function frameGeo(): BufferGeometry {
  const b = new GeoBuilder();
  const px = DOOR_W / 2 + 0.08;
  for (const s of [-1, 1]) {
    b.add(box(0.16, LINTEL_Y + 0.1, 0.24), P.wood, {
      p: [s * px, (LINTEL_Y + 0.1) / 2, 0],
      jitter: 0.05,
    });
    b.add(new CylinderGeometry(0.15, 0.17, 0.16, 6), P.stone, { p: [s * px, 0.08, 0] });
    // Iron hinge pins.
    for (const y of [0.4, 1.55])
      b.add(new CylinderGeometry(0.025, 0.025, 0.14, 5), IRON, {
        p: [s * (DOOR_W / 2 + 0.005), y, 0.02],
      });
    // A flower bush at the foot of each post.
    b.add(new IcosahedronGeometry(0.17, 0), P.leaf, {
      p: [s * (px + 0.06), 0.2, 0.16],
      wobble: 0.04,
      seed: 3,
    });
    b.add(new IcosahedronGeometry(0.06, 0), P.flowerA, { p: [s * (px + 0.1), 0.34, 0.26] });
    b.add(new IcosahedronGeometry(0.05, 0), P.clothRed, { p: [s * (px - 0.02), 0.3, 0.3] });
  }
  b.add(box(DOOR_W + 0.44, 0.18, 0.3), P.woodDark, { p: [0, LINTEL_Y, 0], jitter: 0.04 });
  b.add(box(DOOR_W + 0.1, 0.06, 0.4), P.stone, { p: [0, 0.03, 0.02] });
  // Sign board on the lintel.
  b.add(box(SIGN_W + 0.1, SIGN_H + 0.1, 0.07), P.woodDark, { p: [0, SIGN_Y, 0] });
  // Little gable roof over the sign.
  const top = SIGN_Y + SIGN_H / 2 + 0.06;
  for (const s of [-1, 1])
    b.add(box(0.98, 0.07, 0.4), P.roofWood, {
      p: [s * 0.42, top + 0.17, 0],
      r: [0, 0, -s * 0.4],
      jitter: 0.05,
    });
  b.add(box(0.12, 0.1, 0.42), P.woodDark, { p: [0, top + 0.36, 0] });
  return b.build();
}

/** One leaf (side -1: hinge on the left, +1: on the right), hinge at x = 0. */
function leafGeo(side: number, broken: boolean, seed: number): BufferGeometry {
  const b = new GeoBuilder();
  const r = rng(seed);
  const dir = -side; // from the hinge towards the middle
  for (let i = 0; i < PLANKS; i++) {
    const x = dir * (PLANK_W * (i + 0.5));
    const col = PLANK_COLS[(i + (side > 0 ? 1 : 0)) % 3];
    if (!broken) {
      b.add(box(PLANK_W - 0.012, DOOR_H - 0.04, 0.06), col, {
        p: [x, DOOR_H / 2, 0],
        jitter: 0.05,
        seed: i,
      });
      continue;
    }
    // Splintered stubs: what stays on the hinges, shorter towards the middle.
    const lo = [1.15, 0.6, 0.22][i] + r() * 0.15;
    const hi = [0.55, 0.28, 0][i] + r() * 0.1;
    b.add(box(PLANK_W - 0.012, lo, 0.06), col, { p: [x, lo / 2, 0], seed: i });
    b.add(new ConeGeometry(PLANK_W * 0.42, 0.22 + r() * 0.12, 4), col, {
      p: [x + (r() - 0.5) * 0.04, lo + 0.08, 0],
      r: [0, 0, (r() - 0.5) * 0.5],
      s: [1, 1, 0.25],
    });
    if (hi > 0.05) {
      b.add(box(PLANK_W - 0.012, hi, 0.06), col, {
        p: [x, DOOR_H - 0.02 - hi / 2, 0],
        seed: i + 4,
      });
      b.add(new ConeGeometry(PLANK_W * 0.4, 0.18, 4), col, {
        p: [x, DOOR_H - 0.02 - hi - 0.06, 0],
        r: [Math.PI, 0, 0],
        s: [1, 1, 0.25],
      });
    }
  }
  // Battens, a diagonal brace and iron straps on the side facing David.
  const w = LEAF_W - 0.02;
  const cx = dir * (LEAF_W / 2);
  if (!broken) {
    for (const y of [0.42, 1.55])
      b.add(box(w, 0.13, 0.05), P.woodDark, { p: [cx, y, 0.05], jitter: 0.04 });
    const len = Math.hypot(w - 0.1, 1.13);
    b.add(box(0.11, len, 0.045), P.woodDark, {
      p: [cx, (0.42 + 1.55) / 2, 0.045],
      r: [0, 0, dir * Math.atan2(w - 0.1, 1.13)],
    });
    for (const y of [0.42, 1.55]) {
      b.add(box(0.3, 0.05, 0.02), IRON, { p: [dir * 0.15, y, 0.08] });
      b.add(new SphereGeometry(0.018, 5, 4), IRON, { p: [dir * 0.27, y, 0.085] });
    }
    // Ring handle near the middle.
    b.add(new TorusGeometry(0.05, 0.012, 4, 10), IRON, { p: [dir * (LEAF_W - 0.09), 1.0, 0.08] });
    b.add(new SphereGeometry(0.024, 6, 4), IRON, { p: [dir * (LEAF_W - 0.09), 1.05, 0.075] });
  } else {
    b.add(box(PLANK_W * 1.7, 0.13, 0.05), P.woodDark, { p: [dir * PLANK_W * 0.85, 0.42, 0.05] });
    b.add(box(0.3, 0.05, 0.02), IRON, { p: [dir * 0.15, 0.42, 0.08] });
  }
  return b.build();
}

/** Soft golden radial glow (white centre, gold edge, transparent rim). */
function glowTexture(): CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  if (g) {
    const gr = g.createRadialGradient(64, 76, 4, 64, 64, 64);
    gr.addColorStop(0, "rgba(255,252,225,1)");
    gr.addColorStop(0.35, "rgba(255,222,120,0.85)");
    gr.addColorStop(0.7, "rgba(250,170,50,0.3)");
    gr.addColorStop(1, "rgba(250,160,40,0)");
    g.fillStyle = gr;
    g.fillRect(0, 0, 128, 128);
  }
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  return t;
}

/** Shared geometry and textures of the three doors. */
export class DoorKit {
  readonly frame = frameGeo();
  readonly leafL = leafGeo(-1, false, 11);
  readonly leafR = leafGeo(1, false, 12);
  readonly brokenL = leafGeo(-1, true, 13);
  readonly brokenR = leafGeo(1, true, 14);
  readonly glowPlane = new PlaneGeometry(DOOR_W, DOOR_H);
  readonly floorPlane = new PlaneGeometry(DOOR_W * 1.6, 3.2);
  readonly signPlane = new PlaneGeometry(SIGN_W, SIGN_H);
  readonly glowTex = glowTexture();

  dispose() {
    for (const g of [
      this.frame,
      this.leafL,
      this.leafR,
      this.brokenL,
      this.brokenR,
      this.glowPlane,
      this.floorPlane,
      this.signPlane,
    ])
      g.dispose();
    this.glowTex.dispose();
  }
}

const enum DoorState {
  Closed,
  Open,
  Smashed,
}

export class Door {
  readonly root = new Group();
  /** Track position of the door (set by the engine when it is placed). */
  pos = 0;
  private hingeL = new Group();
  private hingeR = new Group();
  private wholeL: Mesh;
  private wholeR: Mesh;
  private brokenL: Mesh;
  private brokenR: Mesh;
  private glow: Mesh;
  private floor: Mesh;
  private woodMat: MeshLambertMaterial;
  private signMat: MeshBasicMaterial;
  private glowMat: MeshBasicMaterial;
  private floorMat: MeshBasicMaterial;
  private state = DoorState.Closed;
  private ang = 0;
  private angV = 0;
  private target = 0;
  private glowAmt = 0;
  private glowPeak = 1;
  /** Seconds since the door opened (for the light). */
  openT = 0;

  constructor(kit: DoorKit, signTex: Texture) {
    this.woodMat = new MeshLambertMaterial({ vertexColors: true, transparent: true });
    this.signMat = new MeshBasicMaterial({ map: signTex, toneMapped: false, transparent: true });
    this.glowMat = new MeshBasicMaterial({
      map: kit.glowTex,
      color: new Color("#ffd98a"),
      transparent: true,
      blending: AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
      fog: false,
      opacity: 0,
    });
    this.floorMat = this.glowMat.clone();
    this.floorMat.side = DoubleSide;

    const mk = (g: BufferGeometry, parent: Group) => {
      const m = new Mesh(g, this.woodMat);
      m.castShadow = true;
      m.receiveShadow = true;
      parent.add(m);
      return m;
    };
    mk(kit.frame, this.root);
    const hx = DOOR_W / 2;
    this.hingeL.position.set(-hx, 0, 0);
    this.hingeR.position.set(hx, 0, 0);
    this.root.add(this.hingeL, this.hingeR);
    this.wholeL = mk(kit.leafL, this.hingeL);
    this.wholeR = mk(kit.leafR, this.hingeR);
    this.brokenL = mk(kit.brokenL, this.hingeL);
    this.brokenR = mk(kit.brokenR, this.hingeR);

    const sign = new Mesh(kit.signPlane, this.signMat);
    sign.position.set(0, SIGN_Y, 0.04);
    this.root.add(sign);

    this.glow = new Mesh(kit.glowPlane, this.glowMat);
    this.glow.position.set(0, DOOR_H / 2, -0.09);
    this.glow.renderOrder = 6;
    this.root.add(this.glow);
    this.floor = new Mesh(kit.floorPlane, this.floorMat);
    this.floor.rotation.x = -Math.PI / 2;
    this.floor.position.set(0, 0.035, 1.2);
    this.floor.renderOrder = 6;
    this.root.add(this.floor);
    this.reset();
  }

  get isOpen() {
    return this.state === DoorState.Open;
  }

  get isClosed() {
    return this.state === DoorState.Closed;
  }

  /** Light from inside, 0..1 (for the motes the engine spawns). */
  get light() {
    return this.glowAmt;
  }

  reset() {
    this.state = DoorState.Closed;
    this.ang = this.angV = this.target = 0;
    this.glowAmt = 0;
    this.openT = 0;
    this.wholeL.visible = this.wholeR.visible = true;
    this.brokenL.visible = this.brokenR.visible = false;
    this.root.visible = true;
    this.setFade(1);
    this.pose();
  }

  /** Swings both leaves open; `kick` is the initial angular speed. */
  open(kick: number, peak = 1) {
    if (this.state !== DoorState.Closed) return;
    this.state = DoorState.Open;
    this.target = OPEN_ANGLE;
    this.angV = kick;
    this.glowPeak = peak;
    this.openT = 0;
  }

  /** Breaks the leaves: only splintered stubs stay on the hinges. */
  smash() {
    if (this.state === DoorState.Smashed) return;
    this.state = DoorState.Smashed;
    this.wholeL.visible = this.wholeR.visible = false;
    this.brokenL.visible = this.brokenR.visible = true;
    this.target = 0.55;
    this.angV = 9;
  }

  update(dt: number) {
    if (dt <= 0) return;
    if (this.state !== DoorState.Closed) {
      // Stiff, lightly damped spring: a fast swing with a bounce at the end.
      this.angV += ((this.target - this.ang) * 210 - this.angV * 9) * dt;
      this.ang += this.angV * dt;
      if (this.ang > OPEN_ANGLE + 0.12) {
        this.ang = OPEN_ANGLE + 0.12;
        this.angV *= -0.4;
      }
      this.pose();
    }
    if (this.state === DoorState.Open) {
      this.openT += dt;
      const t = this.openT;
      const target = (t < 0.18 ? 1 : 0.55 + 0.45 * Math.exp(-(t - 0.18) * 2.5)) * this.glowPeak;
      this.glowAmt += (target - this.glowAmt) * (1 - Math.exp(-dt * 16));
    } else this.glowAmt = Math.max(0, this.glowAmt - dt * 3);
    this.glowMat.opacity = this.glowAmt * this.fade;
    this.floorMat.opacity = this.glowAmt * 0.75 * this.fade;
    this.glow.visible = this.floor.visible = this.glowMat.opacity > 0.01;
  }

  private fade = 1;

  /** Fades the whole door (once David is through, before the camera passes it). */
  setFade(a: number) {
    if (a === this.fade) return;
    this.fade = a;
    this.woodMat.opacity = a;
    this.signMat.opacity = a;
    this.woodMat.depthWrite = this.signMat.depthWrite = a > 0.99;
  }

  private pose() {
    this.hingeL.rotation.y = this.ang;
    this.hingeR.rotation.y = -this.ang;
  }

  dispose() {
    this.woodMat.dispose();
    this.signMat.dispose();
    this.glowMat.dispose();
    this.floorMat.dispose();
  }
}

// ----- Debris -----

const DEBRIS = 64;
const DEBRIS_G = 24;
const _m = new Matrix4();
const _q = new Quaternion();
const _e = new Euler();
const _p = new Vector3();
const _s = new Vector3();
const _c = new Color();
const DEBRIS_COLS = [P.plank, P.plankDark, P.wood, P.woodDark, "#e2b07a"].map((h) => new Color(h));

/** Pooled flying planks and splinters (in track space: they scroll with it). */
export class Debris {
  readonly mesh: InstancedMesh;
  private geo = new BoxGeometry(1, 1, 1);
  private mat = new MeshLambertMaterial();
  private life = new Float32Array(DEBRIS);
  private max = new Float32Array(DEBRIS);
  private p = new Float32Array(DEBRIS * 3);
  private v = new Float32Array(DEBRIS * 3);
  private r = new Float32Array(DEBRIS * 3);
  private w = new Float32Array(DEBRIS * 3);
  private size = new Float32Array(DEBRIS * 3);
  private next = 0;
  private live = 0;

  constructor() {
    this.mesh = new InstancedMesh(this.geo, this.mat, DEBRIS);
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.mesh.castShadow = true;
    this.mesh.frustumCulled = false;
    for (let i = 0; i < DEBRIS; i++) this.mesh.setColorAt(i, DEBRIS_COLS[0]);
    this.mesh.count = 0;
  }

  spawn(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    sx: number,
    sy: number,
    sz: number,
    life: number,
    color: number,
  ) {
    const i = this.next;
    this.next = (i + 1) % DEBRIS;
    this.life[i] = life;
    this.max[i] = life;
    const k = i * 3;
    this.p[k] = x;
    this.p[k + 1] = y;
    this.p[k + 2] = z;
    this.v[k] = vx;
    this.v[k + 1] = vy;
    this.v[k + 2] = vz;
    this.r[k] = this.r[k + 1] = this.r[k + 2] = 0;
    this.w[k] = (Math.random() - 0.5) * 22;
    this.w[k + 1] = (Math.random() - 0.5) * 12;
    this.w[k + 2] = (Math.random() - 0.5) * 22;
    this.size[k] = sx;
    this.size[k + 1] = sy;
    this.size[k + 2] = sz;
    _c.copy(DEBRIS_COLS[color % DEBRIS_COLS.length]);
    this.mesh.setColorAt(i, _c);
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.live = DEBRIS;
  }

  /**
   * Bursts a door into planks and splinters. `x`, `z` are the door's track
   * position; `push` is the forward speed David carries into it.
   */
  smashDoor(x: number, z: number, push: number) {
    const rnd = Math.random;
    for (let leaf = -1; leaf <= 1; leaf += 2) {
      for (let i = 0; i < PLANKS; i++) {
        const px = x + leaf * (DOOR_W / 2 - PLANK_W * (i + 0.5));
        // Each plank breaks into two or three pieces.
        const n = rnd() < 0.5 ? 2 : 3;
        let y0 = 0.25 + rnd() * 0.3;
        for (let k = 0; k < n; k++) {
          const len = (DOOR_H - 0.4) / n + (rnd() - 0.5) * 0.2;
          const cy = y0 + len / 2;
          y0 += len;
          this.spawn(
            px,
            cy,
            z - 0.05,
            (px - x) * (2.5 + rnd() * 3) + (rnd() - 0.5) * 2,
            1.5 + rnd() * 4.5 + (1.2 - cy) * 0.6,
            -push * (0.55 + rnd() * 0.55),
            PLANK_W * (0.85 + rnd() * 0.2),
            len,
            0.06,
            1.7 + rnd() * 0.6,
            (i + leaf + 2) % 3,
          );
        }
      }
      // Battens.
      for (const y of [0.42, 1.55])
        this.spawn(
          x + leaf * LEAF_W * 0.5,
          y,
          z + 0.04,
          leaf * (1.5 + rnd() * 2),
          2 + rnd() * 3,
          -push * (0.4 + rnd() * 0.5),
          LEAF_W * (0.6 + rnd() * 0.3),
          0.13,
          0.05,
          1.8 + rnd() * 0.5,
          3,
        );
    }
    // Splinters.
    for (let i = 0; i < 18; i++)
      this.spawn(
        x + (rnd() - 0.5) * DOOR_W,
        0.4 + rnd() * 1.4,
        z,
        (rnd() - 0.5) * 7,
        2 + rnd() * 5,
        -push * (0.3 + rnd() * 0.9),
        0.03 + rnd() * 0.03,
        0.12 + rnd() * 0.2,
        0.025,
        1.1 + rnd() * 0.7,
        4,
      );
  }

  update(dt: number) {
    if (this.live === 0 || dt <= 0) return;
    let last = 0;
    for (let i = 0; i < DEBRIS; i++) {
      const k = i * 3;
      if (this.life[i] <= 0) {
        _m.makeScale(0, 0, 0);
        this.mesh.setMatrixAt(i, _m);
        continue;
      }
      last = i + 1;
      this.life[i] -= dt;
      const p = this.p;
      const v = this.v;
      v[k + 1] -= DEBRIS_G * dt;
      p[k] += v[k] * dt;
      p[k + 1] += v[k + 1] * dt;
      p[k + 2] += v[k + 2] * dt;
      this.r[k] += this.w[k] * dt;
      this.r[k + 1] += this.w[k + 1] * dt;
      this.r[k + 2] += this.w[k + 2] * dt;
      // Bounce on the ground (rough half thickness of a tumbling piece).
      const half = Math.min(this.size[k + 1], 0.3) * 0.3 + 0.02;
      if (p[k + 1] < half && v[k + 1] < 0) {
        p[k + 1] = half;
        v[k + 1] *= v[k + 1] < -2 ? -0.38 : 0;
        v[k] *= 0.55;
        v[k + 2] *= 0.55;
        this.w[k] *= 0.5;
        this.w[k + 1] *= 0.5;
        this.w[k + 2] *= 0.5;
      }
      const sc = Math.min(1, this.life[i] / 0.35);
      _e.set(this.r[k], this.r[k + 1], this.r[k + 2]);
      _q.setFromEuler(_e);
      _p.set(p[k], p[k + 1], p[k + 2]);
      _s.set(this.size[k] * sc, this.size[k + 1] * sc, this.size[k + 2] * sc);
      _m.compose(_p, _q, _s);
      this.mesh.setMatrixAt(i, _m);
    }
    this.live = last;
    this.mesh.count = last;
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  clear() {
    this.life.fill(0);
    this.live = 0;
    this.mesh.count = 0;
  }

  dispose() {
    this.geo.dispose();
    this.mat.dispose();
    this.mesh.dispose();
  }
}
