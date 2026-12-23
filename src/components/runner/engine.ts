// Canvas engine of the vertical runner prototype: David runs up the Exodus
// road, dodges rocks, beams and carts, collects manna and answers trivia by
// running through one of three gates.
//
// The world is a straight road along +z. `dist` is how far David has run;
// every entity stores its absolute track position `pos`, so its distance
// ahead of David is `pos - dist`. Lanes sit at x = -1, 0, 1 (world units).
// Rendering is a simple pinhole projection from a camera behind and above
// David; the road is drawn as horizontal texture strips (pseudo-3D).
//
// Everything that lives inside the frame loop is preallocated (entity,
// particle and label pools) so the loop does not allocate.

import type { GameQuestion, Language } from "@/components/game/questionBank";
import type { AnswerRecord } from "@/components/game/runLog";
import { isRtl } from "@/components/game/bibleRefs";
import { sfx } from "@/lib/sfx";
import { RunnerQuestionFeed } from "./runnerQuestions";
import type { RunnerImages } from "./runnerAssets";

// ----- Tuning -----
const Z_SPAWN = 42; // how far ahead things appear (world units)
const CAM_D = 2.6; // camera distance behind David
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

const enum Kind {
  Rock,
  Beam,
  Cart,
  Manna,
  Gate,
  Prop,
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
  img: HTMLImageElement | null;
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
  color: string;
}

export interface RunnerHud {
  lives: number;
  score: number;
  manna: number;
  multiplier: number;
  /** Sling charge, 0..1 (1 = ready). */
  sling: number;
  distance: number;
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
  private G = 0; // ground projection constant: y = hy + G / (z + CAM_D)
  private FX = 0; // horizontal projection constant: px per unit = FX / (z + CAM_D)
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

  // Effects
  private shake = 0;
  private redFlash = 0;
  private goldFlash = 0;
  private lastCoinSfx = 0;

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
  private labels: HTMLCanvasElement[] = [];

  // Spawning
  private spawnCursor = 0;
  private propCursor = 0;

  // Pools
  private ents: Ent[] = [];
  private drawList: Ent[] = [];
  private parts: Particle[] = [];

  // HUD throttling
  private hudTimer = 0;
  private hudLast: RunnerHud = {
    lives: -1,
    score: -1,
    manna: -1,
    multiplier: -1,
    sling: -1,
    distance: -1,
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
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D is not available");
    this.ctx = ctx;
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
        img: null,
        flip: false,
        resolved: false,
        hit: false,
        slot: 0,
        t: 0,
      });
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
        color: GOLD[0],
      });
    }
    for (let i = 0; i < 3; i++) {
      const c = document.createElement("canvas");
      c.width = 420;
      c.height = 132;
      this.labels.push(c);
    }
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

  private get canAct() {
    return this.started && !this.paused && !this.over && this.dying <= 0;
  }

  moveLeft() {
    if (!this.canAct) return;
    if (this.lane > 0) this.lane -= 1;
  }

  moveRight() {
    if (!this.canAct) return;
    if (this.lane < 2) this.lane += 1;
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
    this.G = (h * FEET - this.hy) * CAM_D;
    this.FX = w * LANE_PX * CAM_D;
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
    this.shake = 0;
    this.redFlash = 0;
    this.goldFlash = 0;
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
    this.update(dt);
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
    } else if (k === "ArrowUp" || c === "KeyW") {
      if (!e.repeat) this.jump();
    } else if (k === "ArrowDown" || c === "KeyS") {
      if (!e.repeat) this.slideDown();
    } else if (c === "Space" || c === "KeyE") {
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
        this.spawnDust(4);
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
      l.distance === d
    )
      return;
    l.score = s;
    l.lives = this.lives;
    l.manna = this.manna;
    l.multiplier = this.multiplier;
    l.sling = sl;
    l.distance = d;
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
        e.img = this.img.gate;
        e.w = 1.0;
        e.h =
          ((e.w * (this.img.gate.naturalHeight || 1)) / (this.img.gate.naturalWidth || 1)) * 1.45;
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
      this.burst(
        this.cx + (this.px * this.FX) / CAM_D,
        this.H * FEET - (DAVID_H * 0.6 * this.FX) / CAM_D,
        46,
        GOLD,
        1,
      );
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
    if (!fromGate) sfx.playPenalty();
    this.burst(
      this.cx + (this.px * this.FX) / CAM_D,
      this.H * FEET - (0.5 * this.FX) / CAM_D,
      16,
      REDS,
      0.6,
    );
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
      e.img = null;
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
      e.img = this.img.rock;
      e.w = 0.86;
    } else if (kind === Kind.Beam) {
      e.img = this.img.beam;
      e.w = 1.02;
      e.h = 1.05;
    } else {
      e.img = this.img.cart;
      e.w = 0.96;
    }
  }

  private mannaLine(pos: number, lane: number, count: number) {
    for (let i = 0; i < count; i++) {
      const e = this.alloc(Kind.Manna, pos + i * 1.5, lane - 1);
      if (!e) return;
      e.img = this.img.manna;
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
      e.img = this.img.manna;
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

  private fillProps() {
    const horizon = this.dist + Z_SPAWN + 4;
    while (this.propCursor < horizon) {
      const at = this.propCursor;
      for (let side = -1; side <= 1; side += 2) {
        if (Math.random() < 0.3) continue;
        const r = Math.random();
        const e = this.alloc(Kind.Prop, at + rand(0, 2), 0);
        if (!e) break;
        e.flip = Math.random() < 0.5;
        if (r < 0.5) {
          e.img = this.img.palm;
          e.w = rand(1.1, 1.5);
          e.x = side * rand(2.3, 3.4);
        } else if (r < 0.82) {
          e.img = this.img.dune;
          e.w = rand(1.6, 2.4);
          e.x = side * rand(2.6, 3.8);
        } else {
          e.img = this.img.pyramid;
          e.w = rand(2.6, 3.6);
          e.x = side * rand(4.2, 5.6);
        }
      }
      this.propCursor = at + rand(3.2, 6);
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
            const sx = this.cx + (e.x * this.FX) / CAM_D;
            const sy = this.H * FEET - (e.y * this.FX) / CAM_D;
            this.burst(sx, sy, 6, GOLD, 0.35);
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
        const k = this.FX / (tz + CAM_D);
        const sx = this.cx + t.x * k;
        const sy = this.hy + this.G / (tz + CAM_D) - 0.4 * k;
        this.burst(sx, sy, 22, SHARDS, Math.max(0.35, k / (this.FX / CAM_D)));
        this.burst(sx, sy, 8, DUST, 0.5);
        this.score += 30;
        sfx.playBonus();
      }
    } else if (this.stoneZ > Z_SPAWN) {
      this.stoneActive = false;
    }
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
    color: string,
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
      p.color = color;
      return;
    }
  }

  private burst(x: number, y: number, n: number, palette: readonly string[], scale: number) {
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
        pick(palette),
      );
    }
  }

  private spawnDust(n: number) {
    const s = this.W / 400;
    const x = this.cx + (this.px * this.FX) / CAM_D;
    const y = this.H * FEET;
    for (let i = 0; i < n; i++) {
      this.spawnParticle(
        x + rand(-14, 14) * s,
        y,
        rand(-70, 70) * s,
        rand(-60, -10) * s,
        90 * s,
        rand(0.3, 0.55),
        rand(3, 7) * s,
        pick(DUST),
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

  // ----- Labels -----

  private drawLabel(i: number, text: string) {
    const c = this.labels[i];
    const g = c.getContext("2d");
    if (!g) return;
    const w = c.width;
    const h = c.height;
    g.clearRect(0, 0, w, h);
    const r = 30;
    g.beginPath();
    g.moveTo(r + 4, 4);
    g.arcTo(w - 4, 4, w - 4, h - 4, r);
    g.arcTo(w - 4, h - 4, 4, h - 4, r);
    g.arcTo(4, h - 4, 4, 4, r);
    g.arcTo(4, 4, w - 4, 4, r);
    g.closePath();
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, "#fff6da");
    grad.addColorStop(1, "#f1d596");
    g.fillStyle = grad;
    g.fill();
    g.lineWidth = 7;
    g.strokeStyle = "#7a4a1c";
    g.stroke();
    g.fillStyle = "#3a220c";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.direction = isRtl(this.lang) ? "rtl" : "ltr";
    let size = 76;
    const font = (px: number) =>
      `800 ${px}px system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", sans-serif`;
    g.font = font(size);
    while (size > 26 && g.measureText(text).width > w - 44) {
      size -= 4;
      g.font = font(size);
    }
    g.fillText(text, w / 2, h / 2 + 3, w - 40);
  }

  // ----- Render -----

  private render() {
    const ctx = this.ctx;
    const { W, H, dpr } = this;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
    if (this.shake > 0) {
      ctx.translate((Math.random() - 0.5) * this.shake, (Math.random() - 0.5) * this.shake);
    }
    this.drawSky();
    this.drawGround();
    this.drawWorld();
    this.drawParticles();

    if (this.goldFlash > 0) {
      ctx.globalAlpha = this.goldFlash * 0.55;
      ctx.fillStyle = "#ffd75e";
      ctx.fillRect(0, 0, W, H);
    }
    if (this.redFlash > 0) {
      ctx.globalAlpha = this.redFlash * 0.6;
      ctx.fillStyle = "#c0281c";
      ctx.fillRect(0, 0, W, H);
    }
    ctx.globalAlpha = 1;
  }

  private drawSky() {
    const ctx = this.ctx;
    const sky = this.img.sky;
    const iw = sky.naturalWidth || 1;
    const ih = sky.naturalHeight || 1;
    const horizonFrac = 0.86; // where the horizon sits inside the backdrop
    const scale = Math.max((this.W * 1.12) / iw, (this.hy + 4) / (ih * horizonFrac));
    const dw = iw * scale;
    const dh = ih * scale;
    const x = (this.W - dw) / 2 - this.px * this.W * 0.03;
    ctx.drawImage(sky, x, this.hy + 2 - dh * horizonFrac, dw, dh);
  }

  private drawGround() {
    const ctx = this.ctx;
    const { W, H, hy, G, FX, cx } = this;
    // Sand beyond the road.
    const sand = ctx.createLinearGradient(0, hy, 0, H);
    sand.addColorStop(0, "#f3d79f");
    sand.addColorStop(1, "#d9a35c");
    ctx.fillStyle = sand;
    ctx.fillRect(0, hy, W, H - hy);

    // Road: one texture row per strip, scaled to the road width at that depth.
    const road = this.img.road;
    const tw = road.naturalWidth || 1;
    const th = road.naturalHeight || 1;
    const texPerUnit = tw / (ROAD_HALF * 2);
    const stripH = 2;
    for (let y = hy + 1; y < H; y += stripH) {
      const zc = G / (y - hy + stripH * 0.5); // z + CAM_D
      const half = (ROAD_HALF * FX) / zc;
      let v = ((zc - CAM_D + this.dist) * texPerUnit) % th;
      if (v < 0) v += th;
      // Texture rows increase downwards while z increases upwards.
      const row = th - 1 - (v | 0);
      ctx.drawImage(road, 0, row, tw, 1, cx - half, y, half * 2, stripH + 0.6);
    }

    // Curbs and lane lines converge on the vanishing point (cx, hy).
    const bottomZc = G / (H - hy);
    const k = FX / bottomZc;
    ctx.fillStyle = "rgba(120, 72, 30, 0.55)";
    for (let s = -1; s <= 1; s += 2) {
      ctx.beginPath();
      ctx.moveTo(cx, hy);
      ctx.lineTo(cx + s * ROAD_HALF * k, H);
      ctx.lineTo(cx + s * (ROAD_HALF + 0.1) * k, H);
      ctx.closePath();
      ctx.fill();
    }
    ctx.strokeStyle = "rgba(255, 245, 215, 0.35)";
    ctx.lineWidth = Math.max(1.5, W * 0.006);
    ctx.beginPath();
    for (let s = -1; s <= 1; s += 2) {
      ctx.moveTo(cx, hy);
      ctx.lineTo(cx + s * 0.5 * k, H);
    }
    ctx.stroke();

    // Heat haze at the horizon hides the pop-in.
    const haze = ctx.createLinearGradient(0, hy - 6, 0, hy + H * 0.1);
    haze.addColorStop(0, "rgba(255, 228, 184, 0.95)");
    haze.addColorStop(1, "rgba(255, 228, 184, 0)");
    ctx.fillStyle = haze;
    ctx.fillRect(0, hy - 6, W, H * 0.1 + 6);
  }

  private sortByDepth = (a: Ent, b: Ent) => b.pos - a.pos;

  private drawWorld() {
    const list = this.drawList;
    list.length = 0;
    for (let i = 0; i < ENT_POOL; i++) {
      const e = this.ents[i];
      if (e.active && e.pos - this.dist < Z_SPAWN + 4) list.push(e);
    }
    list.sort(this.sortByDepth);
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
    const img = e.img;
    if (!img) return;
    const zc = z + CAM_D;
    if (zc < 0.35) return;
    const ctx = this.ctx;
    const k = this.FX / zc;
    const sx = this.cx + e.x * k;
    const groundY = this.hy + this.G / zc;
    const w = e.w * k;
    const aspect = (img.naturalHeight || 1) / (img.naturalWidth || 1);
    const h = (e.h > 0 ? e.h : e.w * aspect) * k;
    let alpha = clamp((Z_SPAWN - z) / 8, 0, 1);
    if (z < 0) alpha *= clamp(1 + z / 1.6, 0, 1);
    if (e.hit) alpha *= e.kind === Kind.Gate ? clamp(1 - e.t * 2.5, 0, 1) : 0.45;
    if (alpha <= 0.01) return;
    ctx.globalAlpha = alpha;

    if (e.kind === Kind.Manna) {
      const bob = Math.sin(this.time * 5 + e.pos) * 0.06;
      const spin = 0.75 + 0.25 * Math.cos(this.time * 4 + e.pos * 0.7);
      const y = groundY - (e.y + bob) * k;
      ctx.drawImage(img, sx - (w * spin) / 2, y - h / 2, w * spin, h);
      ctx.globalAlpha = 1;
      return;
    }

    // Soft contact shadow.
    if (e.kind !== Kind.Prop) {
      ctx.globalAlpha = alpha * 0.25;
      ctx.fillStyle = "#5a3412";
      ctx.beginPath();
      ctx.ellipse(sx, groundY, w * 0.48, w * 0.09, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = alpha;
    }

    if (e.flip) {
      ctx.save();
      ctx.translate(sx, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(img, -w / 2, groundY - h, w, h);
      ctx.restore();
    } else {
      ctx.drawImage(img, sx - w / 2, groundY - h, w, h);
    }

    if (e.kind === Kind.Gate) {
      if (e.resolved && !e.hit) {
        // Right answer: golden glow that swells and fades.
        const g = clamp(1 - e.t * 1.6, 0, 1);
        if (g > 0) {
          ctx.globalAlpha = g * 0.6;
          ctx.fillStyle = "#ffd75e";
          ctx.fillRect(sx - w / 2, groundY - h, w, h);
        }
      }
      const label = this.labels[e.slot];
      const lw = w * 1.02;
      const lh = (lw * label.height) / label.width;
      ctx.globalAlpha = alpha;
      ctx.drawImage(label, sx - lw / 2, groundY - h * 0.8, lw, lh);
    }
    ctx.globalAlpha = 1;
  }

  private drawStone() {
    if (!this.stoneActive) return;
    const ctx = this.ctx;
    const zc = this.stoneZ + CAM_D;
    const k = this.FX / zc;
    const sx = this.cx + this.stoneX * k;
    const sy = this.hy + this.G / zc - 0.75 * k;
    const r = Math.max(2, 0.09 * k);
    ctx.globalAlpha = 0.35;
    ctx.fillStyle = "#fff3d0";
    ctx.beginPath();
    ctx.arc(sx, sy + r * 1.6, r * 0.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.fillStyle = "#6b5a49";
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  private drawPlayer() {
    const ctx = this.ctx;
    const img = this.img.david;
    const k = this.FX / CAM_D;
    const sx = this.cx + this.px * k;
    const groundY = this.H * FEET;
    const aspect = (img.naturalWidth || 1) / (img.naturalHeight || 1);
    const h = DAVID_H * k;
    const w = h * aspect;

    // Shadow shrinks as he rises.
    const lift = clamp(1 - this.py / (JUMP_H * 1.6), 0.35, 1);
    ctx.globalAlpha = 0.3 * lift;
    ctx.fillStyle = "#5a3412";
    ctx.beginPath();
    ctx.ellipse(sx, groundY, w * 0.42 * lift, w * 0.1 * lift, 0, 0, Math.PI * 2);
    ctx.fill();

    // Procedural animation: run bob and squash/stretch, lean into lane
    // changes, stretch in the air, squash on landing and while sliding.
    let scaleX = 1;
    let scaleY = 1;
    let bob = 0;
    let rot = this.lean;
    const airborne = this.py > 0.001;
    const running = this.started && !this.over && this.dying <= 0;
    if (airborne) {
      const st = clamp(this.pvy / JUMP_V, -1, 1) * 0.08;
      scaleY = 1 + st;
      scaleX = 1 - st * 0.6;
    } else if (this.slide > 0) {
      scaleY = 0.58;
      scaleX = 1.16;
      rot += Math.sin(this.phase * 2) * 0.02;
    } else if (running) {
      const s = Math.sin(this.phase * 2);
      bob = Math.abs(Math.sin(this.phase)) * 0.06;
      scaleY = 1 + s * 0.035;
      scaleX = 1 - s * 0.025;
      rot += Math.sin(this.phase) * 0.045; // weight shifts foot to foot
    }
    if (this.landSquash > 0) {
      const q = this.landSquash / 0.16;
      scaleY *= 1 - 0.14 * q;
      scaleX *= 1 + 0.1 * q;
    }
    if (this.dying > 0) {
      rot += (0.9 - this.dying) * 0.6;
      scaleY *= 0.85;
    }

    let alpha = 1;
    if (this.invuln > 0 && ((this.invuln * 12) | 0) % 2 === 0) alpha = 0.35;
    ctx.globalAlpha = alpha;
    ctx.save();
    ctx.translate(sx, groundY - (this.py + bob) * k);
    ctx.rotate(rot);
    ctx.scale(scaleX, scaleY);
    ctx.drawImage(img, -w / 2, -h, w, h);
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  private drawParticles() {
    const ctx = this.ctx;
    for (let i = 0; i < PARTICLE_POOL; i++) {
      const p = this.parts[i];
      if (!p.active) continue;
      const a = p.life / p.max;
      ctx.globalAlpha = a;
      ctx.fillStyle = p.color;
      const s = p.size * (0.5 + a * 0.5);
      ctx.fillRect(p.x - s / 2, p.y - s / 2, s, s);
    }
    ctx.globalAlpha = 1;
  }
}
