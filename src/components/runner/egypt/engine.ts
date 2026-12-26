// Canvas engine of the vertical runner prototype: David runs up the Exodus
// road, dodges rocks, beams and carts, collects manna and answers trivia by
// running through one of three gates.
//
// The world is a straight road along +z. `dist` is how far David has run;
// every entity stores its absolute track position `pos`, so its distance
// ahead of David is `pos - dist`. Lanes sit at x = -1, 0, 1 (world units).
// Rendering is a pinhole projection from a camera behind and above David
// (pseudo-3D): the road is a pre-rendered texture drawn as thin horizontal
// strips, each mapped to its exact depth range so nothing swims; sprites are
// scaled by depth, sorted back to front, fogged toward the horizon and get a
// baked contact shadow.
//
// Everything that lives inside the frame loop is preallocated (entity,
// particle, flyer and label pools; gradients and glows are baked into
// offscreen canvases at load / resize) so the loop does not allocate.

import type { GameQuestion, Language } from "@/components/game/questionBank";
import type { AnswerRecord } from "@/components/game/runLog";
import { isRtl } from "@/components/game/bibleRefs";
import { sfx } from "@/lib/sfx";
import { RunnerQuestionFeed } from "../runnerQuestions";
import { DAVID_FRAMES, DAVID_REF_H, type RunnerImages } from "./runnerAssets";

// ----- Tuning -----
const Z_SPAWN = 42; // how far ahead things appear (world units)
const CAM_D_NEAR = 3.3; // camera distance behind David at the start ...
const CAM_D_FAST = 2.85; // ... and at top speed (wider view = FOV kick)
const HORIZON = 0.33; // horizon line, fraction of screen height
const FEET = 0.85; // David's feet, fraction of screen height
const LANE_PX = 0.3; // lane spacing at David's depth, fraction of width
const ROAD_HALF = 1.62; // road half width (world units)

const SPEED_START = 12;
const SPEED_MAX = 24;
const SPEED_GAIN = 0.05; // units/s gained per second of running

const JUMP_H = 1.2;
const JUMP_T = 0.62; // total airtime
const GRAVITY = (8 * JUMP_H) / (JUMP_T * JUMP_T);
const JUMP_V = (4 * JUMP_H) / JUMP_T;
const SLIDE_T = 0.62;
const LANE_SNAP = 26; // lane tween stiffness (higher = snappier)
const INVULN_T = 1.6;
const START_LIVES = 3;

const SLING_COOLDOWN = 15;
const STONE_SPEED = 70;

const Q_INTERVAL_MIN = 12;
const Q_INTERVAL_MAX = 15;
const Q_FIRST = 6;
const Q_MIN_AFTER_RESOLVE = 3.5;
const READ_MIN = 3.5;
const READ_MAX = 8;

const PTS_MANNA = 10;
const PTS_CORRECT = 250;

const DAVID_H = 1.25;

// ----- Rendering constants -----
const PPU = 160; // ground texture pixels per world unit
const GROUND_X = 7; // ground texture covers x = -7..7
const PERIOD = ROAD_HALF * 2; // ground texture repeats every 3.24 units of z
const GROUND_MIPS = 5;
const STRIP = 2; // ground strip height, CSS px
const Z_FAR = 70; // ground is drawn up to this depth
const MARGIN = 44; // overdraw around the screen so roll/shake never shows edges
const FOG_NEAR = 5;
const FOG_FAR = 60;
const FOG_MAX = 0.92;
const HAZE = "#f3dcb0";
const MOTES = 36;
const SPEED_LINES = 26;
const FLYERS = 14;

const enum Kind {
  Rock,
  Beam,
  Cart,
  Manna,
  Gate,
  Prop,
}

/** An image plus a baked fog silhouette (same shape, flat haze colour). */
interface Sprite {
  src: CanvasImageSource;
  w: number;
  h: number;
  fog: HTMLCanvasElement | null;
}

interface Ent {
  active: boolean;
  kind: Kind;
  pos: number;
  x: number;
  y: number;
  /** World width; height follows the image aspect unless `h` is set. */
  w: number;
  h: number;
  spr: Sprite | null;
  flip: boolean;
  /** Collision already evaluated (or collected). */
  resolved: boolean;
  /** Ran into it: drawn faded from then on. */
  hit: boolean;
  /** Gate slot index (0..2) for gates. */
  slot: number;
  /** Seconds since resolved, for gate glow / fade animations. */
  t: number;
}

interface Particle {
  active: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  g: number;
  life: number;
  max: number;
  size: number;
  grow: number;
  add: boolean;
  spr: HTMLCanvasElement;
}

interface Mote {
  x: number;
  y: number;
  z: number;
  s: number;
}

interface SpeedLine {
  a: number;
  r: number;
  v: number;
}

interface Flyer {
  active: boolean;
  t: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface RunnerHud {
  lives: number;
  score: number;
  manna: number;
  multiplier: number;
  /** Sling charge, 0..1 (1 = ready). */
  sling: number;
  distance: number;
  /** David's target lane, 0..2 (left to right). */
  lane: number;
}

export interface RunnerResult {
  score: number;
  distance: number;
  manna: number;
  records: AnswerRecord[];
  bestStreak: number;
}

export interface RunnerCallbacks {
  onHud(hud: RunnerHud): void;
  onQuestion(q: GameQuestion | null): void;
  onAnswer(ok: boolean, q: GameQuestion, multiplier: number): void;
  onTier(tier: number): void;
  onPauseChange(paused: boolean): void;
  onGameOver(result: RunnerResult): void;
}

const ENT_POOL = 180;
const PARTICLE_POOL = 260;

const GOLD = ["#fff3b0", "#ffd75e", "#ffb627", "#fff9e0"];
const DUST = ["#e9c98f", "#d9b070", "#f3dcae"];
const SHARDS = ["#a77b4f", "#8a5f36", "#c79a63"];
const REDS = ["#ff8a7a", "#ff5a4a", "#ffd0c8"];

function clamp(v: number, lo: number, hi: number) {
  return v < lo ? lo : v > hi ? hi : v;
}

function rand(lo: number, hi: number) {
  return lo + Math.random() * (hi - lo);
}

function pick<T>(arr: readonly T[]): T {
  return arr[(Math.random() * arr.length) | 0];
}

function smooth(e0: number, e1: number, v: number) {
  const t = clamp((v - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Share of haze colour over an object `z` units ahead. */
function fogAt(z: number) {
  return FOG_MAX * smooth(FOG_NEAR, FOG_FAR, z) ** 0.85;
}

function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

function ctx2d(c: HTMLCanvasElement): CanvasRenderingContext2D {
  const g = c.getContext("2d");
  if (!g) throw new Error("Canvas 2D is not available");
  return g;
}

/** Deterministic random for baked textures (stable look between loads). */
function seeded(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Rough reading time for a question card: longer text, longer delay. */
export function readingDelay(q: GameQuestion): number {
  let weight = 0;
  const text = q.prompt + q.answers.join("");
  for (let i = 0; i < text.length; i++) {
    // CJK characters carry about a word each.
    weight += text.charCodeAt(i) >= 0x2e80 ? 2.6 : 1;
  }
  return clamp(READ_MIN + 0.045 * weight, READ_MIN, READ_MAX);
}

export class RunnerEngine {
  private ctx: CanvasRenderingContext2D;
  private dpr = 1;
  private W = 1;
  private H = 1;
  private hy = 0; // horizon y
  private camD = CAM_D_NEAR;
  private G = 0; // ground projection constant: y = hy + G / (z + camD)
  private FX = 0; // horizontal projection constant: px per unit = FX / (z + camD)
  private cx = 0;

  private raf = 0;
  private last = 0;
  private running = false;
  private paused = false;
  private started = false;
  private over = false;
  private dying = 0;

  // Run state
  private time = 0;
  private dist = 0;
  private speed = SPEED_START;
  private score = 0;
  private manna = 0;
  private lives = START_LIVES;
  private streak = 0;
  private bestStreak = 0;
  private records: AnswerRecord[] = [];

  // Player
  private px = 0;
  private lane = 1;
  private py = 0;
  private pvy = 0;
  private slide = 0;
  private landSquash = 0;
  private jumpBuffer = 0;
  private phase = 0;
  private invuln = 0;
  private lean = 0;
  private hitAnim = 0;
  private lastStep = -1;

  // Camera and effects
  private camX = 0;
  private roll = 0;
  private zoom = 0;
  private slowT = 0;
  private shake = 0;
  private redFlash = 0;
  private goldFlash = 0;
  private lastCoinSfx = 0;
  private fxTime = 0;
  private cloudX = 0;

  // Sling
  private slingCd = 0;
  private stoneActive = false;
  private stoneZ = 0;
  private stoneX = 0;
  private stoneTarget: Ent | null = null;

  // Questions
  private feed: RunnerQuestionFeed;
  private lastTier = 1;
  private qState: 0 | 1 | 2 = 0; // 0 idle, 1 reading (gates planned), 2 gates on the road
  private q: GameQuestion | null = null;
  private nextQAt = Q_FIRST;
  private gatePos = 0;
  private clearFrom = 0;
  private clearTo = 0;
  private labels: Sprite[] = [];

  // Spawning
  private spawnCursor = 0;
  private propCursor = 0;

  // Pools
  private ents: Ent[] = [];
  private drawList: Ent[] = [];
  private parts: Particle[] = [];
  private motes: Mote[] = [];
  private lines: SpeedLine[] = [];
  private flyers: Flyer[] = [];
  private mannaTx = 0;
  private mannaTy = 0;

  // Art
  private spr: {
    rock: Sprite;
    beam: Sprite;
    cart: Sprite;
    gate: Sprite;
    manna: Sprite;
    palm: Sprite;
    obelisk: Sprite;
    column: Sprite;
    sphinx: Sprite;
    shrub: Sprite;
    jars: Sprite;
  };
  private bannerFog: HTMLCanvasElement;
  private ground: HTMLCanvasElement[] = [];
  private sandMips: HTMLCanvasElement[] = [];
  private shadowImg: HTMLCanvasElement;
  private glowImg: HTMLCanvasElement;
  private raysImg: HTMLCanvasElement;
  private sparkImg: HTMLCanvasElement;
  private stoneImg: HTMLCanvasElement;
  private pal: {
    gold: HTMLCanvasElement[];
    dust: HTMLCanvasElement[];
    shards: HTMLCanvasElement[];
    reds: HTMLCanvasElement[];
    mote: HTMLCanvasElement;
  };
  // Rebuilt on resize
  private skyC: HTMLCanvasElement | null = null;
  private farC: HTMLCanvasElement | null = null;
  private midC: HTMLCanvasElement | null = null;
  private farSand: HTMLCanvasElement | null = null;
  private farSandTop = 0;
  private vignette: HTMLCanvasElement | null = null;
  private redVig: HTMLCanvasElement | null = null;
  private fogC: HTMLCanvasElement;
  private fogData: ImageData | null = null;
  private fogTop = 0;
  private fogCamD = 0;

  // HUD throttling
  private hudTimer = 0;
  private hudLast: RunnerHud = {
    lives: -1,
    score: -1,
    manna: -1,
    multiplier: -1,
    sling: -1,
    distance: -1,
    lane: -1,
  };

  // Input
  private ptrId = -1;
  private ptrX = 0;
  private ptrY = 0;
  private ro: ResizeObserver;

  constructor(
    private canvas: HTMLCanvasElement,
    private img: RunnerImages,
    private lang: Language,
    private cb: RunnerCallbacks,
  ) {
    this.ctx = ctx2d(canvas);
    this.feed = new RunnerQuestionFeed(lang);
    for (let i = 0; i < ENT_POOL; i++) {
      this.ents.push({
        active: false,
        kind: Kind.Prop,
        pos: 0,
        x: 0,
        y: 0,
        w: 1,
        h: 0,
        spr: null,
        flip: false,
        resolved: false,
        hit: false,
        slot: 0,
        t: 0,
      });
    }

    // Baked art.
    const mk = (im: HTMLImageElement, fog = true): Sprite => ({
      src: im,
      w: im.naturalWidth || 1,
      h: im.naturalHeight || 1,
      fog: fog ? this.fogSilhouette(im, im.naturalWidth || 1, im.naturalHeight || 1) : null,
    });
    this.spr = {
      rock: mk(img.rock),
      beam: mk(img.beam),
      cart: mk(img.cart),
      gate: mk(img.gate),
      manna: mk(img.manna),
      palm: mk(img.palm),
      obelisk: mk(img.obelisk),
      column: mk(img.column),
      sphinx: mk(img.sphinx),
      shrub: mk(img.shrub),
      jars: mk(img.jars),
    };
    const bw = img.banner.naturalWidth || 560;
    const bh = img.banner.naturalHeight || 230;
    this.bannerFog = this.fogSilhouette(img.banner, bw, bh);
    for (let i = 0; i < 3; i++) {
      this.labels.push({ src: makeCanvas(bw, bh), w: bw, h: bh, fog: this.bannerFog });
    }
    this.buildGround();
    this.shadowImg = this.bakeShadow();
    this.glowImg = this.bakeGlow(128, "255, 214, 110");
    this.sparkImg = this.bakeSpark();
    this.raysImg = this.bakeRays();
    this.stoneImg = this.bakeDot("#6b5a49", 32, 0.75);
    const dots = (cols: string[]) => cols.map((c) => this.bakeDot(c, 32, 0.35));
    this.pal = {
      gold: dots(GOLD),
      dust: dots(DUST),
      shards: dots(SHARDS),
      reds: dots(REDS),
      mote: this.bakeDot("#fff1cf", 16, 0.2),
    };
    for (let i = 0; i < PARTICLE_POOL; i++) {
      this.parts.push({
        active: false,
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        g: 0,
        life: 0,
        max: 1,
        size: 1,
        grow: 0,
        add: false,
        spr: this.pal.gold[0],
      });
    }
    for (let i = 0; i < MOTES; i++) {
      this.motes.push({ x: rand(-5, 5), y: rand(0.05, 2.4), z: rand(-1, 30), s: rand(0.5, 1.4) });
    }
    for (let i = 0; i < SPEED_LINES; i++) this.lines.push({ a: 0, r: 2, v: 1 });
    for (let i = 0; i < FLYERS; i++)
      this.flyers.push({ active: false, t: 0, x0: 0, y0: 0, x1: 0, y1: 0 });
    this.fogC = makeCanvas(1, 1);

    this.resize();
    this.ro = new ResizeObserver(() => {
      this.resize();
      if (!this.running) this.render();
    });
    this.ro.observe(canvas);
    canvas.addEventListener("pointerdown", this.onPointerDown);
    canvas.addEventListener("pointermove", this.onPointerMove);
    canvas.addEventListener("pointerup", this.onPointerUp);
    canvas.addEventListener("pointercancel", this.onPointerUp);
    window.addEventListener("keydown", this.onKey);
    document.addEventListener("visibilitychange", this.onVisibility);
    this.reset();
    this.render();
    // Attract mode: the road scrolls and David runs behind the title screen.
    this.loop();
  }

  // ----- Public API -----

  /** Starts (or restarts) a run. */
  start() {
    this.reset();
    this.started = true;
    this.paused = false;
    this.loop();
  }

  pause() {
    if (!this.started || this.over || this.paused) return;
    this.paused = true;
    this.stopLoop();
    this.cb.onPauseChange(true);
  }

  resume() {
    if (!this.started || this.over || !this.paused) return;
    this.paused = false;
    this.loop();
    this.cb.onPauseChange(false);
  }

  togglePause() {
    if (this.paused) this.resume();
    else this.pause();
  }

  destroy() {
    this.stopLoop();
    this.ro.disconnect();
    this.canvas.removeEventListener("pointerdown", this.onPointerDown);
    this.canvas.removeEventListener("pointermove", this.onPointerMove);
    this.canvas.removeEventListener("pointerup", this.onPointerUp);
    this.canvas.removeEventListener("pointercancel", this.onPointerUp);
    window.removeEventListener("keydown", this.onKey);
    document.removeEventListener("visibilitychange", this.onVisibility);
  }

  /** Where collected manna flies to (the HUD counter), in canvas CSS px. */
  setMannaTarget(x: number, y: number) {
    this.mannaTx = x;
    this.mannaTy = y;
  }

  private get canAct() {
    return this.started && !this.paused && !this.over && this.dying <= 0;
  }

  moveLeft() {
    if (!this.canAct) return;
    if (this.lane > 0) this.lane -= 1;
    this.emitHud(false);
  }

  moveRight() {
    if (!this.canAct) return;
    if (this.lane < 2) this.lane += 1;
    this.emitHud(false);
  }

  jump() {
    if (!this.canAct) return;
    if (this.py <= 0.001 && this.pvy <= 0) {
      this.doJump();
    } else {
      this.jumpBuffer = 0.16; // pressed just before landing
    }
  }

  slideDown() {
    if (!this.canAct) return;
    if (this.py > 0.001) {
      // Mid-air: drop fast, then slide on landing.
      this.pvy = Math.min(this.pvy, -JUMP_V * 1.6);
      this.slide = SLIDE_T;
    } else {
      this.slide = SLIDE_T;
      sfx.playMove();
      this.spawnDust(5);
    }
    this.jumpBuffer = 0;
  }

  fireSling() {
    if (!this.canAct || this.slingCd > 0 || this.stoneActive) return;
    const laneX = this.lane - 1;
    let target: Ent | null = null;
    let best = Infinity;
    for (let i = 0; i < ENT_POOL; i++) {
      const e = this.ents[i];
      if (!e.active || e.resolved || e.kind > Kind.Cart) continue;
      if (e.x !== laneX) continue;
      const z = e.pos - this.dist;
      if (z > 0.2 && z < Z_SPAWN && z < best) {
        best = z;
        target = e;
      }
    }
    this.stoneActive = true;
    this.stoneZ = 0.2;
    this.stoneX = laneX;
    this.stoneTarget = target;
    this.slingCd = SLING_COOLDOWN;
    sfx.playMove();
    this.emitHud(true);
  }

  // ----- Setup -----

  private resize() {
    const c = this.canvas;
    const w = c.clientWidth || 1;
    const h = c.clientHeight || 1;
    this.dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
    c.width = Math.round(w * this.dpr);
    c.height = Math.round(h * this.dpr);
    this.W = w;
    this.H = h;
    this.cx = w / 2;
    this.hy = h * HORIZON;
    this.mannaTx = w * 0.62;
    this.mannaTy = 40;
    this.setCamera(this.camD);
    this.bakeScreenLayers();
  }

  private setCamera(camD: number) {
    this.camD = camD;
    this.G = (this.H * FEET - this.hy) * camD;
    this.FX = this.W * LANE_PX * camD;
  }

  private reset() {
    this.time = 0;
    this.dist = 0;
    this.speed = SPEED_START;
    this.score = 0;
    this.manna = 0;
    this.lives = START_LIVES;
    this.streak = 0;
    this.bestStreak = 0;
    this.records = [];
    this.px = 0;
    this.lane = 1;
    this.py = 0;
    this.pvy = 0;
    this.slide = 0;
    this.landSquash = 0;
    this.jumpBuffer = 0;
    this.invuln = 0;
    this.lean = 0;
    this.hitAnim = 0;
    this.shake = 0;
    this.redFlash = 0;
    this.goldFlash = 0;
    this.slowT = 0;
    this.zoom = 0;
    this.slingCd = 0;
    this.stoneActive = false;
    this.stoneTarget = null;
    this.feed = new RunnerQuestionFeed(this.lang);
    this.lastTier = 1;
    this.qState = 0;
    this.q = null;
    this.nextQAt = Q_FIRST;
    this.clearFrom = this.clearTo = -1;
    this.over = false;
    this.dying = 0;
    for (const e of this.ents) e.active = false;
    for (const p of this.parts) p.active = false;
    for (const f of this.flyers) f.active = false;
    this.spawnCursor = 22; // a calm start
    this.propCursor = -4;
    this.fillProps();
    this.hudLast.lives = -1;
    this.emitHud(true);
  }

  private stopLoop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  private loop() {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  private frame = (now: number) => {
    if (!this.running) return;
    let dt = (now - this.last) / 1000;
    this.last = now;
    if (dt > 0.05) dt = 0.05;
    else if (dt < 0) dt = 0;
    // Brief slow motion after a right answer.
    let ts = 1;
    if (this.slowT > 0) {
      this.slowT = Math.max(0, this.slowT - dt);
      const s = this.slowT / 0.5;
      ts = 1 - 0.68 * s * s;
    }
    if (this.started) this.update(dt * ts);
    else this.attract(dt);
    this.updateFx(dt, dt * ts);
    this.render();
    if (this.running) this.raf = requestAnimationFrame(this.frame);
  };

  // ----- Input -----

  private onPointerDown = (e: PointerEvent) => {
    sfx.preload();
    this.ptrId = e.pointerId;
    this.ptrX = e.clientX;
    this.ptrY = e.clientY;
  };

  private onPointerMove = (e: PointerEvent) => {
    if (e.pointerId !== this.ptrId) return;
    const dx = e.clientX - this.ptrX;
    const dy = e.clientY - this.ptrY;
    const th = Math.max(18, Math.min(34, this.W * 0.06));
    if (Math.abs(dx) < th && Math.abs(dy) < th) return;
    // Act as soon as the finger has travelled far enough: no waiting for
    // touchend. Re-anchor so one long drag can change two lanes.
    if (Math.abs(dx) > Math.abs(dy)) {
      if (dx < 0) this.moveLeft();
      else this.moveRight();
    } else if (dy < 0) {
      this.jump();
    } else {
      this.slideDown();
    }
    this.ptrX = e.clientX;
    this.ptrY = e.clientY;
  };

  private onPointerUp = (e: PointerEvent) => {
    if (e.pointerId === this.ptrId) this.ptrId = -1;
  };

  private onKey = (e: KeyboardEvent) => {
    if (!this.started || this.over) return;
    const k = e.key;
    const c = e.code;
    let handled = true;
    if (c === "Escape" || c === "KeyP") {
      if (!e.repeat) this.togglePause();
    } else if (this.paused) {
      handled = false;
    } else if (k === "ArrowLeft" || c === "KeyA") {
      if (!e.repeat) this.moveLeft();
    } else if (k === "ArrowRight" || c === "KeyD") {
      if (!e.repeat) this.moveRight();
    } else if (k === "ArrowUp" || c === "KeyW" || c === "Space") {
      if (!e.repeat) this.jump();
    } else if (k === "ArrowDown" || c === "KeyS") {
      if (!e.repeat) this.slideDown();
    } else if (c === "KeyE" || c === "KeyF") {
      if (!e.repeat) this.fireSling();
    } else {
      handled = false;
    }
    if (handled) e.preventDefault();
  };

  private onVisibility = () => {
    if (document.visibilityState === "hidden") this.pause();
  };

  // ----- Update -----

  private doJump() {
    this.pvy = JUMP_V;
    this.py = 0.0011;
    this.slide = 0;
    this.jumpBuffer = 0;
    sfx.playMove();
    this.spawnDust(4);
  }

  /** Title screen: scenery scrolls, David runs, nothing to hit. */
  private attract(dt: number) {
    this.dist += 7 * dt;
    this.phase += dt * 10;
    this.fillProps();
    for (let i = 0; i < ENT_POOL; i++) {
      const e = this.ents[i];
      if (e.active && e.pos - this.dist < -2.2) e.active = false;
    }
    this.updateParticles(dt);
  }

  private update(dt: number) {
    if (this.dying > 0) {
      this.dying -= dt;
      this.speed *= Math.pow(0.02, dt);
      this.dist += this.speed * dt;
      this.updateParticles(dt);
      this.shake = Math.max(0, this.shake - dt * 40);
      this.redFlash = Math.max(0, this.redFlash - dt);
      if (this.dying <= 0) this.finish();
      return;
    }

    this.time += dt;
    this.speed = Math.min(SPEED_MAX, SPEED_START + this.time * SPEED_GAIN);
    const step = this.speed * dt;
    this.dist += step;
    this.score += step * 0.5;

    // Player: lane tween, jump arc, slide.
    const targetX = this.lane - 1;
    const prevX = this.px;
    this.px += (targetX - this.px) * (1 - Math.exp(-LANE_SNAP * dt));
    if (Math.abs(targetX - this.px) < 0.002) this.px = targetX;
    const vx = dt > 0 ? (this.px - prevX) / dt : 0;
    this.lean += (clamp(vx * 0.05, -0.32, 0.32) - this.lean) * (1 - Math.exp(-18 * dt));

    if (this.py > 0 || this.pvy > 0) {
      this.pvy -= GRAVITY * dt;
      this.py += this.pvy * dt;
      if (this.py <= 0) {
        this.py = 0;
        this.pvy = 0;
        this.landSquash = 0.16;
        this.spawnDust(6);
        if (this.jumpBuffer > 0) this.doJump();
      }
    }
    if (this.jumpBuffer > 0) this.jumpBuffer -= dt;
    if (this.slide > 0 && this.py <= 0) this.slide -= dt;
    if (this.landSquash > 0) this.landSquash -= dt;
    if (this.invuln > 0) this.invuln -= dt;
    this.phase += dt * (8 + this.speed * 0.35);

    if (this.slingCd > 0) this.slingCd = Math.max(0, this.slingCd - dt);
    this.shake = Math.max(0, this.shake - dt * 40);
    this.redFlash = Math.max(0, this.redFlash - dt * 1.6);
    this.goldFlash = Math.max(0, this.goldFlash - dt * 1.4);

    this.updateQuestions();
    this.fillTrack();
    this.fillProps();
    this.updateEntities(dt);
    this.updateStone(dt);
    this.updateParticles(dt);

    this.hudTimer -= dt;
    if (this.hudTimer <= 0) {
      this.hudTimer = 0.1;
      this.emitHud(false);
    }
  }

  private get multiplier() {
    return clamp(this.streak, 1, 5);
  }

  private emitHud(force: boolean) {
    const s = Math.floor(this.score);
    const sl = this.slingCd <= 0 ? 1 : Math.round((1 - this.slingCd / SLING_COOLDOWN) * 50) / 50;
    const d = Math.floor(this.dist);
    const l = this.hudLast;
    if (
      !force &&
      l.score === s &&
      l.lives === this.lives &&
      l.manna === this.manna &&
      l.multiplier === this.multiplier &&
      l.sling === sl &&
      l.distance === d &&
      l.lane === this.lane
    )
      return;
    l.score = s;
    l.lives = this.lives;
    l.manna = this.manna;
    l.multiplier = this.multiplier;
    l.sling = sl;
    l.distance = d;
    l.lane = this.lane;
    this.cb.onHud({ ...l });
  }

  private updateQuestions() {
    if (this.qState === 0 && this.time >= this.nextQAt) {
      const q = this.feed.next();
      if (!q) {
        this.nextQAt = this.time + 2;
        return;
      }
      this.q = q;
      this.qState = 1;
      const read = readingDelay(q);
      this.gatePos = this.dist + Z_SPAWN + this.speed * read;
      this.clearFrom = this.gatePos - this.speed * 1.6;
      this.clearTo = this.gatePos + this.speed * 1.1;
      // Anything already queued beyond the horizon inside the gate zone goes.
      for (let i = 0; i < ENT_POOL; i++) {
        const e = this.ents[i];
        if (e.active && e.kind !== Kind.Prop && e.pos >= this.clearFrom && e.pos <= this.clearTo)
          e.active = false;
      }
      for (let i = 0; i < 3; i++) this.drawLabel(i, q.answers[i]);
      this.nextQAt = this.time + rand(Q_INTERVAL_MIN, Q_INTERVAL_MAX);
      const tier = this.feed.tier;
      if (tier !== this.lastTier) {
        this.lastTier = tier;
        this.cb.onTier(tier);
      }
      this.cb.onQuestion(q);
    } else if (this.qState === 1 && this.dist + Z_SPAWN >= this.gatePos) {
      for (let i = 0; i < 3; i++) {
        const e = this.alloc(Kind.Gate, this.gatePos, i - 1);
        if (!e) break;
        e.spr = this.spr.gate;
        e.w = 1.04;
        e.slot = i;
      }
      this.qState = 2;
    }
  }

  private resolveGate() {
    const q = this.q;
    if (!q) return;
    const chosen = clamp(Math.round(this.px) + 1, 0, 2);
    const ok = chosen === q.safe;
    this.records.push({ id: q.id, prompt: q.prompt, correctAnswer: q.answers[q.safe], ok });
    for (let i = 0; i < ENT_POOL; i++) {
      const e = this.ents[i];
      if (e.active && e.kind === Kind.Gate && e.pos === this.gatePos) {
        e.resolved = true;
        e.t = 0;
        e.hit = e.slot !== q.safe; // wrong gates fade, the right one glows
      }
    }
    if (ok) {
      this.streak += 1;
      this.bestStreak = Math.max(this.bestStreak, this.streak);
      this.score += PTS_CORRECT * this.multiplier;
      this.goldFlash = 0.45;
      this.slowT = 0.5;
      this.zoom = Math.max(this.zoom, 0.07);
      this.burst(this.playerX(), this.H * FEET - DAVID_H * 0.6 * this.k0, 30, this.pal.gold, 1, true);
      sfx.playCorrect(this.streak >= 2);
    } else {
      this.streak = 0;
      sfx.playWrong();
      this.loseLife(true);
    }
    this.cb.onAnswer(ok, q, this.multiplier);
    this.q = null;
    this.qState = 0;
    this.nextQAt = Math.max(this.nextQAt, this.time + Q_MIN_AFTER_RESOLVE);
    this.emitHud(true);
  }

  private loseLife(fromGate: boolean) {
    this.lives -= 1;
    this.invuln = INVULN_T;
    this.shake = 14;
    this.redFlash = 0.4;
    this.hitAnim = 0.38;
    if (!fromGate) sfx.playPenalty();
    this.burst(this.playerX(), this.H * FEET - 0.5 * this.k0, 16, this.pal.reds, 0.6, false);
    if (this.lives <= 0) {
      this.lives = 0;
      this.dying = 0.9;
      this.qState = 0;
      this.cb.onQuestion(null);
    }
    this.emitHud(true);
  }

  private finish() {
    this.over = true;
    this.stopLoop();
    this.render();
    this.cb.onGameOver({
      score: Math.floor(this.score),
      distance: Math.floor(this.dist),
      manna: this.manna,
      records: this.records.slice(),
      bestStreak: this.bestStreak,
    });
  }

  // ----- Spawning -----

  private alloc(kind: Kind, pos: number, x: number): Ent | null {
    for (let i = 0; i < ENT_POOL; i++) {
      const e = this.ents[i];
      if (e.active) continue;
      e.active = true;
      e.kind = kind;
      e.pos = pos;
      e.x = x;
      e.y = 0;
      e.w = 1;
      e.h = 0;
      e.spr = null;
      e.flip = false;
      e.resolved = false;
      e.hit = false;
      e.slot = 0;
      e.t = 0;
      return e;
    }
    return null;
  }

  private inClearZone(from: number, to: number) {
    return to >= this.clearFrom && from <= this.clearTo;
  }

  private obstacle(kind: Kind, pos: number, lane: number) {
    const e = this.alloc(kind, pos, lane - 1);
    if (!e) return;
    if (kind === Kind.Rock) {
      e.spr = this.spr.rock;
      e.w = 0.92;
    } else if (kind === Kind.Beam) {
      e.spr = this.spr.beam;
      e.w = 1.02;
      e.h = 1.05;
    } else {
      e.spr = this.spr.cart;
      e.w = 0.9;
    }
  }

  private mannaLine(pos: number, lane: number, count: number) {
    for (let i = 0; i < count; i++) {
      const e = this.alloc(Kind.Manna, pos + i * 1.5, lane - 1);
      if (!e) return;
      e.spr = this.spr.manna;
      e.w = 0.4;
      e.y = 0.35;
    }
  }

  /** Arc of manna that a jump over `pos` collects. */
  private mannaArc(pos: number, lane: number) {
    const half = this.speed * JUMP_T * 0.5;
    for (let i = 0; i < 5; i++) {
      const f = i / 4; // 0..1 across the arc
      const e = this.alloc(Kind.Manna, pos - half + f * half * 2, lane - 1);
      if (!e) return;
      e.spr = this.spr.manna;
      e.w = 0.4;
      e.y = 0.35 + 4 * f * (1 - f) * JUMP_H * 0.95;
    }
  }

  /** Keeps the track filled with patterns up to the horizon. */
  private fillTrack() {
    const horizon = this.dist + Z_SPAWN;
    while (this.spawnCursor < horizon) {
      const v = this.speed;
      const start = this.spawnCursor;
      const gap = Math.max(9, v * rand(0.85, 1.25));
      if (this.inClearZone(start - 2, start + gap)) {
        this.spawnCursor = Math.max(start + 1, this.clearTo + 2);
        continue;
      }
      const d = clamp((v - SPEED_START) / (SPEED_MAX - SPEED_START), 0, 1);
      const calm = this.qState === 1; // lighter traffic while reading
      const r = Math.random();
      if (r < 0.22) {
        // Manna run in a lane, nothing else.
        this.mannaLine(start, (Math.random() * 3) | 0, 6);
        this.spawnCursor = start + 6 * 1.5 + gap * 0.6;
        continue;
      }
      // An obstacle row. At least one lane is always passable: carts can
      // only be dodged, but a row never holds three carts, and rocks/beams
      // can be jumped or slid.
      let count = 1;
      if (!calm) {
        const r2 = Math.random();
        if (r2 < 0.25 + d * 0.35) count = 2;
        if (r2 < 0.06 + d * 0.22) count = 3;
      }
      let lanesMask = 0;
      let carts = 0;
      let freeLane = -1;
      for (let n = 0; n < count; n++) {
        let ln = (Math.random() * 3) | 0;
        while (lanesMask & (1 << ln)) ln = (ln + 1) % 3;
        lanesMask |= 1 << ln;
        const kr = Math.random();
        let kind = kr < 0.36 ? Kind.Rock : kr < 0.66 ? Kind.Beam : Kind.Cart;
        if (kind === Kind.Cart && carts === 2) kind = Kind.Rock;
        if (kind === Kind.Cart) carts += 1;
        this.obstacle(kind, start, ln);
        if (kind === Kind.Rock && Math.random() < 0.4) this.mannaArc(start, ln);
      }
      for (let ln = 0; ln < 3; ln++) if (!(lanesMask & (1 << ln))) freeLane = ln;
      if (freeLane >= 0 && Math.random() < 0.45) this.mannaLine(start - 6, freeLane, 4);
      this.spawnCursor = start + gap;
    }
  }

  /** Roadside scenery in three depth bands: small near the curb, tall behind. */
  private fillProps() {
    const horizon = this.dist + Z_SPAWN + 4;
    while (this.propCursor < horizon) {
      const at = this.propCursor;
      for (let side = -1; side <= 1; side += 2) {
        if (Math.random() < 0.22) continue;
        const r = Math.random();
        const e = this.alloc(Kind.Prop, at + rand(0, 2), 0);
        if (!e) break;
        e.flip = Math.random() < 0.5;
        let s: Sprite;
        let h: number;
        let x: number;
        if (r < 0.32) {
          s = this.spr.palm;
          h = rand(2.4, 3.2);
          x = rand(2.5, 3.8);
        } else if (r < 0.46) {
          s = this.spr.shrub;
          h = rand(0.6, 0.9);
          x = rand(2.3, 2.8);
        } else if (r < 0.58) {
          s = this.spr.jars;
          h = rand(0.7, 0.95);
          x = rand(2.25, 2.7);
        } else if (r < 0.74) {
          s = this.spr.column;
          h = rand(2.0, 2.7);
          x = rand(2.7, 3.5);
        } else if (r < 0.88) {
          s = this.spr.obelisk;
          h = rand(2.8, 3.7);
          x = rand(3.0, 4.4);
        } else {
          s = this.spr.sphinx;
          h = rand(1.7, 2.1);
          x = rand(3.6, 4.8);
          e.flip = false;
        }
        e.spr = s;
        e.h = h;
        e.w = (h * s.w) / s.h;
        e.x = side * x;
      }
      this.propCursor = at + rand(2.4, 4.2);
    }
  }

  // ----- Collisions -----

  private updateEntities(dt: number) {
    for (let i = 0; i < ENT_POOL; i++) {
      const e = this.ents[i];
      if (!e.active) continue;
      const z = e.pos - this.dist;
      if (z < -2.2) {
        e.active = false;
        continue;
      }
      if (e.resolved) e.t += dt;
      if (e.resolved || z > 0 || e.kind === Kind.Prop) continue;
      // The entity just crossed David's plane: evaluate it once.
      e.resolved = true;
      const dx = Math.abs(this.px - e.x);
      switch (e.kind) {
        case Kind.Manna:
          if (dx < 0.55 && Math.abs(this.py + 0.45 - e.y) < 0.85) {
            e.active = false;
            this.manna += 1;
            this.score += PTS_MANNA * this.multiplier;
            const sx = this.cx + (e.x - this.camX) * this.k0;
            const sy = this.H * FEET - e.y * this.k0;
            this.burst(sx, sy, 6, this.pal.gold, 0.35, true);
            this.spawnFlyer(sx, sy);
            if (this.time - this.lastCoinSfx > 0.09) {
              this.lastCoinSfx = this.time;
              sfx.playBonus();
            }
          }
          break;
        case Kind.Gate:
          if (e.slot === 1) this.resolveGate();
          break;
        default: {
          if (dx >= 0.55 || this.invuln > 0) break;
          let hit = true;
          if (e.kind === Kind.Rock) hit = this.py < 0.45;
          else if (e.kind === Kind.Beam) hit = !(this.slide > 0 && this.py < 0.35);
          if (hit) {
            e.hit = true;
            this.loseLife(false);
          }
        }
      }
    }
  }

  private updateStone(dt: number) {
    if (!this.stoneActive) return;
    this.stoneZ += STONE_SPEED * dt;
    const t = this.stoneTarget;
    if (t && t.active && !t.resolved) {
      const tz = t.pos - this.dist;
      if (this.stoneZ >= tz) {
        // Smash it.
        t.active = false;
        this.stoneActive = false;
        const k = this.FX / (tz + this.camD);
        const sx = this.cx + (t.x - this.camX) * k;
        const sy = this.hy + this.G / (tz + this.camD) - 0.4 * k;
        this.burst(sx, sy, 22, this.pal.shards, Math.max(0.35, k / this.k0), false);
        this.burst(sx, sy, 8, this.pal.dust, 0.5, false);
        this.score += 30;
        sfx.playBonus();
      }
    } else if (this.stoneZ > Z_SPAWN) {
      this.stoneActive = false;
    }
  }

  // ----- Effects -----

  /** px per world unit at David's depth (independent of the FOV kick). */
  private get k0() {
    return this.W * LANE_PX;
  }

  private playerX() {
    return this.cx + (this.px - this.camX) * this.k0;
  }

  /** Camera, ambience and decorative timers; runs in real time. */
  private updateFx(dtReal: number, dt: number) {
    this.fxTime += dtReal;
    this.cloudX += dtReal * 4;
    const spd = this.started ? this.speed : 7;
    const sf = clamp((spd - SPEED_START) / (SPEED_MAX - SPEED_START), 0, 1);
    // FOV kick: the camera pulls in (wider angle) as the pace rises.
    const camD = CAM_D_NEAR + (CAM_D_FAST - CAM_D_NEAR) * sf;
    this.setCamera(this.camD + (camD - this.camD) * (1 - Math.exp(-2 * dtReal)));
    if (Math.abs(this.camD - this.fogCamD) > 0.03) this.bakeFog();
    // Camera trails David sideways and rolls into the lane change.
    this.camX += (this.px * 0.55 - this.camX) * (1 - Math.exp(-7 * dtReal));
    this.roll += (-this.lean * 0.075 - this.roll) * (1 - Math.exp(-10 * dtReal));
    this.zoom *= Math.exp(-3.2 * dtReal);
    if (this.hitAnim > 0) this.hitAnim -= dt;

    // Footstep dust on the two contact frames of the run cycle.
    if (this.started && !this.over && this.dying <= 0 && this.py <= 0 && this.slide <= 0) {
      const f = this.runFrame();
      if (f !== this.lastStep && (f === 0 || f === 3)) this.footDust(f === 0 ? -1 : 1);
      this.lastStep = f;
    }

    // Sand motes drift past in world space.
    const travel = (this.started && this.dying <= 0 ? this.speed : this.dying > 0 ? 0 : 7) * dt;
    for (let i = 0; i < MOTES; i++) {
      const m = this.motes[i];
      m.z -= travel + dt * 1.5;
      m.x -= dt * 0.6 * m.s;
      if (m.z < -1.5 || m.x < -6) {
        m.z = rand(14, 32);
        m.x = rand(-5, 6);
        m.y = rand(0.05, 2.4);
      }
    }

    // Speed lines stream out of the vanishing point.
    for (let i = 0; i < SPEED_LINES; i++) {
      const l = this.lines[i];
      l.r += dt * l.v * (0.6 + spd * 0.06);
      if (l.r > 1.3) {
        l.r = rand(0.05, 0.35);
        l.v = rand(0.7, 1.4);
        // Keep them off the vertical band where David runs.
        let a = rand(-0.95, 0.75);
        if (Math.random() < 0.5) a = Math.PI - a;
        l.a = a;
      }
    }

    // Manna flying to the HUD counter.
    for (let i = 0; i < FLYERS; i++) {
      const f = this.flyers[i];
      if (!f.active) continue;
      f.t += dtReal / 0.5;
      if (f.t >= 1) {
        f.active = false;
        continue;
      }
      const t = f.t;
      const x = this.flyerX(f, t);
      const y = this.flyerY(f, t);
      if (Math.random() < 0.7) {
        const s = this.W / 400;
        this.spawnParticle(x, y, rand(-20, 20) * s, rand(-20, 20) * s, 0, rand(0.2, 0.35), rand(2, 4) * s, 0, true, pick(this.pal.gold));
      }
    }
  }

  private flyerX(f: Flyer, t: number) {
    const cxp = f.x0 + (f.x1 - f.x0) * 0.2 - this.W * 0.1;
    const u = 1 - t;
    return u * u * f.x0 + 2 * u * t * cxp + t * t * f.x1;
  }

  private flyerY(f: Flyer, t: number) {
    const cyp = Math.min(f.y0, f.y1) + (f.y0 - f.y1) * 0.1;
    const u = 1 - t;
    return u * u * f.y0 + 2 * u * t * cyp + t * t * f.y1;
  }

  private spawnFlyer(x: number, y: number) {
    for (let i = 0; i < FLYERS; i++) {
      const f = this.flyers[i];
      if (f.active) continue;
      f.active = true;
      f.t = 0;
      f.x0 = x;
      f.y0 = y;
      f.x1 = this.mannaTx;
      f.y1 = this.mannaTy;
      return;
    }
  }

  private runFrame() {
    const c = this.phase / (Math.PI * 2);
    return (((c - Math.floor(c)) * 6) | 0) % 6;
  }

  // ----- Particles -----

  private spawnParticle(
    x: number,
    y: number,
    vx: number,
    vy: number,
    g: number,
    life: number,
    size: number,
    grow: number,
    add: boolean,
    spr: HTMLCanvasElement,
  ) {
    for (let i = 0; i < PARTICLE_POOL; i++) {
      const p = this.parts[i];
      if (p.active) continue;
      p.active = true;
      p.x = x;
      p.y = y;
      p.vx = vx;
      p.vy = vy;
      p.g = g;
      p.life = life;
      p.max = life;
      p.size = size;
      p.grow = grow;
      p.add = add;
      p.spr = spr;
      return;
    }
  }

  private burst(
    x: number,
    y: number,
    n: number,
    palette: readonly HTMLCanvasElement[],
    scale: number,
    add: boolean,
  ) {
    const s = this.W / 400;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = rand(80, 340) * scale * s;
      this.spawnParticle(
        x,
        y,
        Math.cos(a) * sp,
        Math.sin(a) * sp - 60 * s,
        520 * s,
        rand(0.45, 0.9),
        rand(2.5, 6) * s * (0.6 + scale * 0.6),
        0,
        add,
        pick(palette),
      );
    }
  }

  private spawnDust(n: number) {
    const s = this.W / 400;
    const x = this.playerX();
    const y = this.H * FEET;
    for (let i = 0; i < n; i++) {
      this.spawnParticle(
        x + rand(-16, 16) * s,
        y - rand(0, 6) * s,
        rand(-90, 90) * s,
        rand(-50, 10) * s,
        260 * s,
        rand(0.35, 0.6),
        rand(4, 8) * s,
        18 * s,
        false,
        pick(this.pal.dust),
      );
    }
  }

  private footDust(side: number) {
    const s = this.W / 400;
    const x = this.playerX() + side * 9 * s;
    const y = this.H * FEET - 2 * s;
    for (let i = 0; i < 2; i++) {
      this.spawnParticle(
        x + rand(-5, 5) * s,
        y,
        (side * rand(10, 40) + rand(-15, 15)) * s,
        rand(-40, -10) * s,
        200 * s,
        rand(0.3, 0.45),
        rand(3, 5) * s,
        14 * s,
        false,
        pick(this.pal.dust),
      );
    }
  }

  private updateParticles(dt: number) {
    for (let i = 0; i < PARTICLE_POOL; i++) {
      const p = this.parts[i];
      if (!p.active) continue;
      p.life -= dt;
      if (p.life <= 0) {
        p.active = false;
        continue;
      }
      p.vy += p.g * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.size += p.grow * dt;
    }
  }

  // ----- Baking (load / resize time only) -----

  private fogSilhouette(im: CanvasImageSource, w: number, h: number) {
    // Half resolution is plenty: fog only matters on far, small sprites.
    const c = makeCanvas(w / 2, h / 2);
    const g = ctx2d(c);
    g.drawImage(im, 0, 0, c.width, c.height);
    g.globalCompositeOperation = "source-in";
    g.fillStyle = HAZE;
    g.fillRect(0, 0, c.width, c.height);
    return c;
  }

  private buildGround() {
    const gw = GROUND_X * 2 * PPU;
    const gh = Math.round(PERIOD * PPU);
    const c = makeCanvas(gw, gh);
    const g = ctx2d(c);
    g.imageSmoothingQuality = "high";
    const X = (x: number) => (x + GROUND_X) * PPU;
    // Sand everywhere, one seamless tile per period.
    for (let x = 0; x < gw; x += gh) g.drawImage(this.img.sand, x, 0, gh, gh);
    // Road slabs.
    const r0 = X(-ROAD_HALF);
    const rw = ROAD_HALF * 2 * PPU;
    g.drawImage(this.img.road, r0, 0, rw, gh);
    // Worn lanes: a faint darker, smoother track down each lane.
    for (let l = -1; l <= 1; l++) {
      const lg = g.createLinearGradient(X(l - 0.32), 0, X(l + 0.32), 0);
      lg.addColorStop(0, "rgba(110, 62, 24, 0)");
      lg.addColorStop(0.5, "rgba(110, 62, 24, 0.13)");
      lg.addColorStop(1, "rgba(110, 62, 24, 0)");
      g.fillStyle = lg;
      g.fillRect(X(l - 0.32), 0, 0.64 * PPU, gh);
    }
    // Carved lane grooves.
    for (let s = -1; s <= 1; s += 2) {
      const x = X(s * 0.5);
      g.fillStyle = "rgba(90, 48, 18, 0.32)";
      g.fillRect(x - 2.5, 0, 5, gh);
      g.fillStyle = "rgba(255, 236, 196, 0.22)";
      g.fillRect(x + 2.5, 0, 2.5, gh);
    }
    // Curbs: raised stone edging with joints.
    const cw = 0.18 * PPU;
    for (let s = -1; s <= 1; s += 2) {
      const x0 = s < 0 ? X(-ROAD_HALF) - cw : X(ROAD_HALF);
      // Soft shadow cast on the sand outside.
      const sh = g.createLinearGradient(s < 0 ? x0 : x0 + cw, 0, s < 0 ? x0 - 0.4 * PPU : x0 + cw + 0.4 * PPU, 0);
      sh.addColorStop(0, "rgba(80, 40, 12, 0.32)");
      sh.addColorStop(1, "rgba(80, 40, 12, 0)");
      g.fillStyle = sh;
      g.fillRect(s < 0 ? x0 - 0.4 * PPU : x0 + cw, 0, 0.4 * PPU, gh);
      const cg = g.createLinearGradient(x0, 0, x0 + cw, 0);
      if (s < 0) {
        cg.addColorStop(0, "#8f5d2e");
        cg.addColorStop(0.55, "#d9a764");
        cg.addColorStop(1, "#f4d39a");
      } else {
        cg.addColorStop(0, "#f4d39a");
        cg.addColorStop(0.45, "#d9a764");
        cg.addColorStop(1, "#8f5d2e");
      }
      g.fillStyle = cg;
      g.fillRect(x0, 0, cw, gh);
      g.fillStyle = "rgba(70, 36, 12, 0.5)";
      for (let j = 0; j < 6; j++) g.fillRect(x0, (j * gh) / 6, cw, 3);
      // Inner shadow line on the road side.
      g.fillStyle = "rgba(70, 36, 12, 0.35)";
      g.fillRect(s < 0 ? x0 + cw : x0 - 4, 0, 4, gh);
    }
    // Wind-blown sand drifting over the road edges (wrapped vertically).
    const rnd = seeded(7);
    for (let i = 0; i < 46; i++) {
      const edge = rnd() < 0.85;
      const side = rnd() < 0.5 ? -1 : 1;
      const x = edge ? side * (ROAD_HALF + rand2(rnd, -0.35, 0.15)) : rand2(rnd, -1.4, 1.4);
      const y = rnd() * gh;
      const rx = rand2(rnd, 0.12, edge ? 0.42 : 0.22) * PPU;
      const ry = rx * rand2(rnd, 0.35, 0.8);
      const a = edge ? rand2(rnd, 0.35, 0.75) : rand2(rnd, 0.15, 0.35);
      for (let w = -1; w <= 1; w++) {
        g.save();
        g.translate(X(x), y + w * gh);
        g.scale(1, ry / rx);
        const rg = g.createRadialGradient(0, 0, 0, 0, 0, rx);
        rg.addColorStop(0, `rgba(232, 186, 120, ${a})`);
        rg.addColorStop(0.6, `rgba(232, 186, 120, ${a * 0.55})`);
        rg.addColorStop(1, "rgba(232, 186, 120, 0)");
        g.fillStyle = rg;
        g.fillRect(-rx, -rx, rx * 2, rx * 2);
        g.restore();
      }
    }
    // Fade the outer edges into the static far sand underneath.
    g.globalCompositeOperation = "destination-out";
    for (let s = -1; s <= 1; s += 2) {
      const a = s < 0 ? 0 : gw;
      const b = s < 0 ? 1.3 * PPU : gw - 1.3 * PPU;
      const fg = g.createLinearGradient(a, 0, b, 0);
      fg.addColorStop(0, "rgba(0,0,0,1)");
      fg.addColorStop(1, "rgba(0,0,0,0)");
      g.fillStyle = fg;
      g.fillRect(Math.min(a, b), 0, 1.3 * PPU, gh);
    }
    g.globalCompositeOperation = "source-over";
    this.ground = this.mips(c, GROUND_MIPS);
    const sand = makeCanvas(gh, gh);
    const sg = ctx2d(sand);
    sg.drawImage(this.img.sand, 0, 0, gh, gh);
    this.sandMips = this.mips(sand, GROUND_MIPS);

    function rand2(r: () => number, lo: number, hi: number) {
      return lo + r() * (hi - lo);
    }
  }

  private mips(base: HTMLCanvasElement, n: number) {
    const out = [base];
    for (let i = 1; i < n; i++) {
      const p = out[i - 1];
      const c = makeCanvas(p.width / 2, p.height / 2);
      const g = ctx2d(c);
      g.imageSmoothingQuality = "high";
      g.drawImage(p, 0, 0, c.width, c.height);
      out.push(c);
    }
    return out;
  }

  private bakeShadow() {
    const c = makeCanvas(128, 64);
    const g = ctx2d(c);
    g.translate(64, 32);
    g.scale(1, 0.5);
    const rg = g.createRadialGradient(0, 0, 0, 0, 0, 62);
    rg.addColorStop(0, "rgba(64, 30, 8, 0.62)");
    rg.addColorStop(0.45, "rgba(64, 30, 8, 0.42)");
    rg.addColorStop(1, "rgba(64, 30, 8, 0)");
    g.fillStyle = rg;
    g.fillRect(-64, -64, 128, 128);
    return c;
  }

  private bakeGlow(size: number, rgb: string) {
    const c = makeCanvas(size, size);
    const g = ctx2d(c);
    const r = size / 2;
    const rg = g.createRadialGradient(r, r, 0, r, r, r);
    rg.addColorStop(0, `rgba(${rgb}, 0.9)`);
    rg.addColorStop(0.3, `rgba(${rgb}, 0.45)`);
    rg.addColorStop(1, `rgba(${rgb}, 0)`);
    g.fillStyle = rg;
    g.fillRect(0, 0, size, size);
    return c;
  }

  private bakeDot(color: string, size: number, core: number) {
    const c = makeCanvas(size, size);
    const g = ctx2d(c);
    const r = size / 2;
    const rg = g.createRadialGradient(r, r, 0, r, r, r);
    rg.addColorStop(0, color);
    rg.addColorStop(core, color);
    rg.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = rg;
    g.beginPath();
    g.arc(r, r, r, 0, Math.PI * 2);
    g.fill();
    // Soften the outer ring by redrawing with transparency to the edge colour.
    g.globalCompositeOperation = "destination-in";
    const mg = g.createRadialGradient(r, r, r * core, r, r, r);
    mg.addColorStop(0, "rgba(0,0,0,1)");
    mg.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = mg;
    g.fillRect(0, 0, size, size);
    return c;
  }

  private bakeSpark() {
    const c = makeCanvas(64, 64);
    const g = ctx2d(c);
    g.translate(32, 32);
    const rg = g.createRadialGradient(0, 0, 0, 0, 0, 32);
    rg.addColorStop(0, "rgba(255, 252, 230, 1)");
    rg.addColorStop(0.15, "rgba(255, 236, 160, 0.8)");
    rg.addColorStop(1, "rgba(255, 220, 120, 0)");
    g.fillStyle = rg;
    for (let i = 0; i < 2; i++) {
      g.beginPath();
      g.moveTo(0, -32);
      g.quadraticCurveTo(3, -3, 32, 0);
      g.quadraticCurveTo(3, 3, 0, 32);
      g.quadraticCurveTo(-3, 3, -32, 0);
      g.quadraticCurveTo(-3, -3, 0, -32);
      g.fill();
      g.rotate(Math.PI / 4);
      g.scale(0.55, 0.55);
    }
    return c;
  }

  private bakeRays() {
    const s = 256;
    const c = makeCanvas(s, s);
    const g = ctx2d(c);
    g.translate(s / 2, s / 2);
    g.fillStyle = "rgba(255, 228, 140, 1)";
    const n = 14;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const wdt = i % 2 ? 0.07 : 0.12;
      g.beginPath();
      g.moveTo(0, 0);
      g.lineTo(Math.cos(a - wdt) * s, Math.sin(a - wdt) * s);
      g.lineTo(Math.cos(a + wdt) * s, Math.sin(a + wdt) * s);
      g.closePath();
      g.fill();
    }
    g.globalCompositeOperation = "destination-in";
    const rg = g.createRadialGradient(0, 0, 0, 0, 0, s / 2);
    rg.addColorStop(0, "rgba(0,0,0,0.9)");
    rg.addColorStop(0.25, "rgba(0,0,0,0.55)");
    rg.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = rg;
    g.fillRect(-s / 2, -s / 2, s, s);
    return c;
  }

  /** Screen-sized layers: sky, backdrops, far sand, fog, vignettes. */
  private bakeScreenLayers() {
    const { W, H, hy } = this;
    const dpr = this.dpr;
    // Sky gradient with the sun glow (half resolution: it is all soft).
    {
      const c = makeCanvas((W + MARGIN * 2) * 0.5, (hy + MARGIN + 8) * 0.5);
      const g = ctx2d(c);
      g.scale(0.5, 0.5);
      g.translate(MARGIN, MARGIN);
      const sg = g.createLinearGradient(0, -MARGIN, 0, hy + 8);
      sg.addColorStop(0, "#5f90c4");
      sg.addColorStop(0.38, "#9fc0d6");
      sg.addColorStop(0.72, "#ecd6ae");
      sg.addColorStop(1, "#f7e0b4");
      g.fillStyle = sg;
      g.fillRect(-MARGIN, -MARGIN, W + MARGIN * 2, hy + MARGIN + 8);
      const sx = W * 0.72;
      const sy = hy - H * 0.19;
      const sun = g.createRadialGradient(sx, sy, 0, sx, sy, W * 0.62);
      sun.addColorStop(0, "rgba(255, 252, 236, 1)");
      sun.addColorStop(0.05, "rgba(255, 246, 214, 0.95)");
      sun.addColorStop(0.18, "rgba(255, 226, 160, 0.55)");
      sun.addColorStop(0.5, "rgba(255, 206, 140, 0.18)");
      sun.addColorStop(1, "rgba(255, 206, 140, 0)");
      g.fillStyle = sun;
      g.fillRect(-MARGIN, -MARGIN, W + MARGIN * 2, hy + MARGIN + 8);
      this.skyC = c;
    }
    // Backdrops with aerial haze baked in.
    const backdrop = (im: HTMLImageElement, wFrac: number, haze: number) => {
      const w = (W + MARGIN * 2) * wFrac;
      const h = (w * (im.naturalHeight || 1)) / (im.naturalWidth || 1);
      const c = makeCanvas(w * dpr, h * dpr);
      const g = ctx2d(c);
      g.imageSmoothingQuality = "high";
      g.drawImage(im, 0, 0, c.width, c.height);
      g.globalCompositeOperation = "source-atop";
      const hg = g.createLinearGradient(0, 0, 0, c.height);
      hg.addColorStop(0, `rgba(243, 220, 176, ${haze * 0.6})`);
      hg.addColorStop(1, `rgba(243, 220, 176, ${haze})`);
      g.fillStyle = hg;
      g.fillRect(0, 0, c.width, c.height);
      return c;
    };
    this.farC = backdrop(this.img.far, 1.45, 0.42);
    this.midC = backdrop(this.img.mid, 1.18, 0.12);

    // Static sand in perspective for the far sides beyond the moving ground.
    {
      const yTop = hy;
      const yBot = hy + H * 0.2;
      const c = makeCanvas(W + MARGIN * 2, yBot - yTop);
      const g = ctx2d(c);
      g.fillStyle = "#e7bb7c";
      g.fillRect(0, 0, c.width, c.height);
      const camD = CAM_D_NEAR;
      const G = (H * FEET - hy) * camD;
      const FX = W * LANE_PX * camD;
      for (let y = 0; y < c.height; y += STRIP) {
        const zc = G / (y + STRIP * 0.5 + 0.5);
        const k = FX / zc;
        const tile = PERIOD * k;
        if (tile < 1) continue;
        const ratio = PPU / k;
        const L = ratio <= 1.5 ? 0 : ratio <= 3 ? 1 : ratio <= 6 ? 2 : ratio <= 12 ? 3 : 4;
        const m = this.sandMips[L];
        const z1 = G / (y + STRIP) - camD;
        const z2 = G / Math.max(0.5, y) - camD;
        let mn = z1 % PERIOD;
        if (mn < 0) mn += PERIOD;
        const mp = m.height / PERIOD;
        const vb = (PERIOD - mn) * mp;
        const span = Math.min(m.height, (z2 - z1) * mp);
        const vt = Math.max(0, vb - span);
        if (vb - vt < 0.01) continue;
        const x0 = W / 2 + MARGIN - Math.ceil((W / 2 + MARGIN) / tile) * tile;
        for (let x = x0; x < c.width; x += tile) g.drawImage(m, 0, vt, m.width, vb - vt, x, y, tile + 0.5, STRIP + 0.5);
      }
      this.farSand = c;
      this.farSandTop = yTop;
    }

    // Vignette with a slightly darker top for HUD legibility.
    {
      const c = makeCanvas(W * 0.5, H * 0.5);
      const g = ctx2d(c);
      g.scale(0.5, 0.5);
      const d = Math.hypot(W, H) * 0.5;
      const vg = g.createRadialGradient(W / 2, H * 0.56, d * 0.42, W / 2, H * 0.56, d * 1.02);
      vg.addColorStop(0, "rgba(60, 26, 6, 0)");
      vg.addColorStop(1, "rgba(60, 26, 6, 0.5)");
      g.fillStyle = vg;
      g.fillRect(0, 0, W, H);
      const tg = g.createLinearGradient(0, 0, 0, H * 0.16);
      tg.addColorStop(0, "rgba(40, 20, 6, 0.28)");
      tg.addColorStop(1, "rgba(40, 20, 6, 0)");
      g.fillStyle = tg;
      g.fillRect(0, 0, W, H * 0.16);
      this.vignette = c;
    }
    {
      const c = makeCanvas(W * 0.5, H * 0.5);
      const g = ctx2d(c);
      g.scale(0.5, 0.5);
      const d = Math.hypot(W, H) * 0.5;
      const vg = g.createRadialGradient(W / 2, H / 2, d * 0.3, W / 2, H / 2, d);
      vg.addColorStop(0, "rgba(200, 24, 12, 0)");
      vg.addColorStop(1, "rgba(200, 24, 12, 0.9)");
      g.fillStyle = vg;
      g.fillRect(0, 0, W, H);
      this.redVig = c;
    }
    this.fogCamD = -1;
    this.bakeFog();
  }

  /** Haze over the horizon band; matches fogAt() for the current camera. */
  private bakeFog() {
    const { H, hy, G, camD } = this;
    const top = Math.floor(hy - H * 0.09);
    const bot = Math.ceil(hy + H * 0.2);
    const n = bot - top;
    if (!this.fogData || this.fogData.height !== n) {
      this.fogC = makeCanvas(1, n);
      this.fogData = ctx2d(this.fogC).createImageData(1, n);
    }
    const d = this.fogData.data;
    for (let i = 0; i < n; i++) {
      const y = top + i + 0.5;
      let a: number;
      if (y < hy) a = FOG_MAX * smooth(top, hy, y) ** 1.6;
      else a = Math.max(fogAt(G / (y - hy) - camD), FOG_MAX * (1 - smooth(hy, hy + 6, y)));
      d[i * 4] = 243;
      d[i * 4 + 1] = 220;
      d[i * 4 + 2] = 176;
      d[i * 4 + 3] = Math.round(clamp(a, 0, 1) * 255);
    }
    ctx2d(this.fogC).putImageData(this.fogData, 0, 0);
    this.fogTop = top;
    this.fogCamD = camD;
  }

  // ----- Labels -----

  private drawLabel(i: number, text: string) {
    const c = this.labels[i].src as HTMLCanvasElement;
    const g = c.getContext("2d");
    if (!g) return;
    const w = c.width;
    const h = c.height;
    g.clearRect(0, 0, w, h);
    g.drawImage(this.img.banner, 0, 0, w, h);
    g.fillStyle = "#3b1f08";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.direction = isRtl(this.lang) ? "rtl" : "ltr";
    const font = (px: number) =>
      `800 ${px}px system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", "Noto Sans JP", "Noto Sans KR", "Noto Sans Arabic", sans-serif`;
    const maxW = w * 0.7;
    const maxH = h * 0.58;
    const fit = (s: string, start: number) => {
      let size = start;
      g.font = font(size);
      while (size > 20 && g.measureText(s).width > maxW) {
        size -= 2;
        g.font = font(size);
      }
      return size;
    };
    const one = fit(text, Math.round(maxH * 0.78));
    // Long answers wrap onto two lines when that keeps the type bigger.
    let lines: [string, string] | null = null;
    let two = 0;
    if (one < maxH * 0.5 && text.length > 3) {
      const sp = text.split(" ");
      let a = "";
      let b = "";
      if (sp.length > 1) {
        let best = Infinity;
        for (let j = 1; j < sp.length; j++) {
          const l1 = sp.slice(0, j).join(" ");
          const l2 = sp.slice(j).join(" ");
          const d = Math.abs(l1.length - l2.length);
          if (d < best) {
            best = d;
            a = l1;
            b = l2;
          }
        }
      } else {
        const m = Math.ceil(text.length / 2);
        a = text.slice(0, m);
        b = text.slice(m);
      }
      two = Math.min(fit(a, Math.round(maxH * 0.44)), fit(b, Math.round(maxH * 0.44)));
      if (two > one) lines = [a, b];
    }
    const cy = h * 0.5 + 2;
    g.shadowColor = "rgba(255, 246, 220, 0.9)";
    g.shadowBlur = 0;
    g.shadowOffsetY = 2;
    if (lines) {
      g.font = font(two);
      g.fillText(lines[0], w / 2, cy - two * 0.56, maxW);
      g.fillText(lines[1], w / 2, cy + two * 0.56, maxW);
    } else {
      g.font = font(one);
      g.fillText(text, w / 2, cy, maxW);
    }
    g.shadowColor = "transparent";
    g.shadowOffsetY = 0;
  }

  // ----- Render -----

  private render() {
    const ctx = this.ctx;
    const { W, H, dpr } = this;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    ctx.imageSmoothingEnabled = true;
    // Camera: shake, zoom kick and roll around a point just above David.
    if (this.shake > 0) {
      ctx.translate((Math.random() - 0.5) * this.shake, (Math.random() - 0.5) * this.shake);
    }
    const pvx = this.cx;
    const pvy = H * 0.62;
    ctx.translate(pvx, pvy);
    if (this.roll !== 0) ctx.rotate(this.roll);
    const z = 1 + this.zoom;
    ctx.scale(z, z);
    ctx.translate(-pvx, -pvy);

    this.drawSky();
    this.drawGround();
    this.drawWorld();
    this.drawMotes();
    this.drawParticles();
    this.drawSpeedLines();

    // Screen-space overlays.
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.drawFlyers();
    if (this.goldFlash > 0) {
      ctx.globalCompositeOperation = "lighter";
      ctx.globalAlpha = this.goldFlash * 0.22;
      ctx.drawImage(this.glowImg, -W * 0.5, H * 0.1, W * 2, H * 1.2);
      ctx.globalCompositeOperation = "source-over";
    }
    ctx.globalAlpha = 1;
    if (this.vignette) ctx.drawImage(this.vignette, 0, 0, W, H);
    if (this.redFlash > 0 && this.redVig) {
      ctx.globalAlpha = clamp(this.redFlash * 2.2, 0, 1);
      ctx.drawImage(this.redVig, 0, 0, W, H);
    }
    ctx.globalAlpha = 1;
  }

  private drawSky() {
    const ctx = this.ctx;
    const { W, hy } = this;
    if (this.skyC) ctx.drawImage(this.skyC, -MARGIN, -MARGIN, W + MARGIN * 2, hy + MARGIN + 8);

    // Clouds drift; alternate tiles are mirrored so the seams always match.
    const cl = this.img.clouds;
    const cw = W * 1.5;
    const ch = (cw * (cl.naturalHeight || 1)) / (cl.naturalWidth || 1);
    const period = cw * 2;
    const off = this.cloudX % period;
    const cy = -MARGIN * 0.6;
    ctx.globalAlpha = 0.92;
    for (let i = 0; i < 4; i++) {
      const x = -MARGIN - off + i * cw;
      if (x > W + MARGIN) break;
      if (x + cw < -MARGIN) continue;
      if (i % 2 === 0) {
        ctx.drawImage(cl, x, cy, cw, ch);
      } else {
        ctx.save();
        ctx.translate(x + cw, cy);
        ctx.scale(-1, 1);
        ctx.drawImage(cl, 0, 0, cw, ch);
        ctx.restore();
      }
    }
    ctx.globalAlpha = 1;

    // Parallax backdrops: far pyramids barely move, mid dunes a little more.
    const far = this.farC;
    const mid = this.midC;
    if (far) {
      const fw = far.width / this.dpr;
      const fh = far.height / this.dpr;
      ctx.drawImage(far, (W - fw) / 2 - this.camX * 5, hy - fh - this.H * 0.035, fw, fh);
    }
    // Sun bloom spills over the far skyline.
    ctx.globalCompositeOperation = "lighter";
    ctx.globalAlpha = 0.35;
    const sx = W * 0.72;
    const sy = hy - this.H * 0.19;
    ctx.drawImage(this.glowImg, sx - W * 0.45, sy - W * 0.45, W * 0.9, W * 0.9);
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    if (mid) {
      const mw = mid.width / this.dpr;
      const mh = mid.height / this.dpr;
      ctx.drawImage(mid, (W - mw) / 2 - this.camX * 12, hy - mh + 3, mw, mh);
    }
  }

  private drawGround() {
    const ctx = this.ctx;
    const { W, H, hy, G, FX, cx, camD } = this;
    // Far sand base: static, under the moving ground's faded edges.
    ctx.fillStyle = "#e3b574";
    ctx.fillRect(-MARGIN, hy, W + MARGIN * 2, H - hy + MARGIN);
    if (this.farSand) ctx.drawImage(this.farSand, -MARGIN, this.farSandTop);

    const yStart = hy + G / (Z_FAR + camD);
    const yEnd = H + MARGIN;
    const dist = this.dist;
    const dpr = this.dpr;
    const camX = this.camX;
    // 2px strips near the horizon, 1px lower down where the road edges would stair-step.
    const fine = hy + H * 0.12;
    for (let y = yStart, st = STRIP; y < yEnd; y += st) {
      st = y < fine ? STRIP : 1;
      const y2 = y + st;
      const zcFar = G / (y - hy);
      const zcNear = G / (y2 - hy);
      const k = FX / (G / (y + st * 0.5 - hy));
      const ratio = PPU / (k * dpr);
      const L = ratio <= 1.4 ? 0 : ratio <= 2.8 ? 1 : ratio <= 5.6 ? 2 : ratio <= 11 ? 3 : 4;
      const m = this.ground[L];
      const mp = m.height / PERIOD; // source rows per world unit at this mip
      const zNear = dist + zcNear - camD;
      let mn = zNear % PERIOD;
      if (mn < 0) mn += PERIOD;
      const vb = (PERIOD - mn) * mp;
      let span = (zcFar - zcNear) * mp;
      if (span > m.height) span = m.height;
      const vt = vb - span;
      const dx = cx + (-GROUND_X - camX) * k;
      const dw = GROUND_X * 2 * k;
      if (vt >= 0) {
        ctx.drawImage(m, 0, vt, m.width, span, dx, y, dw, st + 0.5);
      } else {
        // The strip straddles the texture wrap: draw it in two parts.
        const frac = vb / span;
        const ym = y + st * (1 - frac);
        if (vb > 0.01) ctx.drawImage(m, 0, 0, m.width, vb, dx, ym, dw, y2 - ym + 0.5);
        if (-vt > 0.01) ctx.drawImage(m, 0, m.height + vt, m.width, -vt, dx, y, dw, ym - y + 0.5);
      }
    }

    // Horizon haze hides the spawn line and gives depth.
    ctx.drawImage(this.fogC, -MARGIN, this.fogTop, W + MARGIN * 2, this.fogC.height);
  }

  private drawWorld() {
    const list = this.drawList;
    list.length = 0;
    for (let i = 0; i < ENT_POOL; i++) {
      const e = this.ents[i];
      if (e.active && e.pos - this.dist < Z_SPAWN + 4) list.push(e);
    }
    // Insertion sort, far to near: the list is nearly sorted frame to frame
    // and this does not allocate.
    for (let i = 1; i < list.length; i++) {
      const e = list[i];
      let j = i - 1;
      while (j >= 0 && list[j].pos < e.pos) {
        list[j + 1] = list[j];
        j--;
      }
      list[j + 1] = e;
    }
    let playerDrawn = false;
    let stoneDrawn = !this.stoneActive;
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      const z = e.pos - this.dist;
      if (!stoneDrawn && z < this.stoneZ) {
        this.drawStone();
        stoneDrawn = true;
      }
      if (!playerDrawn && z <= 0) {
        this.drawPlayer();
        playerDrawn = true;
      }
      this.drawEnt(e, z);
    }
    if (!stoneDrawn) this.drawStone();
    if (!playerDrawn) this.drawPlayer();
  }

  private drawEnt(e: Ent, z: number) {
    const spr = e.spr;
    if (!spr) return;
    const zc = z + this.camD;
    if (zc < 0.35) return;
    const ctx = this.ctx;
    const k = this.FX / zc;
    let sx = this.cx + (e.x - this.camX) * k;
    const groundY = this.hy + this.G / zc;
    const w = e.w * k;
    const h = (e.h > 0 ? e.h : (e.w * spr.h) / spr.w) * k;
    if (sx + w < -MARGIN || sx - w > this.W + MARGIN) return;
    let alpha = 1;
    if (z < 0) alpha *= clamp(1 + z / 1.6, 0, 1);
    if (z > Z_SPAWN - 4) alpha *= clamp((Z_SPAWN + 4 - z) / 8, 0, 1); // fade in out of the haze
    if (e.hit) alpha *= e.kind === Kind.Gate ? clamp(1 - e.t * 2.5, 0, 1) : 0.45;
    if (alpha <= 0.01) return;
    const fog = fogAt(z);

    if (e.kind === Kind.Manna) {
      const bob = Math.sin(this.fxTime * 5 + e.pos) * 0.06;
      const spin = 0.72 + 0.28 * Math.cos(this.fxTime * 4 + e.pos * 0.7);
      let y = groundY - (e.y + bob) * k;
      // Magnet: manna about to be collected is pulled into David.
      if (!e.resolved && z < 3.2 && Math.abs(this.px - e.x) < 0.55 && Math.abs(this.py + 0.45 - e.y) < 0.85) {
        const m = (1 - z / 3.2) ** 2;
        const tx = this.playerX();
        const ty = this.H * FEET - (this.py + 0.6) * this.k0;
        sx += (tx - sx) * m;
        y += (ty - y) * m;
      }
      // Contact shadow on the road.
      const sh = clamp(1 - e.y / 2.2, 0.25, 1);
      ctx.globalAlpha = alpha * 0.4 * sh * (1 - fog);
      ctx.drawImage(this.shadowImg, sx - w * 0.45 * sh, groundY - w * 0.12 * sh, w * 0.9 * sh, w * 0.24 * sh);
      // Baked glow, then the wafer, then a twinkle.
      ctx.globalCompositeOperation = "lighter";
      ctx.globalAlpha = alpha * 0.55 * (1 - fog);
      ctx.drawImage(this.glowImg, sx - w * 1.1, y - w * 1.1, w * 2.2, w * 2.2);
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = alpha;
      ctx.drawImage(spr.src, sx - (w * spin) / 2, y - h / 2, w * spin, h);
      if (fog > 0.02 && spr.fog) {
        ctx.globalAlpha = alpha * fog;
        ctx.drawImage(spr.fog, sx - (w * spin) / 2, y - h / 2, w * spin, h);
      }
      const tw = Math.sin(this.fxTime * 6 + e.pos * 2.3);
      if (tw > 0.55 && fog < 0.6) {
        const ts = w * (0.5 + (tw - 0.55) * 1.6);
        ctx.globalCompositeOperation = "lighter";
        ctx.globalAlpha = alpha * (tw - 0.55) * 2.2 * (1 - fog);
        ctx.drawImage(this.sparkImg, sx + w * 0.18 - ts / 2, y - w * 0.2 - ts / 2, ts, ts);
        ctx.globalCompositeOperation = "source-over";
      }
      ctx.globalAlpha = 1;
      return;
    }

    // Contact shadow (props cast a softer, narrower one).
    const shW = e.kind === Kind.Prop ? w * 0.75 : e.kind === Kind.Gate ? w * 1.05 : w * 1.1;
    const shA = e.kind === Kind.Prop ? 0.45 : e.kind === Kind.Gate ? 0.5 : 0.75;
    ctx.globalAlpha = alpha * shA * (1 - fog);
    ctx.drawImage(this.shadowImg, sx - shW / 2 + w * 0.06, groundY - shW * 0.1, shW, shW * 0.22);

    // Correct gate: glow behind it as David runs through.
    if (e.kind === Kind.Gate && e.resolved && !e.hit) {
      const gl = clamp(1 - e.t * 1.3, 0, 1);
      if (gl > 0) {
        ctx.globalCompositeOperation = "lighter";
        ctx.globalAlpha = gl * 0.9;
        ctx.drawImage(this.glowImg, sx - w * 1.4, groundY - h * 0.5 - w * 1.4, w * 2.8, w * 2.8);
        ctx.globalCompositeOperation = "source-over";
      }
    }

    ctx.globalAlpha = alpha;
    const x0 = sx - w / 2;
    const y0 = groundY - h;
    if (e.flip) {
      ctx.save();
      ctx.translate(sx, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(spr.src, -w / 2, y0, w, h);
      if (fog > 0.02 && spr.fog) {
        ctx.globalAlpha = alpha * fog;
        ctx.drawImage(spr.fog, -w / 2, y0, w, h);
      }
      ctx.restore();
    } else {
      ctx.drawImage(spr.src, x0, y0, w, h);
      if (fog > 0.02 && spr.fog) {
        ctx.globalAlpha = alpha * fog;
        ctx.drawImage(spr.fog, x0, y0, w, h);
      }
    }

    if (e.kind === Kind.Gate) {
      // Answer banner hung under the lintel, as wide as the lane allows.
      const lab = this.labels[e.slot];
      const lw = Math.min(w * 1.0, k * 0.98);
      const lh = (lw * lab.h) / lab.w;
      const ly = y0 + h * 0.2;
      ctx.globalAlpha = alpha;
      ctx.drawImage(lab.src, sx - lw / 2, ly, lw, lh);
      // Fog lifts off the banners earlier so they read sooner.
      const bf = fog * 0.75;
      if (bf > 0.02 && lab.fog) {
        ctx.globalAlpha = alpha * bf;
        ctx.drawImage(lab.fog, sx - lw / 2, ly, lw, lh);
      }
      if (e.resolved && !e.hit) {
        const gl = clamp(1 - e.t * 1.6, 0, 1);
        if (gl > 0) {
          ctx.globalCompositeOperation = "lighter";
          ctx.globalAlpha = gl * 0.7;
          ctx.drawImage(lab.src, sx - lw / 2, ly, lw, lh);
          ctx.globalCompositeOperation = "source-over";
        }
      }
    }
    ctx.globalAlpha = 1;
  }

  private drawStone() {
    if (!this.stoneActive) return;
    const ctx = this.ctx;
    const zc = this.stoneZ + this.camD;
    const k = this.FX / zc;
    const sx = this.cx + (this.stoneX - this.camX) * k;
    const gy = this.hy + this.G / zc;
    const sy = gy - 0.75 * k;
    const r = Math.max(2.5, 0.1 * k);
    ctx.globalAlpha = 0.45;
    ctx.drawImage(this.shadowImg, sx - r * 1.6, gy - r * 0.4, r * 3.2, r * 0.8);
    // Motion trail back toward the camera.
    ctx.globalAlpha = 0.35;
    const zc2 = Math.max(0.5, zc - 3);
    const k2 = this.FX / zc2;
    const tx = this.cx + (this.stoneX - this.camX) * k2;
    const ty = this.hy + this.G / zc2 - 0.75 * k2;
    ctx.strokeStyle = "#fff3d0";
    ctx.lineWidth = r * 1.2;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(tx, ty);
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.drawImage(this.stoneImg, sx - r * 1.3, sy - r * 1.3, r * 2.6, r * 2.6);
  }

  private drawPlayer() {
    const ctx = this.ctx;
    const atlas = this.img.david;
    const k = this.k0;
    const sx = this.playerX();
    const groundY = this.H * FEET;
    const s = (DAVID_H * k) / DAVID_REF_H;

    // Shadow shrinks and fades as he rises.
    const lift = clamp(1 - this.py / (JUMP_H * 1.8), 0.45, 1);
    const sw = k * 0.78 * lift * (this.slide > 0 && this.py <= 0 ? 1.35 : 1);
    ctx.globalAlpha = 0.3 + 0.55 * lift;
    ctx.drawImage(this.shadowImg, sx - sw / 2, groundY - sw * 0.12, sw, sw * 0.26);

    // Pick the frame: run cycle, jump take-off / tuck, slide or stagger.
    const airborne = this.py > 0.001;
    const alive = !this.over && this.dying <= 0;
    let fi: number;
    if (!alive || this.hitAnim > 0) fi = 9;
    else if (airborne) fi = this.pvy > JUMP_V * 0.25 ? 6 : 7;
    else if (this.slide > 0) fi = 8;
    else fi = this.runFrame();
    const f = DAVID_FRAMES[fi];

    let scaleX = 1;
    let scaleY = 1;
    let rot = this.lean * 0.6;
    if (airborne && fi === 6) {
      const st = clamp(this.pvy / JUMP_V, 0, 1) * 0.05;
      scaleY = 1 + st;
      scaleX = 1 - st * 0.6;
    }
    if (this.landSquash > 0 && !airborne) {
      const q = this.landSquash / 0.16;
      scaleY *= 1 - 0.14 * q;
      scaleX *= 1 + 0.1 * q;
    }
    if (this.slide > 0 && !airborne) rot += Math.sin(this.phase * 2) * 0.015;
    if (this.dying > 0) rot += (0.9 - this.dying) * 0.5;

    // Golden rays behind the burst of a right answer.
    if (this.goldFlash > 0) {
      const rs = k * (1.8 + (0.45 - this.goldFlash) * 3);
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      ctx.globalAlpha = clamp(this.goldFlash * 1.2, 0, 0.5);
      ctx.translate(sx, groundY - DAVID_H * 0.6 * k);
      ctx.rotate(this.fxTime * 0.8);
      ctx.drawImage(this.raysImg, -rs, -rs, rs * 2, rs * 2);
      ctx.restore();
    }

    let alpha = 1;
    if (this.invuln > 0 && alive && ((this.invuln * 12) | 0) % 2 === 0) alpha = 0.45;
    ctx.globalAlpha = alpha;
    ctx.save();
    ctx.translate(sx, groundY - this.py * k);
    ctx.rotate(rot);
    ctx.scale(s * scaleX, s * scaleY);
    ctx.drawImage(atlas, f.x, f.y, f.w, f.h, -f.ax, -f.ay, f.w, f.h);
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  private drawMotes() {
    const ctx = this.ctx;
    const img = this.pal.mote;
    for (let i = 0; i < MOTES; i++) {
      const m = this.motes[i];
      const zc = m.z + this.camD;
      if (zc < 0.8) continue;
      const k = this.FX / zc;
      const x = this.cx + (m.x - this.camX) * k;
      const y = this.hy + this.G / zc - m.y * k;
      const r = Math.min(9, Math.max(0.8, 0.035 * k * m.s));
      const a = (1 - fogAt(m.z)) * 0.55 * clamp((zc - 0.8) * 2, 0, 1);
      if (a < 0.02) continue;
      ctx.globalAlpha = a;
      ctx.drawImage(img, x - r, y - r, r * 2, r * 2);
    }
    ctx.globalAlpha = 1;
  }

  private drawSpeedLines() {
    if (!this.started || this.dying > 0) return;
    const intensity = clamp((this.speed - 13) / 11, 0, 1) * 0.32 + this.slowT * 0.5;
    if (intensity < 0.02) return;
    const ctx = this.ctx;
    const R = Math.hypot(this.W, this.H) * 0.62;
    ctx.globalAlpha = intensity;
    ctx.strokeStyle = "#fff6e0";
    ctx.lineWidth = 1.4;
    ctx.lineCap = "round";
    ctx.beginPath();
    for (let i = 0; i < SPEED_LINES; i++) {
      const l = this.lines[i];
      if (l.r < 0.3 || l.r > 1.25) continue;
      const c = Math.cos(l.a);
      const s = Math.sin(l.a);
      const r1 = l.r * R;
      const r2 = r1 + R * (0.05 + l.r * 0.14);
      ctx.moveTo(this.cx + c * r1, this.hy + s * r1);
      ctx.lineTo(this.cx + c * r2, this.hy + s * r2);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  private drawParticles() {
    const ctx = this.ctx;
    for (let pass = 0; pass < 2; pass++) {
      const add = pass === 1;
      if (add) ctx.globalCompositeOperation = "lighter";
      for (let i = 0; i < PARTICLE_POOL; i++) {
        const p = this.parts[i];
        if (!p.active || p.add !== add) continue;
        const a = p.life / p.max;
        ctx.globalAlpha = add ? a : a * 0.8;
        const s = p.size * (add ? 0.6 + a * 0.6 : 1);
        ctx.drawImage(p.spr, p.x - s, p.y - s, s * 2, s * 2);
      }
    }
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
  }

  private drawFlyers() {
    const ctx = this.ctx;
    const im = this.spr.manna.src;
    for (let i = 0; i < FLYERS; i++) {
      const f = this.flyers[i];
      if (!f.active) continue;
      const t = f.t;
      const e = t * t * (3 - 2 * t);
      const x = this.flyerX(f, e);
      const y = this.flyerY(f, e);
      const s = (this.W / 400) * (30 - 12 * t);
      ctx.globalCompositeOperation = "lighter";
      ctx.globalAlpha = 0.6;
      ctx.drawImage(this.glowImg, x - s, y - s, s * 2, s * 2);
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1;
      ctx.drawImage(im, x - s / 2, y - s / 2, s, s);
    }
    ctx.globalAlpha = 1;
  }
}
