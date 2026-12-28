// David, the young shepherd: a slightly chibi, toon-shaded figure built from
// smooth primitives (big head with neat bubble curls and a friendly face,
// cream tunic with a folded, flared skirt, leather belt, shoulder bag, sling
// with cords, strapped sandals), with a thin ink outline (inverted hull) and a
// warm rim light so he reads against the meadow from behind.
//
// The joint hierarchy is posed procedurally every frame: run cycle (hip bob,
// lean, twist, counter swinging arms, knee bend), jump (take-off squash, tuck,
// reach, landing squash), lean-back slide, lane banking, hit stagger, sling
// wind-up / spin / release, a fist pump, and a breathing idle with a wave for
// the title screen. Hair, skirt, bag and sling follow with springs.
// Nothing is allocated per frame.

import {
  BackSide,
  CapsuleGeometry,
  CylinderGeometry,
  DataTexture,
  DoubleSide,
  Group,
  LatheGeometry,
  Mesh,
  MeshBasicMaterial,
  MeshToonMaterial,
  NearestFilter,
  RedFormat,
  SphereGeometry,
  BoxGeometry,
  TorusGeometry,
  Vector2,
  type BufferGeometry,
  type Object3D,
} from "three";
import { GeoBuilder } from "./geo";
import { P } from "./palette";

export interface DavidPose {
  /** Run cycle phase (radians). */
  phase: number;
  /** 0 = standing (title idle), 1 = full run. */
  run: number;
  /** Height above the ground (world units). */
  lift: number;
  /** Vertical speed, for the jump/fall pose. */
  vy: number;
  /** 0..1 duck (slide) amount. */
  duck: number;
  /** 0..1 hit flinch (1 = just hit). */
  hit: number;
  /** 0..1 sling throw progress (0 = none). */
  sling: number;
  /** Landing squash 0..1 (1 = just landed). */
  land: number;
  /** Take-off squash 0..1 (1 = just jumped). */
  takeoff: number;
  /** 0..1 fist pump progress (0 = none). */
  cheer: number;
  /** Sideways lean from lane changes (-1..1). */
  lean: number;
  /** A stone sits in the sling pouch. */
  stone: boolean;
  /** Seconds, for idle breathing. */
  time: number;
  /** Frame time (0 when re-rendering a still frame). */
  dt: number;
}

const JUMP_V_REF = 7.7;
const OUTLINE = 0.011;

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const mix = (a: number, b: number, k: number) => a + (b - a) * k;
const sstep = (e0: number, e1: number, x: number) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Damped spring (semi-implicit Euler) for secondary motion. */
class Spring {
  x = 0;
  v = 0;
  constructor(
    private k: number,
    private d: number,
  ) {}
  step(target: number, dt: number) {
    if (dt <= 0) return this.x;
    this.v += ((target - this.x) * this.k - this.v * this.d) * dt;
    this.x += this.v * dt;
    return this.x;
  }
  set(x: number) {
    this.x = x;
    this.v = 0;
  }
}

/** A lathe (radius, y) profile with radial folds that deepen towards the hem. */
function foldedLathe(
  prof: [number, number][],
  segs: number,
  folds: number,
  amp: number,
  hemWave: number,
): BufferGeometry {
  const pts = prof.map(([r, y]) => new Vector2(r, y));
  const g = new LatheGeometry(pts, segs);
  const pa = g.getAttribute("position");
  const top = prof[0][1];
  const bot = prof[prof.length - 1][1];
  for (let i = 0; i < pa.count; i++) {
    const x = pa.getX(i);
    const y = pa.getY(i);
    const z = pa.getZ(i);
    const r = Math.hypot(x, z);
    if (r < 1e-4) continue;
    const a = Math.atan2(z, x);
    const k = clamp((top - y) / (top - bot), 0, 1);
    const f = 1 + (Math.sin(a * folds) * amp * k * k) / r;
    pa.setXYZ(i, x * f, y + Math.sin(a * folds + 0.7) * hemWave * k * k * k, z * f);
  }
  g.computeVertexNormals();
  return g;
}

/** A 3-tone ramp for the toon shading. */
function toonRamp(): DataTexture {
  const t = new DataTexture(new Uint8Array([120, 196, 255]), 3, 1, RedFormat);
  t.minFilter = NearestFilter;
  t.magFilter = NearestFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}

export class David {
  readonly root = new Group();
  private body = new Group(); // squash, bank
  private hips = new Group();
  private skirt = new Group();
  private torso = new Group();
  private head = new Group();
  private hair = new Group();
  private bag = new Group();
  private armL = new Group();
  private armR = new Group();
  private foreL = new Group();
  private foreR = new Group();
  private legL = new Group();
  private legR = new Group();
  private shinL = new Group();
  private shinR = new Group();
  private sling = new Group();
  private stone: Mesh;

  private mat: MeshToonMaterial;
  private inkMat: MeshBasicMaterial;
  private ramp: DataTexture;
  private geos: BufferGeometry[] = [];

  // Secondary motion.
  private hairY = new Spring(220, 12);
  private hairPitch = new Spring(160, 11);
  private skirtX = new Spring(140, 9);
  private skirtZ = new Spring(140, 9);
  private skirtFlare = new Spring(180, 10);
  private bagX = new Spring(90, 6);
  private bagZ = new Spring(90, 6);
  private slingX = new Spring(70, 5);
  private slingZ = new Spring(70, 5);
  private prevY = 0;

  constructor() {
    this.ramp = toonRamp();
    this.mat = new MeshToonMaterial({
      vertexColors: true,
      gradientMap: this.ramp,
      side: DoubleSide,
    });
    // Warm rim light on the silhouette.
    this.mat.onBeforeCompile = (sh) => {
      sh.fragmentShader = sh.fragmentShader.replace(
        "#include <opaque_fragment>",
        /* glsl */ `
        float rimK = 1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0);
        outgoingLight += vec3(1.0, 0.8, 0.55) * smoothstep(0.6, 0.95, rimK) * 0.32;
        #include <opaque_fragment>`,
      );
    };
    this.inkMat = new MeshBasicMaterial({ color: "#3d2414", side: BackSide });
    this.inkMat.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader.replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>\n transformed += normalize(normal) * ${OUTLINE.toFixed(4)};`,
      );
    };

    this.root.add(this.body);
    this.body.add(this.hips);
    this.hips.position.y = 0.6;
    this.hips.add(this.torso);
    this.stone = this.build();
  }

  /** Adds a mesh to `parent`; `ink` gives it an outline hull. */
  private part(b: GeoBuilder, parent: Object3D, ink = true): Mesh {
    const g = b.build();
    this.geos.push(g);
    const m = new Mesh(g, this.mat);
    m.castShadow = true;
    parent.add(m);
    if (ink) {
      const o = new Mesh(g, this.inkMat);
      o.castShadow = false;
      m.add(o);
    }
    return m;
  }

  private build(): Mesh {
    const sm = () => new GeoBuilder(true);

    // --- Skirt (on the hips, swings on its own) ---
    this.skirt.position.y = 0.03;
    this.hips.add(this.skirt);
    const sk = sm();
    sk.add(
      foldedLathe(
        [
          [0.212, 0.02],
          [0.235, -0.08],
          [0.275, -0.2],
          [0.318, -0.3],
        ],
        28,
        9,
        0.018,
        0.012,
      ),
      P.tunic,
    );
    sk.add(
      foldedLathe(
        [
          [0.318, -0.295],
          [0.335, -0.34],
        ],
        28,
        9,
        0.019,
        0.012,
      ),
      P.trim,
      { p: [0, 0.005, 0] },
    );
    this.part(sk, this.skirt);

    // --- Belt with a knot and tassels ---
    const belt = sm();
    belt.add(new TorusGeometry(0.218, 0.03, 6, 24), P.belt, {
      p: [0, 0.03, 0],
      r: [Math.PI / 2, 0, 0],
    });
    belt.add(new SphereGeometry(0.042, 10, 8), P.belt, { p: [0.1, 0.03, -0.2] });
    this.part(belt, this.hips);
    const tas = sm();
    tas.add(new CapsuleGeometry(0.014, 0.12, 2, 5), P.belt, {
      p: [0.085, -0.06, -0.215],
      r: [0.1, 0, 0.12],
    });
    tas.add(new CapsuleGeometry(0.014, 0.1, 2, 5), P.belt, {
      p: [0.125, -0.05, -0.205],
      r: [0.1, 0, -0.18],
    });
    this.part(tas, this.hips, false);

    // --- Torso: tunic, neckline, shoulder strap ---
    const tor = sm();
    tor.add(
      new LatheGeometry(
        [
          new Vector2(0.205, -0.04),
          new Vector2(0.212, 0.08),
          new Vector2(0.228, 0.22),
          new Vector2(0.222, 0.33),
          new Vector2(0.18, 0.42),
          new Vector2(0.09, 0.465),
          new Vector2(0.0, 0.47),
        ],
        24,
      ),
      P.tunic,
      { s: [1, 1, 0.9] },
    );
    tor.add(new CylinderGeometry(0.068, 0.078, 0.14, 10), P.skinShade, { p: [0, 0.5, 0] });
    this.part(tor, this.torso);
    const trim = sm();
    trim.add(new TorusGeometry(0.085, 0.018, 5, 16), P.trim, {
      p: [0, 0.455, 0],
      r: [Math.PI / 2, 0, 0],
    });
    // Strap from the right shoulder to the left hip, round the chest.
    const strap = new TorusGeometry(0.24, 0.02, 5, 28).scale(1.38, 1, 1).rotateX(Math.PI / 2);
    trim.add(strap, P.belt, { p: [-0.025, 0.23, 0], r: [0, 0, Math.PI / 4], s: [1, 1, 0.93] });
    this.part(trim, this.torso, false);

    // --- Shepherd's bag on the left hip (swings on its strap) ---
    this.bag.position.set(-0.215, 0.1, 0.02);
    this.torso.add(this.bag);
    const bag = sm();
    bag.add(new SphereGeometry(1, 14, 10), P.sandal, {
      p: [-0.035, -0.11, 0],
      s: [0.075, 0.1, 0.11],
    });
    bag.add(new SphereGeometry(1, 14, 8, 0, Math.PI * 2, 0, Math.PI * 0.5), P.belt, {
      p: [-0.04, -0.075, 0],
      s: [0.083, 0.06, 0.118],
    });
    this.part(bag, this.bag);
    const btn = sm();
    btn.add(new SphereGeometry(0.018, 8, 6), P.hay, { p: [-0.115, -0.09, 0] });
    this.part(btn, this.bag, false);

    // --- Head ---
    this.head.position.set(0, 0.76, 0);
    this.torso.add(this.head);
    const hd = sm();
    hd.add(new SphereGeometry(0.3, 28, 20), P.skin, { s: [1, 0.98, 0.95] });
    hd.add(new SphereGeometry(0.235, 20, 14), P.skin, { p: [0, -0.085, -0.045] });
    for (const s of [-1, 1])
      hd.add(new SphereGeometry(0.066, 12, 10), P.skin, {
        p: [s * 0.29, -0.035, 0.015],
        s: [0.55, 1, 0.8],
      });
    hd.add(new SphereGeometry(0.036, 10, 8), P.skinShade, {
      p: [0, -0.045, -0.292],
      s: [1, 0.85, 1],
    });
    this.part(hd, this.head);

    // Face details (seen on the title screen), without outline.
    const face = sm();
    for (const s of [-1, 1]) {
      face.add(new SphereGeometry(1, 14, 10), P.eye, {
        p: [s * 0.1, -0.005, -0.262],
        r: [0, -s * 0.36, 0],
        s: [0.04, 0.056, 0.028],
      });
      face.add(new SphereGeometry(0.014, 8, 6), "#ffffff", { p: [s * 0.1 + 0.014, 0.017, -0.289] });
      face.add(new SphereGeometry(0.007, 6, 4), "#ffffff", { p: [s * 0.1 - 0.012, -0.022, -0.29] });
      // Brows: short arcs, a little raised (friendly, keen).
      face.add(new CapsuleGeometry(0.011, 0.06, 3, 6), P.hair, {
        p: [s * 0.102, 0.088, -0.262],
        r: [0, -s * 0.36, Math.PI / 2 + s * 0.14],
      });
      face.add(new SphereGeometry(1, 12, 8), P.cheek, {
        p: [s * 0.168, -0.085, -0.228],
        r: [0, -s * 0.62, 0],
        s: [0.052, 0.032, 0.02],
      });
    }
    // Smile.
    face.add(new TorusGeometry(0.042, 0.01, 5, 12, Math.PI), "#8a3a26", {
      p: [0, -0.098, -0.262],
      r: [0.25, 0, Math.PI],
    });
    this.part(face, this.head, false);

    // Hair: a smooth cap with neat bubble curls on a regular lattice and a
    // fringe along the hairline. It sits on its own group to bounce.
    this.head.add(this.hair);
    const hr = sm();
    hr.add(new SphereGeometry(0.312, 24, 10, 0, Math.PI * 2, 0, Math.PI * 0.36), P.hair, {
      p: [0, 0.008, 0],
    });
    hr.add(
      new SphereGeometry(0.31, 20, 10, Math.PI / 2 - 1.9, 3.8, Math.PI * 0.3, Math.PI * 0.18),
      P.hair,
      { p: [0, 0.008, 0] },
    );
    hr.add(
      new SphereGeometry(0.306, 16, 10, Math.PI / 2 - 1.05, 2.1, Math.PI * 0.45, Math.PI * 0.26),
      P.hair,
      { p: [0, 0.008, 0.008] },
    );
    const N = 110;
    const curl = new SphereGeometry(1, 10, 8);
    this.geos.push(curl);
    for (let i = 0; i < N; i++) {
      const y = 1 - ((i + 0.5) / N) * 2;
      const rr = Math.sqrt(1 - y * y);
      const a = i * 2.39996;
      const x = Math.cos(a) * rr;
      const z = Math.sin(a) * rr;
      // Hairline: high over the face, above the ears at the sides, low at the nape.
      const line = z < 0 ? 0.16 + -z * 0.5 : 0.16 - z * 0.72;
      if (y < line) continue;
      if (Math.abs(x) > 0.78 && y < 0.24 && z < 0.45) continue;
      const light = y > 0.62 || (i * 7) % 9 === 0;
      const cr = 0.064 + ((i * 13) % 7) * 0.0022;
      // Flattened along the surface normal so each curl is a soft button.
      const yaw = Math.atan2(x, z);
      const pitch = Math.asin(clamp(y, -1, 1));
      hr.add(curl, light ? P.hairLight : P.hair, {
        p: [x * 0.3, y * 0.3 + 0.012, z * 0.3],
        r: [-pitch, yaw, 0],
        order: "YXZ",
        s: [cr, cr, cr * 0.62],
      });
    }
    // Fringe over the forehead.
    for (let i = 0; i < 7; i++) {
      const u = (i - 3) / 3;
      const a = u * 0.95;
      const y = 0.17 + (i % 2) * 0.018 - Math.abs(u) * 0.03;
      const rr = Math.sqrt(Math.max(0, 0.3 * 0.3 - y * y));
      hr.add(curl, i % 2 ? P.hairLight : P.hair, {
        p: [Math.sin(a) * rr, y, -Math.cos(a) * rr * 0.96],
        r: [0, -a, 0],
        s: [0.066, 0.066, 0.05],
      });
    }
    this.part(hr, this.hair);

    // --- Arms ---
    const upper = sm()
      .add(new CapsuleGeometry(0.052, 0.13, 3, 10), P.skin, { p: [0, -0.11, 0] })
      .add(new SphereGeometry(0.083, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.55), P.tunic, {
        p: [0, -0.01, 0],
      })
      .add(new CylinderGeometry(0.083, 0.075, 0.1, 14, 1, true), P.tunic, { p: [0, -0.06, 0] })
      .add(new CylinderGeometry(0.077, 0.079, 0.022, 14, 1, true), P.trim, { p: [0, -0.104, 0] });
    const fore = sm()
      .add(new CapsuleGeometry(0.047, 0.11, 3, 10), P.skin, { p: [0, -0.075, 0] })
      .add(new SphereGeometry(0.062, 12, 10), P.skin, { p: [0, -0.19, -0.005], s: [0.9, 1, 0.95] });
    const band = sm().add(new TorusGeometry(0.05, 0.013, 5, 12), P.belt, {
      p: [0, -0.125, 0],
      r: [Math.PI / 2, 0, 0],
    });
    for (const [arm, fa, s] of [
      [this.armL, this.foreL, -1],
      [this.armR, this.foreR, 1],
    ] as const) {
      arm.position.set(s * 0.235, 0.36, 0);
      fa.position.set(0, -0.2, 0);
      this.part(upper, arm);
      this.part(fore, fa);
      this.part(band, fa, false);
      arm.add(fa);
      this.torso.add(arm);
    }

    // --- Legs with strapped sandals ---
    const thigh = sm().add(new CapsuleGeometry(0.07, 0.14, 3, 10), P.skin, { p: [0, -0.115, 0] });
    const shin = sm()
      .add(new CapsuleGeometry(0.06, 0.15, 3, 10), P.skin, { p: [0, -0.11, 0] })
      .add(new SphereGeometry(1, 12, 8), P.skin, {
        p: [0, -0.268, -0.045],
        s: [0.058, 0.042, 0.11],
      })
      .add(new BoxGeometry(0.12, 0.034, 0.255, 1, 1, 1), P.sandal, { p: [0, -0.298, -0.045] });
    const straps = sm();
    straps.add(new TorusGeometry(0.06, 0.012, 4, 14), P.belt, {
      p: [0, -0.268, -0.09],
      r: [0.2, 0, 0],
      s: [1, 0.75, 1],
    });
    straps.add(new TorusGeometry(0.06, 0.012, 4, 14), P.belt, {
      p: [0, -0.265, -0.02],
      r: [-0.15, 0, 0],
      s: [1, 0.8, 1],
    });
    for (const [y, t] of [
      [-0.215, 0.12],
      [-0.15, -0.22],
      [-0.085, 0.2],
    ])
      straps.add(new TorusGeometry(0.061, 0.011, 4, 14), P.belt, {
        p: [0, y, 0],
        r: [Math.PI / 2 + t, 0, 0],
      });
    for (const [leg, sh, s] of [
      [this.legL, this.shinL, -1],
      [this.legR, this.shinR, 1],
    ] as const) {
      leg.position.set(s * 0.105, -0.04, 0);
      sh.position.set(0, -0.25, 0);
      this.part(thigh, leg);
      this.part(shin, sh);
      this.part(straps, sh, false);
      leg.add(sh);
      this.hips.add(leg);
    }

    // --- Sling hanging from the right hand: two cords, a pouch, a stone ---
    this.sling.position.set(0, -0.2, 0);
    this.sling.rotation.order = "YXZ";
    this.foreR.add(this.sling);
    const sl = sm();
    for (const s of [-1, 1])
      sl.add(new CylinderGeometry(0.011, 0.011, 0.4, 5), "#8a5530", {
        p: [s * 0.018, -0.21, 0],
        r: [0, 0, s * 0.07],
      });
    sl.add(new SphereGeometry(1, 10, 8), P.sandal, { p: [0, -0.43, 0], s: [0.06, 0.036, 0.05] });
    this.part(sl, this.sling, false);
    const st = sm().add(new SphereGeometry(0.034, 8, 6), P.stoneGrey, { p: [0, -0.405, 0] });
    return this.part(st, this.sling, false);
  }

  /** Poses the joints for this frame. */
  update(p: DavidPose) {
    const dt = Math.min(p.dt, 0.05);
    const run = p.run;
    const idle = 1 - run;
    const ph = p.phase;
    const s = Math.sin(ph);
    const c = Math.cos(ph);
    const as = Math.abs(s);
    const t = p.time;

    // ----- Run cycle -----
    let thL = s * 0.85 * run;
    let thR = -s * 0.85 * run;
    let knL = -(0.15 + 1.3 * Math.max(0, Math.cos(ph - 0.45))) * run;
    let knR = -(0.15 + 1.3 * Math.max(0, -Math.cos(ph - 0.45))) * run;
    let legSpread = 0.02;
    let hipsY = 0.6 + (as * 0.07 - 0.04) * run;
    let hipsX = 0;
    let hipYaw = -s * 0.2 * run;
    let hipRoll = -c * 0.04 * run;
    let torsoYaw = s * 0.36 * run;
    let lean = (-0.2 - 0.05 * as) * run;
    let armLx = -s * 0.95 * run;
    let armRx = s * 0.95 * run;
    let elbL = 0.2 + (1.0 + 0.35 * Math.max(0, -s)) * run;
    let elbR = 0.2 + (1.0 + 0.35 * Math.max(0, s)) * run;
    let sprL = -0.1;
    let sprR = 0.1;
    let foreRz = 0;
    let headPitch = (0.12 + as * 0.04) * run;
    let headYaw = -(hipYaw + torsoYaw) * 0.75;
    let headRoll = 0;
    let chest = 1;

    // ----- Idle: breathing, weight shift, looking about, a wave -----
    if (idle > 0) {
      const br = Math.sin(t * 2.3);
      const k = idle;
      thL = mix(thL, 0.03, k);
      thR = mix(thR, -0.03, k);
      knL = mix(knL, -0.07, k);
      knR = mix(knR, -0.05, k);
      legSpread = mix(legSpread, 0.07, k);
      hipsY = mix(hipsY, 0.592 + br * 0.004, k);
      hipsX = Math.sin(t * 0.8) * 0.014 * k;
      hipRoll = mix(hipRoll, Math.sin(t * 0.8) * 0.03, k);
      lean = mix(lean, 0.02 + br * 0.015, k);
      armLx = mix(armLx, 0.06, k);
      armRx = mix(armRx, 0.1, k);
      elbL = mix(elbL, 0.28, k);
      elbR = mix(elbR, 0.35, k);
      sprL = mix(sprL, -0.13 - br * 0.025, k);
      sprR = mix(sprR, 0.13 + br * 0.025, k);
      chest = 1 + br * 0.012 * k;
      // The title camera sits front-right: turn towards it, glancing about.
      torsoYaw = mix(torsoYaw, -0.16, k);
      headYaw = mix(headYaw, -0.3 + Math.sin(t * 0.7) * 0.2, k);
      headPitch = mix(headPitch, Math.sin(t * 1.1) * 0.05 - 0.03, k);
      headRoll = Math.sin(t * 0.5) * 0.07 * k;
      // A friendly wave every few seconds.
      const w = t % 6.5;
      const wk = sstep(2.6, 3.0, w) * (1 - sstep(4.4, 4.8, w)) * k;
      if (wk > 0) {
        sprR = mix(sprR, 2.45, wk);
        armRx = mix(armRx, 0.35, wk);
        elbR = mix(elbR, 0.55, wk);
        foreRz = Math.sin(t * 11) * 0.45 * wk;
        headRoll += 0.1 * wk;
        headYaw = mix(headYaw, -0.4, wk);
        headPitch = mix(headPitch, -0.06, wk);
      }
    }

    // ----- Jump: take-off stretch, tuck at the apex, legs reaching down -----
    const air = sstep(0.02, 0.22, p.lift) * (1 - p.duck);
    const v = clamp(p.vy / JUMP_V_REF, -1, 1);
    const rise = Math.max(0, v);
    const fall = Math.max(0, -v);
    const tuck = 1 - Math.abs(v);
    if (air > 0) {
      const k = air;
      thL = mix(thL, 0.35 + 1.05 * tuck + 0.45 * rise, k);
      knL = mix(knL, -0.4 - 1.5 * tuck - 0.7 * rise, k);
      thR = mix(thR, -0.4 * rise + 0.75 * tuck + 0.15 * fall, k);
      knR = mix(knR, -0.9 * rise - 1.45 * tuck - 0.25 * fall, k);
      armLx = mix(armLx, 2.1 * rise + 0.45 * tuck + 0.5 * fall, k);
      armRx = mix(armRx, 2.1 * rise + 0.45 * tuck + 0.5 * fall, k);
      sprL = mix(sprL, -(0.25 * rise + 1.05 * tuck + 1.3 * fall), k);
      sprR = mix(sprR, 0.25 * rise + 1.05 * tuck + 1.3 * fall, k);
      elbL = mix(elbL, 0.4 * rise + 0.9 * tuck + 0.35 * fall, k);
      elbR = mix(elbR, 0.4 * rise + 0.9 * tuck + 0.35 * fall, k);
      lean = mix(lean, -0.22 * rise - 0.38 * tuck + 0.04 * fall, k);
      hipsY = mix(hipsY, 0.62, k);
      hipYaw *= 1 - k;
      torsoYaw *= 1 - k;
      headPitch = mix(headPitch, 0.08 + 0.3 * tuck, k);
      headYaw *= 1 - k;
    }

    // ----- Landing: knees give, arms out -----
    const land = p.land * p.land;
    if (land > 0) {
      hipsY -= 0.11 * land;
      thL += 0.45 * land;
      thR += 0.45 * land;
      knL -= 0.95 * land;
      knR -= 0.95 * land;
      sprL -= 0.45 * land;
      sprR += 0.45 * land;
      lean -= 0.18 * land;
    }

    // ----- Slide: lean back, front leg out, the other tucked under -----
    const d = p.duck;
    if (d > 0) {
      thL = mix(thL, 1.5, d);
      knL = mix(knL, -0.18, d);
      thR = mix(thR, 0.3, d);
      knR = mix(knR, -2.15, d);
      hipsY = mix(hipsY, 0.3 + Math.sin(t * 47) * 0.006, d);
      lean = mix(lean, 0.82, d);
      hipYaw = mix(hipYaw, -0.18, d);
      torsoYaw = mix(torsoYaw, 0.1, d);
      armLx = mix(armLx, -0.55, d);
      sprL = mix(sprL, -0.8, d);
      elbL = mix(elbL, 0.2, d);
      armRx = mix(armRx, 0.55, d);
      sprR = mix(sprR, 0.55, d);
      elbR = mix(elbR, 0.7, d);
      headPitch = mix(headPitch, -0.62, d);
      headYaw *= 1 - d;
    }

    // ----- Fist pump on a right answer -----
    if (p.cheer > 0 && p.sling <= 0) {
      const u = p.cheer;
      const w = sstep(0, 0.14, u) * (1 - sstep(0.72, 1, u));
      armRx = mix(armRx, 2.7, w);
      sprR = mix(sprR, 0.3, w);
      elbR = mix(elbR, 0.95 + Math.sin(u * Math.PI * 4) * 0.4, w);
      headPitch = mix(headPitch, 0.22, w);
      torsoYaw = mix(torsoYaw, -0.15, w);
    }

    // ----- Sling: wind-up overhead, three whirls, snap forward -----
    let slingSpin = 0;
    let slingTilt = 0;
    let slingW = 0;
    if (p.sling > 0) {
      const u = p.sling;
      const w = sstep(0, 0.07, u) * (1 - sstep(0.82, 1, u));
      const rel = sstep(0.24, 0.38, u);
      slingW = w;
      armRx = mix(armRx, mix(2.95 + Math.sin(u * 40) * 0.08, 0.8, rel), w);
      sprR = mix(sprR, mix(0.28 + Math.cos(u * 40) * 0.08, 0.05, rel), w);
      elbR = mix(elbR, mix(0.35, 0.08, rel), w);
      armLx = mix(armLx, 1.25, w * (1 - rel * 0.6));
      elbL = mix(elbL, 0.2, w);
      torsoYaw = mix(torsoYaw, mix(-0.35, 0.45, rel), w);
      lean += -0.14 * rel * w;
      headYaw = mix(headYaw, mix(0.15, -0.1, rel), w);
      slingTilt =
        (sstep(0.04, 0.1, u) * (1 - rel) * 1.35 + rel * (1 - sstep(0.6, 0.9, u)) * -0.9) * w;
      slingSpin = sstep(0.05, 0.26, u) * Math.PI * 3;
    }

    // ----- Hit: flinch back, arms up, a stumbling wobble -----
    if (p.hit > 0) {
      const k = p.hit;
      const wob = Math.sin((1 - k) * Math.PI * 3.2) * k;
      lean += 0.6 * k;
      headPitch += 0.4 * k;
      armLx = mix(armLx, 1.9, k);
      armRx = mix(armRx, 1.9, k);
      elbL = mix(elbL, 1.9, k);
      elbR = mix(elbR, 1.9, k);
      sprL = mix(sprL, 0.3, k);
      sprR = mix(sprR, -0.3, k);
      hipsY -= 0.07 * k;
      knL -= 0.45 * k;
      knR -= 0.45 * k;
      hipRoll += wob * 0.16;
      torsoYaw += wob * 0.2;
    }

    // ----- Apply -----
    this.hips.position.set(hipsX, hipsY, 0);
    this.hips.rotation.set(0, hipYaw, hipRoll);
    this.torso.rotation.set(lean, torsoYaw, -hipRoll * 0.6 - p.lean * 0.06);
    this.torso.scale.set(chest, 1, chest);
    this.head.rotation.set(headPitch - lean * 0.55, headYaw, headRoll + p.lean * 0.1);
    this.armL.rotation.set(armLx, 0, sprL - p.lean * 0.25);
    this.armR.rotation.set(armRx, 0, sprR - p.lean * 0.25);
    this.foreL.rotation.set(elbL, 0, 0);
    this.foreR.rotation.set(elbR, 0, foreRz);
    this.legL.rotation.set(thL - lean * 0.12, 0, -legSpread);
    this.legR.rotation.set(thR - lean * 0.12, 0, legSpread);
    this.shinL.rotation.set(knL, 0, 0);
    this.shinR.rotation.set(knR, 0, 0);

    // Secondary motion, driven by the vertical speed of the body.
    const y = p.lift + hipsY;
    const vel = dt > 0 ? clamp((y - this.prevY) / dt, -12, 12) : 0;
    if (dt > 0) this.prevY = y;
    const hy = this.hairY.step(clamp(-vel * 0.004, -0.025, 0.025), dt);
    const hp = this.hairPitch.step(headPitch, dt);
    this.hair.position.y = hy;
    this.hair.rotation.x = clamp((hp - headPitch) * 0.5 + hy * 1.2, -0.12, 0.12);
    this.hair.scale.set(1 - hy * 0.8, 1 + hy * 1.6, 1 - hy * 0.8);

    const sx = this.skirtX.step(
      -0.1 * run * (1 - d) - 0.22 * fall * air + 0.15 * rise * air + 0.45 * d,
      dt,
    );
    const sz = this.skirtZ.step(-s * 0.07 * run * (1 - air) + p.lean * 0.12, dt);
    const sf = this.skirtFlare.step(
      1 + 0.18 * fall * air + 0.06 * run * as + 0.1 * land - 0.04 * rise * air,
      dt,
    );
    this.skirt.rotation.set(sx, -hipYaw * 0.3, sz);
    this.skirt.scale.set(sf, 1 - (sf - 1) * 0.45, sf);

    const bx = this.bagX.step(-lean * 0.7 + clamp(vel * 0.05, -0.4, 0.4) - 0.2 * d, dt);
    const bz = this.bagZ.step(p.lean * 0.35 + s * 0.08 * run - 0.12, dt);
    this.bag.rotation.set(bx, 0, bz);

    // The sling hangs straight down from the hand, swinging behind it.
    const down = -(armRx + elbR + lean);
    const slx = this.slingX.step(down + clamp(vel * 0.06, -0.5, 0.5), dt);
    const slz = this.slingZ.step(-(sprR - p.lean * 0.25) + p.lean * 0.3, dt);
    this.sling.rotation.set(mix(slx, slingTilt, slingW), slingSpin, mix(slz, 0, slingW));
    this.stone.visible = p.stone && p.sling < 0.26;

    // Squash and stretch, banking into lane changes.
    const to = p.takeoff;
    const sq = 0.16 * sstep(0.5, 1, to) + 0.15 * land;
    const st = air * (0.09 * rise + 0.04 * fall) + 0.08 * (to > 0 && to < 0.5 ? to * 2 : 0);
    const sy = 1 - sq + st;
    const sxz = 1 + sq * 0.55 - st * 0.45;
    this.body.scale.set(sxz, sy, sxz);
    this.body.rotation.set(0, -p.lean * 0.26, -p.lean * 0.2);
    this.root.position.y = p.lift;
  }

  dispose() {
    for (const g of this.geos) g.dispose();
    this.mat.dispose();
    this.inkMat.dispose();
    this.ramp.dispose();
  }
}
