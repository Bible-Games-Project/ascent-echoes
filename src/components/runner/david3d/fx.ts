// Particles for the 3D David map: one Points cloud per blend mode, with a
// fixed pool of particles whose attributes are rewritten every frame (no
// allocation in the frame loop).

import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  DynamicDrawUsage,
  NormalBlending,
  Points,
  ShaderMaterial,
} from "three";

export class Particles {
  readonly points: Points;
  private geo: BufferGeometry;
  private mat: ShaderMaterial;
  private pos: Float32Array;
  private col: Float32Array;
  private size: Float32Array;
  private vel: Float32Array;
  private g: Float32Array;
  private life: Float32Array;
  private max: Float32Array;
  private s0: Float32Array;
  private drag: Float32Array;
  private scroll: Uint8Array;
  private shrink: Uint8Array;
  private next = 0;

  constructor(
    private n: number,
    additive: boolean,
  ) {
    this.pos = new Float32Array(n * 3);
    this.col = new Float32Array(n * 4);
    this.size = new Float32Array(n);
    this.vel = new Float32Array(n * 3);
    this.g = new Float32Array(n);
    this.life = new Float32Array(n);
    this.max = new Float32Array(n).fill(1);
    this.s0 = new Float32Array(n);
    this.drag = new Float32Array(n);
    this.scroll = new Uint8Array(n);
    this.shrink = new Uint8Array(n);
    this.geo = new BufferGeometry();
    this.geo.setAttribute("position", new BufferAttribute(this.pos, 3).setUsage(DynamicDrawUsage));
    this.geo.setAttribute("color4", new BufferAttribute(this.col, 4).setUsage(DynamicDrawUsage));
    this.geo.setAttribute("size", new BufferAttribute(this.size, 1).setUsage(DynamicDrawUsage));
    this.mat = new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: additive ? AdditiveBlending : NormalBlending,
      fog: false,
      uniforms: { uScale: { value: 400 } },
      vertexShader: /* glsl */ `
        attribute float size;
        attribute vec4 color4;
        uniform float uScale;
        varying vec4 vC;
        void main() {
          vC = color4;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = size * uScale / max(-mv.z, 0.1);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        varying vec4 vC;
        void main() {
          vec2 d = gl_PointCoord - 0.5;
          float r = length(d);
          if (r > 0.5) discard;
          float a = vC.a * (1.0 - smoothstep(${additive ? "0.0" : "0.32"}, 0.5, r));
          gl_FragColor = vec4(vC.rgb, a);
          #include <colorspace_fragment>
        }`,
    });
    this.points = new Points(this.geo, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 5;
  }

  /** Pixels per world unit at distance 1 (from the viewport height and fov). */
  setScale(s: number) {
    this.mat.uniforms.uScale.value = s;
  }

  spawn(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    g: number,
    life: number,
    size: number,
    c: Color,
    scroll: boolean,
    shrink = false,
    drag = 0,
  ) {
    // Ring allocation: the oldest particle is reused when the pool is full.
    let i = -1;
    for (let k = 0; k < this.n; k++) {
      const j = (this.next + k) % this.n;
      if (this.life[j] <= 0) {
        i = j;
        break;
      }
    }
    if (i < 0) i = this.next;
    this.next = (i + 1) % this.n;
    this.pos[i * 3] = x;
    this.pos[i * 3 + 1] = y;
    this.pos[i * 3 + 2] = z;
    this.vel[i * 3] = vx;
    this.vel[i * 3 + 1] = vy;
    this.vel[i * 3 + 2] = vz;
    this.g[i] = g;
    this.life[i] = life;
    this.max[i] = life;
    this.s0[i] = size;
    this.drag[i] = drag;
    this.scroll[i] = scroll ? 1 : 0;
    this.shrink[i] = shrink ? 1 : 0;
    this.col[i * 4] = c.r;
    this.col[i * 4 + 1] = c.g;
    this.col[i * 4 + 2] = c.b;
  }

  /** Advances the particles; `step` is how far the ground moved this frame. */
  update(dt: number, step: number) {
    const p = this.pos;
    const v = this.vel;
    for (let i = 0; i < this.n; i++) {
      if (this.life[i] <= 0) {
        this.size[i] = 0;
        this.col[i * 4 + 3] = 0;
        continue;
      }
      this.life[i] -= dt;
      const k = Math.max(0, this.life[i] / this.max[i]);
      if (this.drag[i] > 0) {
        const d = Math.exp(-this.drag[i] * dt);
        v[i * 3] *= d;
        v[i * 3 + 1] *= d;
        v[i * 3 + 2] *= d;
      }
      v[i * 3 + 1] -= this.g[i] * dt;
      p[i * 3] += v[i * 3] * dt;
      p[i * 3 + 1] += v[i * 3 + 1] * dt;
      p[i * 3 + 2] += v[i * 3 + 2] * dt + (this.scroll[i] ? step : 0);
      if (p[i * 3 + 1] < 0.02 && this.g[i] > 0) {
        p[i * 3 + 1] = 0.02;
        v[i * 3 + 1] *= -0.3;
        v[i * 3] *= 0.6;
        v[i * 3 + 2] *= 0.6;
      }
      this.size[i] = this.s0[i] * (this.shrink[i] ? 0.25 + 0.75 * k : 1);
      this.col[i * 4 + 3] = Math.min(1, k * 2.2);
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.color4.needsUpdate = true;
    this.geo.attributes.size.needsUpdate = true;
  }

  clear() {
    this.life.fill(0);
  }

  dispose() {
    this.geo.dispose();
    this.mat.dispose();
  }
}
