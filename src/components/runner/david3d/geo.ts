// Small toolkit for the low-poly look: parts built from three.js primitives
// are baked into one flat-shaded, vertex-coloured BufferGeometry, so every
// prop is a single draw call that can share one material (and be instanced).

import {
  BufferAttribute,
  BufferGeometry,
  Color,
  Euler,
  Matrix4,
  Quaternion,
  Vector3,
  type EulerOrder,
} from "three";

const _m = new Matrix4();
const _q = new Quaternion();
const _e = new Euler();
const _p = new Vector3();
const _s = new Vector3();
const _c = new Color();

/** Deterministic pseudo random generator (mulberry32). */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface PartOpts {
  /** Position. */
  p?: [number, number, number];
  /** Rotation (radians, XYZ). */
  r?: [number, number, number];
  /** Euler order of `r` (default XYZ). */
  order?: EulerOrder;
  /** Scale (a number scales uniformly). */
  s?: number | [number, number, number];
  /** Random brightness jitter per face (0..1), for a hand-made feel. */
  jitter?: number;
  /** Random vertex displacement, for lumpy rocks, wool and foliage. */
  wobble?: number;
  seed?: number;
}

/**
 * Collects coloured parts and merges them into one non-indexed geometry with
 * face normals (flat shading) and a linear-space `color` attribute. With
 * `smooth`, each part keeps its own (smooth) normals instead, and faces are
 * not jittered unless asked to: used for the toon-shaded David.
 */
export class GeoBuilder {
  private pos: number[] = [];
  private col: number[] = [];
  private nrm: number[] = [];

  constructor(private smooth = false) {}

  add(geo: BufferGeometry, color: string | number, o: PartOpts = {}): this {
    if (this.smooth && !geo.getAttribute("normal")) geo.computeVertexNormals();
    const g = geo.index ? geo.toNonIndexed() : geo.clone();
    const s = o.s ?? 1;
    _e.set(o.r?.[0] ?? 0, o.r?.[1] ?? 0, o.r?.[2] ?? 0, o.order ?? "XYZ");
    _q.setFromEuler(_e);
    _p.set(o.p?.[0] ?? 0, o.p?.[1] ?? 0, o.p?.[2] ?? 0);
    if (typeof s === "number") _s.set(s, s, s);
    else _s.set(s[0], s[1], s[2]);
    _m.compose(_p, _q, _s);
    const pa = g.getAttribute("position") as BufferAttribute;
    const rand = rng(o.seed ?? 7);
    if (o.wobble) {
      // Displace shared corners identically so the surface stays closed.
      const key = (x: number, y: number, z: number) =>
        `${Math.round(x * 1000)},${Math.round(y * 1000)},${Math.round(z * 1000)}`;
      const offs = new Map<string, [number, number, number]>();
      for (let i = 0; i < pa.count; i++) {
        const k = key(pa.getX(i), pa.getY(i), pa.getZ(i));
        let d = offs.get(k);
        if (!d) {
          d = [(rand() - 0.5) * o.wobble, (rand() - 0.5) * o.wobble, (rand() - 0.5) * o.wobble];
          offs.set(k, d);
        }
        pa.setXYZ(i, pa.getX(i) + d[0], pa.getY(i) + d[1], pa.getZ(i) + d[2]);
      }
    }
    g.applyMatrix4(_m);
    _c.set(color);
    const jit = o.jitter ?? (this.smooth ? 0 : 0.06);
    const na = this.smooth ? g.getAttribute("normal") : null;
    for (let i = 0; i < pa.count; i += 3) {
      const f = 1 + (rand() - 0.5) * 2 * jit;
      for (let k = 0; k < 3; k++) {
        this.pos.push(pa.getX(i + k), pa.getY(i + k), pa.getZ(i + k));
        this.col.push(_c.r * f, _c.g * f, _c.b * f);
        if (na) this.nrm.push(na.getX(i + k), na.getY(i + k), na.getZ(i + k));
      }
    }
    g.dispose();
    return this;
  }

  /** Adds another builder's or geometry's coloured triangles as they are. */
  addColored(geo: BufferGeometry, o: PartOpts = {}): this {
    const g = geo.index ? geo.toNonIndexed() : geo.clone();
    const s = o.s ?? 1;
    _e.set(o.r?.[0] ?? 0, o.r?.[1] ?? 0, o.r?.[2] ?? 0);
    _q.setFromEuler(_e);
    _p.set(o.p?.[0] ?? 0, o.p?.[1] ?? 0, o.p?.[2] ?? 0);
    if (typeof s === "number") _s.set(s, s, s);
    else _s.set(s[0], s[1], s[2]);
    _m.compose(_p, _q, _s);
    g.applyMatrix4(_m);
    const pa = g.getAttribute("position");
    const ca = g.getAttribute("color");
    for (let i = 0; i < pa.count; i++) {
      this.pos.push(pa.getX(i), pa.getY(i), pa.getZ(i));
      if (ca) this.col.push(ca.getX(i), ca.getY(i), ca.getZ(i));
      else this.col.push(1, 1, 1);
    }
    g.dispose();
    return this;
  }

  get empty() {
    return this.pos.length === 0;
  }

  build(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute("color", new BufferAttribute(new Float32Array(this.col), 3));
    if (this.smooth) g.setAttribute("normal", new BufferAttribute(new Float32Array(this.nrm), 3));
    else g.computeVertexNormals();
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}

/** Flattens an indexed vertex-coloured geometry (a baked Kenney prop) for flat shading. */
export function flatten(geo: BufferGeometry): BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  // Quantized attributes come in as normalized ints; expand them to floats.
  for (const name of ["position", "normal", "color"]) {
    const a = g.getAttribute(name) as BufferAttribute | undefined;
    if (!a || a.array instanceof Float32Array) continue;
    const out = new Float32Array(a.count * a.itemSize);
    for (let i = 0; i < a.count; i++)
      for (let k = 0; k < a.itemSize; k++) out[i * a.itemSize + k] = a.getComponent(i, k);
    g.setAttribute(name, new BufferAttribute(out, a.itemSize));
  }
  if (g.getAttribute("color")?.itemSize === 4) {
    const a = g.getAttribute("color");
    const out = new Float32Array(a.count * 3);
    for (let i = 0; i < a.count; i++) {
      out[i * 3] = a.getX(i);
      out[i * 3 + 1] = a.getY(i);
      out[i * 3 + 2] = a.getZ(i);
    }
    g.setAttribute("color", new BufferAttribute(out, 3));
  }
  g.deleteAttribute("uv");
  g.computeVertexNormals();
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}
