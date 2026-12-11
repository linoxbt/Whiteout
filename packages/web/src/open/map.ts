/**
 * Hollowmere open world: the town map in metres. One map tile is T metres; the
 * 24 x 24 tile grid is the same grid the on-chain hunt uses, so a tile is a lot.
 * Static shapes (house walls with a door gap, trees, snowbanks) and street props
 * (lamps, mailboxes, benches, snowmen, bins, hydrants) all come from here, so the
 * physics and the 3D view agree on where everything is.
 */
import { H, ROAD_LINES, Tile, W, idx, inside, rng, type Building, type Town } from '../town/world';
import type { AABB, Circle } from './geom';

export const T = 5;
/** World x/z of a tile's centre. */
export const toX = (tx: number) => (tx + 0.5 - W / 2) * T;
export const toZ = (ty: number) => (ty + 0.5 - H / 2) * T;
export const tileX = (x: number) => Math.floor(x / T + W / 2);
export const tileZ = (z: number) => Math.floor(z / T + H / 2);
export const LANE = 1.25;
/** Half-width of the area people and cars may roam (town plus the snowfields around it). */
export const BOUND = W * T * 0.5 + 22;

export type PropKind = 'lamp' | 'mailbox' | 'bench' | 'snowman' | 'bin' | 'hydrant' | 'barrel' | 'sign';
export interface PropSpec {
  kind: PropKind;
  x: number;
  z: number;
  yaw: number;
}

/** A building's walls: an axis-aligned body; doorW > 0 leaves a gap (houses are solid: Lofi searches from the door). */
export interface BuildingShape {
  id: number;
  x: number;
  z: number;
  hx: number;
  hz: number;
  /** 0 north (-z), 1 east, 2 south (+z), 3 west. */
  doorSide: number;
  /** Door centre along that wall, as a world x (north/south walls) or z (east/west). */
  doorAt: number;
  doorW: number;
}

const WALL = 0.3;

/** The side of a building its door tile is on, and the door tile's centre along that side. */
export function doorOf(b: Building) {
  const side = b.door.y < b.y ? 0 : b.door.x >= b.x + b.w ? 1 : b.door.y >= b.y + b.h ? 2 : 3;
  const along = side === 0 || side === 2 ? toX(b.door.x) : toZ(b.door.y);
  return { side, along };
}

/** Default wall boxes when no 3D view has measured the real meshes (tests, the sim alone). */
export function defaultShape(b: Building): BuildingShape {
  const shop = b.kind !== 'house';
  const cx = (b.x + b.w / 2 - W / 2) * T;
  const cz = (b.y + b.h / 2 - H / 2) * T;
  const { side, along } = doorOf(b);
  const half = (shop ? 0.82 : 0.7) * T;
  const depth = (shop ? 0.72 : 0.62) * T;
  const ns = side === 0 || side === 2;
  return { id: b.id, x: cx, z: cz, hx: ns ? half : depth, hz: ns ? depth : half, doorSide: side, doorAt: along, doorW: 0 };
}

/** The four walls of a building as thin boxes, leaving a door gap. */
export function wallsOf(s: BuildingShape): AABB[] {
  const out: AABB[] = [];
  const x0 = s.x - s.hx;
  const x1 = s.x + s.hx;
  const z0 = s.z - s.hz;
  const z1 = s.z + s.hz;
  const t = WALL / 2;
  const horiz = (z: number, gap: boolean) => {
    if (!gap) return out.push({ x: s.x, z, hx: s.hx, hz: t });
    const a = Math.max(x0 + 0.4, Math.min(x1 - 0.4 - s.doorW, s.doorAt - s.doorW / 2));
    const b = a + s.doorW;
    if (a > x0) out.push({ x: (x0 + a) / 2, z, hx: (a - x0) / 2, hz: t });
    if (x1 > b) out.push({ x: (b + x1) / 2, z, hx: (x1 - b) / 2, hz: t });
    return 0;
  };
  const vert = (x: number, gap: boolean) => {
    if (!gap) return out.push({ x, z: s.z, hx: t, hz: s.hz });
    const a = Math.max(z0 + 0.4, Math.min(z1 - 0.4 - s.doorW, s.doorAt - s.doorW / 2));
    const b = a + s.doorW;
    if (a > z0) out.push({ x, z: (z0 + a) / 2, hx: t, hz: (a - z0) / 2 });
    if (z1 > b) out.push({ x, z: (b + z1) / 2, hx: t, hz: (z1 - b) / 2 });
    return 0;
  };
  horiz(z0, s.doorSide === 0);
  vert(x1, s.doorSide === 1);
  horiz(z1, s.doorSide === 2);
  vert(x0, s.doorSide === 3);
  return out;
}

/** Where the door opening is, in world coordinates, and the point just outside it. */
export function doorPoint(s: BuildingShape) {
  const a = Math.max((s.doorSide % 2 ? s.z - s.hz : s.x - s.hx) + 0.4, Math.min((s.doorSide % 2 ? s.z + s.hz : s.x + s.hx) - 0.4 - s.doorW, s.doorAt - s.doorW / 2));
  const c = a + s.doorW / 2;
  const n = [
    [0, -1],
    [1, 0],
    [0, 1],
    [-1, 0],
  ][s.doorSide]!;
  const wx = s.doorSide % 2 ? s.x + n[0]! * s.hx : c;
  const wz = s.doorSide % 2 ? c : s.z + n[1]! * s.hz;
  return { x: wx, z: wz, outX: wx + n[0]! * 1.2, outZ: wz + n[1]! * 1.2, inX: wx - n[0]! * 1.4, inZ: wz - n[1]! * 1.4, nx: n[0]!, nz: n[1]! };
}

export const insideShape = (s: BuildingShape, x: number, z: number, pad = 0) => Math.abs(x - s.x) < s.hx - pad && Math.abs(z - s.z) < s.hz - pad;

/** One pine per forest tile, at a stable spot, when no 3D view supplied the real ones. */
export function defaultTrees(town: Town): Circle[] {
  const r = rng(town.seed ^ 0x7ee5);
  const out: Circle[] = [];
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++)
      if (town.tiles[idx(x, y)] === Tile.FOREST) out.push({ x: toX(x) + (r.next() - 0.5) * 2, z: toZ(y) + (r.next() - 0.5) * 2, r: 0.45 });
  return out;
}

const isRoad = (t: Town, x: number, y: number) => inside(x, y) && t.tiles[idx(x, y)] === Tile.ROAD;
const isOpen = (t: Town, x: number, y: number) => inside(x, y) && t.tiles[idx(x, y)] === Tile.SNOW;

/** Street furniture: lamps along every street, mailboxes, benches, snowmen, bins, hydrants. */
export function generateProps(town: Town): PropSpec[] {
  const r = rng(town.seed ^ 0x9e0b);
  const out: PropSpec[] = [];
  const used = new Set<number>();
  const doors = new Set(town.buildings.map((b) => idx(b.door.x, b.door.y)));
  const edge = T / 2 - 0.5;
  // Lamps: every third tile along each street, alternating sides, on the kerb.
  for (const line of ROAD_LINES)
    for (let k = 0; k < W; k += 2) {
      if (ROAD_LINES.some((l) => Math.abs(l - k) <= 2)) continue;
      const side = (k / 2) % 2 ? 1 : -1;
      if (isOpen(town, k, line + side) || town.tiles[idx(k, line + side)] === Tile.FOREST)
        out.push({ kind: 'lamp', x: toX(k), z: toZ(line) + side * (T / 2 + 0.8), yaw: side > 0 ? Math.PI : 0 });
      if (isOpen(town, line - side, k) || town.tiles[idx(line - side, k)] === Tile.FOREST)
        out.push({ kind: 'lamp', x: toX(line) - side * (T / 2 + 0.8), z: toZ(k), yaw: side > 0 ? Math.PI / 2 : -Math.PI / 2 });
    }
  // Hydrants: one corner of each crossing.
  for (const a of ROAD_LINES)
    for (const b of ROAD_LINES) {
      const sx = r.next() < 0.5 ? 1 : -1;
      const sz = r.next() < 0.5 ? 1 : -1;
      out.push({ kind: 'hydrant', x: toX(a) + sx * (T / 2 + 2.4), z: toZ(b) + sz * (T / 2 + 2.4), yaw: 0 });
    }
  // A mailbox by every house's door, on the street side when there is one.
  for (const b of town.buildings) {
    if (b.kind !== 'house') continue;
    const { x, y } = b.door;
    const nearRoad = [
      [0, -1],
      [1, 0],
      [0, 1],
      [-1, 0],
    ].find(([dx, dy]) => isRoad(town, x + dx!, y + dy!));
    const ox = nearRoad ? nearRoad[0]! * (T / 2 - 0.6) : 1.4;
    const oz = nearRoad ? nearRoad[1]! * (T / 2 - 0.6) : 1.4;
    const px = toX(x) + ox + (nearRoad && nearRoad[0] === 0 ? 1.5 : 0);
    const pz = toZ(y) + oz + (nearRoad && nearRoad[1] === 0 ? 1.5 : 0);
    out.push({ kind: 'mailbox', x: px, z: pz, yaw: nearRoad ? Math.atan2(nearRoad[0]!, nearRoad[1]!) : 0 });
    used.add(idx(x, y));
  }
  // Benches and bins outside the shops; barrels by the garage.
  for (const b of town.buildings) {
    if (b.kind === 'house') continue;
    const { x, y } = b.door;
    if (b.kind === 'garage') {
      for (let i = 0; i < 3; i++) out.push({ kind: 'barrel', x: toX(x) + 1.6 + i * 0.75, z: toZ(y) - 1.5, yaw: r.next() * 6 });
    } else {
      out.push({ kind: 'bench', x: toX(x) - 1.4, z: toZ(y) + 1.2, yaw: r.next() < 0.5 ? 0 : Math.PI / 2 });
      out.push({ kind: 'bin', x: toX(x) + 1.7, z: toZ(y) - 1.4, yaw: 0 });
    }
  }
  // Snowmen, bins and benches scattered over open snow (never on a doorstep).
  const open: number[] = [];
  for (let i = 0; i < W * H; i++) if (town.tiles[i] === Tile.SNOW && !doors.has(i) && !town.secret.hazards.has(i)) open.push(i);
  r.shuffle(open);
  const scatter: Array<[number, PropKind]> = [
    [7, 'snowman'],
    [6, 'bin'],
    [3, 'bench'],
  ];
  let k = 0;
  for (const [n, kind] of scatter)
    for (let i = 0; i < n && k < open.length; i++, k++) {
      const t = open[k]!;
      out.push({ kind, x: toX(t % W) + (r.next() - 0.5) * 2, z: toZ(Math.floor(t / W)) + (r.next() - 0.5) * 2, yaw: r.next() * Math.PI * 2 });
    }
  // A town sign on each road into Hollowmere.
  for (const line of ROAD_LINES.slice(1, 2)) {
    out.push({ kind: 'sign', x: toX(line) + edge + 0.6, z: toZ(H - 1) + T * 0.4, yaw: Math.PI });
    out.push({ kind: 'sign', x: toX(line) - edge - 0.6, z: toZ(0) - T * 0.4, yaw: 0 });
  }
  return out;
}

export interface PropStats {
  r: number;
  mass: number;
  /** Car speed (m/s) needed to knock it over; 0 = people can push it too. */
  knock: number;
  /** Fraction of a car's speed lost on knocking it. */
  drag: number;
  /** Knocked props that fly apart instead of tipping. */
  burst?: boolean;
}

export const PROP_STATS: Record<PropKind, PropStats> = {
  lamp: { r: 0.22, mass: 120, knock: 5.5, drag: 0.35 },
  hydrant: { r: 0.25, mass: 90, knock: 6, drag: 0.3 },
  mailbox: { r: 0.25, mass: 15, knock: 1.5, drag: 0.04 },
  bench: { r: 0.6, mass: 40, knock: 2.5, drag: 0.08 },
  snowman: { r: 0.55, mass: 30, knock: 1, drag: 0.08, burst: true },
  bin: { r: 0.32, mass: 10, knock: 0, drag: 0.02 },
  barrel: { r: 0.32, mass: 20, knock: 0, drag: 0.04 },
  sign: { r: 0.2, mass: 60, knock: 4, drag: 0.15 },
};
