// The scrolling world of the 3D David map.
//
// Track space: everything that scrolls lives in `track` (a Group the engine
// moves forward by the run distance), at z = -pos for track position `pos`.
// The world is laid out in segments like the 2D map (meadow, stream with a
// bridge, village). Each segment owns a terrain chunk (pooled mesh whose
// buffers are rewritten in place) and the scenery instances placed on it,
// which are freed together once the segment is behind the camera. Scenery is
// drawn through one InstancedMesh per prop type.
//
// The sky dome, far hills, Bethlehem and clouds do not scroll (the path is
// straight, so they behave like a backdrop at infinity).

import {
  BackSide,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  DynamicDrawUsage,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  PlaneGeometry,
  Quaternion,
  RepeatWrapping,
  ShaderMaterial,
  SphereGeometry,
  SRGBColorSpace,
  Vector3,
  type Material,
  type Object3D,
} from "three";
import type { PropGeos } from "./assets";
import { rng } from "./geo";
import {
  balesGeo,
  bridgeGeo,
  cloudGeo,
  cottageGeo,
  haystackGeo,
  hillsGeo,
  LANE,
  PATH_HALF,
  reedsGeo,
  tuftGeo,
  sheepGeo,
  stoneWallGeo,
  townGeo,
  wellGeo,
} from "./models";
import { P } from "./palette";

export const enum Seg {
  Meadow,
  Stream,
  Village,
}

export const MEADOW_LEN = 32;
export const STREAM_LEN = 12;
export const VILLAGE_LEN = 40;
export const SCENERY_AHEAD = 125; // how far ahead segments are laid out
export const BEHIND = 14; // how far behind David things are kept while running
export const BEHIND_TITLE = 64; // ... and on the title screen (the camera looks back)

const SEGS = 14;
const GROUND_HALF = 70;
const XS = [
  0,
  2.2,
  PATH_HALF - 0.15,
  PATH_HALF + 0.35,
  4.0,
  4.9,
  6.0,
  7.4,
  9,
  11,
  13.5,
  16.5,
  20,
  25,
  31,
  39,
  50,
  GROUND_HALF,
];
const ROWS_MAX = Math.ceil(VILLAGE_LEN / 1) + 2;
const STREAM_HALF = 2.1;
export const WATER_Y = -0.42;
const BRIDGE_LEN = STREAM_HALF * 2 + 1.4;

const _m = new Matrix4();
const _q = new Quaternion();
const _v = new Vector3();
const _s = new Vector3();
const _c = new Color();
const _up = new Vector3(0, 1, 0);

function smooth(e0: number, e1: number, x: number) {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** Cheap smooth value noise. */
function hash(x: number, y: number) {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
}
function noise(x: number, y: number) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const a = hash(xi, yi);
  const b = hash(xi + 1, yi);
  const c = hash(xi, yi + 1);
  const d = hash(xi + 1, yi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

/** Terrain height at lateral `x` and track position `pos` (streams excluded). */
export function terrainH(x: number, pos: number): number {
  const ax = Math.abs(x);
  const shoulder = smooth(PATH_HALF + 0.5, PATH_HALF + 6, ax);
  const roll = (noise(x * 0.12, pos * 0.08) - 0.5) * 1.6 + Math.sin(pos * 0.07 + x * 0.05) * 0.35;
  const rise = smooth(9, 34, ax) * (2.2 + 2.6 * noise(x * 0.03 + 7, pos * 0.02));
  return roll * shoulder + rise;
}

interface Inst {
  pool: InstPool;
  slot: number;
}

/** One InstancedMesh with swap-remove slot management. */
class InstPool {
  readonly mesh: InstancedMesh;
  private owners: Inst[] = [];
  n = 0;

  constructor(
    geo: BufferGeometry,
    mat: Material,
    private cap: number,
    shadow: boolean,
  ) {
    this.mesh = new InstancedMesh(geo, mat, cap);
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = shadow;
    this.mesh.receiveShadow = true;
    // Allocate the colour buffer up front.
    this.mesh.setColorAt(0, _c.set(1, 1, 1));
  }

  add(m: Matrix4, tint: Color): Inst | null {
    if (this.n >= this.cap) return null;
    const i = this.n++;
    this.mesh.setMatrixAt(i, m);
    this.mesh.setColorAt(i, tint);
    const rec = { pool: this, slot: i };
    this.owners[i] = rec;
    this.mesh.count = this.n;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    return rec;
  }

  remove(rec: Inst) {
    const i = rec.slot;
    const last = this.n - 1;
    if (i < 0 || i > last || this.owners[i] !== rec) return;
    if (i !== last) {
      this.mesh.getMatrixAt(last, _m);
      this.mesh.setMatrixAt(i, _m);
      if (this.mesh.instanceColor) {
        this.mesh.getColorAt(last, _c);
        this.mesh.setColorAt(i, _c);
      }
      const moved = this.owners[last];
      this.owners[i] = moved;
      moved.slot = i;
    }
    rec.slot = -1;
    this.n--;
    this.mesh.count = this.n;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  clear() {
    for (let i = 0; i < this.n; i++) this.owners[i].slot = -1;
    this.n = 0;
    this.mesh.count = 0;
  }
}

export interface Segment {
  kind: Seg;
  start: number;
  len: number;
  insts: Inst[];
  ground: Mesh;
  extra: Object3D | null;
}

type Spec = {
  geo: BufferGeometry;
  cap: number;
  shadow: boolean;
  /** Uniform scale range. */
  s: [number, number];
};

/** Builds and scrolls the scenery. */
export class World {
  readonly track = new Group();
  readonly backdrop = new Group();
  readonly segs: Segment[] = [];
  private pools = new Map<string, InstPool>();
  private specs = new Map<string, Spec>();
  private ownGeos: BufferGeometry[] = [];
  private head = 0;
  private cursor = 0;
  private last: Seg = Seg.Meadow;
  private groundMat: MeshLambertMaterial;
  private waterMat: MeshLambertMaterial;
  private pathMat: MeshLambertMaterial;
  private pathTex: CanvasTexture;
  private paths: Mesh[] = [];
  private pathGeos = new Map<string, BufferGeometry>();
  private bridges: Mesh[] = [];
  private waters: Mesh[] = [];
  private skyMat: ShaderMaterial;
  private clouds: Mesh[] = [];
  private mats: Material[] = [];
  private rand = rng(1234);

  constructor(
    props: PropGeos,
    private propMat: Material,
    private sunDir: Vector3,
  ) {
    this.groundMat = new MeshLambertMaterial({ vertexColors: true });
    this.waterMat = new MeshLambertMaterial({
      color: P.water,
      emissive: new Color(P.waterDeep).multiplyScalar(0.25),
      transparent: true,
      opacity: 0.9,
    });
    this.pathTex = makePathTexture();
    this.pathMat = new MeshLambertMaterial({
      map: this.pathTex,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
    });
    this.mats.push(this.groundMat, this.waterMat, this.pathMat);

    // --- Scenery pools ---
    const kit = (name: string, cap: number, s: [number, number], shadow = true) => {
      const g = props.get(name);
      if (g) this.specs.set(name, { geo: g, cap, shadow, s });
    };
    kit("tree_default", 50, [3.2, 4.2]);
    kit("tree_oak", 50, [3.4, 4.4]);
    kit("tree_fat", 50, [3.2, 4.0]);
    kit("tree_detailed", 40, [3.4, 4.2]);
    kit("tree_cone", 40, [3.0, 4.2]);
    kit("tree_tall", 30, [3.0, 3.8]);
    kit("tree_default_fall", 24, [3.2, 4.0]);
    kit("tree_oak_fall", 24, [3.2, 4.2]);
    kit("tree_fat_fall", 24, [3.0, 3.8]);
    kit("bush", 60, [2.6, 3.4], false);
    kit("bush_large", 60, [2.8, 3.6], false);
    kit("bush_detailed", 50, [2.4, 3.0], false);
    kit("rock_large", 24, [1.6, 2.4]);
    kit("rock_small", 80, [1.6, 2.6], false);
    kit("rock_small2", 60, [1.6, 2.6], false);
    kit("stone_tall", 16, [1.8, 2.4]);
    kit("fence_simple", 60, [2.2, 2.2]);
    kit("fence_planks", 40, [2.2, 2.2]);
    kit("log_stack", 12, [2.4, 2.8]);
    kit("stump", 20, [2.4, 3.0]);
    kit("stump_old", 16, [2.4, 3.0]);
    kit("tent", 10, [3.6, 4.0]);
    kit("tent_small", 10, [3.2, 3.6]);
    kit("flower_red", 140, [2.2, 3.0], false);
    kit("flower_yellow", 140, [2.2, 3.0], false);
    kit("flower_purple", 120, [2.2, 3.0], false);
    kit("grass_small", 120, [2.2, 3.2], false);
    kit("wheat", 60, [2.6, 3.2], false);
    kit("campfire", 6, [2.6, 2.6], false);
    kit("sign", 10, [2.4, 2.4]);
    kit("stall", 10, [2.2, 2.4]);
    kit("cart", 6, [1.6, 1.6]);
    const own = (
      name: string,
      g: BufferGeometry,
      cap: number,
      s: [number, number],
      shadow = true,
    ) => {
      this.ownGeos.push(g);
      this.specs.set(name, { geo: g, cap, shadow, s });
    };
    own("sheep", sheepGeo(false, 3), 40, [0.95, 1.1]);
    own("sheep_graze", sheepGeo(true, 8), 40, [0.95, 1.1]);
    own("haystack", haystackGeo(), 16, [0.9, 1.15]);
    own("bales", balesGeo(), 16, [1, 1.1]);
    own("cottage0", cottageGeo(0), 6, [1, 1.1]);
    own("cottage1", cottageGeo(1), 6, [1, 1.1]);
    own("cottage2", cottageGeo(2), 6, [1, 1.1]);
    own("cottage3", cottageGeo(3), 6, [1, 1.1]);
    own("well", wellGeo(), 6, [1, 1]);
    own("wall0", stoneWallGeo(1), 40, [1, 1]);
    own("wall1", stoneWallGeo(2), 40, [1, 1]);
    own("reeds", reedsGeo(3), 40, [1, 1.4], false);
    own("grass", tuftGeo(4), 260, [1.6, 2.4], false);
    own("grass2", tuftGeo(9), 200, [1.6, 2.4], false);
    // Far trees: cheaper models that cast no shadow.
    for (const n of [
      "tree_default",
      "tree_fat",
      "tree_cone",
      "tree_tall",
      "tree_fat_fall",
      "tree_default_fall",
    ]) {
      const g = props.get(n);
      if (g) this.specs.set("far_" + n, { geo: g, cap: 60, shadow: false, s: [4.5, 6.5] });
    }
    for (const [name, sp] of this.specs) {
      const pool = new InstPool(sp.geo, this.propMat, sp.cap, sp.shadow);
      pool.mesh.name = name;
      this.pools.set(name, pool);
      this.track.add(pool.mesh);
    }

    // --- Path pieces (two per segment; a stream splits its path at the bridge) ---
    for (let i = 0; i < SEGS * 2; i++) {
      const m = new Mesh(undefined, this.pathMat);
      m.receiveShadow = true;
      m.frustumCulled = false;
      m.visible = false;
      this.track.add(m);
      this.paths.push(m);
    }

    // --- Segment pool: terrain chunks, bridges and water ---
    const bridgeG = bridgeGeo(BRIDGE_LEN);
    this.ownGeos.push(bridgeG);
    for (let i = 0; i < SEGS; i++) {
      const g = new BufferGeometry();
      const verts = (XS.length * 2 - 2) * ROWS_MAX * 6;
      g.setAttribute(
        "position",
        new BufferAttribute(new Float32Array(verts * 3), 3).setUsage(DynamicDrawUsage),
      );
      g.setAttribute(
        "normal",
        new BufferAttribute(new Float32Array(verts * 3), 3).setUsage(DynamicDrawUsage),
      );
      g.setAttribute(
        "color",
        new BufferAttribute(new Float32Array(verts * 3), 3).setUsage(DynamicDrawUsage),
      );
      const ground = new Mesh(g, this.groundMat);
      ground.receiveShadow = true;
      ground.frustumCulled = false;
      ground.visible = false;
      this.track.add(ground);
      this.segs.push({ kind: Seg.Meadow, start: -1e9, len: 0, insts: [], ground, extra: null });
    }
    for (let i = 0; i < 3; i++) {
      const b = new Mesh(bridgeG, this.propMat);
      b.castShadow = true;
      b.receiveShadow = true;
      b.visible = false;
      this.track.add(b);
      this.bridges.push(b);
      const wg = new PlaneGeometry(GROUND_HALF * 2, STREAM_HALF * 2 + 0.6, 24, 4);
      wg.rotateX(-Math.PI / 2);
      this.ownGeos.push(wg);
      const w = new Mesh(wg, this.waterMat);
      w.visible = false;
      w.receiveShadow = true;
      this.track.add(w);
      this.waters.push(w);
    }

    // --- Backdrop ---
    this.skyMat = new ShaderMaterial({
      side: BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        top: { value: new Color(P.skyTop) },
        mid: { value: new Color(P.skyMid) },
        horizon: { value: new Color(P.skyHorizon) },
        sunCol: { value: new Color(P.sun) },
        sunDir: { value: this.sunDir.clone().normalize() },
      },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          vec4 p = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * p;
          gl_Position.z = gl_Position.w; // at the far plane
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 top; uniform vec3 mid; uniform vec3 horizon; uniform vec3 sunCol; uniform vec3 sunDir;
        varying vec3 vDir;
        void main() {
          float h = max(vDir.y, 0.0);
          vec3 c = mix(horizon, mid, smoothstep(0.0, 0.16, h));
          c = mix(c, top, smoothstep(0.12, 0.6, h));
          float s = max(dot(normalize(vDir), normalize(sunDir)), 0.0);
          c += sunCol * (pow(s, 600.0) * 1.6 + pow(s, 12.0) * 0.25);
          if (vDir.y < 0.0) c = horizon;
          gl_FragColor = vec4(c, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    this.mats.push(this.skyMat);
    const skyG = new SphereGeometry(450, 24, 12);
    this.ownGeos.push(skyG);
    const sky = new Mesh(skyG, this.skyMat);
    sky.frustumCulled = false;
    sky.renderOrder = -10;
    this.backdrop.add(sky);

    // Far hills: pre-tinted towards the haze, drawn without fog.
    const farMat = new MeshLambertMaterial({ vertexColors: true, fog: false });
    this.mats.push(farMat);
    const hill = (seed: number, w: number, h: number, col: string, x: number, z: number) => {
      const g = hillsGeo(seed, w, h, col, col);
      this.ownGeos.push(g);
      const m = new Mesh(g, farMat);
      m.position.set(x, -1, z);
      this.backdrop.add(m);
    };
    hill(3, 520, 30, P.farHill3, 0, -330);
    const town = townGeo();
    this.ownGeos.push(town);
    const tm = new Mesh(town, farMat);
    tm.position.set(-46, 2, -265);
    tm.scale.setScalar(1.15);
    this.backdrop.add(tm);
    hill(7, 460, 22, P.farHill, 30, -250);
    hill(11, 380, 14, P.farHill2, -10, -190);

    // Clouds.
    const cloudMat = new MeshLambertMaterial({
      vertexColors: true,
      fog: false,
      emissive: new Color("#fff1dc"),
      emissiveIntensity: 0.55,
    });
    this.mats.push(cloudMat);
    for (let i = 0; i < 7; i++) {
      const g = cloudGeo(i * 13 + 1);
      this.ownGeos.push(g);
      const c = new Mesh(g, cloudMat);
      const r = rng(i + 50);
      c.position.set(-160 + i * 52 + r() * 20, 46 + r() * 34, -280 - r() * 60);
      c.scale.setScalar(2.2 + r() * 1.6);
      c.userData.speed = 0.6 + r() * 0.8;
      this.backdrop.add(c);
      this.clouds.push(c);
    }
  }

  /** Clears the track and lays it out again from `startAt`. */
  reset(startAt: number) {
    for (const s of this.segs) this.freeSeg(s);
    for (const p of this.pools.values()) p.clear();
    this.cursor = startAt;
    this.last = Seg.Stream; // start on a meadow
    this.head = 0;
  }

  /** The end of the stream crossing covering [from, to], or 0. */
  overWater(from: number, to: number): number {
    for (const s of this.segs) {
      if (s.kind === Seg.Stream && to >= s.start - 1 && from <= s.start + s.len + 1)
        return s.start + s.len + 1;
    }
    return 0;
  }

  /** Lays segments ahead, frees those behind, scrolls the path texture and clouds. */
  update(dist: number, dt: number, behind = BEHIND) {
    for (const s of this.segs) {
      if (s.start > -1e8 && s.start + s.len < dist - behind - 4) this.freeSeg(s);
    }
    while (this.cursor < dist + SCENERY_AHEAD) {
      const s = this.segs[this.head];
      this.head = (this.head + 1) % SEGS;
      this.freeSeg(s);
      let kind = Seg.Meadow;
      if (this.last === Seg.Meadow && this.cursor > 40) {
        const r = Math.random();
        if (r < 0.24) kind = Seg.Stream;
        else if (r < 0.44) kind = Seg.Village;
      }
      s.kind = kind;
      s.start = this.cursor;
      s.len = kind === Seg.Stream ? STREAM_LEN : kind === Seg.Village ? VILLAGE_LEN : MEADOW_LEN;
      this.last = kind;
      this.cursor += s.len;
      this.buildGround(s);
      this.dress(s);
    }
    for (const c of this.clouds) {
      c.position.x += (c.userData.speed as number) * dt;
      if (c.position.x > 220) c.position.x = -220;
    }
  }

  private freeSeg(s: Segment) {
    for (const r of s.insts) r.pool.remove(r);
    s.insts.length = 0;
    s.ground.visible = false;
    for (const p of this.paths)
      if (p.userData.seg === s) {
        p.visible = false;
        p.userData.seg = null;
      }
    if (s.extra) {
      s.extra.visible = false;
      s.extra = null;
    }
    if (s.kind === Seg.Stream) {
      for (const b of this.bridges)
        if (b.userData.seg === s) {
          b.visible = false;
          b.userData.seg = null;
        }
      for (const w of this.waters)
        if (w.userData.seg === s) {
          w.visible = false;
          w.userData.seg = null;
        }
    }
    s.start = -1e9;
  }

  /** Height including the stream channel. */
  heightAt(x: number, pos: number, s: Segment): number {
    let h = terrainH(x, pos);
    if (s.kind === Seg.Stream) {
      const c = s.start + s.len / 2;
      const d = Math.abs(pos - c);
      if (d < STREAM_HALF + 1.2) {
        const k = 1 - smooth(STREAM_HALF - 0.6, STREAM_HALF + 1.2, d);
        h = h * (1 - k) - 0.9 * k;
      }
    }
    return h;
  }

  private buildGround(s: Segment) {
    const g = s.ground.geometry;
    const pa = g.getAttribute("position") as BufferAttribute;
    const ca = g.getAttribute("color") as BufferAttribute;
    const pos = pa.array as Float32Array;
    const col = ca.array as Float32Array;
    const step = s.kind === Seg.Stream ? 0.75 : 2;
    const rows = Math.round(s.len / step);
    const xs: number[] = [];
    for (let i = XS.length - 1; i > 0; i--) xs.push(-XS[i]);
    for (let i = 0; i < XS.length; i++) xs.push(XS[i]);
    let o = 0;
    const cA = new Color(P.grass);
    const cB = new Color(P.grassLight);
    const cD = new Color(P.grassDark);
    const cY = new Color(P.grassDry);
    const cS = new Color(P.sandDark);
    const cBank = new Color(P.bank);
    const tmp = new Color();
    const corner = (x: number, z: number) => this.heightAt(x, s.start + z, s);
    for (let r = 0; r < rows; r++) {
      const z0 = r * step;
      const z1 = (r + 1) * step;
      for (let c = 0; c < xs.length - 1; c++) {
        const x0 = xs[c];
        const x1 = xs[c + 1];
        const h00 = corner(x0, z0);
        const h10 = corner(x1, z0);
        const h01 = corner(x0, z1);
        const h11 = corner(x1, z1);
        // Two triangles (z grows towards -Z in world).
        const tri = (
          ax: number,
          ay: number,
          az: number,
          bx: number,
          by: number,
          bz: number,
          cx: number,
          cy: number,
          cz: number,
        ) => {
          pos[o] = ax;
          pos[o + 1] = ay;
          pos[o + 2] = -az;
          pos[o + 3] = bx;
          pos[o + 4] = by;
          pos[o + 5] = -bz;
          pos[o + 6] = cx;
          pos[o + 7] = cy;
          pos[o + 8] = -cz;
          // Face colour from its centre.
          const mx = (ax + bx + cx) / 3;
          const mz = (az + bz + cz) / 3 + s.start;
          const my = (ay + by + cy) / 3;
          const n = noise(mx * 0.35, mz * 0.35);
          const n2 = noise(mx * 0.08 + 3, mz * 0.08);
          tmp.copy(cA).lerp(cB, n * 0.8);
          tmp.lerp(cY, smooth(0.55, 0.85, n2) * 0.6);
          tmp.lerp(cD, smooth(0.1, -0.6, my) * 0.5 + smooth(0.35, 0.0, n) * 0.25);
          const ax2 = Math.abs(mx);
          if (ax2 < PATH_HALF + 0.6) tmp.lerp(cS, 0.75);
          if (my < -0.3) tmp.lerp(cBank, smooth(-0.3, -0.8, my));
          const j = 0.94 + hash(mx, mz) * 0.12;
          for (let k = 0; k < 3; k++) {
            col[o + k * 3] = tmp.r * j;
            col[o + k * 3 + 1] = tmp.g * j;
            col[o + k * 3 + 2] = tmp.b * j;
          }
          o += 9;
        };
        tri(x0, h00, z0, x1, h10, z0, x0, h01, z1);
        tri(x1, h10, z0, x1, h11, z1, x0, h01, z1);
      }
    }
    pa.needsUpdate = true;
    ca.needsUpdate = true;
    g.setDrawRange(0, o / 3);
    // Flat normals for the drawn range.
    const na = g.getAttribute("normal") as BufferAttribute;
    const nor = na.array as Float32Array;
    for (let i = 0; i < o; i += 9) {
      const ux = pos[i + 3] - pos[i],
        uy = pos[i + 4] - pos[i + 1],
        uz = pos[i + 5] - pos[i + 2];
      const vx = pos[i + 6] - pos[i],
        vy = pos[i + 7] - pos[i + 1],
        vz = pos[i + 8] - pos[i + 2];
      let nx = uy * vz - uz * vy,
        ny = uz * vx - ux * vz,
        nz = ux * vy - uy * vx;
      if (ny < 0) {
        nx = -nx;
        ny = -ny;
        nz = -nz;
      }
      const l = Math.hypot(nx, ny, nz) || 1;
      for (let k = 0; k < 3; k++) {
        nor[i + k * 3] = nx / l;
        nor[i + k * 3 + 1] = ny / l;
        nor[i + k * 3 + 2] = nz / l;
      }
    }
    na.needsUpdate = true;
    s.ground.position.set(0, 0, -s.start);
    s.ground.visible = true;
    if (s.kind === Seg.Stream) {
      const gap = BRIDGE_LEN / 2 - 0.15;
      const c = s.len / 2;
      this.pathPiece(s, 0, c - gap);
      this.pathPiece(s, c + gap, s.len - c - gap);
    } else this.pathPiece(s, 0, s.len);

    if (s.kind === Seg.Stream) {
      const c = s.start + s.len / 2;
      const b = this.bridges.find((m) => !m.userData.seg);
      if (b) {
        b.userData.seg = s;
        b.position.set(0, 0, -c);
        b.visible = true;
      }
      const w = this.waters.find((m) => !m.userData.seg);
      if (w) {
        w.userData.seg = s;
        w.position.set(0, WATER_Y, -c);
        w.visible = true;
      }
    }
  }

  /** A textured strip of path from `s.start + at`, `len` long. */
  private pathPiece(s: Segment, at: number, len: number) {
    const m = this.paths.find((p) => !p.userData.seg);
    if (!m) return;
    const from = s.start + at;
    const v0 = (((from / 4) % 1) + 1) % 1;
    const key = len.toFixed(2) + ":" + v0.toFixed(3);
    let g = this.pathGeos.get(key);
    if (!g) {
      g = new PlaneGeometry(PATH_HALF * 2, len, 1, 1);
      g.rotateX(-Math.PI / 2);
      g.translate(0, 0.012, -len / 2);
      const uv = g.getAttribute("uv") as BufferAttribute;
      for (let i = 0; i < uv.count; i++) uv.setY(i, v0 + uv.getY(i) * (len / 4));
      this.pathGeos.set(key, g);
    }
    m.geometry = g;
    m.position.set(0, 0, -from);
    m.userData.seg = s;
    m.visible = true;
  }

  private put(
    name: string,
    x: number,
    pos: number,
    s: Segment,
    rotY?: number,
    scale?: number,
    tint?: Color,
  ) {
    const pool = this.pools.get(name);
    const sp = this.specs.get(name);
    if (!pool || !sp) return;
    const r = this.rand;
    const sc = scale ?? sp.s[0] + r() * (sp.s[1] - sp.s[0]);
    _v.set(x, this.heightAt(x, pos, s) - 0.04, -pos);
    _q.setFromAxisAngle(_up, rotY ?? r() * Math.PI * 2);
    _s.set(sc, sc, sc);
    _m.compose(_v, _q, _s);
    if (!tint) {
      const j = 0.9 + r() * 0.2;
      _c.setRGB(j, j, j);
    }
    const rec = pool.add(_m, tint ?? _c);
    if (rec) s.insts.push(rec);
  }

  /** Scenery for a segment: verge, near columns, trees, far trees on the slopes. */
  private dress(s: Segment) {
    const r = this.rand;
    const end = s.start + s.len;
    const pick = <T>(a: readonly T[]) => a[Math.floor(r() * a.length)];
    const greenTrees = [
      "tree_default",
      "tree_oak",
      "tree_fat",
      "tree_detailed",
      "tree_cone",
      "tree_tall",
    ];
    const fallTrees = ["tree_default_fall", "tree_oak_fall", "tree_fat_fall"];
    const tree = () => (r() < 0.2 ? pick(fallTrees) : pick(greenTrees));
    const streamC = s.start + s.len / 2;
    const clear = (pos: number) =>
      s.kind === Seg.Stream && Math.abs(pos - streamC) < STREAM_HALF + 1.4;

    for (const side of [-1, 1]) {
      // Verge: grass tufts, flowers and pebbles right by the path.
      for (let at = s.start + r() * 1.2; at < end; at += 1.2 + r() * 1.6) {
        if (clear(at)) continue;
        const k = r();
        const name =
          k < 0.4
            ? pick(["grass", "grass2", "grass_small"])
            : k < 0.75
              ? pick(["flower_red", "flower_yellow", "flower_purple", "flower_yellow"])
              : pick(["rock_small", "rock_small2"]);
        this.put(name, side * (PATH_HALF + 0.25 + r() * 0.9), at, s);
      }
      if (s.kind === Seg.Stream) {
        // Reeds along the banks.
        for (let i = 0; i < 6; i++) {
          const bank = streamC + (i % 2 ? 1 : -1) * (STREAM_HALF + 0.2 + r() * 0.4);
          this.put("reeds", side * (PATH_HALF + 1.4 + r() * 10), bank, s);
        }
      }

      // Near column (x 4-8): fences, walls, bushes, sheep, haystacks.
      let at = s.start + r() * 3;
      while (at < end - 1) {
        if (clear(at)) {
          at += 1.5;
          continue;
        }
        const x = side * (PATH_HALF + 1.6 + r() * 2.6);
        const k = r();
        let step = 2 + r() * 2.5;
        if (s.kind === Seg.Village) {
          if (k < 0.45) {
            this.put(
              pick(["cottage0", "cottage1", "cottage2", "cottage3"]),
              side * (PATH_HALF + 3.4 + r() * 1.2),
              at + 1.5,
              s,
              side > 0 ? -Math.PI / 2 : Math.PI / 2,
            );
            step = 4.2 + r() * 1.5;
          } else if (k < 0.58) {
            this.put(
              "stall",
              side * (PATH_HALF + 1.8),
              at,
              s,
              side > 0 ? -Math.PI / 2 : Math.PI / 2,
            );
            step = 3;
          } else if (k < 0.68) {
            this.put("well", x + side * 1, at, s);
            step = 3.5;
          } else if (k < 0.78) {
            this.put("bales", x, at, s);
          } else if (k < 0.86) {
            this.put("tent_small", x + side * 1.5, at, s, side > 0 ? -Math.PI / 2 : Math.PI / 2);
            step = 3.2;
          } else {
            this.put(pick(["tree_oak", "tree_fat", "tree_default_fall"]), x + side * 1.2, at, s);
          }
        } else if (k < 0.18) {
          // A run of fence along the field edge.
          const name = r() < 0.6 ? "fence_simple" : "fence_planks";
          const n = 2 + Math.floor(r() * 3);
          for (let i = 0; i < n && at + i * 2.2 < end - 0.5; i++)
            this.put(
              name,
              side * (PATH_HALF + 1.2),
              at + i * 2.2,
              s,
              Math.PI / 2 + (r() - 0.5) * 0.06,
              2.2,
            );
          step = n * 2.2 + 0.8;
        } else if (k < 0.3) {
          const n = 1 + Math.floor(r() * 2);
          for (let i = 0; i < n && at + i * 2 < end - 0.5; i++)
            this.put(
              r() < 0.5 ? "wall0" : "wall1",
              side * (PATH_HALF + 1.4),
              at + i * 2,
              s,
              Math.PI / 2 + (r() - 0.5) * 0.1,
              1,
            );
          step = n * 2 + 1;
        } else if (k < 0.5) {
          this.put(pick(["bush", "bush_large", "bush_detailed"]), x, at, s);
          step = 1.4 + r() * 1.6;
        } else if (k < 0.66) {
          this.put(r() < 0.6 ? "sheep_graze" : "sheep", x + side * 0.8, at, s);
          if (r() < 0.25) this.put("sheep_graze", x + side * (2 + r()), at + 1.5 + r(), s);
          step = 3 + r() * 2;
        } else if (k < 0.74) {
          this.put(r() < 0.5 ? "haystack" : "bales", x + side * 0.6, at, s);
          step = 3.5;
        } else if (k < 0.8) {
          this.put(pick(["stump", "stump_old", "log_stack", "rock_large"]), x, at, s);
        } else if (k < 0.83) {
          this.put("sign", side * (PATH_HALF + 0.9), at, s, side > 0 ? -0.3 : Math.PI + 0.3);
        } else if (k < 0.87) {
          this.put("well", x + side * 1.5, at, s);
          step = 4;
        } else if (k < 0.9) {
          this.put("tent", x + side * 2.5, at, s, side > 0 ? -Math.PI / 2 : Math.PI / 2);
          this.put("campfire", x + side * 0.6, at - 1.2, s);
          step = 4.5;
        } else if (k < 0.93) {
          this.put(
            pick(["cottage0", "cottage1", "cottage2", "cottage3"]),
            side * (PATH_HALF + 4.2),
            at + 1.5,
            s,
            side > 0 ? -Math.PI / 2 : Math.PI / 2,
          );
          step = 5;
        } else {
          this.put(tree(), x + side * 1, at, s);
          step = 3;
        }
        at += step;
      }

      // Tree columns (x 8-24) with sheep and flowers in between.
      for (let at2 = s.start + r() * 3; at2 < end; at2 += 2.6 + r() * 3.4) {
        if (clear(at2)) continue;
        const x = side * (8.5 + r() * 15);
        if (r() < 0.72) this.put(tree(), x, at2, s);
        else if (r() < 0.25) this.put(r() < 0.5 ? "sheep_graze" : "sheep", x, at2, s);
        else
          this.put(
            pick(["bush_large", "bush_detailed", "rock_large", "wheat", "stone_tall"]),
            x,
            at2,
            s,
          );
      }
      // Ground cover on the meadow.
      for (let i = 0; i < 6; i++) {
        const at3 = s.start + r() * s.len;
        if (clear(at3)) continue;
        this.put(
          pick([
            "flower_yellow",
            "flower_red",
            "flower_purple",
            "grass",
            "grass2",
            "grass",
            "rock_small",
          ]),
          side * (4.5 + r() * 14),
          at3,
          s,
        );
      }
      // Far trees on the slopes.
      for (let at4 = s.start + r() * 4; at4 < end; at4 += 4 + r() * 5) {
        if (clear(at4)) continue;
        const far =
          r() < 0.2
            ? pick(["tree_fat_fall", "tree_default_fall"])
            : pick(["tree_default", "tree_fat", "tree_cone", "tree_tall"]);
        this.put("far_" + far, side * (24 + r() * 26), at4, s);
      }
    }
  }

  dispose() {
    for (const p of this.pools.values()) p.mesh.dispose();
    for (const s of this.segs) s.ground.geometry.dispose();
    for (const g of this.ownGeos) g.dispose();
    for (const g of this.pathGeos.values()) g.dispose();
    this.pathTex.dispose();
    for (const m of this.mats) m.dispose();
  }
}

/** Sandy path with worn lanes, pebble dividers and darker edges (tiles along v). */
function makePathTexture(): CanvasTexture {
  const W = 512;
  const H = 512;
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const g = c.getContext("2d")!;
  g.fillStyle = P.sand;
  g.fillRect(0, 0, W, H);
  const r = rng(99);
  const pxu = W / (PATH_HALF * 2);
  const xOf = (x: number) => (x + PATH_HALF) * pxu;
  // Worn lighter lanes.
  for (let l = -1; l <= 1; l++) {
    const cx = xOf(l * LANE);
    const grad = g.createLinearGradient(cx - pxu * 0.75, 0, cx + pxu * 0.75, 0);
    grad.addColorStop(0, "rgba(244,220,174,0)");
    grad.addColorStop(0.5, "rgba(247,228,186,0.85)");
    grad.addColorStop(1, "rgba(244,220,174,0)");
    g.fillStyle = grad;
    g.fillRect(cx - pxu * 0.75, 0, pxu * 1.5, H);
  }
  // Speckles.
  for (let i = 0; i < 2600; i++) {
    const x = r() * W;
    const y = r() * H;
    const s = 1 + r() * 2.5;
    g.fillStyle = r() < 0.5 ? "rgba(190,140,85,0.35)" : "rgba(255,240,205,0.45)";
    g.fillRect(x, y, s, s);
  }
  // Darker edges blending into the verge.
  for (const side of [0, 1]) {
    const grad = side
      ? g.createLinearGradient(W - pxu * 0.7, 0, W, 0)
      : g.createLinearGradient(pxu * 0.7, 0, 0, 0);
    grad.addColorStop(0, "rgba(180,128,70,0)");
    grad.addColorStop(1, "rgba(160,112,60,0.75)");
    g.fillStyle = grad;
    g.fillRect(side ? W - pxu * 0.7 : 0, 0, pxu * 0.7, H);
  }
  // Pebble dividers between lanes and footprint dimples.
  const pebble = (x: number, y: number, rad: number) => {
    g.fillStyle = "rgba(120,84,48,0.45)";
    g.beginPath();
    g.ellipse(x + 1, y + 2, rad * 1.1, rad * 0.8, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = r() < 0.5 ? "#d9c8a6" : "#c9b48c";
    g.beginPath();
    g.ellipse(x, y, rad * 1.1, rad * 0.8, r(), 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "rgba(255,250,235,0.6)";
    g.beginPath();
    g.ellipse(x - rad * 0.3, y - rad * 0.3, rad * 0.4, rad * 0.25, 0, 0, Math.PI * 2);
    g.fill();
  };
  for (const d of [-0.5, 0.5]) {
    const cx = xOf(d * LANE);
    for (let y = 4; y < H; y += 16 + r() * 18) pebble(cx + (r() - 0.5) * 10, y, 4 + r() * 4);
  }
  for (let i = 0; i < 40; i++) pebble(r() * W, r() * H, 2 + r() * 3);
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}

export { MeshBasicMaterial };
