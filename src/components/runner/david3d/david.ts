// David, the young shepherd: a chibi low-poly figure built from primitives
// (cream tunic, brown belt and shoulder bag, curly brown hair, sandals and a
// sling) with a joint hierarchy animated procedurally: run, jump, fall,
// duck, hit, sling throw and an idle for the title screen.

import {
  CapsuleGeometry,
  ConeGeometry,
  CylinderGeometry,
  Group,
  IcosahedronGeometry,
  LatheGeometry,
  Mesh,
  SphereGeometry,
  BoxGeometry,
  TorusGeometry,
  Vector2,
  type BufferGeometry,
  type Material,
} from "three";
import { GeoBuilder, rng } from "./geo";
import { P } from "./palette";

export interface DavidPose {
  /** Run cycle phase (radians). */
  phase: number;
  /** 0 = standing, 1 = full run. */
  run: number;
  /** Height above the ground (world units). */
  lift: number;
  /** Vertical speed, for the jump/fall pose. */
  vy: number;
  /** 0..1 duck amount. */
  duck: number;
  /** 0..1 hit flinch. */
  hit: number;
  /** 0..1 sling throw progress (0 = none). */
  sling: number;
  /** Landing squash 0..1. */
  land: number;
  /** Sideways lean from lane changes (-1..1). */
  lean: number;
  /** Seconds, for idle breathing. */
  time: number;
}

function part(geo: BufferGeometry, mat: Material): Mesh {
  const m = new Mesh(geo, mat);
  m.castShadow = true;
  m.receiveShadow = false;
  return m;
}

export class David {
  readonly root = new Group();
  private body = new Group(); // squash / lean
  private hips = new Group();
  private torso = new Group();
  private head = new Group();
  private armL = new Group();
  private armR = new Group();
  private foreL = new Group();
  private foreR = new Group();
  private legL = new Group();
  private legR = new Group();
  private shinL = new Group();
  private shinR = new Group();
  private slingCord: Mesh;
  private geos: BufferGeometry[] = [];

  constructor(private mat: Material) {
    this.root.add(this.body);
    this.body.add(this.hips);
    this.hips.position.y = 0.66;
    this.hips.add(this.torso);
    this.build();
    this.slingCord = this.mesh(this.slingGeo());
    this.slingCord.position.set(0, -0.1, 0);
    this.foreR.add(this.slingCord);
  }

  private mesh(g: BufferGeometry): Mesh {
    this.geos.push(g);
    return part(g, this.mat);
  }

  private build() {
    // --- Torso: tunic, belt, bag strap ---
    const t = new GeoBuilder();
    const prof: Vector2[] = [
      new Vector2(0.0, -0.3),
      new Vector2(0.3, -0.3),
      new Vector2(0.29, -0.18),
      new Vector2(0.23, 0.02),
      new Vector2(0.24, 0.22),
      new Vector2(0.25, 0.36),
      new Vector2(0.16, 0.46),
      new Vector2(0.0, 0.48),
    ];
    t.add(new LatheGeometry(prof, 10), P.tunic, { jitter: 0.04, seed: 2 });
    // Hem band.
    t.add(new CylinderGeometry(0.305, 0.315, 0.06, 10, 1, true), P.tunicShade, {
      p: [0, -0.27, 0],
    });
    // Belt with a knot and tassels at the back.
    t.add(new TorusGeometry(0.24, 0.04, 4, 12), P.belt, {
      p: [0, 0.03, 0],
      r: [Math.PI / 2, 0, 0],
    });
    t.add(new IcosahedronGeometry(0.05, 0), P.belt, { p: [0.1, 0.02, 0.23] });
    t.add(new BoxGeometry(0.03, 0.16, 0.02), P.belt, { p: [0.08, -0.07, 0.25], r: [0, 0, 0.15] });
    t.add(new BoxGeometry(0.03, 0.13, 0.02), P.belt, { p: [0.13, -0.06, 0.24], r: [0, 0, -0.1] });
    // Shoulder strap across the back (right shoulder to left hip).
    t.add(new BoxGeometry(0.06, 0.62, 0.025), P.belt, {
      p: [-0.02, 0.2, 0.22],
      r: [0.12, 0, -0.72],
    });
    // Shepherd's bag on the left hip.
    t.add(new BoxGeometry(0.2, 0.2, 0.09), P.sandal, { p: [-0.27, -0.06, 0.08], r: [0, 0.6, 0.1] });
    t.add(new BoxGeometry(0.21, 0.08, 0.1), P.belt, { p: [-0.27, 0.03, 0.085], r: [0, 0.6, 0.1] });
    // Neck.
    t.add(new CylinderGeometry(0.07, 0.08, 0.12, 6), P.skinShade, { p: [0, 0.52, 0] });
    this.torso.add(this.mesh(t.build()));

    // --- Head: face, ears, curly hair ---
    this.head.position.set(0, 0.78, 0);
    this.torso.add(this.head);
    const h = new GeoBuilder();
    h.add(new IcosahedronGeometry(0.29, 2), P.skin, { jitter: 0.02 });
    h.add(new SphereGeometry(0.07, 6, 4), P.skin, { p: [0.28, -0.02, 0.02], s: [0.6, 1, 0.8] });
    h.add(new SphereGeometry(0.07, 6, 4), P.skin, { p: [-0.28, -0.02, 0.02], s: [0.6, 1, 0.8] });
    // Face (seen on the title screen).
    h.add(new SphereGeometry(0.042, 6, 4), P.eye, { p: [0.1, 0.0, -0.265], s: [0.8, 1.15, 0.5] });
    h.add(new SphereGeometry(0.042, 6, 4), P.eye, { p: [-0.1, 0.0, -0.265], s: [0.8, 1.15, 0.5] });
    h.add(new SphereGeometry(0.014, 4, 3), "#ffffff", { p: [0.115, 0.02, -0.29] });
    h.add(new SphereGeometry(0.014, 4, 3), "#ffffff", { p: [-0.085, 0.02, -0.29] });
    h.add(new SphereGeometry(0.05, 6, 4), P.cheek, { p: [0.17, -0.08, -0.22], s: [1, 0.6, 0.4] });
    h.add(new SphereGeometry(0.05, 6, 4), P.cheek, { p: [-0.17, -0.08, -0.22], s: [1, 0.6, 0.4] });
    h.add(new BoxGeometry(0.07, 0.018, 0.02), P.eye, { p: [0, -0.1, -0.282], r: [0, 0, 0] });
    // Hair: a smooth cap over the top and back, studded with half-buried
    // round curls so it reads as soft curly hair rather than loose pebbles.
    h.add(new SphereGeometry(0.312, 14, 6, 0, Math.PI * 2, 0, Math.PI * 0.34), P.hair, {
      p: [0, 0.015, 0],
    });
    h.add(
      new SphereGeometry(
        0.308,
        12,
        5,
        -Math.PI * 0.12,
        Math.PI * 1.24,
        Math.PI * 0.3,
        Math.PI * 0.36,
      ),
      P.hair,
      {
        p: [0, 0.015, 0],
      },
    );
    const r = rng(12);
    let n = 0;
    for (let i = 0; i < 160 && n < 44; i++) {
      const u = r() * 2 - 1;
      const a = r() * Math.PI * 2;
      const s = Math.sqrt(1 - u * u);
      const x = s * Math.cos(a);
      const y = u;
      const z = s * Math.sin(a);
      // Keep the face and ears clear.
      if (z < -0.2 && y < 0.5) continue;
      if (y < -0.3) continue;
      if (y < 0.12 && Math.abs(x) > 0.8 && z < 0.4) continue;
      n++;
      const rad = 0.055 + r() * 0.028;
      h.add(new IcosahedronGeometry(rad, 1), r() < 0.6 ? P.hair : P.hairLight, {
        p: [x * 0.29, y * 0.29 + 0.025, z * 0.29],
        jitter: 0.06,
      });
    }
    // Fringe curls over the forehead.
    for (let i = 0; i < 6; i++)
      h.add(new IcosahedronGeometry(0.058, 1), i % 2 ? P.hairLight : P.hair, {
        p: [-0.19 + i * 0.076, 0.165 + (i % 2) * 0.025, -0.235 + Math.abs(i - 2.5) * 0.012],
      });
    this.head.add(this.mesh(h.build()));

    // --- Arms ---
    const upper = new GeoBuilder()
      .add(new CapsuleGeometry(0.06, 0.18, 2, 6), P.skin, { p: [0, -0.13, 0] })
      .add(new ConeGeometry(0.1, 0.16, 7, 1, true), P.tunic, {
        p: [0, -0.05, 0],
        r: [Math.PI, 0, 0],
      })
      .build();
    const fore = new GeoBuilder()
      .add(new CapsuleGeometry(0.055, 0.15, 2, 6), P.skin, { p: [0, -0.1, 0] })
      .add(new IcosahedronGeometry(0.07, 1), P.skin, { p: [0, -0.24, 0] })
      .add(new TorusGeometry(0.058, 0.014, 3, 8), P.belt, {
        p: [0, -0.15, 0],
        r: [Math.PI / 2, 0, 0],
      })
      .build();
    this.geos.push(upper, fore);
    for (const [arm, fa, s] of [
      [this.armL, this.foreL, -1],
      [this.armR, this.foreR, 1],
    ] as const) {
      arm.position.set(s * 0.25, 0.36, 0);
      arm.add(part(upper, this.mat));
      fa.position.set(0, -0.25, 0);
      fa.add(part(fore, this.mat));
      arm.add(fa);
      this.torso.add(arm);
    }

    // --- Legs with sandals ---
    const thigh = new GeoBuilder()
      .add(new CapsuleGeometry(0.075, 0.16, 2, 6), P.skin, { p: [0, -0.14, 0] })
      .build();
    const shin = new GeoBuilder()
      .add(new CapsuleGeometry(0.065, 0.18, 2, 6), P.skin, { p: [0, -0.13, 0] })
      .add(new TorusGeometry(0.068, 0.014, 3, 8), P.sandal, {
        p: [0, -0.2, 0],
        r: [Math.PI / 2, 0, 0],
      })
      .add(new TorusGeometry(0.068, 0.014, 3, 8), P.sandal, {
        p: [0, -0.1, 0],
        r: [Math.PI / 2 + 0.3, 0, 0],
      })
      .add(new BoxGeometry(0.13, 0.05, 0.25), P.sandal, { p: [0, -0.3, -0.04] })
      .add(new BoxGeometry(0.11, 0.05, 0.2), P.skin, { p: [0, -0.26, -0.05] })
      .add(new BoxGeometry(0.135, 0.03, 0.04), P.belt, { p: [0, -0.24, -0.1] })
      .build();
    this.geos.push(thigh, shin);
    for (const [leg, sh, s] of [
      [this.legL, this.shinL, -1],
      [this.legR, this.shinR, 1],
    ] as const) {
      leg.position.set(s * 0.12, -0.1, 0);
      leg.add(part(thigh, this.mat));
      sh.position.set(0, -0.26, 0);
      sh.add(part(shin, this.mat));
      leg.add(sh);
      this.hips.add(leg);
    }
  }

  /** The sling dangling from the right hand: two cords and a pouch with a stone. */
  private slingGeo(): BufferGeometry {
    const b = new GeoBuilder();
    b.add(new CylinderGeometry(0.008, 0.008, 0.36, 3), P.sling, {
      p: [0.025, -0.32, 0],
      r: [0, 0, 0.06],
    });
    b.add(new CylinderGeometry(0.008, 0.008, 0.36, 3), P.sling, {
      p: [-0.025, -0.32, 0],
      r: [0, 0, -0.06],
    });
    b.add(new SphereGeometry(0.05, 6, 4), P.sandal, { p: [0, -0.5, 0], s: [1, 0.7, 1] });
    b.add(new IcosahedronGeometry(0.035, 0), P.stoneGrey, { p: [0, -0.47, 0] });
    return b.build();
  }

  /** Poses the joints for this frame. */
  update(p: DavidPose) {
    const run = p.run;
    const ph = p.phase;
    const s = Math.sin(ph);
    const c = Math.cos(ph);
    const air = p.lift > 0.02 ? 1 : 0;
    const duck = p.duck;

    // Run cycle.
    let legL = s * 0.95 * run;
    let legR = -s * 0.95 * run;
    let kneeL = -(0.15 + 1.1 * Math.max(0, -Math.cos(ph - 0.9))) * run;
    let kneeR = -(0.15 + 1.1 * Math.max(0, Math.cos(ph - 0.9))) * run;
    let armL = -s * 0.85 * run;
    let armR = s * 0.85 * run;
    let elbowL = 0.25 + 1.0 * run;
    let elbowR = 0.25 + 1.0 * run;
    let armSpreadL = 0.12;
    let armSpreadR = -0.12;
    let lean = -0.2 * run;
    let hipsY = 0.66 + Math.abs(c) * 0.06 * run - 0.03 * run;
    let twist = s * 0.14 * run;
    let headX = 0.1 * run;

    // Idle breathing (title screen and standing).
    const idle = 1 - run;
    if (idle > 0) {
      const br = Math.sin(p.time * 2.2);
      hipsY += br * 0.008 * idle;
      armSpreadL += (0.08 + br * 0.03) * idle;
      armSpreadR -= (0.08 + br * 0.03) * idle;
      headX += Math.sin(p.time * 0.9) * 0.05 * idle;
      twist += Math.sin(p.time * 0.6) * 0.1 * idle;
    }

    // Jump: legs tucked on the way up, reaching down on the way down.
    if (air) {
      const up = p.vy > 0 ? 1 : 0;
      legL = up ? 0.9 : 0.35;
      legR = up ? -0.2 : -0.35;
      kneeL = up ? -1.5 : -0.5;
      kneeR = up ? -0.9 : -0.4;
      armL = -0.6;
      armR = -0.6;
      armSpreadL = 0.9;
      armSpreadR = -0.9;
      elbowL = elbowR = 0.6;
      lean = up ? -0.3 : -0.1;
      twist = 0;
    }

    // Duck: a deep crouch, leaning forward with the arms tucked.
    if (duck > 0) {
      const k = duck;
      const mix = (a: number, b: number) => a + (b - a) * k;
      legL = mix(legL, 1.75 + s * 0.15);
      legR = mix(legR, 1.75 - s * 0.15);
      kneeL = mix(kneeL, -2.3);
      kneeR = mix(kneeR, -2.3);
      armL = mix(armL, 0.4);
      armR = mix(armR, 0.4);
      elbowL = mix(elbowL, 1.6);
      elbowR = mix(elbowR, 1.6);
      lean = mix(lean, -1.05);
      hipsY = mix(hipsY, 0.32);
      headX = mix(headX, 0.6);
      twist *= 1 - k;
    }

    // Sling throw: the right arm whirls overhead, then snaps forward.
    if (p.sling > 0) {
      const t = p.sling;
      if (t < 0.65) {
        const w = (t / 0.65) * Math.PI * 4;
        armR = -2.6 + Math.sin(w) * 0.25;
        armSpreadR = -0.25 + Math.cos(w) * 0.25;
        elbowR = 0.3;
      } else {
        const k = (t - 0.65) / 0.35;
        armR = -2.6 + k * 3.4;
        elbowR = 0.2;
        armSpreadR = -0.1;
      }
    }

    // Hit: thrown back, arms out.
    if (p.hit > 0) {
      const k = p.hit;
      lean += 0.55 * k;
      armL -= 1.2 * k;
      armR -= 1.2 * k;
      armSpreadL += 0.8 * k;
      armSpreadR -= 0.8 * k;
      headX -= 0.4 * k;
    }

    this.hips.position.y = hipsY;
    this.hips.rotation.set(0, twist * 0.4, 0);
    this.torso.rotation.set(lean, twist, -p.lean * 0.1);
    this.head.rotation.set(headX - lean * 0.45, -twist * 0.8, p.lean * 0.08);
    this.armL.rotation.set(armL, 0, armSpreadL);
    this.armR.rotation.set(armR, 0, armSpreadR);
    this.foreL.rotation.set(elbowL, 0, 0);
    this.foreR.rotation.set(elbowR, 0, 0);
    this.legL.rotation.set(legL - lean * 0.15, 0, -0.03);
    this.legR.rotation.set(legR - lean * 0.15, 0, 0.03);
    this.shinL.rotation.set(kneeL, 0, 0);
    this.shinR.rotation.set(kneeR, 0, 0);
    // Sling swings with the arm.
    this.slingCord.rotation.set(-elbowR * 0.6 + Math.sin(ph * 0.5) * 0.2 * run, 0, 0);

    // Squash on landing, stretch in the air.
    const sq = p.land * 0.14;
    const st = air ? Math.min(0.06, Math.abs(p.vy) * 0.008) : 0;
    this.body.scale.set(1 + sq * 0.6 - st * 0.4, 1 - sq + st, 1 + sq * 0.6 - st * 0.4);
    this.body.rotation.z = -p.lean * 0.12;
    this.root.position.y = p.lift;
  }

  dispose() {
    for (const g of this.geos) g.dispose();
    this.slingCord.geometry.dispose();
  }
}
