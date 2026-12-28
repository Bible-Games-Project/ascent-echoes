// Procedural low-poly props of the 3D David map, built once per engine:
// sheep, haystacks, cottages, a well, gate arches, duck beams, manna, the
// bridge, clouds, and the distant hills with Bethlehem.

import {
  BoxGeometry,
  ConeGeometry,
  CylinderGeometry,
  DodecahedronGeometry,
  IcosahedronGeometry,
  LatheGeometry,
  OctahedronGeometry,
  PlaneGeometry,
  SphereGeometry,
  TorusGeometry,
  Vector2,
  type BufferGeometry,
} from "three";
import { GeoBuilder, rng } from "./geo";
import { P } from "./palette";

export const LANE = 1.65; // world units between lane centres
export const PATH_HALF = 2.95; // half width of the sandy path

const ico = (r: number, d = 0) => new IcosahedronGeometry(r, d);
const box = (w: number, h: number, d: number) => new BoxGeometry(w, h, d);
const cyl = (rt: number, rb: number, h: number, seg = 7) => new CylinderGeometry(rt, rb, h, seg);

/** A fluffy sheep about 1 unit tall, facing -z. `graze` lowers the head. */
export function sheepGeo(graze: boolean, seed = 3): BufferGeometry {
  const b = new GeoBuilder();
  const r = rng(seed);
  // Wool: a cluster of lumpy balls.
  const puffs: [number, number, number, number][] = [
    [0, 0.62, 0.05, 0.36],
    [0, 0.66, -0.3, 0.3],
    [0, 0.64, 0.38, 0.3],
    [0.2, 0.58, 0.1, 0.27],
    [-0.2, 0.58, 0.1, 0.27],
    [0.16, 0.62, -0.22, 0.24],
    [-0.16, 0.62, -0.22, 0.24],
    [0.15, 0.6, 0.36, 0.22],
    [-0.15, 0.6, 0.36, 0.22],
    [0, 0.85, 0.08, 0.24],
    [0, 0.82, -0.22, 0.2],
    [0, 0.8, 0.32, 0.2],
  ];
  for (const [x, y, z, rad] of puffs)
    b.add(ico(rad, rad > 0.3 ? 1 : 0), r() < 0.5 ? P.wool : P.woolShade, {
      p: [x, y, z],
      wobble: 0.05,
      seed: Math.floor(r() * 1000),
      jitter: 0.05,
    });
  // Legs.
  for (const [x, z] of [
    [0.15, -0.28],
    [-0.15, -0.28],
    [0.15, 0.3],
    [-0.15, 0.3],
  ] as const)
    b.add(cyl(0.05, 0.045, 0.4, 5), P.sheepFace, { p: [x, 0.2, z] });
  // Head with ears and a wool cap.
  const hy = graze ? 0.32 : 0.78;
  const hz = graze ? -0.62 : -0.56;
  const tilt = graze ? 0.9 : -0.15;
  b.add(box(0.24, 0.26, 0.34), P.sheepFace, { p: [0, hy, hz], r: [tilt, 0, 0], jitter: 0.03 });
  b.add(ico(0.15, 0), P.wool, { p: [0, hy + 0.13, hz + 0.08], wobble: 0.03 });
  b.add(box(0.2, 0.06, 0.1), P.sheepFace, { p: [0.17, hy + 0.06, hz + 0.08], r: [0, 0, -0.5] });
  b.add(box(0.2, 0.06, 0.1), P.sheepFace, { p: [-0.17, hy + 0.06, hz + 0.08], r: [0, 0, 0.5] });
  if (!graze) {
    b.add(ico(0.035, 0), "#fffaf0", { p: [0.08, hy + 0.04, hz - 0.16] });
    b.add(ico(0.035, 0), "#fffaf0", { p: [-0.08, hy + 0.04, hz - 0.16] });
  }
  // Tail.
  b.add(ico(0.1, 0), P.wool, { p: [0, 0.7, 0.62] });
  return b.build();
}

/** A golden haystack, about 1.35 units tall. */
export function haystackGeo(): BufferGeometry {
  const b = new GeoBuilder();
  const pts: Vector2[] = [];
  for (let i = 0; i <= 6; i++) {
    const t = i / 6;
    const y = t * 1.3;
    const rad = 0.78 * Math.pow(1 - t, 0.55) + 0.02;
    pts.push(new Vector2(rad, y));
  }
  b.add(new LatheGeometry(pts, 9), P.hay, { wobble: 0.07, jitter: 0.1, seed: 11 });
  b.add(new TorusGeometry(0.62, 0.05, 4, 10), P.rope, { p: [0, 0.42, 0], r: [Math.PI / 2, 0, 0] });
  b.add(new ConeGeometry(0.12, 0.25, 5), P.hayDark, { p: [0, 1.38, 0] });
  // Loose straw at the base.
  const r = rng(4);
  for (let i = 0; i < 6; i++) {
    const a = r() * Math.PI * 2;
    b.add(box(0.3, 0.04, 0.08), P.hayLight, {
      p: [Math.cos(a) * 0.82, 0.02, Math.sin(a) * 0.82],
      r: [0, a + 1.2, 0],
    });
  }
  return b.build();
}

/** Two round bales (roadside decoration). */
export function balesGeo(): BufferGeometry {
  const b = new GeoBuilder();
  b.add(cyl(0.42, 0.42, 0.7, 10), P.hay, { p: [0, 0.42, 0], r: [0, 0, Math.PI / 2], jitter: 0.08 });
  b.add(cyl(0.38, 0.38, 0.6, 10), P.hayLight, {
    p: [0.15, 0.38, 0.85],
    r: [0, 0.6, Math.PI / 2],
    jitter: 0.08,
  });
  return b.build();
}

/**
 * A whitewashed Judean house with a flat roof and parapet, about 2.4 units
 * wide. `v` picks size and colour variants.
 */
export function cottageGeo(v: number): BufferGeometry {
  const b = new GeoBuilder();
  const r = rng(20 + v);
  const w = 2.6 + r() * 0.8;
  const d = 2.4 + r() * 0.6;
  const h = 1.9 + r() * 0.5;
  const wall = [P.plaster, P.plasterWarm, P.plasterSand][v % 3];
  b.add(box(w, h, d), wall, { p: [0, h / 2, 0], jitter: 0.03 });
  // Parapet and roof beams poking out.
  b.add(box(w + 0.12, 0.18, d + 0.12), P.plasterShade, { p: [0, h + 0.05, 0], jitter: 0.02 });
  for (let i = 0; i < 4; i++)
    b.add(cyl(0.05, 0.05, 0.4, 5), P.woodDark, {
      p: [-w / 2 + 0.35 + i * ((w - 0.7) / 3), h - 0.25, d / 2 + 0.12],
      r: [Math.PI / 2, 0, 0],
    });
  // Door, window, and a stair to the roof on one side.
  b.add(box(0.62, 1.15, 0.06), P.door, { p: [w * 0.18, 0.58, d / 2 + 0.02] });
  b.add(box(0.74, 0.1, 0.1), P.woodDark, { p: [w * 0.18, 1.2, d / 2 + 0.04] });
  b.add(box(0.42, 0.38, 0.06), P.window, { p: [-w * 0.26, 1.25, d / 2 + 0.02] });
  b.add(box(0.42, 0.38, 0.06), P.window, { p: [w / 2 + 0.02, 1.25, 0], r: [0, Math.PI / 2, 0] });
  if (v % 2 === 0) {
    // Awning over the door.
    b.add(box(1.1, 0.06, 0.6), P.awning, { p: [w * 0.18, 1.45, d / 2 + 0.3], r: [0.25, 0, 0] });
    b.add(cyl(0.03, 0.03, 1.45, 4), P.woodDark, { p: [w * 0.18 - 0.5, 0.72, d / 2 + 0.55] });
    b.add(cyl(0.03, 0.03, 1.45, 4), P.woodDark, { p: [w * 0.18 + 0.5, 0.72, d / 2 + 0.55] });
  } else {
    // A small upper room.
    b.add(box(w * 0.45, 0.9, d * 0.5), wall, { p: [-w * 0.2, h + 0.5, -d * 0.15], jitter: 0.03 });
    b.add(box(w * 0.45 + 0.1, 0.12, d * 0.5 + 0.1), P.plasterShade, {
      p: [-w * 0.2, h + 0.98, -d * 0.15],
    });
    b.add(box(0.3, 0.5, 0.05), P.door, { p: [-w * 0.2, h + 0.3, -d * 0.15 + d * 0.25 + 0.01] });
  }
  // Clay pots by the wall.
  b.add(new SphereGeometry(0.2, 6, 4), P.clay, { p: [-w / 2 + 0.3, 0.2, d / 2 + 0.3] });
  b.add(new SphereGeometry(0.15, 6, 4), P.clayDark, { p: [-w / 2 + 0.62, 0.15, d / 2 + 0.38] });
  return b.build();
}

/** A stone well with a little wooden roof. */
export function wellGeo(): BufferGeometry {
  const b = new GeoBuilder();
  const r = rng(9);
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    for (let k = 0; k < 2; k++)
      b.add(box(0.36, 0.28, 0.22), r() < 0.5 ? P.stone : P.stoneLight, {
        p: [Math.cos(a + k * 0.3) * 0.6, 0.14 + k * 0.28, Math.sin(a + k * 0.3) * 0.6],
        r: [0, -a - k * 0.3, 0],
        jitter: 0.08,
      });
  }
  b.add(cyl(0.5, 0.5, 0.05, 10), P.water, { p: [0, 0.45, 0] });
  b.add(box(0.1, 1.5, 0.1), P.wood, { p: [0.62, 1.1, 0] });
  b.add(box(0.1, 1.5, 0.1), P.wood, { p: [-0.62, 1.1, 0] });
  b.add(cyl(0.06, 0.06, 1.3, 6), P.woodDark, { p: [0, 1.45, 0], r: [0, 0, Math.PI / 2] });
  b.add(box(1.6, 0.06, 0.75), P.roofWood, { p: [0, 1.95, 0.3], r: [0.55, 0, 0] });
  b.add(box(1.6, 0.06, 0.75), P.roofWood, { p: [0, 1.95, -0.3], r: [-0.55, 0, 0] });
  b.add(cyl(0.12, 0.1, 0.18, 6), P.wood, { p: [0, 1.15, 0] });
  return b.build();
}

/** A drystone wall segment, 2 units long. */
export function stoneWallGeo(seed: number): BufferGeometry {
  const b = new GeoBuilder();
  const r = rng(seed);
  for (let row = 0; row < 3; row++) {
    let x = -1 + (row % 2) * 0.15;
    while (x < 1) {
      const w = 0.25 + r() * 0.2;
      b.add(box(1, 1, 1), r() < 0.5 ? P.stone : P.stoneLight, {
        p: [Math.min(x + w / 2, 0.95), 0.12 + row * 0.19, (r() - 0.5) * 0.06],
        s: [w * 0.9, 0.18, 0.3],
        r: [(r() - 0.5) * 0.2, (r() - 0.5) * 0.3, (r() - 0.5) * 0.2],
        jitter: 0.1,
        seed: Math.floor(r() * 999),
      });
      x += w;
    }
  }
  return b.build();
}

/**
 * A wooden arch over one lane with a blank sign board (the answer text is a
 * separate textured plane on the board's front, at y = SIGN_Y).
 */
export const GATE_W = 1.5;
export const SIGN_Y = 2.25;
export const SIGN_W = 1.42;
export const SIGN_H = 0.78;
export function gateGeo(): BufferGeometry {
  const b = new GeoBuilder();
  const hw = GATE_W / 2;
  for (const s of [-1, 1]) {
    b.add(cyl(0.085, 0.1, 2.95, 6), P.wood, { p: [s * hw, 1.47, 0], jitter: 0.05 });
    b.add(cyl(0.16, 0.18, 0.2, 6), P.stone, { p: [s * hw, 0.1, 0] });
    // Flower garland at the foot of each post.
    b.add(ico(0.16, 0), P.leaf, { p: [s * hw, 0.25, -0.12] });
    b.add(ico(0.07, 0), P.flowerA, { p: [s * hw + 0.08, 0.36, -0.2] });
  }
  b.add(box(GATE_W + 0.5, 0.16, 0.18), P.woodDark, { p: [0, 2.95, 0], jitter: 0.04 });
  b.add(box(GATE_W + 0.3, 0.1, 0.14), P.wood, { p: [0, 2.78, 0] });
  // Board behind the sign plane.
  b.add(box(SIGN_W + 0.12, SIGN_H + 0.12, 0.08), P.woodDark, { p: [0, SIGN_Y, 0.02] });
  // Ropes.
  b.add(cyl(0.015, 0.015, 0.2, 3), P.rope, { p: [-SIGN_W * 0.35, SIGN_Y + SIGN_H / 2 + 0.12, 0] });
  b.add(cyl(0.015, 0.015, 0.2, 3), P.rope, { p: [SIGN_W * 0.35, SIGN_Y + SIGN_H / 2 + 0.12, 0] });
  return b.build();
}

/** Duck obstacle: a beam on two posts with a striped cloth hanging from it. */
export function beamGeo(): BufferGeometry {
  const b = new GeoBuilder();
  const hw = 0.78;
  for (const s of [-1, 1]) b.add(cyl(0.07, 0.08, 1.9, 6), P.wood, { p: [s * hw, 0.95, 0] });
  b.add(cyl(0.11, 0.11, 1.9, 7), P.woodDark, { p: [0, 1.62, 0], r: [0, 0, Math.PI / 2] });
  // Hanging cloth strips in red and cream (the "duck" warning).
  for (let i = 0; i < 6; i++) {
    const x = -0.62 + i * 0.25;
    b.add(box(0.2, 0.36, 0.03), i % 2 ? P.cloth : P.clothRed, { p: [x, 1.36, 0], jitter: 0.02 });
  }
  return b.build();
}

/** Duck obstacle: a leafy bough tied between two forked poles. */
export function boughGeo(): BufferGeometry {
  const b = new GeoBuilder();
  const r = rng(31);
  for (const s of [-1, 1]) b.add(cyl(0.06, 0.08, 1.85, 5), P.woodBark, { p: [s * 0.8, 0.92, 0] });
  b.add(cyl(0.09, 0.12, 2.0, 6), P.woodBark, { p: [0, 1.66, 0], r: [0, 0, Math.PI / 2 + 0.05] });
  for (let i = 0; i < 9; i++)
    b.add(ico(0.2 + r() * 0.12, 0), r() < 0.5 ? P.leaf : P.leafLight, {
      p: [-0.85 + i * 0.21, 1.72 + (r() - 0.3) * 0.18, (r() - 0.5) * 0.2],
      wobble: 0.05,
      seed: i,
    });
  // Hanging leaves.
  for (let i = 0; i < 5; i++)
    b.add(ico(0.1, 0), P.leafFall, { p: [-0.6 + i * 0.3, 1.42 + r() * 0.08, 0.02] });
  return b.build();
}

/** A golden manna wafer (the collectible), about 0.42 across. */
export function mannaGeo(): BufferGeometry {
  const b = new GeoBuilder();
  b.add(new OctahedronGeometry(0.2, 1), P.manna, { s: [1, 0.5, 1], jitter: 0.12 });
  b.add(new OctahedronGeometry(0.1, 0), P.mannaLight, { p: [0, 0.05, 0], s: [1, 0.6, 1] });
  return b.build();
}

/** The stream bridge: planks across the water and two rails. */
export function bridgeGeo(len: number): BufferGeometry {
  const b = new GeoBuilder();
  const r = rng(5);
  const w = PATH_HALF * 2 + 0.6;
  for (let z = -len / 2 + 0.2; z < len / 2; z += 0.42)
    b.add(box(w, 0.1, 0.38), r() < 0.5 ? P.plank : P.plankDark, {
      p: [0, 0.06 + (r() - 0.5) * 0.02, z],
      r: [0, (r() - 0.5) * 0.03, 0],
      jitter: 0.05,
    });
  for (const s of [-1, 1]) {
    b.add(box(0.14, 0.14, len + 0.4), P.woodDark, { p: [s * (w / 2 + 0.05), 0.85, 0] });
    for (let z = -len / 2; z <= len / 2 + 0.01; z += len / 3) {
      b.add(box(0.14, 1.3, 0.14), P.wood, { p: [s * (w / 2 + 0.05), 0.35, z] });
    }
    b.add(box(0.22, 0.5, len + 0.4), P.woodDark, { p: [s * (w / 2 + 0.05), -0.25, 0] });
  }
  return b.build();
}

/** A cheap grass tuft (a few blades, 3 triangles each). */
export function tuftGeo(seed: number): BufferGeometry {
  const b = new GeoBuilder();
  const r = rng(seed);
  const n = 6;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + r() * 0.5;
    const d = 0.04 + r() * 0.08;
    const h = 0.16 + r() * 0.16;
    b.add(new ConeGeometry(0.035, h, 3, 1, true), r() < 0.5 ? P.leaf : P.leafLight, {
      p: [Math.cos(a) * d, h / 2, Math.sin(a) * d],
      r: [Math.sin(a) * 0.35, r() * 3, -Math.cos(a) * 0.35],
      jitter: 0.08,
    });
  }
  return b.build();
}

/** Reeds and pebbles for a stream bank. */
export function reedsGeo(seed: number): BufferGeometry {
  const b = new GeoBuilder();
  const r = rng(seed);
  for (let i = 0; i < 7; i++)
    b.add(new ConeGeometry(0.035, 0.6 + r() * 0.5, 3), r() < 0.5 ? P.reed : P.leaf, {
      p: [(r() - 0.5) * 0.6, 0.3, (r() - 0.5) * 0.4],
      r: [(r() - 0.5) * 0.3, 0, (r() - 0.5) * 0.3],
    });
  for (let i = 0; i < 3; i++)
    b.add(new DodecahedronGeometry(0.08 + r() * 0.06, 0), P.stoneLight, {
      p: [(r() - 0.5) * 0.8, 0.04, (r() - 0.5) * 0.6],
    });
  return b.build();
}

/** A puffy low-poly cloud. */
export function cloudGeo(seed: number): BufferGeometry {
  const b = new GeoBuilder();
  const r = rng(seed);
  const n = 5 + Math.floor(r() * 3);
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1) - 0.5;
    const rad = (1 - Math.abs(t) * 1.1) * 2.6 + r() * 0.8;
    b.add(ico(rad, 1), r() < 0.6 ? P.cloud : P.cloudShade, {
      p: [t * 9, rad * 0.35 + r() * 0.4, (r() - 0.5) * 1.5],
      s: [1, 0.75, 0.9],
      wobble: 0.3,
      seed: i + seed,
      jitter: 0.03,
    });
  }
  return b.build();
}

/**
 * A distant range of soft hills, `w` wide, made of a displaced strip. The
 * colours are already tinted towards the haze (they draw without fog).
 */
export function hillsGeo(
  seed: number,
  w: number,
  h: number,
  col: string,
  top: string,
): BufferGeometry {
  const b = new GeoBuilder();
  const r = rng(seed);
  const n = 26;
  const g = new PlaneGeometry(w, h, n, 3);
  const pa = g.getAttribute("position");
  const ph = r() * 10;
  for (let i = 0; i < pa.count; i++) {
    const x = pa.getX(i);
    const y = pa.getY(i);
    const t = (y + h / 2) / h; // 0 bottom .. 1 top
    const u = x / w;
    const ridge =
      0.55 +
      0.25 * Math.sin(u * 7.1 + ph) +
      0.15 * Math.sin(u * 15.3 + ph * 2) +
      0.08 * Math.sin(u * 31 + ph * 3);
    pa.setY(i, t * h * ridge);
    pa.setZ(i, -t * h * 0.6 + (r() - 0.5) * h * 0.05);
  }
  b.add(g, col, { jitter: 0.04, seed });
  // A lighter crest band for depth.
  void top;
  return b.build();
}

/** Bethlehem: a cluster of white flat-roofed houses on a hilltop. */
export function townGeo(): BufferGeometry {
  const b = new GeoBuilder();
  const r = rng(77);
  // The hill.
  const pts: Vector2[] = [];
  for (let i = 0; i <= 8; i++) {
    const t = i / 8;
    pts.push(new Vector2(30 * (1 - t) * (1 - t * 0.3) + 0.5, Math.pow(t, 0.8) * 13));
  }
  b.add(new LatheGeometry(pts.reverse(), 14), P.farHill, { wobble: 1.2, jitter: 0.05, seed: 4 });
  // Houses stacked up the slope, densest at the top.
  for (let i = 0; i < 46; i++) {
    const a = r() * Math.PI * 2;
    const d = Math.pow(r(), 0.7) * 15;
    const y = 13 * Math.pow(1 - d / 30, 2.2) - 0.5;
    const s = 1.3 + r() * 1.4;
    b.add(box(s * (1 + r()), s * (0.8 + r() * 0.8), s), r() < 0.7 ? P.townWall : P.townWallWarm, {
      p: [Math.cos(a) * d, y + s * 0.4, Math.sin(a) * d],
      r: [0, r() * Math.PI, 0],
      jitter: 0.06,
    });
  }
  // A tower and a few dark cypresses.
  b.add(box(2, 6, 2), P.townWall, { p: [1, 14.5, 0] });
  b.add(box(2.4, 0.5, 2.4), P.townWallWarm, { p: [1, 17.7, 0] });
  for (let i = 0; i < 9; i++) {
    const a = r() * Math.PI * 2;
    const d = 6 + r() * 12;
    const y = 13 * Math.pow(1 - d / 30, 2.2) - 0.5;
    b.add(new ConeGeometry(0.8, 4.5, 5), P.farTree, {
      p: [Math.cos(a) * d, y + 2, Math.sin(a) * d],
    });
  }
  return b.build();
}
