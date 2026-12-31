// David, the young shepherd: a rigged, textured chibi character (KayKit
// Adventurers "Ranger" by Kay Lousberg, CC0, rebaked as David: no beard,
// bare legs, strapped sandals, cream tunic; see
// src/assets/runner/david3d/CREDITS.md) driven by its skeletal animations.
//
// Every frame the clips are blended by hand from the engine's DavidPose
// (weights and clip times are pure functions of the pose, so a still frame
// re-renders identically): run, jump (the air arc of a jump clip, scrubbed
// by vertical speed), landing, slide, hit, death, idle and wave on the title.
// The sling throw, the fist pump and the hit flinch are upper-body layers
// over the legs of the base pose. On top of that come procedural layers:
// take-off and landing squash, banking into lane changes, a slide judder,
// and a sling hanging from the right hand on springs.
// Nothing is allocated per frame.

import {
  AnimationMixer,
  Euler,
  Group,
  LoopRepeat,
  Mesh,
  MeshDepthMaterial,
  MeshLambertMaterial,
  Quaternion,
  ShaderChunk,
  SphereGeometry,
  CylinderGeometry,
  Vector3,
  type AnimationAction,
  type AnimationClip,
  type Bone,
  type BufferGeometry,
  type Material,
  type Object3D,
  type SkinnedMesh,
  type Texture,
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
  /** 0..1 fall after the last life (0 = alive, 1 = lying on his back). */
  down: number;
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

/** The parsed david.glb: its scene and its clips. */
export interface DavidModel {
  scene: Group;
  animations: AnimationClip[];
}

const JUMP_V_REF = 7.7;
/** Run clip cycles per radian of the engine's stride phase. */
const RUN_RATE = 0.65 / (Math.PI * 2);
/** The title camera sits front right: David turns this far towards it. */
const TITLE_YAW = -0.55;

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const mix = (a: number, b: number, k: number) => a + (b - a) * k;
const sstep = (e0: number, e1: number, x: number) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};
const frac = (x: number) => x - Math.floor(x);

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
}

/**
 * Bakes the bone texture size into the skinning shader. Some GPU drivers
 * (SwiftShader among them) lose the context on `textureSize()` of the bone
 * texture in a vertex shader; three.js sizes that texture from the bone
 * count, so the constant is exact.
 */
function patchSkinning(mat: Material, bones: number) {
  const size = Math.max(4, Math.ceil(Math.sqrt(bones * 4) / 4) * 4);
  const chunk = ShaderChunk.skinning_pars_vertex.replace(
    "int size = textureSize( boneTexture, 0 ).x;",
    `int size = ${size};`,
  );
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace("#include <skinning_pars_vertex>", chunk);
  };
  mat.customProgramCacheKey = () => `david-skin-${size}`;
}

/** Upper-body bones: the layers (throw, cheer, flinch) only touch these. */
const UPPER = /^(spine|chest|head|upperarm|lowerarm|wrist|hand)/;

type ClipName = "Run" | "Jump" | "Idle" | "Hit" | "Throw" | "Death" | "Wave" | "Cheer" | "Slide";
/** Base poses, blended for the whole body. */
const BASE = ["Idle", "Wave", "Run", "Air", "Land", "Slide", "Death"] as const;
type BaseName = (typeof BASE)[number];
/** Upper-body layers. */
const LAYER = ["Cheer", "Throw", "Hit"] as const;

interface Layered {
  upper: AnimationAction;
  lower: AnimationAction | null;
}

export class David {
  readonly root = new Group();
  private body = new Group(); // squash, bank
  private model: Group;
  private mesh: SkinnedMesh;
  private mixer: AnimationMixer;
  private base = {} as Record<BaseName, Layered>;
  private layer = {} as Record<(typeof LAYER)[number], Layered>;
  private wBase = new Float32Array(BASE.length);
  private kBase = new Float32Array(BASE.length);
  private tBase = new Float32Array(BASE.length);
  private mat: MeshLambertMaterial;
  private depthMat: MeshDepthMaterial;
  private slingMat = new MeshLambertMaterial({ vertexColors: true });
  private geos: BufferGeometry[] = [];
  private tex: Texture | null;

  // Sling: a pivot on the right hand whose world orientation is set each
  // frame (hanging under gravity, whirling during a throw).
  private hand: Bone;
  private sling = new Group();
  private stone: Mesh;
  private slingX = new Spring(70, 7);
  private slingZ = new Spring(70, 7);
  private prevY = 0;
  private prevX = 0;

  constructor(gltf: DavidModel) {
    this.model = gltf.scene;
    this.model.rotation.y = Math.PI; // glTF faces +z, David runs towards -z
    this.body.add(this.model);
    this.root.add(this.body);

    let mesh: SkinnedMesh | null = null;
    let hand: Bone | null = null;
    this.model.traverse((o: Object3D) => {
      if ((o as SkinnedMesh).isSkinnedMesh) mesh = o as SkinnedMesh;
      if (o.name === "handslotr") hand = o as Bone;
    });
    if (!mesh || !hand) throw new Error("david.glb: missing mesh or hand bone");
    this.mesh = mesh;
    this.hand = hand;
    const old = this.mesh.material as MeshLambertMaterial;
    this.tex = old.map;
    old.dispose();
    this.mat = new MeshLambertMaterial({ map: this.tex });
    this.depthMat = new MeshDepthMaterial();
    const bones = this.mesh.skeleton.bones.length;
    patchSkinning(this.mat, bones);
    patchSkinning(this.depthMat, bones);
    this.mesh.material = this.mat;
    this.mesh.customDepthMaterial = this.depthMat;
    this.mesh.castShadow = true;
    this.mesh.frustumCulled = false; // animated far outside its bind-pose bounds

    // Clips, each split into an upper-body and a lower-body action.
    this.mixer = new AnimationMixer(this.model);
    const clip = (n: ClipName) => {
      const c = gltf.animations.find((a) => a.name === n);
      if (!c) throw new Error(`david.glb: missing clip ${n}`);
      return c;
    };
    const split = (c: AnimationClip, name: string, withLower: boolean): Layered => {
      const up = c.clone();
      up.name = `${name}-upper`;
      up.tracks = up.tracks.filter((t) => UPPER.test(t.name));
      const make = (k: AnimationClip) => {
        const a = this.mixer.clipAction(k);
        a.setLoop(LoopRepeat, Infinity);
        a.weight = 0;
        a.play();
        return a;
      };
      let lower: AnimationAction | null = null;
      if (withLower) {
        const lo = c.clone();
        lo.name = `${name}-lower`;
        lo.tracks = lo.tracks.filter((t) => !UPPER.test(t.name));
        lower = make(lo);
      }
      return { upper: make(up), lower };
    };
    const src: Record<BaseName, ClipName> = {
      Idle: "Idle",
      Wave: "Wave",
      Run: "Run",
      Air: "Jump",
      Land: "Jump",
      Slide: "Slide",
      Death: "Death",
    };
    for (const n of BASE) this.base[n] = split(clip(src[n]), n, true);
    this.layer.Cheer = split(clip("Cheer"), "Cheer", false);
    this.layer.Throw = split(clip("Throw"), "Throw", false);
    this.layer.Hit = split(clip("Hit"), "Hit", true);

    // --- Sling hanging from the right hand: two cords, a pouch, a stone ---
    this.model.updateMatrixWorld(true);
    const ws = new Vector3();
    this.hand.getWorldScale(ws);
    this.sling.scale.setScalar(1 / ws.x); // undo the rig's scale: sizes in metres
    this.hand.add(this.sling);
    const sl = new GeoBuilder(true);
    for (const s of [-1, 1])
      sl.add(new CylinderGeometry(0.009, 0.009, 0.36, 5), "#8a5530", {
        p: [s * 0.016, -0.18, 0],
        r: [0, 0, s * 0.06],
      });
    sl.add(new SphereGeometry(1, 10, 8), P.sandal, { p: [0, -0.38, 0], s: [0.055, 0.032, 0.045] });
    const st = new GeoBuilder(true).add(new SphereGeometry(0.032, 8, 6), P.stoneGrey, {
      p: [0, -0.36, 0],
    });
    const slg = sl.build();
    const stg = st.build();
    this.geos.push(slg, stg);
    const cords = new Mesh(slg, this.slingMat);
    this.stone = new Mesh(stg, this.slingMat);
    cords.castShadow = true;
    this.sling.add(cords, this.stone);
  }

  /** Sets one blended action: its weight and its clip time (seconds). */
  private static set(a: AnimationAction | null, w: number, t: number) {
    if (!a) return;
    a.weight = w;
    a.time = t;
  }

  update(p: DavidPose) {
    const dt = Math.min(p.dt, 0.05);
    const run = p.run;
    const idle = 1 - run;
    const t = p.time;
    const d = p.duck;
    const down = p.down;
    const air = sstep(0.02, 0.22, p.lift) * (1 - d);
    const v = clamp(p.vy / JUMP_V_REF, -1, 1);
    const land = sstep(0, 0.7, p.land) * (1 - air) * (1 - d);
    const dead = sstep(0, 0.12, down);

    // ----- Base weights: each state takes its share from the ones before -----
    const w = this.wBase;
    const wave = t % 6.5;
    const wk = sstep(2.6, 3.0, wave) * (1 - sstep(4.5, 4.8, wave));
    w[0] = idle * (1 - wk); // Idle
    w[1] = idle * wk; // Wave
    w[2] = run; // Run
    const k = this.kBase;
    k[3] = air;
    k[4] = land;
    k[5] = d;
    k[6] = dead;
    for (let i = 3; i < BASE.length; i++) {
      for (let j = 0; j < i; j++) w[j] *= 1 - k[i];
      w[i] = k[i];
    }
    const b = this.base;
    const runT = frac(p.phase * RUN_RATE) * 0.8;
    // Jump clip: take-off stretch ~0.36 s, apex ~0.5 s, legs reaching ~0.62 s.
    const airT = v > 0 ? mix(0.5, 0.38, v) : mix(0.5, 0.62, -v);
    const landT = mix(0.7, 0.98, 1 - p.land);

    // ----- Upper-body layers -----
    const cheer = p.cheer > 0 && p.sling <= 0 ? p.cheer : 0;
    const wC = cheer > 0 ? sstep(0, 0.12, cheer) * (1 - sstep(0.75, 1, cheer)) : 0;
    const u = p.sling;
    const wT = u > 0 ? sstep(0, 0.08, u) * (1 - sstep(0.8, 1, u)) : 0;
    const throwT = u < 0.26 ? mix(0.3, 0.78, u / 0.26) : mix(0.78, 1.3, (u - 0.26) / 0.74);
    const h = down > 0 ? 0 : p.hit;
    const wH = h > 0 ? sstep(1, 0.88, h) * sstep(0, 0.4, h) : 0;
    const hitT = (1 - h) * 0.55;
    // Upper: base * (1 - cheer) * (1 - throw) * (1 - 0.85 hit); lower: base * (1 - 0.4 hit).
    const kUp = (1 - wC) * (1 - wT) * (1 - 0.85 * wH);
    const kLo = 1 - 0.4 * wH;
    const times = this.tBase;
    times[0] = t % 1.0667;
    times[1] = clamp(wave - 2.6, 0, 2.1);
    times[2] = runT;
    times[3] = airT;
    times[4] = landT;
    times[5] = 0;
    times[6] = down * 0.79;
    for (let i = 0; i < BASE.length; i++) {
      const a = b[BASE[i]];
      David.set(a.upper, w[i] * kUp, times[i]);
      David.set(a.lower, w[i] * kLo, times[i]);
    }
    David.set(this.layer.Cheer.upper, wC * (1 - wT) * (1 - 0.85 * wH), cheer * 1.25);
    David.set(this.layer.Throw.upper, wT * (1 - 0.85 * wH), throwT);
    David.set(this.layer.Hit.upper, 0.85 * wH, hitT);
    David.set(this.layer.Hit.lower, 0.4 * wH, hitT);
    this.mixer.update(0);

    // ----- Procedural layers on the wrapper -----
    // Squash and stretch, banking into lane changes, a judder on the slide.
    const to = p.takeoff;
    const rise = Math.max(0, v);
    const fall = Math.max(0, -v);
    const sq = 0.14 * sstep(0.5, 1, to) + 0.12 * p.land * p.land * (1 - d);
    const stt = air * (0.07 * rise + 0.03 * fall) + 0.07 * (to > 0 && to < 0.5 ? to * 2 : 0);
    const sy = 1 - sq + stt;
    const sxz = 1 + sq * 0.5 - stt * 0.4;
    this.body.scale.set(sxz, sy, sxz);
    this.body.rotation.set(0, -p.lean * 0.3 + TITLE_YAW * idle * (1 - dead), -p.lean * 0.22);
    this.body.position.y = d > 0 ? Math.sin(t * 47) * 0.008 * d : 0;
    this.root.position.y = p.lift;

    // ----- Sling: hangs under gravity, trails motion, whirls in a throw -----
    this.root.updateMatrixWorld(true);
    const y = p.lift;
    const x = this.root.position.x;
    const vy = dt > 0 ? clamp((y - this.prevY) / dt, -12, 12) : 0;
    const vx = dt > 0 ? clamp((x - this.prevX) / dt, -12, 12) : 0;
    if (dt > 0) {
      this.prevY = y;
      this.prevX = x;
    }
    // Running forward (-z) swings it back (+x rotation lifts it behind).
    const sx = this.slingX.step(0.25 * run + clamp(vy * 0.05, -0.5, 0.5) + 0.6 * d, dt);
    const sz = this.slingZ.step(clamp(-vx * 0.05, -0.5, 0.5) + p.lean * 0.3, dt);
    const whirl = sstep(0.04, 0.1, u) * (1 - sstep(0.24, 0.3, u)) * (u > 0 ? 1 : 0);
    const spin = sstep(0.05, 0.26, u) * Math.PI * 6;
    _e.set(mix(sx, spin + Math.PI, whirl), 0, mix(sz, 0.5, whirl), "XYZ");
    _qWant.setFromEuler(_e);
    // pivot local = (hand world)^-1 * wanted world
    this.hand.getWorldQuaternion(_qHand);
    this.sling.quaternion.copy(_qHand.invert().multiply(_qWant));
    this.stone.visible = p.stone && u < 0.26;
  }

  dispose() {
    for (const g of this.geos) g.dispose();
    this.mesh.geometry.dispose();
    this.mat.dispose();
    this.depthMat.dispose();
    this.slingMat.dispose();
    this.tex?.dispose();
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.model);
  }
}

const _e = new Euler();
const _qWant = new Quaternion();
const _qHand = new Quaternion();
