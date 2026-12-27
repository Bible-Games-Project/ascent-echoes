// Canvas engine of the pastoral David map: a pseudo-3D runner seen from
// behind David, with the road tilted away to a horizon of hills like the
// Egypt map, drawn entirely as pixel art. David runs in three lanes, jumps
// fences and logs, ducks under beams and branches, dodges sheep, hay, rocks
// and carts, collects manna and answers trivia by running through one of
// three wooden gates.
//
// Gameplay works in world units along the track: `dist` is how far David has
// run and every entity stores its absolute track position `pos`, so its
// depth ahead of David is z = pos - dist. Lanes sit at x = -1, 0, 1.
//
// Projection (same pinhole model as egypt/engine.ts): a ground point at depth
// z lands on row hy + G / (z + CAM_D) and one world unit across measures
// FX / (z + CAM_D) px there. The camera follows David sideways (camX).
//
// Rendering is pixel-perfect: the world is drawn into a small offscreen canvas
// (about 190-260 px wide, about 430 rows) with whole-pixel positions, then
// scaled up by an integer factor with smoothing off. The ground is a mode-7
// floor: every row below the horizon samples palette-indexed grass, path,
// stream and plaza textures (pastureGround.ts) at its depth, with mip levels,
// depth stripes and dithered distance haze. Above the horizon a baked sky,
// clouds and two rows of hills (pastureBackdrop.ts) scroll with parallax.
// Sprites scale with depth at quantised scale steps so they do not shimmer,
// and are drawn back to front. Only the gate sign texts are drawn afterwards
// at device resolution so they stay crisp in every script.
//
// Everything that lives inside the frame loop is preallocated (entity,
// particle, flyer and draw-list pools, the ground ImageData, fogged copies of
// the atlas, shadows and labels) so the loop does not allocate.

import type { GameQuestion, Language } from "@/components/game/questionBank";
import type { AnswerRecord } from "@/components/game/runLog";
import { isRtl } from "@/components/game/bibleRefs";
import { sfx } from "@/lib/sfx";
import { RunnerQuestionFeed } from "./runnerQuestions";
import { PIXEL_FONT_STACK, type RunnerImages } from "./runnerAssets";
import { ATLAS, type SpriteName } from "./pastureAtlas";
import { bakeDavid, DAVID_FH, DAVID_FOOT, DAVID_FW } from "./davidSprite";
import { GroundSet, TEX_PU, TEX_UNITS, TEX_W, BAND_IN, BAND_W, type GroundTex } from "./pastureGround";
import { bakeBackdrop, HAZE, type Backdrop } from "./pastureBackdrop";

// ----- Gameplay tuning (same feel as the original runner) -----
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

// ----- Camera and layout (low-res game pixels) -----
const TARGET_H = 430; // aim for about this many game px down
const CAM_D = 6; // camera distance behind David (world units)
const HORIZON = 0.3; // horizon row, fraction of the buffer height
const FEET = 0.86; // David's feet row, fraction of the buffer height
const LANE_K_W = 0.3; // lane spacing at David's depth: at most this fraction of the width ...
const LANE_K_H = 0.136; // ... and of the height
const CAM_FOLLOW = 0.55; // how far the camera follows David sideways
const Z_SPAWN = 46; // gameplay entities appear this far ahead
const Z_FAR = 100; // scenery is laid out to here
const Z_BEHIND = 3; // entities are dropped this far behind David
const UNIT_PX = 36; // atlas px per world unit at sprite scale 1
const DS = 2; // David is drawn at twice the game pixel size

const FOG_NEAR = 14;
const FOG_FAR = 82;
const FOGN = 5; // haze levels (0 = clear .. 4 = horizon haze)
const STRIPE = 2; // world units per depth stripe of the ground

const MEADOW_LEN = 32; // world units per ground chunk
const STREAM_LEN = 10;
const VILLAGE_LEN = 40;
const SEGS = 16;

// Answer gates (world units).
const GATE_POST = 0.47; // post centre offset from the lane centre
const GATE_H = 2.3;
const BOARD_W_U = 0.88;
const BOARD_H_U = 0.58;
const BOARD_Y_U = 1.64; // board bottom above the ground
const LABEL_W_U = 0.8;
const LABEL_H_U = 0.42;

// Duck obstacles: a bar on two posts at head height.
const BAR_Y_U = 1.3;

const ENT_POOL = 560;
const PARTICLE_POOL = 280;
const FLYERS = 14;
const LEAVES = 9;

const enum Kind {
  Jump,
  Duck,
  Block,
  Manna,
  Gate,
  Prop,
}

const enum Seg {
  Meadow,
  Stream,
  Village,
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Ent {
  active: boolean;
  kind: Kind;
  pos: number;
  /** Lateral position in world units (lane centres at -1, 0, 1). */
  x: number;
  /** Height above the ground in world units (manna). */
  lift: number;
  spr: Rect;
  /** Second idle frame (sheep bob), or null. */
  alt: Rect | null;
  flip: boolean;
  /** Sprite size multiplier: world size = atlas px / UNIT_PX * sc. */
  sc: number;
  /** Collision already evaluated (or collected). */
  resolved: boolean;
  hit: boolean;
  /** Gate slot index (0..2) for gates. */
  slot: number;
  /** Seconds since resolved, for gate glow / fade animations. */
  t: number;
  phase: number;
  /** Sideways escape speed (units/s) of a sheep that was startled, and offset. */
  flee: number;
  fx: number;
  /** Ground shadow width in world units (0 = none). */
  shadow: number;
  /** A scampering sheep: the sprite whose tilt matches the run direction. */
  sheep: boolean;
  /** Depth this frame, the draw-order key. */
  key: number;
  /** Gate sign text area in game px, written while drawing. */
  bx: number;
  by: number;
  bw: number;
  bh: number;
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
  col: string;
  /** Moves with the ground (dust, shards) instead of staying on screen. */
  scroll: boolean;
}

interface Flyer {
  active: boolean;
  t: number;
  x0: number;
  y0: number;
}

interface Leaf {
  x: number;
  y: number;
  vx: number;
  ph: number;
  col: string;
}

interface Segment {
  kind: Seg;
  variant: number;
  start: number;
  len: number;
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

// ----- Palette (shared with the sprite atlas) -----
const C = {
  outline: "#4b271e",
  ink: "#2e1a12",
  grass: "#b6c93c",
  sand: "#f8e591",
  cream: "#f8f3e7",
  creamLight: "#fffaf0",
  creamShade: "#e2cca8",
  stone: "#7d735b",
  stoneLight: "#b3ae95",
  rope: "#c0ae89",
  wood: "#c06d40",
  woodDark: "#8b4e34",
  woodDeep: "#703a27",
  woodLight: "#d88c57",
  leaf: "#5cc488",
  leafDark: "#23935f",
  bloom: "#f07fa0",
  green: "#23935f",
  greenLight: "#5cc488",
  greenFill: "#d9f2c4",
  red: "#d94f2c",
  redDark: "#b12c20",
  redFill: "#f6d3c4",
  flash: "#fff38a",
  hurt: "#b12c20",
};
type FogColor = keyof typeof C;
const GOLD = ["#fff38a", "#fbd25a", "#f8bd3a", "#fffaf0"];
const DUST = ["#fdf1b4", "#ecd06a", "#f8e591"];
const WOOD = ["#c06d40", "#8b4e34", "#d88c57", "#703a27"];
const HAY = ["#f8bd3a", "#fbd25a", "#e9790b", "#fff38a"];
const GREY = ["#948f71", "#7d735b", "#b3ae95", "#6a6351"];
const WOOL = ["#fffaf0", "#f8f3e7", "#e2cca8"];
const REDS = ["#d94f2c", "#f07fa0", "#fffaf0"];
const LEAF_COLS = ["#e9790b", "#f59a1e", "#fbd25a", "#c9520e"];
const SHADE = "rgba(46, 26, 18, 0.24)";

/** Haze mix of each fog level for sprites (ground goes all the way to 1). */
const SPRITE_FOG = [0, 0.25, 0.5, 0.72, 0.88];
const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

function clamp(v: number, lo: number, hi: number) {
  return v < lo ? lo : v > hi ? hi : v;
}

function rand(lo: number, hi: number) {
  return lo + Math.random() * (hi - lo);
}

function pick<T>(arr: readonly T[]): T {
  return arr[(Math.random() * arr.length) | 0];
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
  g.imageSmoothingEnabled = false;
  return g;
}

function rgb(hex: string): [number, number, number] {
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}

function mixHex(hex: string, to: string, f: number) {
  const a = rgb(hex);
  const b = rgb(to);
  const c = a.map((v, i) => Math.round(v + (b[i] - v) * f));
  return `#${((1 << 24) | (c[0] << 16) | (c[1] << 8) | c[2]).toString(16).slice(1)}`;
}

/**
 * Snaps a sprite scale to a fixed ladder (1/16 steps below 1, 1/8 up to 2,
 * 1/4 above) so a sprite keeps exactly the same pixels between steps.
 */
function qscale(s: number) {
  if (s < 1) return Math.max(1, Math.floor(s * 16)) / 16;
  if (s < 2) return Math.floor(s * 8) / 8;
  return Math.floor(s * 4) / 4;
}

function rect(name: SpriteName): Rect {
  const r = ATLAS[name];
  return { x: r[0], y: r[1], w: r[2], h: r[3] };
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
  private lo: HTMLCanvasElement;
  private g: CanvasRenderingContext2D;
  private dpr = 1;
  private W = 1; // CSS px
  private H = 1;
  private S = 4; // integer upscale factor (device px per game px)
  private LW = 1; // game px
  private LH = 1;
  private offX = 0; // device px offset of the scaled game image
  private offY = 0;
  private CX = 0;
  private FY = 0; // David's feet row
  private hy = 0; // horizon row
  private k0 = 1; // game px per world unit at David's depth
  private G = 0; // ground projection constant: row = hy + G / (z + CAM_D)
  private FX = 0; // lateral projection constant: px per unit = FX / (z + CAM_D)
  private camX = 0;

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
  private hitAnim = 0;
  private lastStep = -1;

  // Effects
  private slowT = 0;
  private shake = 0;
  private redFlash = 0;
  private goldFlash = 0;
  private lastCoinSfx = 0;
  private fxTime = 0;
  private lastDist = 0;
  private fpsAvg = 60;

  // Sling
  private slingCd = 0;
  private stoneActive = false;
  private stoneZ = 0;
  private stoneX = 0;
  private stoneTarget: Ent | null = null;

  // Questions
  private feed: RunnerQuestionFeed;
  private lastTier = 1;
  private qState: 0 | 1 | 2 = 0; // 0 idle, 1 reading (gates planned), 2 gates on the track
  private q: GameQuestion | null = null;
  private nextQAt = Q_FIRST;
  private gatePos = 0;
  private clearFrom = 0;
  private clearTo = 0;
  private labels: HTMLCanvasElement[] = [];
  private labelKey = 0;

  // Ground
  private segs: Segment[] = [];
  private segHead = 0;
  private segCursor = 0;
  private lastSeg: Seg = Seg.Meadow;
  private ground: GroundSet;
  /** Ground colours: FOGN haze levels x 2 depth stripes x 256 indices (ABGR). */
  private pals = new Uint32Array(FOGN * 2 * 256);
  private hazeU32 = 0;
  private groundImg: ImageData | null = null;
  private groundU32 = new Uint32Array(0);
  private backdrop: Backdrop | null = null;

  // Spawning
  private spawnCursor = 0;

  // Pools
  private ents: Ent[] = [];
  private drawList: Ent[] = [];
  private drawN = 0;
  private parts: Particle[] = [];
  private flyers: Flyer[] = [];
  private leaves: Leaf[] = [];
  private mannaTx = 0;
  private mannaTy = 0;

  // Art
  private atlasW: number;
  /** The atlas and its mirror image, pre-blended with the haze per fog level. */
  private atlasFog: CanvasImageSource[] = [];
  private flipFog: CanvasImageSource[] = [];
  private fc = {} as Record<FogColor, string[]>;
  private r: Record<SpriteName, Rect>;
  private david: HTMLCanvasElement;
  private shadows: HTMLCanvasElement[] = [];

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
    img: RunnerImages,
    private lang: Language,
    private cb: RunnerCallbacks,
  ) {
    this.ctx = ctx2d(canvas);
    this.lo = makeCanvas(1, 1);
    this.g = ctx2d(this.lo);
    this.feed = new RunnerQuestionFeed(lang);
    this.atlasW = img.atlas.naturalWidth || 256;
    const atlasH = img.atlas.naturalHeight || 256;

    const r = {} as Record<SpriteName, Rect>;
    for (const k of Object.keys(ATLAS) as SpriteName[]) r[k] = rect(k);
    this.r = r;
    this.david = bakeDavid();

    // Mirrored atlas so scenery can face either way, then hazed copies of both.
    const flipped = makeCanvas(this.atlasW, atlasH);
    const fg = ctx2d(flipped);
    fg.translate(this.atlasW, 0);
    fg.scale(-1, 1);
    fg.drawImage(img.atlas, 0, 0);
    this.atlasFog.push(img.atlas);
    this.flipFog.push(flipped);
    let cobble: ImageData | null = null;
    try {
      const base = makeCanvas(this.atlasW, atlasH);
      const bg = ctx2d(base);
      bg.drawImage(img.atlas, 0, 0);
      const src = bg.getImageData(0, 0, this.atlasW, atlasH);
      cobble = bg.getImageData(r.cobble.x, r.cobble.y, r.cobble.w, r.cobble.h);
      const [hr, hg, hb] = rgb(HAZE);
      for (let lvl = 1; lvl < FOGN; lvl++) {
        const f = SPRITE_FOG[lvl];
        const im = new ImageData(new Uint8ClampedArray(src.data), this.atlasW, atlasH);
        const d = im.data;
        for (let i = 0; i < d.length; i += 4) {
          d[i] += (hr - d[i]) * f;
          d[i + 1] += (hg - d[i + 1]) * f;
          d[i + 2] += (hb - d[i + 2]) * f;
        }
        const c = makeCanvas(this.atlasW, atlasH);
        ctx2d(c).putImageData(im, 0, 0);
        const cf = makeCanvas(this.atlasW, atlasH);
        const cfg = ctx2d(cf);
        cfg.translate(this.atlasW, 0);
        cfg.scale(-1, 1);
        cfg.drawImage(c, 0, 0);
        this.atlasFog.push(c);
        this.flipFog.push(cf);
      }
    } catch {
      // A tainted canvas (should not happen with bundled art): no haze on sprites.
      while (this.atlasFog.length < FOGN) {
        this.atlasFog.push(img.atlas);
        this.flipFog.push(flipped);
      }
    }
    for (const k of Object.keys(C) as FogColor[])
      this.fc[k] = SPRITE_FOG.map((f) => (f > 0 ? mixHex(C[k], HAZE, f) : C[k]));

    // Ground textures and their palettes (stripes x haze levels).
    this.ground = new GroundSet(cobble, {
      meadow: MEADOW_LEN,
      stream: STREAM_LEN,
      village: VILLAGE_LEN,
    });
    const [hr, hg, hb] = rgb(HAZE);
    this.hazeU32 = (0xff000000 | (hb << 16) | (hg << 8) | hr) >>> 0;
    const pal = this.ground.palette;
    for (let f = 0; f < FOGN; f++)
      for (let s = 0; s < 2; s++)
        for (let i = 0; i < pal.length; i++) {
          const p = pal[i];
          const m = s ? 0.955 : 1;
          let cr = ((p >> 16) & 255) * m;
          let cg = ((p >> 8) & 255) * m;
          let cbl = (p & 255) * m;
          const t = f / (FOGN - 1);
          cr = Math.round(cr + (hr - cr) * t);
          cg = Math.round(cg + (hg - cg) * t);
          cbl = Math.round(cbl + (hb - cbl) * t);
          this.pals[(f * 2 + s) * 256 + i] = (0xff000000 | (cbl << 16) | (cg << 8) | cr) >>> 0;
        }

    for (let w = 0; w <= 160; w++) this.shadows.push(this.bakeShadow(Math.max(3, w)));

    for (let i = 0; i < ENT_POOL; i++) {
      this.ents.push({
        active: false,
        kind: Kind.Prop,
        pos: 0,
        x: 0,
        lift: 0,
        spr: r.rock,
        alt: null,
        flip: false,
        sc: 1,
        resolved: false,
        hit: false,
        slot: 0,
        t: 0,
        phase: 0,
        flee: 0,
        fx: 0,
        shadow: 0,
        sheep: false,
        key: 0,
        bx: 0,
        by: 0,
        bw: 0,
        bh: 0,
      });
      this.drawList.push(this.ents[i]);
    }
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
        col: GOLD[0],
        scroll: false,
      });
    }
    for (let i = 0; i < FLYERS; i++) this.flyers.push({ active: false, t: 0, x0: 0, y0: 0 });
    for (let i = 0; i < LEAVES; i++)
      this.leaves.push({
        x: rand(0, 200),
        y: rand(150, 400),
        vx: rand(-6, 6),
        ph: rand(0, 6),
        col: pick(LEAF_COLS),
      });
    for (let i = 0; i < SEGS; i++)
      this.segs.push({ kind: Seg.Meadow, variant: 0, start: -1e9, len: 0 });
    for (let i = 0; i < 3; i++) this.labels.push(makeCanvas(1, 1));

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
    // Attract mode: the meadow scrolls and David runs behind the title screen.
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

  /** Smoothed frames per second (for diagnostics). */
  get fps() {
    return Math.round(this.fpsAvg);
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
      // Mid-air: drop fast, then duck on landing.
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
      if (!e.active || e.resolved || e.kind > Kind.Block) continue;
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
    this.dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
    const dw = Math.round(w * this.dpr);
    const dh = Math.round(h * this.dpr);
    c.width = dw;
    c.height = dh;
    this.W = w;
    this.H = h;
    // Integer scale that gives about TARGET_H rows: big chunky pixels, and
    // David (44 px of art drawn at 2x) about a fifth of the screen tall.
    this.S = Math.max(1, Math.round(dh / TARGET_H));
    const LW = Math.ceil(dw / this.S);
    const LH = Math.ceil(dh / this.S);
    this.offX = Math.floor((dw - LW * this.S) / 2);
    this.offY = Math.floor((dh - LH * this.S) / 2);
    this.ctx = ctx2d(c);
    this.CX = LW >> 1;
    this.hy = Math.round(LH * HORIZON);
    this.FY = Math.round(LH * FEET);
    this.k0 = Math.min(LW * LANE_K_W, LH * LANE_K_H);
    this.G = (this.FY - this.hy) * CAM_D;
    this.FX = this.k0 * CAM_D;
    this.mannaTx = w * 0.7;
    this.mannaTy = 40;
    if (LW !== this.LW || LH !== this.LH || !this.groundImg) {
      this.LW = LW;
      this.LH = LH;
      this.lo.width = LW;
      this.lo.height = LH;
      this.g = ctx2d(this.lo);
      this.groundImg = this.g.createImageData(LW, Math.max(1, LH - this.hy - 1));
      this.groundU32 = new Uint32Array(this.groundImg.data.buffer);
      this.backdrop = bakeBackdrop(LW, this.hy);
    }
    const key = Math.round(this.k0 * this.S);
    if (this.labelKey !== key) {
      this.labelKey = key;
      if (this.q) for (let i = 0; i < 3; i++) this.drawLabel(i, this.q.answers[i]);
    }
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
    this.camX = 0;
    this.lane = 1;
    this.py = 0;
    this.pvy = 0;
    this.slide = 0;
    this.landSquash = 0;
    this.jumpBuffer = 0;
    this.invuln = 0;
    this.hitAnim = 0;
    this.shake = 0;
    this.redFlash = 0;
    this.goldFlash = 0;
    this.slowT = 0;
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
    for (const s of this.segs) s.start = -1e9;
    this.segCursor = -Z_BEHIND - 5;
    this.lastSeg = Seg.Stream; // start on a meadow
    this.spawnCursor = 22; // a calm start
    this.lastDist = 0;
    this.fillSegments();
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
    if (dt > 0) this.fpsAvg += (1 / dt - this.fpsAvg) * 0.05;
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
    } else if (c === "Space" || k === "ArrowUp" || c === "KeyW") {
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
    this.fillSegments();
    this.cullEntities(dt);
    this.updateParticles(dt);
  }

  private update(dt: number) {
    if (this.dying > 0) {
      this.dying -= dt;
      this.speed *= Math.pow(0.02, dt);
      this.dist += this.speed * dt;
      this.cullEntities(dt);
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

    // Player: lane tween, jump arc, duck.
    const targetX = this.lane - 1;
    this.px += (targetX - this.px) * (1 - Math.exp(-LANE_SNAP * dt));
    if (Math.abs(targetX - this.px) < 0.002) this.px = targetX;

    if (this.py > 0 || this.pvy > 0) {
      this.pvy -= GRAVITY * dt;
      this.py += this.pvy * dt;
      if (this.py <= 0) {
        this.py = 0;
        this.pvy = 0;
        this.landSquash = 0.12;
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

    this.fillSegments();
    this.updateQuestions();
    this.fillTrack();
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
      // Anything already queued inside the gate zone goes.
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
        const e = this.alloc(Kind.Gate, this.gatePos, i - 1, this.r.gate);
        if (!e) break;
        e.slot = i;
        e.shadow = 0;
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
        e.hit = e.slot !== q.safe; // wrong gates turn red and fade, the right one glows
      }
    }
    if (ok) {
      this.streak += 1;
      this.bestStreak = Math.max(this.bestStreak, this.streak);
      this.score += PTS_CORRECT * this.multiplier;
      this.goldFlash = 0.45;
      this.slowT = 0.5;
      const cy = this.FY - DAVID_FOOT * DS * 0.55;
      this.burst(this.playerX(), cy, 40, GOLD, 90, false, 2);
      this.burst(this.playerX(), cy, 12, GOLD, 40, false, 3);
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
    this.burst(this.playerX(), this.FY - DAVID_FOOT * DS * 0.5, 18, REDS, 60, false, 2);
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

  private alloc(kind: Kind, pos: number, x: number, spr: Rect, sc = 1): Ent | null {
    for (let i = 0; i < ENT_POOL; i++) {
      const e = this.ents[i];
      if (e.active) continue;
      e.active = true;
      e.kind = kind;
      e.pos = pos;
      e.x = x;
      e.lift = 0;
      e.spr = spr;
      e.alt = null;
      e.flip = false;
      e.sc = sc;
      e.resolved = false;
      e.hit = false;
      e.slot = 0;
      e.t = 0;
      e.phase = Math.random() * 6;
      e.flee = 0;
      e.fx = 0;
      e.shadow = ((spr.w * sc) / UNIT_PX) * 0.8;
      e.sheep = false;
      e.bw = 0;
      return e;
    }
    return null;
  }

  private inClearZone(from: number, to: number) {
    return to >= this.clearFrom && from <= this.clearTo;
  }

  /** The stream segment covering track position `pos`, if any. */
  private overWater(from: number, to: number) {
    for (let i = 0; i < SEGS; i++) {
      const s = this.segs[i];
      if (s.kind === Seg.Stream && to >= s.start - 1 && from <= s.start + s.len + 1)
        return s.start + s.len + 1;
    }
    return 0;
  }

  private obstacle(kind: Kind, pos: number, lane: number) {
    const r = this.r;
    let spr: Rect;
    let sheep = false;
    let sc = 1;
    if (kind === Kind.Jump) spr = Math.random() < 0.55 ? r.fence : r.log;
    else if (kind === Kind.Duck) spr = Math.random() < 0.6 ? r.beam_low : r.branch;
    else {
      const k = Math.random();
      if (k < 0.35) {
        sheep = true;
        sc = 1.3;
        spr = Math.random() < 0.5 ? r.sheep_l : r.sheep_r;
      } else {
        spr = k < 0.6 ? r.haystack : k < 0.8 ? r.rock : r.cart;
        sc = spr === r.cart ? 1.05 : 1.15;
      }
    }
    const e = this.alloc(kind, pos, lane - 1, spr, sc);
    if (!e) return;
    e.sheep = sheep;
    if (sheep) e.alt = spr === r.sheep_l ? r.sheep_l_b : r.sheep_r_b;
    if (kind === Kind.Duck) e.shadow = 0; // drawn as a band instead
    if (spr === r.cart) e.flip = Math.random() < 0.5;
  }

  private mannaLine(pos: number, lane: number, count: number) {
    for (let i = 0; i < count; i++) {
      const e = this.alloc(Kind.Manna, pos + i * 1.5, lane - 1, this.r.manna, 1.15);
      if (!e) return;
      e.lift = 0.35;
      e.shadow = 0.32;
    }
  }

  /** Arc of manna that a jump over `pos` collects. */
  private mannaArc(pos: number, lane: number) {
    const half = this.speed * JUMP_T * 0.5;
    for (let i = 0; i < 5; i++) {
      const f = i / 4; // 0..1 across the arc
      const e = this.alloc(Kind.Manna, pos - half + f * half * 2, lane - 1, this.r.manna, 1.15);
      if (!e) return;
      e.lift = 0.35 + 4 * f * (1 - f) * JUMP_H * 0.95;
      e.shadow = 0.32;
    }
  }

  /** Keeps the track filled with patterns up to the spawn distance. */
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
        // Manna run in a lane, nothing else (fine over the bridge too).
        this.mannaLine(start, (Math.random() * 3) | 0, 6);
        this.spawnCursor = start + 6 * 1.5 + gap * 0.6;
        continue;
      }
      // Obstacles stay off the bridge.
      const past = this.overWater(start - 3, start + 1);
      if (past) {
        this.spawnCursor = past;
        continue;
      }
      // An obstacle row. At least one lane is always passable: blockers can
      // only be dodged, but a row never holds three of them, and fences/logs
      // can be jumped and beams ducked.
      let count = 1;
      if (!calm) {
        const r2 = Math.random();
        if (r2 < 0.25 + d * 0.35) count = 2;
        if (r2 < 0.06 + d * 0.22) count = 3;
      }
      let lanesMask = 0;
      let blocks = 0;
      let freeLane = -1;
      for (let n = 0; n < count; n++) {
        let ln = (Math.random() * 3) | 0;
        while (lanesMask & (1 << ln)) ln = (ln + 1) % 3;
        lanesMask |= 1 << ln;
        const kr = Math.random();
        let kind = kr < 0.36 ? Kind.Jump : kr < 0.66 ? Kind.Duck : Kind.Block;
        if (kind === Kind.Block && blocks === 2) kind = Kind.Jump;
        if (kind === Kind.Block) blocks += 1;
        this.obstacle(kind, start, ln);
        if (kind === Kind.Jump && Math.random() < 0.4) this.mannaArc(start, ln);
      }
      for (let ln = 0; ln < 3; ln++) if (!(lanesMask & (1 << ln))) freeLane = ln;
      if (freeLane >= 0 && Math.random() < 0.45) this.mannaLine(start - 6, freeLane, 4);
      this.spawnCursor = start + gap;
    }
  }

  /** Lays ground chunks out to the far scenery and dresses each one. */
  private fillSegments() {
    const horizon = this.dist + Z_FAR + 6;
    while (this.segCursor < horizon) {
      const s = this.segs[this.segHead];
      this.segHead = (this.segHead + 1) % SEGS;
      let kind = Seg.Meadow;
      if (this.lastSeg === Seg.Meadow && this.segCursor > 30) {
        const r = Math.random();
        if (r < 0.24) kind = Seg.Stream;
        else if (r < 0.46) kind = Seg.Village;
      }
      s.kind = kind;
      s.variant = (Math.random() * 3) | 0;
      s.start = this.segCursor;
      s.len = kind === Seg.Stream ? STREAM_LEN : kind === Seg.Village ? VILLAGE_LEN : MEADOW_LEN;
      this.lastSeg = kind;
      this.segCursor += s.len;
      this.dress(s);
    }
  }

  private prop(spr: Rect, pos: number, x: number, sc: number, flip = Math.random() < 0.5) {
    const e = this.alloc(Kind.Prop, pos, x, spr, sc);
    if (e) e.flip = flip;
    return e;
  }

  /** Scenery for a chunk: rows of props on both sides of the path. */
  private dress(s: Segment) {
    const r = this.r;
    const village = s.kind === Seg.Village;
    const end = s.start + s.len - 0.5;
    if (s.kind === Seg.Stream) {
      // Reeds and flowers on the banks, clear of the water.
      for (let side = -1; side <= 1; side += 2) {
        for (let x = 2.4; x < 9; x += rand(1.2, 2.4)) {
          this.prop(pick([r.grass, r.flowers, r.grass]), s.start + rand(0.2, 1.2), side * x, 1.2);
          this.prop(pick([r.grass, r.flowers_pink, r.grass]), end - rand(0.2, 1), side * x, 1.2);
        }
      }
      return;
    }
    for (let side = -1; side <= 1; side += 2) {
      // Little things right at the path edge.
      for (let at = s.start + rand(0.5, 2); at < end; at += rand(1.6, 4.2)) {
        const k = Math.random();
        const spr =
          k < 0.3
            ? r.grass
            : k < 0.45
              ? r.flowers
              : k < 0.58
                ? r.flowers_yellow
                : k < 0.7
                  ? r.flowers_pink
                  : k < 0.8
                    ? r.mushrooms
                    : k < 0.9
                      ? r.leaves
                      : r.pebble;
        this.prop(spr, at, side * rand(1.95, 2.35), 1.2);
      }
      // Main row by the path: field fences and walls, or village homes.
      let at = s.start + rand(0.3, 2.5);
      while (at < end) {
        const k = Math.random();
        let spr: Rect;
        let sc = 1.5;
        let x = side * rand(2.9, 3.4);
        if (village) {
          if (k < 0.4) {
            spr = r.cottage;
            sc = 1.85;
          } else if (k < 0.6) {
            spr = r.tent;
            sc = 1.8;
          } else if (k < 0.68) {
            spr = r.well;
            sc = 1.7;
          } else if (k < 0.8) {
            spr = r.bales;
            sc = 1.5;
            x = side * rand(2.4, 2.7);
          } else if (k < 0.9) {
            spr = r.barrel;
            sc = 1.5;
            x = side * rand(2.4, 2.7);
          } else {
            spr = r.tree_orange;
            sc = 2.2;
          }
          if (sc > 2) x = side * (2.6 + (spr.w * sc) / UNIT_PX / 2);
        } else if (k < 0.3) {
          spr = Math.random() < 0.5 ? r.fence : r.wall;
          sc = 1.4;
          x = side * rand(2.45, 2.7);
        } else if (k < 0.5) {
          spr = Math.random() < 0.7 ? r.bush : r.bush_orange;
          sc = 1.6;
        } else if (k < 0.66) {
          spr = Math.random() < 0.6 ? r.sheep_graze : pick([r.sheep_l, r.sheep_r]);
          sc = 1.35;
        } else if (k < 0.74) {
          spr = r.stump;
          sc = 1.4;
        } else if (k < 0.82) {
          spr = r.bales;
          sc = 1.5;
        } else if (k < 0.86) {
          spr = r.signpost;
          sc = 1.5;
          x = side * rand(2.35, 2.6);
        } else if (k < 0.9) {
          spr = r.well;
          sc = 1.7;
        } else {
          spr = pick([r.tree_small, r.tree_yellow]);
          sc = 2;
        }
        const e = this.prop(spr, at, x, sc, spr === r.signpost ? side > 0 : Math.random() < 0.5);
        if (e && (spr === r.sheep_l || spr === r.sheep_r)) {
          e.alt = spr === r.sheep_l ? r.sheep_l_b : r.sheep_r_b;
          e.flip = false;
        }
        const depth = spr === r.fence || spr === r.wall ? 0.9 : 1.4;
        at += ((spr.w * sc) / UNIT_PX) * depth + rand(0.4, 2.2);
      }
      // Orchards and woods further out, getting sparser with distance.
      for (let row = 0; row < 4; row++) {
        const x0 = 4.6 + row * 2.6;
        at = s.start + rand(0, 3);
        while (at < end) {
          const k = Math.random();
          let spr: Rect;
          let sc = 2.2;
          if (k < 0.42) spr = r.tree_green;
          else if (k < 0.58) spr = r.tree_tall;
          else if (k < 0.72) spr = r.tree_orange;
          else if (k < 0.8) spr = r.tree_yellow;
          else if (k < 0.9) {
            spr = Math.random() < 0.6 ? r.bush : r.bush_orange;
            sc = 1.6;
          } else {
            spr = r.sheep_graze;
            sc = 1.35;
          }
          if (village && row === 0 && k < 0.3) {
            spr = r.cottage;
            sc = 1.85;
          }
          this.prop(spr, at, side * (x0 + rand(-0.6, 0.8)), sc * rand(0.92, 1.08));
          at += rand(2.2, 5.5) + row * 1.2;
        }
      }
    }
  }

  // ----- Collisions -----

  private cullEntities(dt: number) {
    for (let i = 0; i < ENT_POOL; i++) {
      const e = this.ents[i];
      if (!e.active) continue;
      if (e.pos - this.dist < -Z_BEHIND) e.active = false;
      else if (e.flee !== 0) e.fx += e.flee * dt;
    }
  }

  private updateEntities(dt: number) {
    for (let i = 0; i < ENT_POOL; i++) {
      const e = this.ents[i];
      if (!e.active) continue;
      const z = e.pos - this.dist;
      if (z < -Z_BEHIND) {
        e.active = false;
        continue;
      }
      if (e.flee !== 0) e.fx += e.flee * dt;
      if (e.resolved) e.t += dt;
      if (e.resolved || z > 0 || e.kind === Kind.Prop) continue;
      // The entity just reached David's feet: evaluate it once.
      e.resolved = true;
      const dx = Math.abs(this.px - e.x);
      switch (e.kind) {
        case Kind.Manna:
          if (dx < 0.55 && Math.abs(this.py + 0.45 - e.lift) < 0.85) {
            e.active = false;
            this.manna += 1;
            this.score += PTS_MANNA * this.multiplier;
            const sx = this.CX + (e.x - this.camX) * this.k0;
            const sy = this.FY - (e.lift + 0.25) * this.k0;
            this.burst(sx, sy, 7, GOLD, 34, false, 1);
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
          if (e.kind === Kind.Jump) hit = this.py < 0.45;
          else if (e.kind === Kind.Duck) hit = !(this.slide > 0 && this.py < 0.35);
          if (hit) {
            this.knock(e, this.px >= e.x ? -1 : 1);
            this.loseLife(false);
          }
        }
      }
    }
  }

  /** An obstacle that was run into or hit by a stone breaks, or a sheep bolts. */
  private knock(e: Ent, dir: number) {
    e.hit = true;
    e.resolved = true;
    const zc = Math.max(0.6, e.pos - this.dist + CAM_D);
    const k = this.FX / zc;
    const sx = this.CX + (e.x - this.camX) * k;
    const sy = this.hy + this.G / zc - 0.4 * k;
    if (e.sheep) {
      e.flee = dir * 4.5;
      e.kind = Kind.Prop;
      this.burst(sx, sy, 10, WOOL, 50, true, 2);
      return;
    }
    const cols = e.spr === this.r.haystack ? HAY : e.spr === this.r.rock ? GREY : WOOD;
    this.burst(sx, sy, 26, cols, 85, true, 2);
    this.burst(sx, sy + 0.3 * k, 10, DUST, 38, true, 2);
    e.active = false;
  }

  private updateStone(dt: number) {
    if (!this.stoneActive) return;
    this.stoneZ += STONE_SPEED * dt;
    const t = this.stoneTarget;
    if (t && t.active && !t.resolved) {
      const tz = t.pos - this.dist;
      if (this.stoneZ >= tz) {
        this.stoneActive = false;
        this.knock(t, Math.random() < 0.5 ? -1 : 1);
        this.score += 30;
        sfx.playBonus();
      }
    } else if (this.stoneZ > Z_SPAWN) {
      this.stoneActive = false;
    }
  }

  // ----- Effects -----

  private playerX() {
    return Math.round(this.CX + (this.px - this.camX) * this.k0);
  }

  private runFrame() {
    return Math.floor(this.phase) & 3;
  }

  /** Ambience and decorative timers; runs in real time. */
  private updateFx(dtReal: number, dt: number) {
    this.fxTime += dtReal;
    if (this.hitAnim > 0) this.hitAnim -= dt;
    this.camX += (this.px * CAM_FOLLOW - this.camX) * (1 - Math.exp(-7 * dtReal));

    // Things lying on the ground slide towards the camera with it.
    const dz = this.dist - this.lastDist;
    this.lastDist = this.dist;
    if (dz > 0) {
      for (let i = 0; i < PARTICLE_POOL; i++) {
        const p = this.parts[i];
        if (p.active && p.scroll && !this.push(p, dz)) p.active = false;
      }
    }

    // Footstep dust on the two contact frames of the run cycle.
    if (this.started && !this.over && this.dying <= 0 && this.py <= 0 && this.slide <= 0) {
      const f = this.runFrame();
      if (f !== this.lastStep && (f === 0 || f === 2)) this.footDust(f === 0 ? -1 : 1);
      this.lastStep = f;
    }

    // Autumn leaves drifting over the meadow.
    for (let i = 0; i < LEAVES; i++) {
      const l = this.leaves[i];
      l.ph += dtReal * 2.2;
      l.x += (l.vx + Math.sin(l.ph) * 10) * dtReal;
      l.y += dtReal * 6;
      if (dz > 0 && !this.push(l, dz * 0.8)) l.y = this.LH + 10;
      if (l.y > this.LH + 4 || l.x < -6 || l.x > this.LW + 6) {
        l.y = this.hy + rand(6, (this.FY - this.hy) * 0.45);
        l.x = rand(0, this.LW);
        l.vx = rand(-8, 8);
      }
    }

    // Manna flying to the HUD counter.
    for (let i = 0; i < FLYERS; i++) {
      const f = this.flyers[i];
      if (!f.active) continue;
      f.t += dtReal / 0.55;
      if (f.t >= 1) {
        f.active = false;
        continue;
      }
      if (Math.random() < 0.6) {
        this.spawnParticle(
          this.flyerX(f, f.t),
          this.flyerY(f, f.t),
          rand(-12, 12),
          rand(-12, 12),
          0,
          rand(0.2, 0.35),
          1,
          pick(GOLD),
          false,
        );
      }
    }
  }

  /** Moves a screen point lying on the ground `dz` units towards the camera. */
  private push(p: { x: number; y: number }, dz: number) {
    const dy = p.y - this.hy;
    if (dy <= 0.5) return true;
    const zc = this.G / dy;
    const zc2 = zc - dz;
    if (zc2 < 0.4) return false;
    p.y = this.hy + this.G / zc2;
    p.x = this.CX + ((p.x - this.CX) * zc) / zc2;
    return true;
  }

  private get mtx() {
    return (this.mannaTx * this.dpr - this.offX) / this.S;
  }

  private get mty() {
    return (this.mannaTy * this.dpr - this.offY) / this.S;
  }

  private flyerX(f: Flyer, t: number) {
    const x1 = this.mtx;
    const cxp = f.x0 + (x1 - f.x0) * 0.2 - this.LW * 0.12;
    const u = 1 - t;
    return u * u * f.x0 + 2 * u * t * cxp + t * t * x1;
  }

  private flyerY(f: Flyer, t: number) {
    const y1 = this.mty;
    const cyp = Math.min(f.y0, y1) + (f.y0 - y1) * 0.1;
    const u = 1 - t;
    return u * u * f.y0 + 2 * u * t * cyp + t * t * y1;
  }

  private spawnFlyer(x: number, y: number) {
    for (let i = 0; i < FLYERS; i++) {
      const f = this.flyers[i];
      if (f.active) continue;
      f.active = true;
      f.t = 0;
      f.x0 = x;
      f.y0 = y;
      return;
    }
  }

  private spawnParticle(
    x: number,
    y: number,
    vx: number,
    vy: number,
    g: number,
    life: number,
    size: number,
    col: string,
    scroll: boolean,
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
      p.col = col;
      p.scroll = scroll;
      return;
    }
  }

  /** Radial burst of pixel squares. */
  private burst(
    x: number,
    y: number,
    n: number,
    cols: readonly string[],
    speed: number,
    scroll: boolean,
    size: number,
  ) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const v = speed * rand(0.35, 1);
      this.spawnParticle(
        x + rand(-4, 4),
        y + rand(-4, 4),
        Math.cos(a) * v,
        Math.sin(a) * v - speed * 0.4,
        speed * 2.2,
        rand(0.35, 0.75),
        Math.random() < 0.3 ? size + 1 : size,
        pick(cols),
        scroll,
      );
    }
  }

  private spawnDust(n: number) {
    const x = this.playerX();
    for (let i = 0; i < n; i++) {
      this.spawnParticle(
        x + rand(-14, 14),
        this.FY - rand(0, 3),
        rand(-34, 34),
        rand(-22, -4),
        44,
        rand(0.25, 0.5),
        Math.random() < 0.4 ? 3 : 2,
        pick(DUST),
        true,
      );
    }
  }

  private footDust(side: number) {
    const x = this.playerX() + side * 5;
    for (let i = 0; i < 2; i++) {
      this.spawnParticle(
        x + rand(-2, 2),
        this.FY - 1,
        rand(-12, 12),
        rand(-16, -5),
        34,
        rand(0.2, 0.35),
        2,
        pick(DUST),
        true,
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
    }
  }

  // ----- Baking -----

  private bakeShadow(w: number): HTMLCanvasElement {
    const h = Math.max(2, Math.round(w / 4));
    const c = makeCanvas(w, h);
    const g = ctx2d(c);
    g.fillStyle = "rgba(46, 26, 18, 0.26)";
    const ry = h / 2;
    for (let y = 0; y < h; y++) {
      const dy = (y + 0.5 - ry) / ry;
      const half = Math.round((w / 2) * Math.sqrt(Math.max(0, 1 - dy * dy)));
      if (half > 0) g.fillRect(Math.round(w / 2) - half, y, half * 2, 1);
    }
    return c;
  }

  /**
   * Answer text for one gate sign, rendered once at the device size the sign
   * has when it reaches David, then drawn smoothly scaled on top of the
   * upscaled pixel image so it stays crisp in every script.
   */
  private drawLabel(i: number, text: string) {
    const c = this.labels[i];
    const unit = this.k0 * this.S;
    const w = Math.max(8, Math.round(LABEL_W_U * unit));
    const h = Math.max(8, Math.round(LABEL_H_U * unit));
    c.width = w;
    c.height = h;
    const g = c.getContext("2d");
    if (!g) return;
    g.clearRect(0, 0, w, h);
    const rtl = isRtl(this.lang);
    g.direction = rtl ? "rtl" : "ltr";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillStyle = "#3a1f08";
    const cjk = /[⺀-￿]/.test(text) && !rtl;
    const words = cjk ? Array.from(text) : text.split(/\s+/);
    const join = cjk ? "" : " ";
    let lines: string[] = [text];
    let size = h * 0.62;
    const minSize = h * 0.3;
    for (; size >= minSize; size -= h * 0.02) {
      g.font = `700 ${size}px ${PIXEL_FONT_STACK}`;
      if (g.measureText(text).width <= w) {
        lines = [text];
        break;
      }
      if (size * 2.1 > h || words.length < 2) continue;
      // Best two-line split.
      let bestW = Infinity;
      let best: string[] | null = null;
      for (let k = 1; k < words.length; k++) {
        const a = words.slice(0, k).join(join);
        const b = words.slice(k).join(join);
        const mw = Math.max(g.measureText(a).width, g.measureText(b).width);
        if (mw < bestW) {
          bestW = mw;
          best = [a, b];
        }
      }
      if (best && bestW <= w) {
        lines = best;
        break;
      }
    }
    if (size < minSize) {
      size = minSize;
      g.font = `700 ${size}px ${PIXEL_FONT_STACK}`;
      lines = [text];
    }
    const lh = size * 1.02;
    const y0 = h / 2 - ((lines.length - 1) * lh) / 2 + size * 0.04;
    for (let k = 0; k < lines.length; k++) g.fillText(lines[k], w / 2, y0 + k * lh, w);
  }

  // ----- Rendering -----

  private fogLevel(z: number) {
    const f = (z - FOG_NEAR) / (FOG_FAR - FOG_NEAR);
    if (f <= 0) return 0;
    return Math.min(FOGN - 1, Math.round(f * (FOGN - 1)));
  }

  private texFor(s: Segment): GroundTex {
    if (s.kind === Seg.Stream) return this.ground.stream[Math.floor(this.fxTime * 2.5) & 1];
    if (s.kind === Seg.Village) return this.ground.village;
    return this.ground.meadow[s.variant];
  }

  /** Mode-7 floor: each row samples the chunk texture at its depth. */
  private drawGround() {
    const img = this.groundImg;
    if (!img) return;
    const out = this.groundU32;
    const LW = this.LW;
    const y0 = this.hy + 1;
    const rows = img.height;
    const G = this.G;
    const FX = this.FX;
    const pals = this.pals;
    const haze = this.hazeU32;
    let o = 0;
    for (let r = 0; r < rows; r++) {
      const y = y0 + r;
      const zc = G / (y + 0.5 - this.hy);
      const z = zc - CAM_D;
      const fog = (z - FOG_NEAR) / (FOG_FAR - FOG_NEAR);
      if (fog >= 1) {
        out.fill(haze, o, o + LW);
        o += LW;
        continue;
      }
      const pos = this.dist + z;
      const k = FX / zc;
      const tpp = TEX_PU / k;
      const L = tpp < 1.5 ? 0 : tpp < 3 ? 1 : tpp < 6 ? 2 : 3;
      // Chunk under this row.
      let tex: GroundTex = this.ground.meadow[0];
      let rel = -1;
      for (let i = 0; i < SEGS; i++) {
        const s = this.segs[i];
        if (pos >= s.start && pos < s.start + s.len) {
          tex = this.texFor(s);
          rel = pos - s.start;
          break;
        }
      }
      const mw = TEX_W >> L;
      const mh = tex.h >> L;
      if (rel < 0) rel = ((pos % MEADOW_LEN) + MEADOW_LEN) % MEADOW_LEN;
      let v = Math.floor(rel * TEX_PU) >> L;
      if (v < 0) v = 0;
      else if (v >= mh) v = mh - 1;
      const mip = tex.mips[L];
      const rowOff = v * mw;
      const stripe = Math.floor(pos / STRIPE) & 1;
      const fl = fog <= 0 ? 0 : fog * (FOGN - 1);
      const fl0 = Math.floor(fl);
      const frac16 = (fl - fl0) * 16;
      const pa = (fl0 * 2 + stripe) * 256;
      const pb = (Math.min(FOGN - 1, fl0 + 1) * 2 + stripe) * 256;
      const tpu = TEX_PU >> L;
      const du = tpu / k;
      let u = ((0.5 - this.CX) / k + this.camX + TEX_UNITS / 2) * tpu;
      const bandW = (BAND_W * TEX_PU) >> L;
      const bandR = ((BAND_IN + TEX_UNITS / 2) * TEX_PU) >> L;
      const by = (y & 3) * 4;
      for (let x = 0; x < LW; x++, u += du) {
        let ui = Math.floor(u);
        if (ui >= mw) ui = bandR + ((ui - bandR) % bandW);
        else if (ui < 0) ui = ((ui % bandW) + bandW) % bandW;
        const idx = mip[rowOff + ui];
        out[o++] = frac16 > BAYER4[by + (x & 3)] ? pals[pb + idx] : pals[pa + idx];
      }
    }
    this.g.putImageData(img, 0, y0);
  }

  /** Sky, clouds and hills above the horizon, with parallax. */
  private drawBackdrop() {
    const bd = this.backdrop;
    if (!bd) return;
    const g = this.g;
    g.drawImage(bd.sky, 0, 0);
    this.tile(bd.clouds, this.fxTime * 2.2 + this.camX * 2, Math.round(this.hy * 0.06));
    this.tile(bd.far, this.fxTime * 0.35 + this.camX * 5, this.hy + 1 - bd.far.height);
    this.tile(bd.mid, this.fxTime * 0.9 + this.camX * 11, this.hy + 1 - bd.mid.height);
  }

  private tile(c: HTMLCanvasElement, off: number, y: number) {
    const w = c.width;
    const x = -(((Math.round(off) % w) + w) % w);
    this.g.drawImage(c, x, y);
    if (x + w < this.LW) this.g.drawImage(c, x + w, y);
  }

  private drawSpr(
    s: Rect,
    cx: number,
    bottom: number,
    scale: number,
    flip: boolean,
    lvl: number,
    sy = 0,
    sh = s.h,
  ) {
    const q = qscale(scale);
    const w = Math.max(1, Math.round(s.w * q));
    const h = Math.max(1, Math.round(sh * q));
    const x = Math.round(cx - w / 2);
    const y = Math.round(bottom) - h;
    if (flip)
      this.g.drawImage(this.flipFog[lvl], this.atlasW - s.x - s.w, s.y + sy, s.w, sh, x, y, w, h);
    else this.g.drawImage(this.atlasFog[lvl], s.x, s.y + sy, s.w, sh, x, y, w, h);
  }

  private drawShadow(cx: number, base: number, w: number) {
    const sh = this.shadows[Math.min(160, Math.max(3, Math.round(w)))];
    this.g.drawImage(sh, Math.round(cx - sh.width / 2), Math.round(base - sh.height / 2));
  }

  private render() {
    const g = this.g;
    const LW = this.LW;
    const LH = this.LH;
    g.imageSmoothingEnabled = false;
    g.globalAlpha = 1;

    this.drawGround();
    this.drawBackdrop();

    // Collect visible entities and sort them far to near.
    let n = 0;
    for (let i = 0; i < ENT_POOL; i++) {
      const e = this.ents[i];
      if (!e.active) continue;
      const z = e.pos - this.dist;
      if (z < -Z_BEHIND || z > Z_FAR + 2) continue;
      e.key = z;
      this.drawList[n++] = e;
    }
    for (let i = 1; i < n; i++) {
      const e = this.drawList[i];
      const k = e.key;
      let j = i - 1;
      while (j >= 0 && this.drawList[j].key < k) {
        this.drawList[j + 1] = this.drawList[j];
        j--;
      }
      this.drawList[j + 1] = e;
    }
    this.drawN = n;

    // Ground shadows first so nothing stands on another thing's shadow.
    for (let i = 0; i < n; i++) {
      const e = this.drawList[i];
      const zc = e.key + CAM_D;
      if (zc < 0.6 || e.key > Z_SPAWN + 6) continue;
      const k = this.FX / zc;
      const gy = this.hy + this.G / zc;
      const cx = this.CX + (e.x + e.fx - this.camX) * k;
      if (e.kind === Kind.Duck) {
        g.fillStyle = SHADE;
        const w = Math.round(1.02 * k);
        const h = Math.max(1, Math.round(0.16 * k));
        g.fillRect(Math.round(cx - w / 2), Math.round(gy - h / 2), w, h);
      } else if (e.shadow > 0 && e.kind !== Kind.Prop) {
        const lift = e.kind === Kind.Manna ? clamp(1 - e.lift / 2.2, 0.4, 1) : 1;
        this.drawShadow(cx, gy, e.shadow * k * lift);
      }
    }
    const lift = Math.round(this.py * this.k0);
    const dx = this.playerX();
    this.drawShadow(dx, this.FY - 1, this.k0 * (0.7 - Math.min(0.3, this.py * 0.2)));

    let davidDrawn = false;
    for (let i = 0; i < n; i++) {
      const e = this.drawList[i];
      if (!davidDrawn && e.key < 0) {
        this.drawDavid(dx, lift);
        davidDrawn = true;
      }
      this.drawEnt(e);
    }
    if (!davidDrawn) this.drawDavid(dx, lift);
    g.globalAlpha = 1;

    // Sling stone.
    if (this.stoneActive) {
      const zc = this.stoneZ + CAM_D;
      const k = this.FX / zc;
      const sx = Math.round(this.CX + (this.stoneX - this.camX) * k);
      const sy = Math.round(this.hy + this.G / zc - 0.85 * k);
      const s = Math.max(1, Math.round(0.07 * k));
      g.fillStyle = C.outline;
      g.fillRect(sx - s - 1, sy - s - 1, s * 2 + 2, s * 2 + 2);
      g.fillStyle = C.stone;
      g.fillRect(sx - s, sy - s, s * 2, s * 2);
      g.fillStyle = C.stoneLight;
      g.fillRect(sx - s, sy - s, s, s);
    }

    // Particles, leaves, manna flyers.
    for (let i = 0; i < PARTICLE_POOL; i++) {
      const p = this.parts[i];
      if (!p.active) continue;
      g.fillStyle = p.col;
      const s = p.life < p.max * 0.3 && p.size > 1 ? p.size - 1 : p.size;
      g.fillRect(Math.round(p.x), Math.round(p.y), s, s);
    }
    for (let i = 0; i < LEAVES; i++) {
      const l = this.leaves[i];
      g.fillStyle = l.col;
      const x = Math.round(l.x);
      const y = Math.round(l.y);
      const s = l.y > this.hy + (this.FY - this.hy) * 0.5 ? 2 : 1;
      if (Math.sin(l.ph * 1.7) > 0) g.fillRect(x, y, 2 * s, s);
      else g.fillRect(x, y, s, 2 * s);
    }
    const mr = this.r.manna;
    for (let i = 0; i < FLYERS; i++) {
      const f = this.flyers[i];
      if (!f.active) continue;
      const y = this.flyerY(f, f.t);
      this.drawSpr(mr, this.flyerX(f, f.t), y + mr.h / 2, 1, false, 0);
    }

    // Upscale to the screen.
    const ctx = this.ctx;
    const S = this.S;
    let ox = this.offX;
    let oy = this.offY;
    if (this.shake > 0.5) {
      const a = Math.min(3, this.shake * 0.22);
      ox += Math.round(rand(-a, a)) * S;
      oy += Math.round(rand(-a, a)) * S;
    }
    ctx.imageSmoothingEnabled = false;
    ctx.globalAlpha = 1;
    ctx.fillStyle = C.grass;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.drawImage(this.lo, 0, 0, LW, LH, ox, oy, LW * S, LH * S);

    // Crisp gate texts on top.
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    for (let i = 0; i < this.drawN; i++) {
      const e = this.drawList[i];
      if (e.kind !== Kind.Gate || e.bw < 7) continue;
      let fade = e.resolved && e.hit ? Math.max(0, 1 - e.t / 0.45) : 1;
      if (e.key < 0) fade *= clamp(1 + e.key / 1.6, 0, 1);
      if (fade <= 0) continue;
      ctx.globalAlpha = fade;
      ctx.drawImage(this.labels[e.slot], ox + e.bx * S, oy + e.by * S, e.bw * S, e.bh * S);
    }
    ctx.imageSmoothingEnabled = false;
    ctx.globalAlpha = 1;

    if (this.goldFlash > 0) {
      ctx.globalAlpha = this.goldFlash * 0.32;
      ctx.fillStyle = C.flash;
      ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    }
    if (this.redFlash > 0) {
      ctx.globalAlpha = Math.min(1, this.redFlash) * 0.38;
      ctx.fillStyle = C.hurt;
      ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    }
    ctx.globalAlpha = 1;
  }

  private drawEnt(e: Ent) {
    const g = this.g;
    const z = e.key;
    const zc = z + CAM_D;
    if (zc < 0.6) return;
    const k = this.FX / zc;
    const gy = this.hy + this.G / zc;
    const cx = this.CX + (e.x + e.fx - this.camX) * k;
    const scale = (k * e.sc) / UNIT_PX;
    const halfW = (e.spr.w * scale) / 2 + 2;
    if (cx + halfW < 0 || cx - halfW > this.LW) return;
    if (gy - e.spr.h * scale > this.LH) return;
    let alpha = 1;
    if (z < 0) alpha = clamp(1 + z / 1.6, 0, 1);
    if (alpha <= 0.02) return;
    const lvl = this.fogLevel(z);
    g.globalAlpha = alpha;
    let spr = e.spr;
    switch (e.kind) {
      case Kind.Manna: {
        const bob = Math.sin(this.fxTime * 5 + e.phase) * 0.05;
        const bottom = gy - (e.lift + bob) * k + spr.h * qscale(scale) * 0.5;
        this.drawSpr(spr, cx, bottom, scale, false, lvl);
        // Twinkle.
        if ((this.fxTime * 3 + e.phase) % 2 < 0.25 && lvl < 3) {
          const p = Math.max(1, Math.round(k / 40));
          const tx = Math.round(cx + spr.w * qscale(scale) * 0.22);
          const ty = Math.round(bottom - spr.h * qscale(scale) * 0.8);
          g.fillStyle = C.creamLight;
          g.fillRect(tx, ty - p, p, p * 3);
          g.fillRect(tx - p, ty, p * 3, p);
        }
        break;
      }
      case Kind.Gate: {
        const lit = e.resolved && !e.hit;
        const fade = e.resolved && e.hit ? Math.max(0.35, 1 - e.t / 0.6) : 1;
        g.globalAlpha = alpha * fade;
        this.drawGate(e, cx, gy, k, lit, lvl);
        break;
      }
      case Kind.Duck:
        this.drawBar(spr, cx, gy, k, lvl);
        break;
      default: {
        let bottom = gy + 1;
        if (e.alt) {
          // Sheep: idle bob, quick hop when bolting.
          const speed = e.flee !== 0 ? 10 : 2.2;
          if (Math.sin(this.fxTime * speed + e.phase) > 0) spr = e.alt;
          if (e.flee !== 0) bottom -= Math.abs(Math.sin(this.fxTime * 18 + e.phase)) > 0.5 ? 0.06 * k : 0;
          const runLeft = e.flee < 0;
          const faceSpr = e.flee !== 0 ? (runLeft ? this.r.sheep_l : this.r.sheep_r) : null;
          if (faceSpr)
            spr =
              Math.sin(this.fxTime * speed) > 0
                ? faceSpr
                : runLeft
                  ? this.r.sheep_l_b
                  : this.r.sheep_r_b;
        }
        if (e.kind === Kind.Prop && e.shadow > 0 && lvl < 3 && spr.h * scale > 6)
          this.drawShadow(cx, gy, e.shadow * k * 0.9);
        this.drawSpr(spr, cx, bottom, scale, e.flip, lvl);
      }
    }
    g.globalAlpha = 1;
  }

  /** Wooden post as crisp rects: outline, body and a lit edge. */
  private post(x: number, top: number, bottom: number, w: number, lvl: number) {
    const g = this.g;
    const h = bottom - top;
    if (h <= 0) return;
    if (w <= 2) {
      g.fillStyle = this.fc.woodDark[lvl];
      g.fillRect(x, top, w, h);
      return;
    }
    g.fillStyle = this.fc.outline[lvl];
    g.fillRect(x, top, w, h);
    g.fillStyle = this.fc.wood[lvl];
    g.fillRect(x + 1, top + 1, w - 2, h - 1);
    g.fillStyle = this.fc.woodLight[lvl];
    g.fillRect(x + 1, top + 1, 1, h - 1);
    if (w > 4) {
      g.fillStyle = this.fc.woodDark[lvl];
      g.fillRect(x + w - 2, top + 1, 1, h - 1);
    }
  }

  /** A bar (low beam or leafy branch) on two posts, at head height. */
  private drawBar(spr: Rect, cx: number, gy: number, k: number, lvl: number) {
    const branch = spr === this.r.branch;
    const sliceH = branch ? 13 : 9;
    const widthU = branch ? 1.22 : 1.12;
    const scale = (widthU * k) / spr.w;
    const q = qscale(scale);
    const barTop = Math.round(gy - (BAR_Y_U + 0.05) * k - sliceH * q);
    const pw = Math.max(1, Math.round(0.12 * k));
    const half = Math.round(0.46 * k);
    const x = Math.round(cx);
    const base = Math.round(gy) + 1;
    this.post(x - half - (pw >> 1), barTop + 2, base, pw, lvl);
    this.post(x + half - (pw >> 1), barTop + 2, base, pw, lvl);
    this.drawSpr(spr, cx, barTop + sliceH * q, scale, false, lvl, 0, sliceH);
  }

  /** Answer gate: a wooden arch with a cream sign board hanging from the beam. */
  private drawGate(e: Ent, cx: number, gy: number, k: number, lit: boolean, lvl: number) {
    const g = this.g;
    const fc = this.fc;
    const x = Math.round(cx);
    const base = Math.round(gy) + 1;
    const top = Math.round(gy - GATE_H * k);
    const pw = Math.max(1, Math.round(0.11 * k));
    const half = Math.round(GATE_POST * k);
    const xl = x - half - (pw >> 1);
    const xr = x + half - (pw >> 1);
    this.post(xl, top, base, pw, lvl);
    this.post(xr, top, base, pw, lvl);
    // Cross beam with a little overhang.
    const bh = Math.max(1, Math.round(0.14 * k));
    const ov = Math.max(1, Math.round(0.06 * k));
    const bx0 = xl - ov;
    const bw0 = xr + pw + ov - bx0;
    g.fillStyle = fc.outline[lvl];
    g.fillRect(bx0, top - 1, bw0, bh + 1);
    if (bh > 2) {
      g.fillStyle = fc.wood[lvl];
      g.fillRect(bx0 + 1, top, bw0 - 2, bh - 1);
      g.fillStyle = fc.woodLight[lvl];
      g.fillRect(bx0 + 1, top, bw0 - 2, 1);
    }
    // Vines with leaves and a few blossoms climbing the posts and the beam.
    const lp = Math.max(1, Math.round(0.07 * k));
    for (let i = 0; i < 4; i++) {
      const yy = Math.round(gy - (0.35 + i * 0.5) * k);
      const side = i & 1 ? xr : xl;
      g.fillStyle = fc.leafDark[lvl];
      g.fillRect(side - lp + (i & 1 ? pw : 0), yy, lp * 2, lp);
      g.fillStyle = fc.leaf[lvl];
      g.fillRect(side + (i & 1 ? 0 : pw - lp), yy - lp, lp * 2, lp);
    }
    for (let i = 0; i < 5; i++) {
      const xx = Math.round(bx0 + ((i + 0.5) / 5) * bw0);
      g.fillStyle = i % 2 ? fc.leaf[lvl] : fc.leafDark[lvl];
      g.fillRect(xx - lp, top - lp, lp * 2, lp);
      if (i === 1 || i === 3) {
        g.fillStyle = fc.bloom[lvl];
        g.fillRect(xx, top - lp - Math.max(1, lp >> 1), lp, lp);
      }
    }
    // Ropes and board.
    const bw = Math.max(4, Math.round(BOARD_W_U * k));
    const bhh = Math.max(3, Math.round(BOARD_H_U * k));
    const bx = x - (bw >> 1);
    const by = Math.round(gy - BOARD_Y_U * k) - bhh;
    g.fillStyle = fc.rope[lvl];
    const r1 = bx + Math.round(bw * 0.18);
    const r2 = bx + bw - 1 - Math.round(bw * 0.18);
    g.fillRect(r1, top + bh, 1, by - top - bh);
    g.fillRect(r2, top + bh, 1, by - top - bh);
    const rim = lit ? fc.green[lvl] : e.resolved ? fc.redDark[lvl] : fc.outline[lvl];
    const fill = lit ? fc.greenFill[lvl] : e.resolved ? fc.redFill[lvl] : fc.cream[lvl];
    const t = Math.max(1, Math.round(k / 45)); // rim thickness
    g.fillStyle = "rgba(46, 26, 18, 0.3)";
    g.fillRect(bx + t + 1, by + bhh, bw - t - 1, t);
    g.fillStyle = rim;
    g.fillRect(bx + 1, by, bw - 2, bhh);
    g.fillRect(bx, by + 1, bw, bhh - 2);
    g.fillStyle = fill;
    g.fillRect(bx + t, by + t, bw - t * 2, bhh - t * 2);
    if (bhh > 8) {
      g.fillStyle = lit ? fc.greenLight[lvl] : e.resolved ? fill : fc.creamLight[lvl];
      g.fillRect(bx + t + 1, by + t, bw - t * 2 - 2, t);
      if (!e.resolved) {
        g.fillStyle = fc.creamShade[lvl];
        g.fillRect(bx + t, by + bhh - t * 2 - 1, bw - t * 2, t + 1);
      }
    }
    // Sign text area (drawn crisp after the upscale).
    const lw = Math.round(LABEL_W_U * k);
    const lh = Math.round(LABEL_H_U * k);
    e.bx = x - lw / 2;
    e.by = by + (bhh - lh) / 2 - (bhh > 8 ? t * 0.5 : 0);
    e.bw = lw;
    e.bh = lh;
    if (lit && e.t < 1.2) {
      // Golden sparkle around the right gate.
      const kk = Math.floor(e.t * 10);
      const sp = this.r.sparkle;
      const s = (k * 0.9) / UNIT_PX;
      if (kk % 2 === 0) this.drawSpr(sp, bx, by + 2, s, false, 0);
      if (kk % 3 === 0) this.drawSpr(sp, bx + bw, by + bhh, s, false, 0);
    }
  }

  private drawDavid(x: number, lift: number) {
    if (
      this.invuln > 0 &&
      this.hitAnim <= 0 &&
      this.dying <= 0 &&
      Math.floor(this.fxTime * 14) % 2 === 1
    )
      return;
    let f: number;
    if (this.hitAnim > 0 || this.dying > 0) f = 6;
    else if (this.py > 0.001) f = 4;
    else if (this.slide > 0 || this.landSquash > 0.06) f = 5;
    else f = this.runFrame();
    if (!this.started) f = this.runFrame();
    const y = this.FY - (DAVID_FOOT + 2) * DS + 1 - lift;
    this.g.drawImage(
      this.david,
      f * DAVID_FW,
      0,
      DAVID_FW,
      DAVID_FH,
      x - (DAVID_FW * DS) / 2,
      y,
      DAVID_FW * DS,
      DAVID_FH * DS,
    );
  }
}
