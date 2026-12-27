// Canvas engine of the pastoral David map: a top-down 3/4 vertical scroller.
// The world scrolls down while David runs up the screen in three lanes,
// jumps fences and logs, ducks under beams and branches, dodges sheep, hay,
// rocks and carts, collects manna and answers trivia by running through one
// of three wooden gates.
//
// Gameplay works in world units along the track: `dist` is how far David has
// run and every entity stores its absolute track position `pos`, so its
// distance ahead of David is `pos - dist`. Lanes sit at x = -1, 0, 1.
//
// Rendering is pixel-perfect: the world is drawn into a small offscreen canvas
// (about 190-240 px wide, height from the screen aspect) with whole-pixel
// positions, then scaled up by an integer factor with smoothing off. Every
// sprite uses that same pixel size; nothing is scaled with depth. Only the
// gate sign texts are drawn afterwards at device resolution so they stay crisp
// in every script. Ground chunks (meadow, stream with a bridge, village
// cobbles) are pre-rendered once per size; the frame loop only blits.
//
// The camera is tilted a little: the top of the screen shows a horizon with a
// parallax backdrop (sky, clouds, far hills with Bethlehem, near hills and a
// treeline). The meadow ends in a bright crest at the horizon row, and things
// beyond the crest are drawn sunk behind it, so they rise into view over the
// hill as David runs towards them.
//
// Everything that lives inside the frame loop is preallocated (entity,
// particle, flyer and draw-list pools; shadows, boards and labels are baked
// into offscreen canvases) so the loop does not allocate.

import type { GameQuestion, Language } from "@/components/game/questionBank";
import type { AnswerRecord } from "@/components/game/runLog";
import { isRtl } from "@/components/game/bibleRefs";
import { sfx } from "@/lib/sfx";
import { RunnerQuestionFeed } from "./runnerQuestions";
import { PIXEL_FONT_STACK, type RunnerImages } from "./runnerAssets";
import { ATLAS, type SpriteName } from "./pastureAtlas";
import { bakeDavid, DAVID_FH, DAVID_FOOT, DAVID_FW, DF } from "./davidSprite";
import { bakeBackdrop, type Backdrop } from "./pastureBackdrop";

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

// ----- Pixel layout (low-res game pixels) -----
const PXU = 8; // game px per world unit along the track
const LANE_W = 40; // px between lane centres
const PATH_HALF = 64; // half width of the dirt path
const LIFT = 26; // px of screen lift per world unit of jump height
const FEET = 0.8; // David's feet, fraction of the screen height
const HORIZON = 0.25; // first ground row, fraction of the screen height
const SINK = 0.5; // px a thing beyond the crest sinks per px of distance
const CAM_FOLLOW = 0.3; // the view slides this much with David's lane
const CAM_MAX = Math.ceil(LANE_W * CAM_FOLLOW) + 1;
const TARGET_W = 190; // aim for about this many game px across
const MIN_H = 300; // ... and at least this many down

const MEADOW_LEN = 32; // world units per ground chunk (all multiples of 2)
const STREAM_LEN = 12;
const VILLAGE_LEN = 40;
const SEGS = 12;

const BOARD_W = 42;
const BOARD_H = 22;
const BOARD_TOP = 10; // board top below the gate sprite top

const ENT_POOL = 240;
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
  /** Lane x (-1..1) for track entities; px offset from the centre for props. */
  x: number;
  /** Height above the ground in world units (manna). */
  lift: number;
  spr: Rect;
  /** Second idle frame (sheep bob), or null. */
  alt: Rect | null;
  flip: boolean;
  /** Collision already evaluated (or collected). */
  resolved: boolean;
  hit: boolean;
  /** Gate slot index (0..2) for gates. */
  slot: number;
  /** Seconds since resolved, for gate glow / fade animations. */
  t: number;
  phase: number;
  /** Sideways escape speed (px/s) of a sheep that was startled, and offset. */
  flee: number;
  fx: number;
  /** Ground shadow width in px (0 = none). */
  shadow: number;
  /** A scampering sheep: the sprite whose tilt matches the run direction. */
  sheep: boolean;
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
  grassDark: "#a4bb36",
  grassLight: "#c6d64a",
  grassRim: "#d4e05e",
  tuft: "#7f9e2e",
  tuftLight: "#dfe777",
  sand: "#f8e591",
  sandLight: "#fdf1b4",
  sandDark: "#ecd06a",
  sandEdge: "#e6c763",
  pebble: "#d9b452",
  pebbleGrey: "#c0ae89",
  waterDeep: "#2a5a8c",
  water: "#3b7fb8",
  waterLight: "#5aa7d6",
  foam: "#a6dcef",
  dirt: "#a75934",
  dirtDark: "#8b4e34",
  dirtDeep: "#703a27",
  plank: "#c06d40",
  plankDark: "#a75934",
  plankLight: "#d88c57",
  curb: "#948f71",
  curbDark: "#6a6351",
  curbLine: "#4a473e",
  cream: "#f8f3e7",
  creamLight: "#fffaf0",
  creamShade: "#e2cca8",
  stone: "#7d735b",
  stoneLight: "#b3ae95",
  green: "#23935f",
  greenLight: "#5cc488",
  red: "#d94f2c",
  redDark: "#b12c20",
  flash: "#fff38a",
  hurt: "#b12c20",
};
const GOLD = ["#fff38a", "#fbd25a", "#f8bd3a", "#fffaf0"];
const DUST = ["#fdf1b4", "#ecd06a", "#f8e591"];
const WOOD = ["#c06d40", "#8b4e34", "#d88c57", "#703a27"];
const HAY = ["#f8bd3a", "#fbd25a", "#e9790b", "#fff38a"];
const GREY = ["#948f71", "#7d735b", "#b3ae95", "#6a6351"];
const WOOL = ["#fffaf0", "#f8f3e7", "#e2cca8"];
const REDS = ["#d94f2c", "#f07fa0", "#fffaf0"];
const LEAF_COLS = ["#e9790b", "#f59a1e", "#fbd25a", "#c9520e"];
const FLOWER_COLS = ["#fffaf0", "#fbd25a", "#f07fa0", "#fffaf0"];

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

/** Deterministic random for baked chunks (stable look between loads). */
function seeded(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function hash2(x: number, y: number, seed: number) {
  let h = (x * 374761393 + y * 668265263 + seed * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Smooth value noise in 0..1. */
function vnoise(x: number, y: number, seed: number) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy, seed);
  const b = hash2(ix + 1, iy, seed);
  const c = hash2(ix, iy + 1, seed);
  const d = hash2(ix + 1, iy + 1, seed);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

function rgb(hex: string): [number, number, number] {
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}

/** Grass overhang along the path edge, periodic every 16 rows. */
const FRINGE = [0, 1, 1, 2, 1, 0, 0, 1, 2, 2, 1, 0, 1, 1, 0, 0];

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
  private HZ = 0; // horizon: the first ground row (the meadow crest)
  private GW = 1; // ground chunk width (buffer plus camera slack)
  private camX = 0; // sideways view offset in game px
  private zAhead = 50; // world units from David to the far end of the rise zone
  private zBehind = 14;
  private builtLW = 0;
  private builtLH = 0;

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
  private scrollPx = 0;
  private lastScrollPx = 0;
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
  private labelS = 0;

  // Ground
  private segs: Segment[] = [];
  private segHead = 0;
  private segCursor = 0;
  private lastSeg: Seg = Seg.Meadow;
  private meadowC: HTMLCanvasElement[] = [];
  private streamC: HTMLCanvasElement[] = [];
  private villageC: HTMLCanvasElement | null = null;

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
  private atlas: HTMLImageElement;
  private flipped: HTMLCanvasElement;
  private atlasW: number;
  private r: Record<SpriteName, Rect>;
  private davidC: HTMLCanvasElement;
  private backdrop: Backdrop | null = null;
  private shadows: HTMLCanvasElement[] = [];
  private boards: HTMLCanvasElement[] = []; // normal, right, wrong
  private beamShade: HTMLCanvasElement;
  private cobble: ImageData | null = null;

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
    this.atlas = img.atlas;
    this.atlasW = img.atlas.naturalWidth || 256;

    const r = {} as Record<SpriteName, Rect>;
    for (const k of Object.keys(ATLAS) as SpriteName[]) r[k] = rect(k);
    this.r = r;
    this.davidC = bakeDavid();

    // Mirrored atlas so scenery can face either way.
    this.flipped = makeCanvas(this.atlasW, img.atlas.naturalHeight || 256);
    const fg = ctx2d(this.flipped);
    fg.translate(this.atlasW, 0);
    fg.scale(-1, 1);
    fg.drawImage(img.atlas, 0, 0);
    try {
      const cg = ctx2d(makeCanvas(r.cobble.w, r.cobble.h));
      cg.drawImage(
        img.atlas,
        r.cobble.x,
        r.cobble.y,
        r.cobble.w,
        r.cobble.h,
        0,
        0,
        r.cobble.w,
        r.cobble.h,
      );
      this.cobble = cg.getImageData(0, 0, r.cobble.w, r.cobble.h);
    } catch {
      this.cobble = null;
    }

    for (let w = 0; w <= 80; w++) this.shadows.push(this.bakeShadow(Math.max(4, w)));
    this.boards = [this.bakeBoard(0), this.bakeBoard(1), this.bakeBoard(2)];
    this.beamShade = this.bakeBeamShade();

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
        resolved: false,
        hit: false,
        slot: 0,
        t: 0,
        phase: 0,
        flee: 0,
        fx: 0,
        shadow: 0,
        sheep: false,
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
        y: rand(0, 400),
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
      if (z > 0.2 && z < this.zAhead && z < best) {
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
    // Largest integer scale that keeps about TARGET_W game px across and
    // enough rows to see what is coming.
    this.S = Math.max(1, Math.min(Math.floor(dw / TARGET_W), Math.floor(dh / MIN_H)));
    this.LW = Math.ceil(dw / this.S);
    this.LH = Math.ceil(dh / this.S);
    this.offX = Math.floor((dw - this.LW * this.S) / 2);
    this.offY = Math.floor((dh - this.LH * this.S) / 2);
    this.lo.width = this.LW;
    this.lo.height = this.LH;
    this.g = ctx2d(this.lo);
    this.ctx = ctx2d(c);
    this.CX = this.LW >> 1;
    this.FY = Math.round(this.LH * FEET);
    this.HZ = Math.round(this.LH * HORIZON);
    this.GW = this.LW + CAM_MAX * 2 + 2;
    // Visible ground plus the rise zone behind the crest (the tallest prop
    // pokes over it from about 110 px of track away).
    this.zAhead = (this.FY - this.HZ) / PXU + 110 / (SINK * PXU);
    this.zBehind = (this.LH - this.FY + 12) / PXU;
    this.mannaTx = w * 0.7;
    this.mannaTy = 40;
    const lwChanged = this.builtLW !== this.LW;
    if (lwChanged) {
      this.builtLW = this.LW;
      this.buildGround();
    }
    if (lwChanged || this.builtLH !== this.LH || !this.backdrop) {
      this.builtLH = this.LH;
      const t = this.r.town;
      this.backdrop = bakeBackdrop(this.LW, this.HZ, { img: this.atlas, x: t.x, y: t.y, w: t.w, h: t.h });
    }
    if (this.labelS !== this.S) {
      this.labelS = this.S;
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
    this.segCursor = -Math.ceil(this.zBehind / 2) * 2 - 2;
    this.lastSeg = Seg.Stream; // start on a meadow
    this.spawnCursor = 22; // a calm start
    this.scrollPx = this.lastScrollPx = 0;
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
    this.phase += dt * 15;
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
    this.phase += dt * (14 + this.speed * 0.45);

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
      this.gatePos = this.dist + this.zAhead + this.speed * read;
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
    } else if (this.qState === 1 && this.dist + this.zAhead >= this.gatePos) {
      for (let i = 0; i < 3; i++) {
        const e = this.alloc(Kind.Gate, this.gatePos, i - 1, this.r.gatearch);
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
      this.burst(this.playerX(), this.FY - 32, 40, GOLD, 80, false, 2);
      this.burst(this.playerX(), this.FY - 32, 12, GOLD, 36, false, 3);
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
    this.burst(this.playerX(), this.FY - 30, 16, REDS, 50, false, 2);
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

  private alloc(kind: Kind, pos: number, x: number, spr: Rect): Ent | null {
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
      e.resolved = false;
      e.hit = false;
      e.slot = 0;
      e.t = 0;
      e.phase = Math.random() * 6;
      e.flee = 0;
      e.fx = 0;
      e.shadow = Math.round(spr.w * 0.8);
      e.sheep = false;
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
    if (kind === Kind.Jump) spr = Math.random() < 0.55 ? r.fence : r.log;
    else if (kind === Kind.Duck) spr = Math.random() < 0.6 ? r.beam : r.arch;
    else {
      const k = Math.random();
      if (k < 0.35) {
        sheep = true;
        spr = Math.random() < 0.5 ? r.sheep_l : r.sheep_r;
      } else spr = k < 0.6 ? r.haystack : k < 0.8 ? r.rock : r.cart;
    }
    const e = this.alloc(kind, pos, lane - 1, spr);
    if (!e) return;
    e.sheep = sheep;
    if (kind === Kind.Duck) e.shadow = 0; // drawn as a band instead
    if (spr === r.cart) e.flip = Math.random() < 0.5;
  }

  private mannaLine(pos: number, lane: number, count: number) {
    for (let i = 0; i < count; i++) {
      const e = this.alloc(Kind.Manna, pos + i * 1.5, lane - 1, this.r.manna);
      if (!e) return;
      e.lift = 0.4;
      e.shadow = 10;
    }
  }

  /** Arc of manna that a jump over `pos` collects. */
  private mannaArc(pos: number, lane: number) {
    const half = this.speed * JUMP_T * 0.5;
    for (let i = 0; i < 5; i++) {
      const f = i / 4; // 0..1 across the arc
      const e = this.alloc(Kind.Manna, pos - half + f * half * 2, lane - 1, this.r.manna);
      if (!e) return;
      e.lift = 0.4 + 4 * f * (1 - f) * JUMP_H * 0.95;
      e.shadow = 10;
    }
  }

  /** Keeps the track filled with patterns up to just above the screen. */
  private fillTrack() {
    const horizon = this.dist + this.zAhead;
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

  /** Lays ground chunks ahead and dresses each one with scenery. */
  private fillSegments() {
    const horizon = this.dist + this.zAhead + 6;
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
      if (kind === Seg.Stream) this.clearBank(s.start);
      this.lastSeg = kind;
      this.segCursor += s.len;
      this.dress(s);
    }
  }

  /** Tall scenery standing just before a stream must not poke over the water. */
  private clearBank(start: number) {
    for (let i = 0; i < ENT_POOL; i++) {
      const e = this.ents[i];
      if (e.active && e.kind === Kind.Prop && e.pos < start && e.pos + e.spr.h / PXU > start + 2)
        e.active = false;
    }
  }

  private prop(
    spr: Rect,
    pos: number,
    x: number,
    flip = Math.random() < 0.5,
    shadow = true,
  ): Ent | null {
    const e = this.alloc(Kind.Prop, pos, Math.round(x), spr);
    if (!e) return null;
    e.flip = flip;
    if (!shadow) e.shadow = 0;
    return e;
  }

  /** Scenery for a chunk: columns of props on both sides of the path. */
  private dress(s: Segment) {
    const r = this.r;
    const village = s.kind === Seg.Village;
    // Room beside the path that the view can show (with the camera slack).
    const room = (this.LW >> 1) + CAM_MAX - PATH_HALF;
    for (let side = -1; side <= 1; side += 2) {
      // The first column stands right by the path; wide screens get a second.
      for (let col = 0; col < (room > 90 ? 2 : 1); col++) {
        let at = s.start + rand(0.5, 3);
        const end = s.start + s.len - 1;
        while (at < end) {
          if (s.kind === Seg.Stream) break; // water and banks stay clear
          const k = Math.random();
          let spr: Rect;
          if (village && col === 0) {
            // Village lane: homes, a well, barrels and hay by the cobbles.
            if (k < 0.3) spr = r.cottage;
            else if (k < 0.46) spr = r.tent;
            else if (k < 0.54) spr = r.well;
            else if (k < 0.66) spr = r.bales;
            else if (k < 0.78) spr = r.barrel;
            else if (k < 0.86) spr = r.signpost;
            else if (k < 0.93) spr = r.haystack;
            else spr = r.tree_olive;
          } else if (k < 0.3) {
            spr = pick([r.tree_green, r.tree_green, r.tree_olive, r.cypress, r.tree_small]);
          } else if (k < 0.4) {
            spr = Math.random() < 0.7 ? r.tree_orange : r.tree_small;
          } else if (k < 0.54) {
            spr = Math.random() < 0.6 ? r.bush : r.bush_flower;
          } else if (k < 0.66) {
            spr = Math.random() < 0.6 ? r.sheep_graze : pick([r.sheep_l, r.sheep_r]);
          } else if (k < 0.74) {
            spr = Math.random() < 0.5 ? r.fence : r.wall;
          } else if (k < 0.79) {
            spr = r.stump;
          } else if (k < 0.84) {
            spr = Math.random() < 0.5 ? r.bales : r.haystack;
          } else if (k < 0.86) {
            spr = r.well;
          } else if (k < 0.89) {
            spr = r.signpost;
          } else if (k < 0.92) {
            spr = r.cottage;
          } else {
            spr = r.tree_green;
          }
          // Inner edge of the sprite: crowns and roofs may lean over the
          // verge, ground things keep off the path. Fences and walls meet the
          // path edge like field boundaries.
          const tall = spr.h > 56;
          let inner = PATH_HALF + (tall ? -1 : 5) + rand(0, 6);
          if (spr === r.fence || spr === r.wall) inner = PATH_HALF + 3;
          if (village && col === 0) inner += 10; // past the plaza curb
          if (col === 1) inner = PATH_HALF + 64 + rand(0, 16);
          const x = side * (inner + spr.w / 2);
          const e = this.prop(spr, at, x, spr === r.signpost ? side > 0 : Math.random() < 0.5);
          if (e && (spr === r.sheep_l || spr === r.sheep_r)) {
            e.sheep = true; // bobs while grazing
            e.flip = false;
          }
          if (e && spr === r.sheep_graze) e.sheep = true;
          const big = spr === r.cottage || spr === r.tent || spr === r.well;
          const step = (spr.h * (big ? 0.8 : 0.55)) / PXU + rand(0.8, 3);
          at += step;
        }
      }
    }
  }

  // ----- Collisions -----

  private cullEntities(dt: number) {
    for (let i = 0; i < ENT_POOL; i++) {
      const e = this.ents[i];
      if (!e.active) continue;
      if (e.pos - this.dist < -this.zBehind) e.active = false;
      else if (e.flee !== 0) e.fx += e.flee * dt;
    }
  }

  private updateEntities(dt: number) {
    for (let i = 0; i < ENT_POOL; i++) {
      const e = this.ents[i];
      if (!e.active) continue;
      const z = e.pos - this.dist;
      if (z < -this.zBehind) {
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
            const sx = this.CX + e.x * LANE_W - this.camX;
            const sy = this.FY - 8 - Math.round(e.lift * LIFT);
            this.burst(sx, sy, 6, GOLD, 26, false, 1);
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
    const sx = this.CX + e.x * LANE_W - this.camX;
    const sy = this.rowOf(e.pos) - 12;
    if (e.sheep) {
      e.flee = dir * 150;
      e.kind = Kind.Prop;
      this.burst(sx, sy, 8, WOOL, 40, true, 1);
      return;
    }
    const cols = e.spr === this.r.haystack ? HAY : e.spr === this.r.rock ? GREY : WOOD;
    this.burst(sx, sy, 22, cols, 70, true, 2);
    this.burst(sx, sy + 6, 8, DUST, 30, true, 1);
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
    } else if (this.stoneZ > this.zAhead) {
      this.stoneActive = false;
    }
  }

  // ----- Effects -----

  private playerX() {
    return Math.round(this.CX + this.px * LANE_W - this.camX);
  }

  private runFrame() {
    return Math.floor(this.phase) & 7;
  }

  /** Ambience and decorative timers; runs in real time. */
  private updateFx(dtReal: number, dt: number) {
    this.fxTime += dtReal;
    if (this.hitAnim > 0) this.hitAnim -= dt;
    this.camX = Math.round(this.px * LANE_W * CAM_FOLLOW);
    this.scrollPx = Math.round(this.dist * PXU);
    const scrolled = this.scrollPx - this.lastScrollPx;
    this.lastScrollPx = this.scrollPx;
    for (let i = 0; i < PARTICLE_POOL; i++) {
      const p = this.parts[i];
      if (p.active && p.scroll) p.y += scrolled;
    }

    // Footstep dust on the two contact frames of the run cycle.
    if (this.started && !this.over && this.dying <= 0 && this.py <= 0 && this.slide <= 0) {
      const f = this.runFrame();
      if (f !== this.lastStep && (f === 0 || f === 4)) this.footDust(f === 0 ? -1 : 1);
      this.lastStep = f;
    }

    // Autumn leaves drifting over the meadow.
    for (let i = 0; i < LEAVES; i++) {
      const l = this.leaves[i];
      l.ph += dtReal * 2.2;
      l.x += (l.vx + Math.sin(l.ph) * 10) * dtReal;
      l.y += scrolled + dtReal * 9;
      if (l.y > this.LH + 4 || l.x < -6 || l.x > this.LW + 6) {
        l.y = this.HZ - rand(6, 40);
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
        x + rand(-3, 3),
        y + rand(-3, 3),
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
        x + rand(-10, 10),
        this.FY - rand(0, 2),
        rand(-22, 22),
        rand(-14, -2),
        30,
        rand(0.25, 0.5),
        Math.random() < 0.4 ? 2 : 1,
        pick(DUST),
        true,
      );
    }
  }

  private footDust(side: number) {
    const x = this.playerX() + side * 4;
    for (let i = 0; i < 2; i++) {
      this.spawnParticle(
        x + rand(-1, 1),
        this.FY - 1,
        rand(-8, 8),
        rand(-10, -3),
        22,
        rand(0.2, 0.35),
        1,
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
    const h = Math.max(3, Math.round(w / 4));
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

  /** Cream sign board: 0 normal, 1 right answer, 2 wrong answer. */
  private bakeBoard(kind: number): HTMLCanvasElement {
    const w = BOARD_W;
    const h = BOARD_H;
    const c = makeCanvas(w, h + 1);
    const g = ctx2d(c);
    const rim = kind === 1 ? C.green : kind === 2 ? C.redDark : C.outline;
    const fill = kind === 1 ? "#d9f2c4" : kind === 2 ? "#f6d3c4" : C.cream;
    // drop shadow
    g.fillStyle = "rgba(46, 26, 18, 0.35)";
    g.fillRect(2, h, w - 3, 1);
    g.fillStyle = rim;
    g.fillRect(1, 0, w - 2, h);
    g.fillRect(0, 1, w, h - 2);
    g.fillStyle = fill;
    g.fillRect(1, 1, w - 2, h - 2);
    g.fillStyle = kind === 0 ? C.creamLight : "rgba(255,255,255,0.55)";
    g.fillRect(2, 1, w - 4, 1);
    g.fillStyle = kind === 0 ? C.creamShade : "rgba(46,26,18,0.12)";
    g.fillRect(1, h - 3, w - 2, 2);
    // nails
    g.fillStyle = kind === 0 ? "#c0ae89" : rim;
    g.fillRect(2, 2, 1, 1);
    g.fillRect(w - 3, 2, 1, 1);
    if (kind === 1) {
      g.fillStyle = C.greenLight;
      g.fillRect(1, 1, w - 2, 1);
    }
    return c;
  }

  /** Shadow band a raised beam casts across its lane. */
  private bakeBeamShade(): HTMLCanvasElement {
    const c = makeCanvas(LANE_W - 2, 4);
    const g = ctx2d(c);
    g.fillStyle = "rgba(46, 26, 18, 0.24)";
    g.fillRect(2, 0, LANE_W - 6, 4);
    g.fillRect(0, 1, LANE_W - 2, 2);
    return c;
  }

  /** Answer text for one gate sign, rendered at device resolution. */
  private drawLabel(i: number, text: string) {
    const S = this.S;
    const c = this.labels[i];
    const w = (BOARD_W - 4) * S;
    const h = (BOARD_H - 5) * S;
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
    let size = 8 * S;
    const minSize = 4.5 * S;
    for (; size >= minSize; size -= 0.25 * S) {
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
    const y0 = h / 2 - ((lines.length - 1) * lh) / 2 + S * 0.25;
    for (let k = 0; k < lines.length; k++) g.fillText(lines[k], w / 2, y0 + k * lh, w);
  }

  // ----- Ground chunks -----

  private buildGround() {
    const W = this.GW;
    this.meadowC = [0, 1, 2].map((v) => this.paintChunk(Seg.Meadow, v, MEADOW_LEN * PXU, W, 0));
    this.streamC = [0, 1].map((f) => this.paintChunk(Seg.Stream, 0, STREAM_LEN * PXU, W, f));
    this.villageC = this.paintChunk(Seg.Village, 0, VILLAGE_LEN * PXU, W, 0);
  }

  private paintChunk(
    kind: Seg,
    variant: number,
    H: number,
    W: number,
    frame: number,
  ): HTMLCanvasElement {
    const c = makeCanvas(W, H);
    const g = ctx2d(c);
    const im = g.createImageData(W, H);
    const d = im.data;
    const seed = 17 + variant * 101 + kind * 7;
    const rnd = seeded(seed * 31 + 5);
    const cx = W >> 1;
    const col = (hex: string) => rgb(hex);
    const P = {
      grass: col(C.grass),
      grassDark: col(C.grassDark),
      grassLight: col(C.grassLight),
      rim: col(C.grassRim),
      sand: col(C.sand),
      sandLight: col(C.sandLight),
      sandDark: col(C.sandDark),
      sandEdge: col(C.sandEdge),
      water: col(C.water),
      waterDeep: col(C.waterDeep),
      waterLight: col(C.waterLight),
      foam: col(C.foam),
      dirt: col(C.dirt),
      dirtDark: col(C.dirtDark),
      dirtDeep: col(C.dirtDeep),
      outline: col(C.outline),
      curb: col(C.curb),
      curbDark: col(C.curbDark),
      curbLine: col(C.curbLine),
      tuft: col(C.tuft),
    };
    const put = (x: number, y: number, p: [number, number, number]) => {
      if (x < 0 || y < 0 || x >= W || y >= H) return;
      const o = (y * W + x) * 4;
      d[o] = p[0];
      d[o + 1] = p[1];
      d[o + 2] = p[2];
      d[o + 3] = 255;
    };
    // Stream band rows.
    const w0 = 24;
    const w1 = H - 20;
    // Village plaza.
    const plazaHalf = PATH_HALF + 12;
    const pz0 = 28;
    const pz1 = H - 28;
    const cob = this.cobble;

    for (let y = 0; y < H; y++) {
      const edge = Math.min(y, H - 1 - y);
      const fade = clamp((edge - 4) / 10, 0, 1); // patches never touch chunk edges
      const xl = cx - PATH_HALF - FRINGE[y & 15];
      const xr = cx + PATH_HALF + FRINGE[(y + 6) & 15];
      for (let x = 0; x < W; x++) {
        let p = P.grass;
        const onPath = x >= xl && x <= xr;
        if (onPath) {
          const n = vnoise(x / 9, y / 6, seed + 3);
          p = P.sand;
          if ((n - 0.5) * fade > 0.2) p = P.sandLight;
          else if ((n - 0.5) * fade < -0.25) p = P.sandDark;
          if (x === xl || x === xr) p = P.sandEdge;
          if (hash2(x, y, seed + 9) < 0.012 * fade) p = P.sandDark;
        } else {
          const n = vnoise(x / 15, y / 10, seed);
          const m = (n - 0.5) * fade;
          if (m > 0.16) p = P.grassDark;
          else if (m < -0.19) p = P.grassLight;
          if (x === xl - 1 || x === xr + 1) p = P.rim;
        }
        if (kind === Seg.Village && y >= pz0 && y < pz1) {
          // Rounded cobbled plaza with a curb.
          const ax = Math.abs(x - cx + 0.5);
          const rr = 7;
          let inside = ax <= plazaHalf;
          let dEdge = plazaHalf - ax;
          const cy = y < pz0 + rr ? pz0 + rr : y >= pz1 - rr ? pz1 - 1 - rr : -1;
          if (cy >= 0 && ax > plazaHalf - rr) {
            const ddx = ax - (plazaHalf - rr);
            const ddy = y - cy;
            const dd = Math.sqrt(ddx * ddx + ddy * ddy);
            inside = dd <= rr;
            dEdge = rr - dd;
          } else {
            dEdge = Math.min(dEdge, y - pz0, pz1 - 1 - y);
          }
          if (inside) {
            if (dEdge < 1) p = P.curbLine;
            else if (dEdge < 3) p = y > (pz0 + pz1) / 2 ? P.curbDark : P.curb;
            else if (cob) {
              const tx = ((x % cob.width) + cob.width) % cob.width;
              const ty = y % cob.height;
              const o = (ty * cob.width + tx) * 4;
              p = [cob.data[o], cob.data[o + 1], cob.data[o + 2]];
            } else p = P.curb;
          } else if (dEdge > -2 && dEdge < 0 && !onPath) {
            p = P.grassDark; // the curb's shadow on the grass
          }
        }
        if (kind === Seg.Stream && y >= w0 - 1 && y <= w1) {
          if (y === w0 - 1) p = P.outline;
          else if (y < w0 + 3) p = y === w0 ? P.dirt : y === w0 + 1 ? P.dirtDark : P.dirtDeep;
          else if (y === w1) p = P.outline;
          else {
            // Water: darker under the far bank, wavy highlights, sparkles.
            p = y < w0 + 6 ? P.waterDeep : P.water;
            const wy = y - w0;
            const ph = frame * 3;
            if (wy > 6 && wy % 5 === 2) {
              const k = Math.floor((x + ph + (wy % 2) * 7 + Math.floor(wy / 5) * 13) / 11);
              const lx = (x + ph + (wy % 2) * 7 + Math.floor(wy / 5) * 13) % 11;
              if (lx < 4 && hash2(k, wy, seed) < 0.7) p = P.waterLight;
            }
            if (wy > 7 && hash2(x, y + frame * 3, seed + 1) < 0.006) p = P.foam;
            if (y === w1 - 1) p = P.foam; // foam line along the near bank
          }
        }
        put(x, y, p);
      }
    }
    g.putImageData(im, 0, 0);

    // Tufts, tiny flowers and pebbles (flat decoration baked into the chunk).
    const isPath = (x: number, y: number) => {
      const yy = ((y % 16) + 16) % 16;
      return (
        x >= cx - PATH_HALF - 3 - FRINGE[yy] && x <= cx + PATH_HALF + 3 + FRINGE[(yy + 6) & 15]
      );
    };
    const blocked = (x: number, y: number) => {
      if (kind === Seg.Stream && y > w0 - 8 && y < w1 + 6) return true;
      if (kind === Seg.Village && y > pz0 - 4 && y < pz1 + 4 && Math.abs(x - cx) < plazaHalf + 6)
        return true;
      return false;
    };
    const tufts = Math.round((W * H) / (variant === 1 ? 170 : 230));
    for (let i = 0; i < tufts; i++) {
      const x = Math.floor(rnd() * W);
      const y = 6 + Math.floor(rnd() * (H - 12));
      if (isPath(x, y) || isPath(x + 5, y) || blocked(x, y)) continue;
      const t = rnd();
      g.fillStyle = C.tuft;
      if (t < 0.55) {
        // Small "v v" tuft.
        g.fillRect(x, y, 1, 2);
        g.fillRect(x + 2, y - 1, 1, 3);
        g.fillRect(x + 4, y, 1, 2);
        g.fillRect(x + 1, y + 2, 3, 1);
      } else if (t < 0.8) {
        g.fillRect(x, y, 1, 1);
        g.fillRect(x + 1, y + 1, 1, 1);
        g.fillRect(x + 2, y, 1, 1);
      } else {
        g.fillStyle = C.tuftLight;
        g.fillRect(x, y, 2, 1);
        g.fillRect(x + 3, y + 1, 1, 1);
      }
    }
    // Tiny flowers.
    const flowers = Math.round((W * H) / (variant === 2 ? 260 : 700));
    for (let i = 0; i < flowers; i++) {
      const x = 2 + Math.floor(rnd() * (W - 4));
      const y = 6 + Math.floor(rnd() * (H - 12));
      if (isPath(x, y) || blocked(x, y)) continue;
      g.fillStyle = FLOWER_COLS[(rnd() * FLOWER_COLS.length) | 0];
      g.fillRect(x - 1, y, 3, 1);
      g.fillRect(x, y - 1, 1, 3);
      g.fillStyle = "#f8bd3a";
      g.fillRect(x, y, 1, 1);
    }
    // Pebbles on the path.
    const pebbles = Math.round(H / 7);
    for (let i = 0; i < pebbles; i++) {
      const x = cx - PATH_HALF + 6 + Math.floor(rnd() * (PATH_HALF * 2 - 12));
      const y = 4 + Math.floor(rnd() * (H - 8));
      if (blocked(x, y)) continue;
      g.fillStyle = rnd() < 0.5 ? C.pebble : C.pebbleGrey;
      g.fillRect(x, y, 2, 1);
      g.fillStyle = C.sandDark;
      g.fillRect(x, y + 1, 2, 1);
    }
    // Flower clumps and small sprites.
    const r = this.r;
    const decos = [
      r.flowers,
      r.flowers_pink,
      r.flowers_yellow,
      r.grass,
      r.mushrooms,
      r.leaves,
      r.grass,
    ];
    const nd = Math.round((W * H) / 4200) + (variant === 2 ? 4 : 0);
    for (let i = 0; i < nd; i++) {
      const s = decos[(rnd() * decos.length) | 0];
      const x = Math.floor(rnd() * (W - s.w));
      const y = 8 + Math.floor(rnd() * (H - 16 - s.h));
      let ok = true;
      for (let yy = y; yy < y + s.h && ok; yy += 3)
        if (
          isPath(x, yy) ||
          isPath(x + s.w, yy) ||
          blocked(x, yy) ||
          blocked(x + s.w, yy) ||
          blocked(x, y + s.h)
        )
          ok = false;
      if (!ok) continue;
      g.drawImage(this.atlas, s.x, s.y, s.w, s.h, x, y, s.w, s.h);
    }

    if (kind === Seg.Stream) this.paintBridge(g, W, w0, w1, rnd);
    return c;
  }

  private paintBridge(
    g: CanvasRenderingContext2D,
    W: number,
    w0: number,
    w1: number,
    rnd: () => number,
  ) {
    const cx = W >> 1;
    const x0 = cx - PATH_HALF - 4;
    const x1 = cx + PATH_HALF + 4;
    const y0 = w0 - 6;
    const y1 = w1 + 5;
    // Lily pads and stones in the water, away from the bridge.
    const lily = this.r.lily;
    const rr = seeded(99);
    for (let i = 0; i < Math.round(W / 50); i++) {
      const left = rr() < 0.5;
      const span = x0 - 10 - lily.w;
      if (span < 4) break;
      const x = left ? 4 + Math.floor(rr() * span) : x1 + 6 + Math.floor(rr() * span);
      const y = w0 + 6 + Math.floor(rr() * (w1 - w0 - 8 - lily.h));
      g.drawImage(this.atlas, lily.x, lily.y, lily.w, lily.h, x, y, lily.w, lily.h);
    }
    // Shadow of the bridge on the water.
    g.fillStyle = C.waterDeep;
    g.fillRect(x0 - 3, w0 + 3, 3, w1 - w0 - 3);
    g.fillRect(x1 + 1, w0 + 3, 4, w1 - w0 - 3);
    // Deck: planks across the travel direction.
    g.fillStyle = C.outline;
    g.fillRect(x0, y0, x1 - x0 + 1, y1 - y0 + 1);
    for (let y = y0 + 1; y < y1; y += 4) {
      g.fillStyle = ((y - y0) >> 2) % 2 ? C.plank : C.plankDark;
      g.fillRect(x0 + 1, y, x1 - x0 - 1, 3);
      g.fillStyle = C.plankLight;
      g.fillRect(x0 + 1 + Math.floor(rnd() * 20), y, 6 + Math.floor(rnd() * 10), 1);
      g.fillStyle = C.dirtDeep;
      g.fillRect(x0 + 1, y + 3, x1 - x0 - 1, 1);
      // nails
      g.fillStyle = C.outline;
      g.fillRect(x0 + 5, y + 1, 1, 1);
      g.fillRect(x1 - 5, y + 1, 1, 1);
    }
    // Rails with posts on both sides.
    for (const rx of [x0 - 2, x1 - 1]) {
      g.fillStyle = C.outline;
      g.fillRect(rx - 1, y0 - 2, 5, y1 - y0 + 5);
      g.fillStyle = C.dirtDark;
      g.fillRect(rx, y0 - 1, 3, y1 - y0 + 3);
      g.fillStyle = C.plankLight;
      g.fillRect(rx, y0 - 1, 1, y1 - y0 + 3);
      for (const py of [y0 - 3, Math.round((y0 + y1) / 2) - 2, y1 - 2]) {
        g.fillStyle = C.outline;
        g.fillRect(rx - 2, py, 7, 7);
        g.fillStyle = C.dirtDeep;
        g.fillRect(rx - 1, py + 1, 5, 5);
        g.fillStyle = C.plankLight;
        g.fillRect(rx - 1, py + 1, 5, 2);
      }
    }
  }

  // ----- Rendering -----

  private segCanvas(s: Segment): HTMLCanvasElement | null {
    if (s.kind === Seg.Stream) return this.streamC[(this.fxTime * 2.5) & 1] ?? null;
    if (s.kind === Seg.Village) return this.villageC;
    return this.meadowC[s.variant] ?? null;
  }

  /** Screen row of a track position's ground contact (before the crest). */
  private rowOf(pos: number) {
    return this.FY - (Math.round(pos * PXU) - this.scrollPx);
  }

  /** How far a thing at ground row `row` is sunk behind the crest, in px. */
  private sinkOf(row: number) {
    return row < this.HZ ? Math.round((this.HZ - row) * SINK) : 0;
  }

  /** Rows at or below `clip` stay hidden (the meadow crest in front). */
  private clip = 1e9;

  private drawSpr(s: Rect, x: number, y: number, flip: boolean) {
    const h = Math.min(s.h, this.clip - y);
    if (h <= 0) return;
    if (flip) this.g.drawImage(this.flipped, this.atlasW - s.x - s.w, s.y, s.w, h, x, y, s.w, h);
    else this.g.drawImage(this.atlas, s.x, s.y, s.w, h, x, y, s.w, h);
  }

  private drawShadow(cx: number, base: number, w: number) {
    const sh = this.shadows[Math.min(80, Math.max(4, w))];
    this.g.drawImage(sh, Math.round(cx - sh.width / 2), Math.round(base - sh.height / 2 - 1));
  }

  /** Draws a horizontally tiling layer scrolled by `off` px. */
  private tile(c: HTMLCanvasElement, y: number, off: number) {
    const w = c.width;
    const x0 = -((((Math.round(off) % w) + w) % w));
    this.g.drawImage(c, x0, y);
    if (x0 + w < this.LW) this.g.drawImage(c, x0 + w, y);
  }

  /** Sort key: the ground row; raised things passing over David draw after him. */
  private keyOf(e: Ent) {
    const y = this.rowOf(e.pos);
    // Beams draw over David a few rows early so he visibly ducks *under* them.
    if (e.kind === Kind.Duck) return y + 8;
    return e.kind === Kind.Gate ? y + 0.75 : y;
  }

  private render() {
    const g = this.g;
    const LW = this.LW;
    const LH = this.LH;
    const HZ = this.HZ;
    const cam = this.camX;
    this.scrollPx = Math.round(this.dist * PXU);
    g.imageSmoothingEnabled = false;
    g.globalAlpha = 1;
    this.clip = 1e9;

    // Ground chunks, from the crest down.
    g.fillStyle = C.grass;
    g.fillRect(0, HZ, LW, LH - HZ);
    const gx = this.CX - (this.GW >> 1) - cam;
    for (let i = 0; i < SEGS; i++) {
      const s = this.segs[i];
      if (s.start < -1e8) continue;
      const bottom = this.rowOf(s.start);
      const top = bottom - s.len * PXU;
      if (bottom <= HZ || top > LH) continue;
      const c = this.segCanvas(s);
      if (!c) continue;
      if (top >= HZ) g.drawImage(c, gx, top);
      else {
        const cut = HZ - top;
        g.drawImage(c, 0, cut, c.width, c.height - cut, gx, HZ, c.width, c.height - cut);
      }
    }

    // Backdrop above the horizon: each layer slides at its own rate.
    const bd = this.backdrop;
    if (bd) {
      const t = this.fxTime;
      g.drawImage(bd.sky, 0, 0);
      this.tile(bd.clouds, bd.cloudsY, t * 2.2 + cam * 0.08);
      this.tile(bd.far, bd.farY, t * 0.35 + cam * 0.18 + 40);
      this.tile(bd.mid, bd.midY, t * 0.7 + cam * 0.4 + 90);
      this.tile(bd.wood, bd.woodY, cam * 0.7 + 30);
    }
    // The meadow crest: a bright rim right under the dark treeline.
    g.fillStyle = C.grassRim;
    g.fillRect(0, HZ, LW, 1);
    g.fillStyle = C.sandLight;
    g.fillRect(this.CX - PATH_HALF - cam, HZ, PATH_HALF * 2 + 1, 1);

    // Collect and sort visible entities by ground row.
    let n = 0;
    for (let i = 0; i < ENT_POOL; i++) {
      const e = this.ents[i];
      if (!e.active) continue;
      const y = this.rowOf(e.pos);
      if (this.sinkOf(y) >= e.spr.h + e.lift * LIFT || y - e.spr.h - 40 > LH) continue;
      this.drawList[n++] = e;
    }
    for (let i = 1; i < n; i++) {
      const e = this.drawList[i];
      const k = this.keyOf(e);
      let j = i - 1;
      while (j >= 0 && this.keyOf(this.drawList[j]) > k) {
        this.drawList[j + 1] = this.drawList[j];
        j--;
      }
      this.drawList[j + 1] = e;
    }
    this.drawN = n;

    // Ground shadows first so nothing stands on another thing's shadow.
    for (let i = 0; i < n; i++) {
      const e = this.drawList[i];
      const base = this.rowOf(e.pos);
      if (base < HZ + 3) continue;
      const cx = this.entX(e);
      if (e.kind === Kind.Duck) {
        g.drawImage(this.beamShade, cx - ((LANE_W - 2) >> 1), base - 10);
      } else if (e.shadow > 0) this.drawShadow(cx, base, e.shadow);
    }
    // David's shadow stays on the ground and shrinks as he rises.
    const davidLift = Math.round(this.py * LIFT);
    const dx = this.playerX();
    this.drawShadow(dx, this.FY, 24 - Math.round(davidLift * 0.3));

    const airborne = this.py > 0.15;
    const davidKey = airborne ? this.FY + 40 : this.FY + 0.5;
    let davidDrawn = false;
    for (let i = 0; i < n; i++) {
      const e = this.drawList[i];
      if (!davidDrawn && this.keyOf(e) > davidKey) {
        this.drawDavid(dx, davidLift);
        davidDrawn = true;
      }
      this.drawEnt(e);
    }
    this.clip = 1e9;
    if (!davidDrawn) this.drawDavid(dx, davidLift);

    // Sling stone.
    if (this.stoneActive) {
      const sx = Math.round(this.CX + this.stoneX * LANE_W - cam);
      const sy = Math.round(this.FY - 40 - this.stoneZ * PXU);
      if (sy > HZ + 2) {
        g.fillStyle = C.outline;
        g.fillRect(sx - 2, sy - 1, 5, 4);
        g.fillRect(sx - 1, sy - 2, 3, 6);
        g.fillStyle = C.stone;
        g.fillRect(sx - 1, sy - 1, 3, 3);
        g.fillStyle = C.stoneLight;
        g.fillRect(sx - 1, sy - 1, 1, 1);
        g.fillStyle = "rgba(255,250,240,0.6)";
        g.fillRect(sx, sy + 4, 1, 5);
      }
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
      if (Math.sin(l.ph * 1.7) > 0) g.fillRect(x, y, 2, 1);
      else g.fillRect(x, y, 1, 2);
    }
    const mr = this.r.manna;
    for (let i = 0; i < FLYERS; i++) {
      const f = this.flyers[i];
      if (!f.active) continue;
      this.drawSpr(
        mr,
        Math.round(this.flyerX(f, f.t) - mr.w / 2),
        Math.round(this.flyerY(f, f.t) - mr.h / 2),
        false,
      );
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

    // Crisp gate texts on top (cropped while the gate is still behind the crest).
    for (let i = 0; i < this.drawN; i++) {
      const e = this.drawList[i];
      if (e.kind !== Kind.Gate) continue;
      const fade = e.resolved && e.hit ? Math.max(0, 1 - e.t / 0.45) : 1;
      if (fade <= 0) continue;
      const row = this.rowOf(e.pos);
      const bx = this.entX(e) - (BOARD_W >> 1) + 2;
      const sk = this.sinkOf(row);
      const by = (sk > 0 ? this.HZ + sk : row) - e.spr.h + 1 + BOARD_TOP + 2;
      const lab = this.labels[e.slot];
      const vis = row < HZ ? Math.min(lab.height, (HZ - by) * S) : lab.height;
      if (vis <= 0) continue;
      ctx.globalAlpha = fade;
      ctx.drawImage(lab, 0, 0, lab.width, vis, ox + bx * S, oy + by * S, lab.width, vis);
    }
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

  private entX(e: Ent) {
    if (e.kind === Kind.Prop) return Math.round(this.CX + e.x + e.fx - this.camX);
    return Math.round(this.CX + e.x * LANE_W + e.fx - this.camX);
  }

  private drawEnt(e: Ent) {
    const g = this.g;
    const row = this.rowOf(e.pos);
    // Beyond the crest: sunk behind it and cropped at the horizon row.
    const sink = this.sinkOf(row);
    this.clip = sink > 0 ? this.HZ : 1e9;
    const base = sink > 0 ? this.HZ + sink : row;
    const cx = this.entX(e);
    let spr = e.spr;
    let y = base - spr.h + 1;
    switch (e.kind) {
      case Kind.Manna: {
        const bob = Math.sin(this.fxTime * 5 + e.phase) > 0 ? 1 : 0;
        y = base - spr.h - Math.round(e.lift * LIFT) - bob + 2;
        this.drawSpr(spr, cx - (spr.w >> 1), y, false);
        // Twinkle.
        if (sink === 0 && (this.fxTime * 3 + e.phase) % 2 < 0.25) {
          g.fillStyle = C.creamLight;
          g.fillRect(cx + 4, y + 1, 1, 1);
          g.fillRect(cx + 3, y + 2, 3, 1);
          g.fillRect(cx + 4, y + 3, 1, 1);
        }
        return;
      }
      case Kind.Gate: {
        const lit = e.resolved && !e.hit;
        const fade = e.resolved && e.hit ? Math.max(0.35, 1 - e.t / 0.6) : 1;
        g.globalAlpha = fade;
        this.drawSpr(spr, cx - (spr.w >> 1), y, false);
        const bx = cx - (BOARD_W >> 1);
        const by = y + BOARD_TOP;
        const board = this.boards[lit ? 1 : e.resolved ? 2 : 0];
        const bh = Math.min(board.height, this.clip - by);
        if (bh > 0) {
          // Ropes from the beam.
          g.fillStyle = C.pebbleGrey;
          g.fillRect(bx + 7, by - 3, 1, 3);
          g.fillRect(bx + BOARD_W - 8, by - 3, 1, 3);
          g.drawImage(board, 0, 0, board.width, bh, bx, by, board.width, bh);
        }
        g.globalAlpha = 1;
        if (lit && e.t < 1.2) {
          // Golden sparkle around the right gate.
          const k = Math.floor(e.t * 10);
          const sp = this.r.sparkle;
          if (k % 2 === 0) this.drawSpr(sp, bx - 5, by - 7, false);
          if (k % 3 === 0) this.drawSpr(sp, bx + BOARD_W - 6, by + 8, false);
          if (k % 4 === 1) this.drawSpr(sp, bx + (BOARD_W >> 1) - 5, by - 12, false);
        }
        return;
      }
      default:
        break;
    }
    if (e.sheep) {
      if (e.flee !== 0) {
        // Bolting: face the run direction and hop.
        spr = e.flee < 0 ? this.r.sheep_l : this.r.sheep_r;
        y = base - spr.h + 1 - (Math.abs(Math.sin(this.fxTime * 18 + e.phase)) > 0.5 ? 3 : 0);
        this.drawSpr(spr, cx - (spr.w >> 1), y, false);
        return;
      }
      // Idle bob (grazing sheep nod).
      if (Math.sin(this.fxTime * 2.2 + e.phase) > 0) y += 1;
    }
    this.drawSpr(spr, cx - (spr.w >> 1), y, e.flip);
  }

  private drawDavid(x: number, lift: number) {
    this.clip = 1e9;
    if (
      this.invuln > 0 &&
      this.hitAnim <= 0 &&
      this.dying <= 0 &&
      Math.floor(this.fxTime * 14) % 2 === 1
    )
      return;
    let f: number;
    if (this.hitAnim > 0 || this.dying > 0) f = DF.hit;
    else if (this.py > 0.001) f = this.pvy > JUMP_V * 0.25 ? DF.jumpUp : DF.jumpFall;
    else if (this.slide > 0) f = DF.duck + (Math.floor(this.fxTime * 8) & 1);
    else if (this.landSquash > 0.04) f = DF.land;
    else f = this.runFrame();
    if (!this.started) f = this.runFrame();
    this.g.drawImage(
      this.davidC,
      f * DAVID_FW,
      0,
      DAVID_FW,
      DAVID_FH,
      x - (DAVID_FW >> 1),
      this.FY - DAVID_FOOT - lift,
      DAVID_FW,
      DAVID_FH,
    );
  }
}
