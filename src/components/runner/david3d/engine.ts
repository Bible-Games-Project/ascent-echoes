// three.js engine of the 3D David map: the same game as the pixel runner
// (engine.ts one folder up: lanes, jump/duck physics, obstacles, manna,
// answer gates, scoring and the question flow are ported rule for rule), seen
// from behind and above David in a low-poly golden-hour meadow.
//
// Gameplay works in world units along the track, exactly like the pixel
// engine: `dist` is how far David has run and every entity has an absolute
// track position `pos`. David stays at the origin; scrolling things live in
// `world.track`, a group placed at z = dist, so an entity at track position
// `pos` sits at z = -pos inside it. Lanes are at x = -1, 0, 1 (times LANE).
//
// The frame loop does not allocate: entities, obstacle meshes, manna
// instances, particles and flyers are pooled; sign textures are redrawn into
// three fixed canvases.

import {
  ACESFilmicToneMapping,
  type Object3D,
  Color,
  DirectionalLight,
  Fog,
  HemisphereLight,
  IcosahedronGeometry,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  PCFShadowMap,
  PerspectiveCamera,
  Quaternion,
  Scene,
  SRGBColorSpace,
  CanvasTexture,
  Vector3,
  WebGLRenderer,
  DynamicDrawUsage,
  type BufferGeometry,
  type Material,
} from "three";
import type { GameQuestion, Language } from "@/components/game/questionBank";
import type { AnswerRecord } from "@/components/game/runLog";
import { isRtl } from "@/components/game/bibleRefs";
import { sfx } from "@/lib/sfx";
import { readingDelay, type RunnerCallbacks, type RunnerHud } from "../engine";
import { RunnerQuestionFeed } from "../runnerQuestions";
import { PIXEL_FONT_STACK } from "../runnerAssets";
import type { David3DAssets } from "./assets";
import { David, type DavidPose } from "./david";
import { Debris, Door, DoorKit, DOOR_H, SIGN_H, SIGN_W } from "./doors";
import { Particles } from "./fx";
import { beamGeo, boughGeo, haystackGeo, LANE, mannaGeo, sheepGeo } from "./models";
import { P } from "./palette";
import { BEHIND, BEHIND_TITLE, World } from "./world";

// ----- Gameplay tuning (identical to the pixel runner) -----
const SPEED_START = 12;
const SPEED_MAX = 24;
const SPEED_GAIN = 0.05;
const JUMP_H = 1.2;
const JUMP_T = 0.62;
const GRAVITY = (8 * JUMP_H) / (JUMP_T * JUMP_T);
const JUMP_V = (4 * JUMP_H) / JUMP_T;
const SLIDE_T = 0.62;
const LANE_SNAP = 26;
const INVULN_T = 1.6;
const START_LIVES = 3;
const SLING_COOLDOWN = 15;
const STONE_SPEED = 70;
const Q_INTERVAL_MIN = 12;
const Q_INTERVAL_MAX = 15;
const Q_FIRST = 6;
const Q_MIN_AFTER_RESOLVE = 3.5;
const PTS_MANNA = 10;
const PTS_CORRECT = 250;

// ----- Feel (visual only; the rules above are untouched) -----
/** The right door starts to swing this many seconds before David reaches it. */
const DOOR_LEAD = 0.2;
/** After a mistake the right door swings open a beat later (game seconds, inside the slow-mo) to show the answer. */
const DOOR_REVEAL = 0.05;
/** Freeze on the door crash (real seconds). */
const HIT_STOP = 0.09;
const LAND_T = 0.18;
const TAKEOFF_T = 0.14;
const CHEER_T = 0.8;
/** Sling throw animation; the stone shows from SLING_RELEASE (a fraction). */
const SLING_ANIM = 0.5;
const SLING_RELEASE = 0.26;

/** The pixel runner's look-ahead (gate timing, sling range). */
const Z_AHEAD = 56;
/** How far ahead entities are spawned (deep in the fog, so they do not pop). */
const SPAWN_AHEAD = 96;

const ENT_POOL = 200;
const MANNA_CAP = 160;
const FLYERS = 14;
const OBS_POOL = 10;

const enum Kind {
  Jump,
  Duck,
  Block,
  Manna,
  Gate,
  Prop,
}

/** Obstacle looks. */
const enum Vis {
  Fence,
  Log,
  Beam,
  Bough,
  Sheep,
  Hay,
  Rock,
  Cart,
  None,
}
const VIS_N = 8;

interface Ent {
  active: boolean;
  kind: Kind;
  pos: number;
  x: number;
  lift: number;
  resolved: boolean;
  hit: boolean;
  slot: number;
  t: number;
  phase: number;
  flee: number;
  fx: number;
  vis: Vis;
  obj: Object3D | null;
  rot: number;
}

interface Flyer {
  active: boolean;
  t: number;
  x0: number;
  y0: number;
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const rand = (lo: number, hi: number) => lo + Math.random() * (hi - lo);
const pick = <T>(a: readonly T[]): T => a[(Math.random() * a.length) | 0];
const cols = (...hex: string[]) => hex.map((h) => new Color(h));

const GOLD = cols("#fff38a", "#fbd25a", "#f8bd3a", "#fffaf0");
const DUST = cols("#f6e2b4", "#e9cf98", "#fbecc8");
const WOOD = cols("#c06d40", "#8b4e34", "#d88c57", "#703a27");
const HAY = cols("#f8bd3a", "#fbd25a", "#e9a020", "#fff38a");
const GREY = cols("#a8a088", "#8d846c", "#c3bca5", "#776f5b");
const WOOL = cols("#fffaf0", "#f8f3e7", "#e9dcc4");
const REDS = cols("#e0533a", "#f58f6e", "#fffaf0");
const LEAVES = cols("#7cba3c", "#a5d34a", "#f09a2c");
const GREEN_SPARK = cols("#b9f27a", "#fff8c8", "#7fe08a");

const _m = new Matrix4();
const _q = new Quaternion();
const _v = new Vector3();
const _s = new Vector3();
const _up = new Vector3(0, 1, 0);
const _look = new Vector3();
const _tilt = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), 1.1);

/** Re-centres a geometry on x/z (its base stays where it is). */
function centred(g: BufferGeometry): BufferGeometry {
  const c = g.clone();
  c.computeBoundingBox();
  const b = c.boundingBox!;
  c.translate(-(b.min.x + b.max.x) / 2, -b.min.y, -(b.min.z + b.max.z) / 2);
  return c;
}

/** Scales a geometry so its width (x) is `w`. */
function fitWidth(g: BufferGeometry, w: number): BufferGeometry {
  g.computeBoundingBox();
  const b = g.boundingBox!;
  const s = w / Math.max(0.01, b.max.x - b.min.x);
  g.scale(s, s, s);
  return g;
}

export class David3DEngine {
  private renderer: WebGLRenderer;
  private scene = new Scene();
  private camera: PerspectiveCamera;
  private sun: DirectionalLight;
  private world: World;
  private david: David;
  private propMat: MeshLambertMaterial;
  private mats: Material[] = [];
  private geos: BufferGeometry[] = [];
  private textures: CanvasTexture[] = [];

  private raf = 0;
  private last = 0;
  private running = false;
  private paused = false;
  private started = false;
  private over = false;
  private dying = 0;
  private lost = false;
  private W = 1;
  private H = 1;
  private dpr = 1;
  private dprCap = 2;
  private slowFrames = 0;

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
  private duckAmt = 0;
  private landSquash = 0;
  private jumpBuffer = 0;
  private phase = 0;
  private invuln = 0;
  private hitAnim = 0;
  private slingAnim = 0;
  private takeoffAnim = 0;
  private cheerAnim = 0;
  private runBlend = 0;
  private lastStep = 0;
  private lean = 0;
  private groundY = 0;

  // Effects
  private slowT = 0;
  private hitStop = 0;
  private shake = 0;
  private redFlash = 0;
  private goldFlash = 0;
  private lastCoinSfx = 0;
  private fxTime = 0;
  private fpsAvg = 60;
  private camMix = 0;
  private camX = 0;
  private fovKick = 0;
  private stepDist = 0;

  // Sling
  private slingCd = 0;
  private stoneActive = false;
  private stoneZ = 0;
  private stoneX = 0;
  private stoneTarget: Ent | null = null;
  private stone: Mesh;

  // Questions
  private feed: RunnerQuestionFeed;
  private lastTier = 1;
  private qState: 0 | 1 | 2 = 0;
  private q: GameQuestion | null = null;
  private nextQAt = Q_FIRST;
  private gatePos = 0;
  private clearFrom = -1;
  private clearTo = -1;

  private spawnCursor = 0;

  // Pools
  private ents: Ent[] = [];
  private obsGeo: BufferGeometry[] = [];
  private obsFree: Object3D[][] = [];
  private doorKit: DoorKit;
  private doors: Door[] = [];
  private debris: Debris;
  private revealAt = 0;
  private revealSlot = -1;
  private signCanvas: HTMLCanvasElement[] = [];
  private signTex: CanvasTexture[] = [];
  private signState = [-1, -1, -1];
  private mannaMesh: InstancedMesh;
  private flyMesh: InstancedMesh;
  private flyers: Flyer[] = [];
  private dust: Particles;
  private sparks: Particles;
  private mannaTx = 0;
  private mannaTy = 0;

  // DOM overlays (hit vignette, gold flash)
  private vignette: HTMLDivElement;
  private flash: HTMLDivElement;
  private vigShown = -1;
  private flashShown = -1;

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
  private pose: DavidPose = {
    phase: 0,
    run: 1,
    lift: 0,
    vy: 0,
    duck: 0,
    down: 0,
    hit: 0,
    sling: 0,
    land: 0,
    takeoff: 0,
    cheer: 0,
    lean: 0,
    stone: true,
    time: 0,
    dt: 0,
  };

  private ptrId = -1;
  private ptrX = 0;
  private ptrY = 0;
  private ro: ResizeObserver;

  constructor(
    private canvas: HTMLCanvasElement,
    assets: David3DAssets,
    private lang: Language,
    private cb: RunnerCallbacks,
  ) {
    // Throws without WebGL 2; the shell then falls back to the pixel runner.
    this.renderer = new WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: "high-performance",
      stencil: false,
    });
    const r = this.renderer;
    r.outputColorSpace = SRGBColorSpace;
    r.toneMapping = ACESFilmicToneMapping;
    r.toneMappingExposure = 1.05;
    r.shadowMap.enabled = true;
    r.shadowMap.type = PCFShadowMap;
    this.feed = new RunnerQuestionFeed(lang);

    const scene = this.scene;
    scene.background = new Color(P.fog);
    scene.fog = new Fog(P.fog, 34, 128);
    this.camera = new PerspectiveCamera(60, 1, 0.3, 700);

    // Light: low warm sun from the back left (long shadows to the right),
    // cool sky fill, a soft orange rim from ahead.
    const hemi = new HemisphereLight("#d8ecff", "#9a8450", 1.35);
    scene.add(hemi);
    this.sun = new DirectionalLight("#ffe0b0", 2.6);
    const sc = this.sun.shadow.camera;
    sc.left = -9;
    sc.right = 9;
    sc.top = 15;
    sc.bottom = -15;
    sc.near = 1;
    sc.far = 70;
    this.sun.shadow.mapSize.set(1024, 1024);
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 0.03;
    this.sun.castShadow = true;
    scene.add(this.sun, this.sun.target);
    const rim = new DirectionalLight("#ffb36b", 0.7);
    rim.position.set(6, 5, -12);
    scene.add(rim);

    const props = assets.props;
    this.propMat = new MeshLambertMaterial({ vertexColors: true });
    this.mats.push(this.propMat);
    const skySun = new Vector3(-0.55, 0.16, -1);
    this.world = new World(props, this.propMat, skySun);
    scene.add(this.world.backdrop, this.world.track);

    this.david = new David(assets.david);
    scene.add(this.david.root);

    // Obstacles.
    const kenney = (name: string) => props.get(name) ?? haystackGeo();
    const fence = fitWidth(centred(kenney("fence_planks")), 1.5);
    const log = fitWidth(centred(kenney("log_large")), 1.45);
    const rock = fitWidth(centred(kenney("rock_large")), 1.3);
    const cart = centred(kenney("cart"));
    cart.scale(1.3, 1.3, 1.3);
    const sheep = sheepGeo(false, 21);
    sheep.scale(1.15, 1.15, 1.15);
    const looks: BufferGeometry[] = [
      fence,
      log,
      beamGeo(),
      boughGeo(),
      sheep,
      haystackGeo(),
      rock,
      cart,
    ];
    for (let v = 0; v < VIS_N; v++) {
      const g = looks[v];
      this.obsGeo.push(g);
      this.geos.push(g);
      const free: Object3D[] = [];
      for (let i = 0; i < OBS_POOL; i++) {
        const m = new Mesh(g, this.propMat);
        m.castShadow = true;
        m.receiveShadow = true;
        m.visible = false;
        this.world.track.add(m);
        free.push(m);
      }
      this.obsFree.push(free);
    }

    // Answer doors with sign boards, and the debris of smashed ones.
    this.doorKit = new DoorKit();
    for (let i = 0; i < 3; i++) {
      const c = document.createElement("canvas");
      c.width = 512;
      c.height = Math.round((512 * SIGN_H) / SIGN_W);
      const tex = new CanvasTexture(c);
      tex.colorSpace = SRGBColorSpace;
      tex.anisotropy = 4;
      this.signCanvas.push(c);
      this.signTex.push(tex);
      this.textures.push(tex);
      const door = new Door(this.doorKit, tex);
      door.root.visible = false;
      this.world.track.add(door.root);
      this.doors.push(door);
    }
    this.debris = new Debris();
    this.world.track.add(this.debris.mesh);

    // Manna: one instanced mesh on the track, plus the flyers to the HUD.
    const mg = mannaGeo();
    this.geos.push(mg);
    const mannaMat = new MeshLambertMaterial({
      vertexColors: true,
      emissive: new Color("#c98a10"),
      emissiveIntensity: 0.55,
    });
    const flyMat = new MeshBasicMaterial({
      color: "#ffe27a",
      depthTest: false,
      toneMapped: false,
      fog: false,
    });
    this.mats.push(mannaMat, flyMat);
    this.mannaMesh = new InstancedMesh(mg, mannaMat, MANNA_CAP);
    this.mannaMesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.mannaMesh.frustumCulled = false;
    this.mannaMesh.castShadow = true;
    this.mannaMesh.count = 0;
    this.world.track.add(this.mannaMesh);
    this.flyMesh = new InstancedMesh(mg, flyMat, FLYERS);
    this.flyMesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.flyMesh.frustumCulled = false;
    this.flyMesh.renderOrder = 20;
    this.flyMesh.count = 0;
    scene.add(this.flyMesh);
    for (let i = 0; i < FLYERS; i++) this.flyers.push({ active: false, t: 0, x0: 0, y0: 0 });

    // Sling stone.
    const stoneG = new IcosahedronGeometry(0.11, 0);
    this.geos.push(stoneG);
    const stoneMat = new MeshLambertMaterial({
      color: P.stoneGrey,
      emissive: new Color("#3a3428"),
    });
    this.mats.push(stoneMat);
    this.stone = new Mesh(stoneG, stoneMat);
    this.stone.visible = false;
    scene.add(this.stone);

    this.dust = new Particles(260, false);
    this.sparks = new Particles(300, true);
    scene.add(this.dust.points, this.sparks.points);

    for (let i = 0; i < ENT_POOL; i++)
      this.ents.push({
        active: false,
        kind: Kind.Prop,
        pos: 0,
        x: 0,
        lift: 0,
        resolved: false,
        hit: false,
        slot: 0,
        t: 0,
        phase: 0,
        flee: 0,
        fx: 0,
        vis: Vis.None,
        obj: null,
        rot: 0,
      });

    // Overlays above the canvas, below the HUD.
    const mk = (bg: string) => {
      const d = document.createElement("div");
      d.style.cssText = `position:absolute;inset:0;pointer-events:none;opacity:0;background:${bg}`;
      canvas.insertAdjacentElement("afterend", d);
      return d;
    };
    this.vignette = mk(
      "radial-gradient(ellipse at 50% 55%, rgba(200,30,20,0) 45%, rgba(200,30,20,.35) 75%, rgba(160,16,10,.7) 100%)",
    );
    this.flash = mk(
      "radial-gradient(ellipse at 50% 62%, rgba(255,246,200,.85) 0%, rgba(255,226,130,.45) 40%, rgba(255,210,90,0) 75%)",
    );

    this.resize();
    this.ro = new ResizeObserver(() => {
      this.resize();
      if (!this.running) this.render(0);
    });
    this.ro.observe(canvas);
    canvas.addEventListener("pointerdown", this.onPointerDown);
    canvas.addEventListener("pointermove", this.onPointerMove);
    canvas.addEventListener("pointerup", this.onPointerUp);
    canvas.addEventListener("pointercancel", this.onPointerUp);
    canvas.addEventListener("webglcontextlost", this.onContextLost);
    canvas.addEventListener("webglcontextrestored", this.onContextRestored);
    window.addEventListener("keydown", this.onKey);
    document.addEventListener("visibilitychange", this.onVisibility);
    this.reset();
    this.render(0);
    this.loop();
  }

  // ----- Public API -----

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
    if (!this.started || this.over || !this.paused || this.lost) return;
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
    const c = this.canvas;
    c.removeEventListener("pointerdown", this.onPointerDown);
    c.removeEventListener("pointermove", this.onPointerMove);
    c.removeEventListener("pointerup", this.onPointerUp);
    c.removeEventListener("pointercancel", this.onPointerUp);
    c.removeEventListener("webglcontextlost", this.onContextLost);
    c.removeEventListener("webglcontextrestored", this.onContextRestored);
    window.removeEventListener("keydown", this.onKey);
    document.removeEventListener("visibilitychange", this.onVisibility);
    this.vignette.remove();
    this.flash.remove();
    this.world.dispose();
    this.david.dispose();
    for (const d of this.doors) d.dispose();
    this.doorKit.dispose();
    this.debris.dispose();
    this.dust.dispose();
    this.sparks.dispose();
    this.mannaMesh.dispose();
    this.flyMesh.dispose();
    for (const g of this.geos) g.dispose();
    for (const m of this.mats) m.dispose();
    for (const t of this.textures) t.dispose();
    this.renderer.dispose();
  }

  setMannaTarget(x: number, y: number) {
    this.mannaTx = x;
    this.mannaTy = y;
  }

  get fps() {
    return Math.round(this.fpsAvg);
  }

  private get canAct() {
    return this.started && !this.paused && !this.over && this.dying <= 0;
  }

  moveLeft() {
    if (!this.canAct) return;
    if (this.lane > 0) {
      this.lane -= 1;
      this.laneDust(1);
    }
    this.emitHud(false);
  }

  moveRight() {
    if (!this.canAct) return;
    if (this.lane < 2) {
      this.lane += 1;
      this.laneDust(-1);
    }
    this.emitHud(false);
  }

  jump() {
    if (!this.canAct) return;
    if (this.py <= 0.001 && this.pvy <= 0) this.doJump();
    else this.jumpBuffer = 0.16;
  }

  slideDown() {
    if (!this.canAct) return;
    if (this.py > 0.001) {
      this.pvy = Math.min(this.pvy, -JUMP_V * 1.6);
      this.slide = SLIDE_T;
    } else {
      this.slide = SLIDE_T;
      sfx.playMove();
      this.spawnDust(7, 1.4);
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
      if (z > 0.2 && z < Z_AHEAD && z < best) {
        best = z;
        target = e;
      }
    }
    this.stoneActive = true;
    this.stoneZ = 0.2;
    this.stoneX = laneX;
    this.stoneTarget = target;
    this.slingCd = SLING_COOLDOWN;
    this.slingAnim = SLING_ANIM;
    sfx.playMove();
    this.emitHud(true);
  }

  // ----- Setup -----

  private resize() {
    const c = this.canvas;
    const w = c.clientWidth || 1;
    const h = c.clientHeight || 1;
    this.W = w;
    this.H = h;
    this.dpr = Math.min(this.dprCap, window.devicePixelRatio || 1);
    this.renderer.setPixelRatio(this.dpr);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.applyFov();
    this.mannaTx = w * 0.7;
    this.mannaTy = 40;
  }

  private baseFov() {
    // Portrait screens need a taller view to keep the side lanes in sight.
    const a = this.W / this.H;
    return a < 1 ? 62 : a < 1.4 ? 56 : 50;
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
    this.duckAmt = 0;
    this.landSquash = 0;
    this.jumpBuffer = 0;
    this.invuln = 0;
    this.hitAnim = 0;
    this.slingAnim = 0;
    this.takeoffAnim = 0;
    this.cheerAnim = 0;
    this.hitStop = 0;
    this.revealAt = 0;
    this.revealSlot = -1;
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
    for (const e of this.ents) if (e.active) this.kill(e);
    for (const f of this.flyers) f.active = false;
    this.dust.clear();
    this.sparks.clear();
    this.debris.clear();
    for (const d of this.doors) d.root.visible = false;
    this.world.reset(-BEHIND_TITLE - 8);
    this.world.update(0, 0, BEHIND_TITLE);
    this.spawnCursor = 22;
    this.hudLast.lives = -1;
    this.emitHud(true);
  }

  private stopLoop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  private loop() {
    if (this.running || this.lost) return;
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
    let ts = 1;
    if (this.hitStop > 0) {
      this.hitStop -= dt;
      ts = 0.03;
    } else if (this.slowT > 0) {
      this.slowT = Math.max(0, this.slowT - dt);
      const s = this.slowT / 0.5;
      ts = 1 - 0.68 * s * s;
    }
    const d0 = this.dist;
    if (this.started) this.update(dt * ts);
    else this.attract(dt);
    this.updateFx(dt, dt * ts, this.dist - d0);
    this.render(dt);
    this.adaptResolution();
    if (this.running) this.raf = requestAnimationFrame(this.frame);
  };

  /** Drops the pixel ratio on slow devices (never below 1). */
  private adaptResolution() {
    if (this.fpsAvg < 42 && this.started) this.slowFrames++;
    else this.slowFrames = Math.max(0, this.slowFrames - 2);
    if (this.slowFrames > 120 && this.dprCap > 1 && this.dpr > 1) {
      this.slowFrames = 0;
      this.dprCap = Math.max(1, this.dpr - 0.25);
      this.resize();
    }
  }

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
    if (Math.abs(dx) > Math.abs(dy)) {
      if (dx < 0) this.moveLeft();
      else this.moveRight();
    } else if (dy < 0) this.jump();
    else this.slideDown();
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
    } else handled = false;
    if (handled) e.preventDefault();
  };

  private onVisibility = () => {
    if (document.visibilityState === "hidden") this.pause();
  };

  private onContextLost = (e: Event) => {
    e.preventDefault();
    this.pause();
    this.lost = true;
    this.stopLoop();
  };

  private onContextRestored = () => {
    this.lost = false;
    this.resize();
    this.render(0);
    // A run stays paused (the player resumes); the title keeps animating.
    if (!this.started || this.over) this.loop();
  };

  // ----- Update -----

  private doJump() {
    this.pvy = JUMP_V;
    this.py = 0.0011;
    this.slide = 0;
    this.jumpBuffer = 0;
    this.takeoffAnim = TAKEOFF_T;
    sfx.playMove();
    this.spawnDust(6, 1);
  }

  /** Title screen: David stands in the meadow, breathing and waving. */
  private attract(dt: number) {
    this.world.update(this.dist, dt, BEHIND_TITLE);
    this.cullEntities(dt);
  }

  private update(dt: number) {
    if (this.dying > 0) {
      this.dying -= dt;
      this.speed *= Math.pow(0.02, dt);
      this.dist += this.speed * dt;
      this.world.update(this.dist, dt, BEHIND);
      this.cullEntities(dt);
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

    const targetX = this.lane - 1;
    this.px += (targetX - this.px) * (1 - Math.exp(-LANE_SNAP * dt));
    if (Math.abs(targetX - this.px) < 0.002) this.px = targetX;

    if (this.py > 0 || this.pvy > 0) {
      this.pvy -= GRAVITY * dt;
      this.py += this.pvy * dt;
      if (this.py <= 0) {
        this.py = 0;
        this.pvy = 0;
        this.landSquash = LAND_T;
        this.dustRing(14, 2.2);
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

    // Scenery is laid out further back during the title shot; once the
    // camera is behind David it can be trimmed.
    this.world.update(this.dist, dt, this.camMix < 1 ? BEHIND_TITLE : BEHIND);
    this.updateQuestions();
    this.fillTrack();
    this.updateEntities(dt);
    this.updateDoors(dt);
    this.updateStone(dt);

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
      this.gatePos = this.dist + Z_AHEAD + this.speed * read;
      this.clearFrom = this.gatePos - this.speed * 1.6;
      this.clearTo = this.gatePos + this.speed * 1.1;
      for (let i = 0; i < ENT_POOL; i++) {
        const e = this.ents[i];
        if (e.active && e.kind !== Kind.Prop && e.pos >= this.clearFrom && e.pos <= this.clearTo)
          this.kill(e);
      }
      for (let i = 0; i < 3; i++) this.drawSign(i, 0);
      this.nextQAt = this.time + rand(Q_INTERVAL_MIN, Q_INTERVAL_MAX);
      const tier = this.feed.tier;
      if (tier !== this.lastTier) {
        this.lastTier = tier;
        this.cb.onTier(tier);
      }
      this.cb.onQuestion(q);
    } else if (this.qState === 1 && this.dist + SPAWN_AHEAD >= this.gatePos) {
      for (let i = 0; i < 3; i++) {
        const e = this.alloc(Kind.Gate, this.gatePos, i - 1, Vis.None);
        if (!e) break;
        e.slot = i;
        const d = this.doors[i];
        d.reset();
        d.pos = this.gatePos;
        d.root.position.set((i - 1) * LANE, 0, -this.gatePos);
        e.obj = d.root;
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
        e.hit = e.slot !== q.safe;
        this.drawSign(e.slot, e.hit ? 2 : 1);
      }
    }
    if (ok) {
      // Burst through, if the door had not started to swing yet.
      this.openDoor(chosen, false);
      this.cheerAnim = CHEER_T;
      this.streak += 1;
      this.bestStreak = Math.max(this.bestStreak, this.streak);
      this.score += PTS_CORRECT * this.multiplier;
      this.goldFlash = 0.45;
      this.slowT = 0.5;
      this.fovKick = 7;
      this.burst(this.px * LANE, 1.2, 0, 46, GOLD, 5, false, 0.16, this.sparks);
      this.burst(this.px * LANE, 2.2, -0.2, 24, GREEN_SPARK, 3.5, false, 0.13, this.sparks);
      sfx.playCorrect(this.streak >= 2);
    } else {
      this.streak = 0;
      sfx.playWrong();
      this.smashDoor(chosen);
      this.revealSlot = q.safe;
      this.revealAt = DOOR_REVEAL;
      this.loseLife(true);
      this.shake = 24;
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
    this.burst(this.px * LANE, 0.9, 0, 18, REDS, 3.5, false, 0.1, this.dust);
    if (this.lives <= 0) {
      this.lives = 0;
      this.dying = 0.9;
      this.qState = 0;
      this.revealAt = 0;
      this.cb.onQuestion(null);
    }
    this.emitHud(true);
  }

  private finish() {
    this.over = true;
    this.stopLoop();
    this.render(0);
    this.cb.onGameOver({
      score: Math.floor(this.score),
      distance: Math.floor(this.dist),
      manna: this.manna,
      records: this.records.slice(),
      bestStreak: this.bestStreak,
    });
  }

  // ----- Spawning -----

  private alloc(kind: Kind, pos: number, x: number, vis: Vis): Ent | null {
    for (let i = 0; i < ENT_POOL; i++) {
      const e = this.ents[i];
      if (e.active) continue;
      let obj: Object3D | null = null;
      if (vis !== Vis.None) {
        obj = this.obsFree[vis].pop() ?? null;
        if (!obj) return null;
        obj.visible = true;
      }
      e.active = true;
      e.kind = kind;
      e.pos = pos;
      e.x = x;
      e.lift = 0;
      e.resolved = false;
      e.hit = false;
      e.slot = 0;
      e.t = 0;
      e.phase = Math.random() * 6;
      e.flee = 0;
      e.fx = 0;
      e.vis = vis;
      e.obj = obj;
      e.rot = 0;
      return e;
    }
    return null;
  }

  /** Opens the right door when David comes up to it in its lane. */
  private updateDoors(dt: number) {
    if (this.qState === 2 && this.q) {
      const s = this.q.safe;
      const z = this.gatePos - this.dist;
      if (
        this.doors[s].isClosed &&
        z > 0 &&
        z < this.speed * DOOR_LEAD &&
        Math.abs(this.px - (s - 1)) < 0.3
      )
        this.openDoor(s, false);
    }
    if (this.revealAt > 0) {
      this.revealAt -= dt;
      if (this.revealAt <= 0 && this.revealSlot >= 0) this.openDoor(this.revealSlot, true);
    }
  }

  /** World x and z of a door's centre. */
  private doorX(i: number) {
    return (i - 1) * LANE;
  }

  private openDoor(i: number, late: boolean) {
    const d = this.doors[i];
    if (!d.isClosed || !d.root.visible) return;
    d.open(late ? 9 : 16, late ? 0.8 : 1);
    const x = this.doorX(i);
    const z = this.dist - d.pos - 0.2;
    this.burst(x, 1.0, z, late ? 16 : 34, GOLD, late ? 2.6 : 4, true, 0.15, this.sparks);
  }

  private smashDoor(i: number) {
    const d = this.doors[i];
    d.smash();
    const x = this.doorX(i);
    this.debris.smashDoor(x, -d.pos, this.speed);
    const z = this.dist - d.pos;
    this.burst(x, 1.0, z - 0.1, 30, WOOD, 5.5, true, 0.15, this.dust);
    this.burst(x, 0.25, z, 14, DUST, 2.4, true, 0.34, this.dust);
    this.hitStop = HIT_STOP;
    this.slowT = 0.42;
    this.fovKick = 5;
  }

  private kill(e: Ent) {
    e.active = false;
    if (e.obj) {
      e.obj.visible = false;
      if (e.vis !== Vis.None) this.obsFree[e.vis].push(e.obj);
      e.obj = null;
    }
    if (e.kind === Kind.Gate && e.slot === this.revealSlot) this.revealAt = 0;
    if (e === this.stoneTarget) this.stoneTarget = null;
  }

  private inClearZone(from: number, to: number) {
    return to >= this.clearFrom && from <= this.clearTo;
  }

  private obstacle(kind: Kind, pos: number, lane: number) {
    let vis: Vis;
    if (kind === Kind.Jump) vis = Math.random() < 0.55 ? Vis.Fence : Vis.Log;
    else if (kind === Kind.Duck) vis = Math.random() < 0.6 ? Vis.Beam : Vis.Bough;
    else {
      const k = Math.random();
      vis = k < 0.35 ? Vis.Sheep : k < 0.6 ? Vis.Hay : k < 0.8 ? Vis.Rock : Vis.Cart;
    }
    const e = this.alloc(kind, pos, lane - 1, vis);
    if (!e || !e.obj) return;
    let rot = 0;
    if (vis === Vis.Sheep) rot = Math.random() < 0.5 ? Math.PI / 2 : -Math.PI / 2;
    else if (vis === Vis.Hay || vis === Vis.Rock) rot = Math.random() * Math.PI * 2;
    else if (vis === Vis.Cart) rot = Math.random() < 0.5 ? 0 : Math.PI;
    else rot = (Math.random() - 0.5) * 0.08;
    e.rot = rot;
    e.obj.rotation.set(0, rot, 0);
    e.obj.position.set(e.x * LANE, 0, -pos);
  }

  private mannaLine(pos: number, lane: number, count: number) {
    for (let i = 0; i < count; i++) {
      const e = this.alloc(Kind.Manna, pos + i * 1.5, lane - 1, Vis.None);
      if (!e) return;
      e.lift = 0.4;
    }
  }

  private mannaArc(pos: number, lane: number) {
    const half = this.speed * JUMP_T * 0.5;
    for (let i = 0; i < 5; i++) {
      const f = i / 4;
      const e = this.alloc(Kind.Manna, pos - half + f * half * 2, lane - 1, Vis.None);
      if (!e) return;
      e.lift = 0.4 + 4 * f * (1 - f) * JUMP_H * 0.95;
    }
  }

  private fillTrack() {
    const horizon = this.dist + SPAWN_AHEAD;
    while (this.spawnCursor < horizon) {
      const v = this.speed;
      const start = this.spawnCursor;
      const gap = Math.max(9, v * rand(0.85, 1.25));
      if (this.inClearZone(start - 2, start + gap)) {
        this.spawnCursor = Math.max(start + 1, this.clearTo + 2);
        continue;
      }
      const d = clamp((v - SPEED_START) / (SPEED_MAX - SPEED_START), 0, 1);
      const calm = this.qState === 1;
      const r = Math.random();
      if (r < 0.22) {
        this.mannaLine(start, (Math.random() * 3) | 0, 6);
        this.spawnCursor = start + 6 * 1.5 + gap * 0.6;
        continue;
      }
      const past = this.world.overWater(start - 3, start + 1);
      if (past) {
        this.spawnCursor = past;
        continue;
      }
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

  // ----- Collisions -----

  private cullEntities(dt: number) {
    for (let i = 0; i < ENT_POOL; i++) {
      const e = this.ents[i];
      if (!e.active) continue;
      if (e.pos - this.dist < -BEHIND) this.kill(e);
      else if (e.flee !== 0) e.fx += e.flee * dt;
    }
  }

  private updateEntities(dt: number) {
    for (let i = 0; i < ENT_POOL; i++) {
      const e = this.ents[i];
      if (!e.active) continue;
      const z = e.pos - this.dist;
      if (z < -BEHIND) {
        this.kill(e);
        continue;
      }
      if (e.flee !== 0) e.fx += e.flee * dt;
      if (e.resolved) e.t += dt;
      if (e.resolved || z > 0 || e.kind === Kind.Prop) continue;
      e.resolved = true;
      const dx = Math.abs(this.px - e.x);
      switch (e.kind) {
        case Kind.Manna:
          if (dx < 0.55 && Math.abs(this.py + 0.45 - e.lift) < 0.85) {
            this.kill(e);
            this.manna += 1;
            this.score += PTS_MANNA * this.multiplier;
            const wx = e.x * LANE;
            const wy = e.lift + 0.3 + this.groundY;
            this.burst(wx, wy, 0, 8, GOLD, 2.2, false, 0.09, this.sparks);
            this.spawnFlyer(wx, wy, 0);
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

  private knock(e: Ent, dir: number) {
    e.hit = true;
    e.resolved = true;
    const wx = e.x * LANE;
    const wz = this.dist - e.pos;
    if (e.vis === Vis.Sheep) {
      e.flee = dir * 7;
      e.kind = Kind.Prop;
      e.t = 0;
      this.burst(wx, 0.7, wz, 10, WOOL, 2.5, true, 0.12, this.dust);
      return;
    }
    const c =
      e.vis === Vis.Hay ? HAY : e.vis === Vis.Rock ? GREY : e.vis === Vis.Bough ? LEAVES : WOOD;
    const y = e.kind === Kind.Duck ? 1.5 : 0.5;
    this.burst(wx, y, wz, 26, c, 4.5, true, 0.14, this.dust);
    this.burst(wx, 0.2, wz, 10, DUST, 2, true, 0.3, this.dust);
    this.kill(e);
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
    } else if (this.stoneZ > Z_AHEAD) {
      this.stoneActive = false;
    }
  }

  // ----- Effects -----

  private updateFx(dtReal: number, dt: number, step: number) {
    this.fxTime += dtReal;
    if (this.hitAnim > 0) this.hitAnim -= dt;
    if (this.slingAnim > 0) this.slingAnim = Math.max(0, this.slingAnim - dt);
    if (this.takeoffAnim > 0) this.takeoffAnim = Math.max(0, this.takeoffAnim - dt);
    if (this.cheerAnim > 0) this.cheerAnim = Math.max(0, this.cheerAnim - dt);
    this.runBlend += ((this.started ? 1 : 0) - this.runBlend) * (1 - Math.exp(-dt * 7));
    this.fovKick = Math.max(0, this.fovKick - dtReal * 9);

    // Doors, their light and the debris of a smashed one.
    for (let i = 0; i < 3; i++) {
      const d = this.doors[i];
      if (!d.root.visible) continue;
      d.update(dt);
      const z = this.dist - d.pos;
      if (d.light > 0.3 && z < 0 && Math.random() < dt * 40 * d.light)
        this.sparks.spawn(
          this.doorX(i) + rand(-0.5, 0.5),
          rand(0.2, DOOR_H - 0.1),
          z - 0.15,
          rand(-0.3, 0.3),
          rand(0.3, 1.2),
          rand(0.5, 2),
          0,
          rand(0.5, 0.9),
          rand(0.1, 0.2),
          GOLD[(Math.random() * 4) | 0],
          true,
          true,
        );
    }
    this.debris.update(dt);

    // Duck blend.
    const ducking = this.slide > 0 && this.started;
    this.duckAmt += ((ducking ? 1 : 0) - this.duckAmt) * (1 - Math.exp(-dt * 22));
    this.lean +=
      (clamp((this.lane - 1 - this.px) * 1.6, -1, 1) - this.lean) * (1 - Math.exp(-dt * 12));

    // Ground under David: the bridge deck is a little higher.
    const onBridge = this.world.overWater(this.dist - 2.4, this.dist + 2.4) ? 0.1 : 0;
    this.groundY += (onBridge - this.groundY) * (1 - Math.exp(-dt * 14));

    // Footstep dust on each contact of the run cycle.
    const running =
      !this.over && this.dying <= 0 && this.py <= 0 && this.duckAmt < 0.5 && this.runBlend > 0.5;
    const steps = Math.floor((this.phase * 2) / 8);
    if (running && steps !== this.lastStep && (this.started || Math.random() < 0.5))
      this.footDust(steps & 1 ? 1 : -1);
    this.lastStep = steps;
    if (this.duckAmt > 0.5 && this.py <= 0 && Math.random() < 0.6) this.slideDust();

    // Manna glints.
    if (Math.random() < dtReal * 18) {
      for (let k = 0; k < 6; k++) {
        const e = this.ents[(Math.random() * ENT_POOL) | 0];
        if (!e.active || e.kind !== Kind.Manna) continue;
        const z = e.pos - this.dist;
        if (z < 1 || z > 45) continue;
        this.sparks.spawn(
          e.x * LANE + rand(-0.15, 0.15),
          e.lift + 0.3 + rand(-0.1, 0.2),
          -z,
          0,
          rand(0.2, 0.6),
          0,
          0,
          rand(0.3, 0.5),
          rand(0.12, 0.22),
          GOLD[3],
          true,
          true,
        );
        break;
      }
    }

    // Manna flying to the HUD.
    for (let i = 0; i < FLYERS; i++) {
      const f = this.flyers[i];
      if (!f.active) continue;
      f.t += dtReal / 0.55;
      if (f.t >= 1) f.active = false;
    }

    this.dust.update(dtReal, step);
    this.sparks.update(dtReal, step);
  }

  private spawnFlyer(x: number, y: number, z: number) {
    _v.set(x, y, z).project(this.camera);
    for (let i = 0; i < FLYERS; i++) {
      const f = this.flyers[i];
      if (f.active) continue;
      f.active = true;
      f.t = 0;
      f.x0 = ((_v.x + 1) / 2) * this.W;
      f.y0 = ((1 - _v.y) / 2) * this.H;
      return;
    }
  }

  /** Radial burst; positions are world space at z (track scrolling optional). */
  private burst(
    x: number,
    y: number,
    z: number,
    n: number,
    c: readonly Color[],
    speed: number,
    scroll: boolean,
    size: number,
    sys: Particles,
  ) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const b = Math.acos(rand(-0.4, 1));
      const v = speed * rand(0.35, 1);
      sys.spawn(
        x + rand(-0.1, 0.1),
        y + rand(-0.1, 0.1),
        z + rand(-0.1, 0.1),
        Math.cos(a) * Math.sin(b) * v,
        Math.cos(b) * v + speed * 0.3,
        Math.sin(a) * Math.sin(b) * v,
        speed * 2.4,
        rand(0.4, 0.8),
        size * rand(0.7, 1.3),
        pick(c),
        scroll,
        sys === this.sparks,
        1.2,
      );
    }
  }

  private spawnDust(n: number, spread: number) {
    const x = this.px * LANE;
    for (let i = 0; i < n; i++) {
      this.dust.spawn(
        x + rand(-0.3, 0.3),
        0.06 + this.groundY,
        rand(-0.2, 0.3),
        rand(-1.6, 1.6) * spread,
        rand(0.4, 1.4),
        rand(-0.2, 1.2),
        2,
        rand(0.35, 0.6),
        rand(0.18, 0.32),
        pick(DUST),
        true,
        false,
        2.5,
      );
    }
  }

  /** A ring of dust round David's feet (landing). */
  private dustRing(n: number, speed: number) {
    const x = this.px * LANE;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + rand(-0.2, 0.2);
      const v = speed * rand(0.7, 1.1);
      this.dust.spawn(
        x + Math.cos(a) * 0.2,
        0.06 + this.groundY,
        Math.sin(a) * 0.2,
        Math.cos(a) * v,
        rand(0.3, 0.9),
        Math.sin(a) * v * 0.7,
        1.5,
        rand(0.35, 0.55),
        rand(0.18, 0.3),
        pick(DUST),
        true,
        false,
        4,
      );
    }
  }

  /** A little kick of dust when David pushes off to change lanes. */
  private laneDust(dir: number) {
    if (this.py > 0.001) return;
    const x = this.px * LANE;
    for (let i = 0; i < 4; i++)
      this.dust.spawn(
        x + rand(-0.1, 0.1),
        0.05 + this.groundY,
        rand(-0.1, 0.2),
        dir * rand(1, 2.4),
        rand(0.3, 0.9),
        rand(0, 0.8),
        1.5,
        rand(0.3, 0.45),
        rand(0.14, 0.22),
        pick(DUST),
        true,
        false,
        3,
      );
  }

  private footDust(side: number) {
    const x = this.px * LANE + side * 0.12;
    for (let i = 0; i < 2; i++) {
      this.dust.spawn(
        x + rand(-0.05, 0.05),
        0.05 + this.groundY,
        0.1,
        rand(-0.5, 0.5),
        rand(0.3, 0.8),
        rand(0.3, 1.0),
        1.5,
        rand(0.3, 0.45),
        rand(0.12, 0.2),
        pick(DUST),
        true,
        false,
        2,
      );
    }
  }

  private slideDust() {
    this.dust.spawn(
      this.px * LANE + rand(-0.2, 0.2),
      0.05 + this.groundY,
      0.3,
      rand(-1, 1),
      rand(0.3, 1),
      rand(0, 1),
      2,
      rand(0.3, 0.5),
      rand(0.16, 0.28),
      pick(DUST),
      true,
      false,
      2,
    );
  }

  /** Paints an answer sign: 0 plain, 1 right (green), 2 wrong (red). */
  private drawSign(i: number, state: number) {
    const q = this.q;
    const c = this.signCanvas[i];
    const g = c.getContext("2d");
    if (!g || !q) return;
    this.signState[i] = state;
    const W = c.width;
    const H = c.height;
    const bg = state === 1 ? "#46a83a" : state === 2 ? "#c4472d" : "#f8f3e7";
    const shade = state === 1 ? "#2f7d2a" : state === 2 ? "#8e2a1a" : "#e2cfa8";
    g.fillStyle = bg;
    g.fillRect(0, 0, W, H);
    // Painted plank look: soft grain lines and a bevel.
    g.fillStyle = shade;
    g.globalAlpha = 0.35;
    for (let y = H / 3; y < H; y += H / 3) g.fillRect(0, y - 2, W, 4);
    g.globalAlpha = 1;
    g.fillRect(0, H - 12, W, 12);
    g.fillStyle = "rgba(255,255,255,0.45)";
    g.fillRect(0, 0, W, 8);
    // Nails.
    g.fillStyle = state === 0 ? "#8a5330" : "rgba(0,0,0,0.35)";
    for (const [nx, ny] of [
      [22, 22],
      [W - 22, 22],
      [22, H - 26],
      [W - 22, H - 26],
    ]) {
      g.beginPath();
      g.arc(nx, ny, 7, 0, Math.PI * 2);
      g.fill();
    }
    this.fitText(
      g,
      q.answers[i],
      W - 70,
      H - 46,
      W / 2,
      H / 2 - 2,
      state === 0 ? "#3a1f08" : "#fffaf0",
    );
    this.signTex[i].needsUpdate = true;
  }

  /** One or two lines of text, as large as fits (RTL and CJK aware). */
  private fitText(
    g: CanvasRenderingContext2D,
    text: string,
    w: number,
    h: number,
    cx: number,
    cy: number,
    color: string,
  ) {
    const rtl = isRtl(this.lang);
    g.direction = rtl ? "rtl" : "ltr";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillStyle = color;
    const cjk = /[⺀-￿]/.test(text) && !rtl;
    const words = cjk ? Array.from(text) : text.split(/\s+/);
    const join = cjk ? "" : " ";
    let lines: string[] = [text];
    let size = 104;
    const minSize = 44;
    for (; size >= minSize; size -= 4) {
      g.font = `700 ${size}px ${PIXEL_FONT_STACK}`;
      if (g.measureText(text).width <= w) {
        lines = [text];
        break;
      }
      if (size * 2.1 > h || words.length < 2) continue;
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
    const y0 = cy - ((lines.length - 1) * lh) / 2 + size * 0.04;
    for (let k = 0; k < lines.length; k++) g.fillText(lines[k], cx, y0 + k * lh, w);
  }

  // ----- Rendering -----

  private render(dt: number) {
    if (this.lost) return;
    const t = this.fxTime;
    this.world.track.position.z = this.dist;

    // David.
    const p = this.pose;
    p.phase = (this.phase * Math.PI * 2) / 8;
    p.run = this.over ? 0 : this.dying > 0 ? clamp(this.dying / 0.9, 0, 1) : this.runBlend;
    p.lift = this.py + this.groundY;
    p.vy = this.pvy;
    p.duck = this.duckAmt;
    p.hit = this.dying > 0 || this.over ? 1 : clamp(this.hitAnim / 0.38, 0, 1);
    p.down = this.over ? 1 : this.dying > 0 ? 1 - clamp(this.dying / 0.9, 0, 1) : 0;
    p.sling = this.slingAnim > 0 ? 1 - this.slingAnim / SLING_ANIM : 0;
    p.land = clamp(this.landSquash / LAND_T, 0, 1);
    p.takeoff = clamp(this.takeoffAnim / TAKEOFF_T, 0, 1);
    p.cheer = this.cheerAnim > 0 ? 1 - this.cheerAnim / CHEER_T : 0;
    p.lean = this.lean;
    p.stone = this.slingCd <= 0 || this.slingAnim > 0;
    p.time = t;
    p.dt = dt;
    this.david.update(p);
    const dr = this.david.root;
    dr.position.x = this.px * LANE;
    dr.position.z = 0;
    // Blink while invulnerable.
    dr.visible = !(this.invuln > 0 && this.dying <= 0 && Math.floor(this.invuln * 14) % 2 === 1);

    // Entities.
    let mn = 0;
    for (let i = 0; i < ENT_POOL; i++) {
      const e = this.ents[i];
      if (!e.active) continue;
      if (e.kind === Kind.Manna) {
        if (mn >= MANNA_CAP) continue;
        const spin = t * 2.6 + e.phase;
        const bob = Math.sin(t * 3 + e.phase) * 0.06;
        _v.set(e.x * LANE, e.lift + 0.3 + bob, -e.pos);
        _q.setFromAxisAngle(_up, spin);
        _s.set(1.15, 1.15, 1.15);
        _m.compose(_v, _q, _s);
        this.mannaMesh.setMatrixAt(mn++, _m);
      } else if (e.obj) {
        const o = e.obj;
        if (e.kind === Kind.Prop && e.vis === Vis.Sheep) {
          // A startled sheep bolts off the path with little hops.
          o.position.set(e.x * LANE + e.fx, Math.abs(Math.sin(e.t * 14)) * 0.3, -e.pos);
          o.rotation.set(0, e.flee > 0 ? -Math.PI / 2 : Math.PI / 2, Math.sin(e.t * 14) * 0.1);
        } else if (e.kind === Kind.Gate) {
          // Once David is through, the doors fade out so their signs never
          // fill the screen as the camera passes them.
          const behind = this.dist - e.pos;
          const a = 1 - clamp((behind - 0.4) / 1.8, 0, 1);
          o.visible = a > 0.01;
          this.doors[e.slot].setFade(a);
        } else if (e.vis === Vis.Sheep) {
          o.position.y = Math.max(0, Math.sin(t * 5 + e.phase)) * 0.04;
        }
      }
    }
    this.mannaMesh.count = mn;
    this.mannaMesh.instanceMatrix.needsUpdate = true;

    // Stone.
    // It leaves the sling at the release of the throw, then zips from the
    // hand onto its (unchanged) flight path.
    const age = this.slingAnim > 0 ? SLING_ANIM - this.slingAnim : 1;
    const rel = SLING_ANIM * SLING_RELEASE;
    if (this.stoneActive && age >= rel) {
      this.stone.visible = true;
      const k = this.stoneZ / Z_AHEAD;
      const h = clamp((age - rel) / 0.09, 0, 1);
      const hx = this.px * LANE + 0.25;
      this.stone.position.set(
        hx + (this.stoneX * LANE - hx) * h,
        1.75 + (1.1 + Math.sin(k * Math.PI) * 0.6 - 1.75) * h,
        -0.2 + (-this.stoneZ + 0.2) * h,
      );
      this.stone.rotation.set(t * 20, t * 13, 0);
      if (Math.random() < 0.8)
        this.sparks.spawn(
          this.stone.position.x,
          this.stone.position.y,
          this.stone.position.z,
          0,
          0,
          0,
          0,
          0.25,
          0.1,
          GOLD[3],
          false,
          true,
        );
    } else this.stone.visible = false;

    this.updateCamera(dt);

    // Sun and its tight shadow box follow David.
    const sx = this.px * LANE * 0.5;
    this.sun.target.position.set(sx, 0, -7);
    this.sun.position.set(sx - 14, 18, 6);
    this.sun.target.updateMatrixWorld();

    // Flyers: screen-space bezier towards the HUD counter, drawn as small
    // manna wafers just in front of the camera.
    let fn = 0;
    for (let i = 0; i < FLYERS; i++) {
      const f = this.flyers[i];
      if (!f.active) continue;
      const u = 1 - f.t;
      const x1 = this.mannaTx;
      const y1 = this.mannaTy;
      const cxp = f.x0 + (x1 - f.x0) * 0.2 - this.W * 0.12;
      const cyp = Math.min(f.y0, y1) + (f.y0 - y1) * 0.1;
      const sx2 = u * u * f.x0 + 2 * u * f.t * cxp + f.t * f.t * x1;
      const sy2 = u * u * f.y0 + 2 * u * f.t * cyp + f.t * f.t * y1;
      _v.set((sx2 / this.W) * 2 - 1, 1 - (sy2 / this.H) * 2, 0.5).unproject(this.camera);
      _v.sub(this.camera.position).normalize().multiplyScalar(3).add(this.camera.position);
      _q.copy(this.camera.quaternion);
      _q.multiply(_tilt); // the wafer faces the viewer
      const sc = 0.55 * (1 - f.t * 0.35);
      _s.set(sc, sc, sc);
      _m.compose(_v, _q, _s);
      this.flyMesh.setMatrixAt(fn++, _m);
    }
    this.flyMesh.count = fn;
    this.flyMesh.instanceMatrix.needsUpdate = true;

    // Overlays.
    const vig = Math.round(clamp(this.redFlash / 0.4, 0, 1) * 100) / 100;
    if (vig !== this.vigShown) {
      this.vigShown = vig;
      this.vignette.style.opacity = String(vig);
    }
    const fl = Math.round(clamp(this.goldFlash / 0.45, 0, 1) * 0.9 * 100) / 100;
    if (fl !== this.flashShown) {
      this.flashShown = fl;
      this.flash.style.opacity = String(fl);
    }

    this.renderer.render(this.scene, this.camera);
  }

  private updateCamera(dt: number) {
    const cam = this.camera;
    // Title shot in front of David, swinging round behind him on BEGIN.
    const target = this.started ? 1 : 0;
    if (dt > 0) this.camMix += (target - this.camMix) * (1 - Math.exp(-dt * 2.6));
    if (Math.abs(target - this.camMix) < 0.002) this.camMix = target;
    const m = this.camMix;
    const e = m * m * (3 - 2 * m);
    this.camX += (this.px * LANE * 0.55 - this.camX) * (1 - Math.exp(-(dt || 1) * 9));
    const dx = this.px * LANE;
    const bob = Math.sin(this.phase * (Math.PI / 4) * 2) * 0.03 * (this.py > 0 ? 0 : 1);
    // Orbit angle round David: 2.55 rad (front right) to 0 (behind).
    const ang = 2.55 * (1 - e);
    // Short screens leave less room between the title text and BEGIN, so
    // the title shot pulls back and tilts up to keep David in the gap.
    const short = clamp((844 - this.H) / 124, 0, 1);
    const rad0 = 5.6 + short * 2.4;
    const rad = rad0 + (6.0 - rad0) * e;
    const h = 2.0 + (3.05 - 2.0) * e + this.py * 0.32 * e + bob * e;
    const ox = dx * (1 - e) + this.camX * e;
    cam.position.set(ox + Math.sin(ang) * rad, h, Math.cos(ang) * rad);
    _look.set(
      dx * (1 - e) + this.camX * 0.7 * e,
      (2.2 + short * 0.8) * (1 - e) + (0.95 + this.py * 0.25) * e,
      0.3 * (1 - e) + -9 * e,
    );
    if (this.shake > 0) {
      const s = this.shake * 0.011;
      cam.position.x += (Math.random() - 0.5) * s;
      cam.position.y += (Math.random() - 0.5) * s;
    }
    cam.lookAt(_look);
    // Speed FOV kick.
    const speedK = clamp((this.speed - SPEED_START) / (SPEED_MAX - SPEED_START), 0, 1);
    const kick = (speedK * 5 + this.fovKick) * e;
    if (Math.abs(kick - this.fovApplied) > 0.05) {
      this.fovApplied = kick;
      this.applyFov();
    }
  }

  private fovApplied = 0;

  private applyFov() {
    this.camera.fov = this.baseFov() + this.fovApplied;
    this.camera.updateProjectionMatrix();
    const s = (this.H * this.dpr) / (2 * Math.tan((this.camera.fov * Math.PI) / 360));
    this.dust.setScale(s);
    this.sparks.setScale(s);
  }
}
