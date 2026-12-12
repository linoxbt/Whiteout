/**
 * Hollowmere open world: the physics and the town's life, with no DOM and no 3D.
 *
 * - Lofi walks, sprints and jumps, pushes through crowds, and can climb into any car.
 * - Cars use an arcade model with grip that changes with the surface: ploughed road
 *   holds, snow slides, the frozen lake barely grips. A handbrake turn drifts.
 * - Traffic keeps to its lane, picks a way at each crossing, brakes for anyone in
 *   front (people, rivals, other cars) and honks at whoever stands in the road.
 * - People walk the sidewalks, look before crossing, jump out of the way of a car
 *   bearing down on them, and fall when one hits them; they get up angry.
 * - Lamps, mailboxes, benches, snowmen and bins get knocked over or burst.
 * - Hit people or cars and the Constable comes after you (heat, shown as snowflakes).
 * - In the live hunt a gate keeps Lofi inside the lots the chain allows.
 */
import { ROAD_LINES, Tile, W, H, idx, inside, rng, type Town } from '../town/world';
import {
  circleAabb,
  circleCircle,
  clamp,
  fwd,
  local,
  obbAabb,
  obbCircle,
  obbObb,
  right,
  wrapAngle,
  type AABB,
  type Circle,
  type V,
} from './geom';
import {
  BOUND,
  LANE,
  PROP_STATS,
  T,
  defaultShape,
  defaultTrees,
  generateProps,
  insideShape,
  tileX,
  tileZ,
  toX,
  toZ,
  wallsOf,
  type BuildingShape,
  type PropKind,
  type PropSpec,
} from './map';

export const GRAVITY = 18;
export const PERSON_R = 0.36;
export const WALK = 2.2;
export const RUN = 5.6;
export const SPRINT = 8.2;
export const JUMP_V = 5.6;
export const CAR_HX = 0.98;
export const CAR_HZ = 2.1;
export const WHEELBASE = 2.6;
export const CAR_MAX = 25;
export const AI_SPEED = 10.5;
export const KNOCK_SPEED = 2.4;
/** Most the front wheels turn at a speed (less lock when fast). */
export const steerLock = (v: number) => 0.7 / (1 + Math.abs(v) / 16);

export type Role = 'player' | 'rival' | 'villager' | 'folk' | 'constable' | 'elder';
export type PersonState = 'ok' | 'down' | 'getup' | 'dive';

export interface Person {
  id: string;
  role: Role;
  name: string;
  coat: string;
  x: number;
  z: number;
  y: number;
  vx: number;
  vz: number;
  vy: number;
  yaw: number;
  r: number;
  state: PersonState;
  /** Time of the current state's end. */
  until: number;
  /** Direction the person fell, and how far through the fall (0 to 1). */
  fallYaw: number;
  fall: number;
  grounded: boolean;
  /** Hidden: in a car, or inside a house the camera does not show. */
  hidden: boolean;
  inCar: number;
  /** Held still by the game (frozen in ice, being questioned, reading a clue). */
  holdUntil: number;
  /** Rivals: where the game's own rules put them. */
  puppet: V | null;
  /** AI walkers. */
  path: V[];
  waitUntil: number;
  speedPref: number;
  /** Seconds left before this person may dodge again. */
  dodgeCd: number;
  /** Folk who saw something run from the player for a while. */
  fleeUntil: number;
  /** Angry at the player until then (won't share what they know). */
  grudgeUntil: number;
  bark: { text: string; until: number } | null;
  /** How quickly they react to a car (seconds). */
  reflex: number;
  /** Cosmetic animation phase. */
  phase: number;
  home: number;
}

/** A point on an AI car's route; entry/exit points of a crossing carry its number. */
export interface RoutePt extends V {
  enter?: number;
  exit?: number;
  turn?: boolean;
  axis?: number;
}

export type CarKind = 'car' | 'plow' | 'constable' | 'van';
export interface Car {
  id: number;
  kind: CarKind;
  color: string;
  x: number;
  z: number;
  yaw: number;
  vx: number;
  vz: number;
  w: number;
  steer: number;
  throttle: number;
  hx: number;
  hz: number;
  mass: number;
  driver: 'ai' | 'player' | 'none';
  /** Lane following. */
  route: RoutePt[];
  /** The route point last passed (the start of the current lane segment). */
  prev: V | null;
  /** Seconds spent pulling around someone who will not move. */
  passing: number;
  /** Why an AI car is waiting (for debugging and tests). */
  why: string;
  stuck: number;
  dir: number;
  line: number;
  stopped: number;
  ignoreCarsUntil: number;
  hazardUntil: number;
  honkUntil: number;
  braking: boolean;
  damage: number;
  /** Seconds until an AI car that left town comes back. */
  away: number;
  chase: boolean;
}

export interface Prop {
  id: number;
  kind: PropKind;
  x: number;
  z: number;
  yaw: number;
  r: number;
  vx: number;
  vz: number;
  down: boolean;
  /** 0 standing, 1 lying flat. */
  tilt: number;
  tiltYaw: number;
  spin: number;
  gone: boolean;
  hitAt: number;
}

export interface Input {
  /** Wanted direction of travel on foot, in world space, length up to 1. */
  mx: number;
  mz: number;
  sprint: boolean;
  jump: boolean;
  /** Driving: -1 brake/reverse to 1 full throttle; steer -1 left to 1 right. */
  throttle: number;
  steer: number;
  handbrake: boolean;
  horn: boolean;
}

export const NO_INPUT: Input = { mx: 0, mz: 0, sprint: false, jump: false, throttle: 0, steer: 0, handbrake: false, horn: false };

export type OpenEvent =
  | { type: 'knockdown'; who: string; by: 'player' | 'car' | 'person'; speed: number; x: number; z: number }
  | { type: 'crash'; car: number; with: 'car' | 'wall' | 'tree' | 'prop' | 'bank'; speed: number; x: number; z: number; player: boolean }
  | { type: 'prop'; id: number; kind: PropKind; x: number; z: number; player: boolean }
  | { type: 'honk'; car: number; x: number; z: number }
  | { type: 'dodge'; who: string; x: number; z: number }
  | { type: 'bark'; who: string; text: string }
  | { type: 'enter'; car: number; jacked: boolean }
  | { type: 'exit'; car: number }
  | { type: 'heat'; level: number }
  | { type: 'caught' }
  | { type: 'land'; x: number; z: number }
  | { type: 'tile'; tx: number; ty: number; fromX: number; fromY: number }
  | { type: 'gate'; tx: number; ty: number }
  | { type: 'plow'; tile: number };

const DIR: V[] = [
  { x: 0, z: -1 },
  { x: 1, z: 0 },
  { x: 0, z: 1 },
  { x: -1, z: 0 },
];
const rightOf = (d: number) => DIR[(d + 1) % 4]!;

const FOLK_NAMES = ['Odile', 'Bjorn', 'Hester', 'Gus', 'Mira', 'Tomas', 'Ines', 'Ada', 'Rolf', 'Lene', 'Sami', 'Juno', 'Pell', 'Saga', 'Oskar', 'Vera', 'Nils', 'Edda'];
const COATS = ['#d6453d', '#2f7fb5', '#3f9a6d', '#c8901f', '#7b5bb5', '#e07a32', '#28828a', '#b5476f', '#5a6b7d', '#8c5a3c'];
const CAR_COLORS = ['#c0392b', '#2e86c1', '#f2f4f7', '#1e8449', '#d4ac0d', '#6c3483', '#34495e', '#e67e22'];
const ANGRY = ['Hey! Watch where you drive!', 'Ow! Who taught you to drive?', 'My back! Slow down!', 'Are you blind? I was walking here!', 'You yetis and your joyrides!'];
const SCARED = ['Whoa!', 'Look out!', 'Yikes!', 'Careful!'];
const JACKED = ['Hey! That is my car!', 'Bring it back in one piece!', 'Thief! Constable!'];

export interface OpenOptions {
  mode: 'practice' | 'live';
  seed?: number;
  shapes?: BuildingShape[];
  trees?: Circle[];
  props?: PropSpec[];
  folk?: number;
  traffic?: number;
  parked?: number;
  /** Where Lofi starts. */
  spawn?: V;
  /** Extra solid boxes, such as the Great Lantern's post. */
  obstacles?: AABB[];
}

/** Cost grid for walkers: roads are expensive so people cross them, not stroll down them. */
function walkCost(t: Town, i: number, avoid: (i: number) => boolean) {
  const v = t.tiles[i];
  if (v === Tile.BUILDING || v === Tile.FOREST || avoid(i)) return Infinity;
  if (v === Tile.ICE) return 9;
  if (v === Tile.ROAD) return 6;
  return 1;
}

/** Dijkstra over the 24 x 24 tiles (small enough for a plain array scan). */
export function walkPath(t: Town, from: number, to: number, avoid: (i: number) => boolean = () => false): number[] | null {
  const N = W * H;
  const dist = new Float64Array(N).fill(Infinity);
  const prev = new Int32Array(N).fill(-1);
  const done = new Uint8Array(N);
  dist[from] = 0;
  for (;;) {
    let u = -1;
    let best = Infinity;
    for (let i = 0; i < N; i++) if (!done[i] && dist[i]! < best) (best = dist[i]!), (u = i);
    if (u < 0) return null;
    if (u === to) break;
    done[u] = 1;
    const ux = u % W;
    const uy = Math.floor(u / W);
    for (const d of DIR) {
      const nx = ux + d.x;
      const ny = uy + d.z;
      if (!inside(nx, ny)) continue;
      const n = idx(nx, ny);
      if (done[n]) continue;
      const c = n === to ? 1 : walkCost(t, n, avoid);
      if (!Number.isFinite(c)) continue;
      if (best + c < dist[n]!) {
        dist[n] = best + c;
        prev[n] = u;
      }
    }
  }
  const out: number[] = [];
  for (let p = to; p !== from; p = prev[p]!) {
    if (p < 0) return null;
    out.push(p);
  }
  return out.reverse();
}

export class OpenWorld {
  readonly town: Town;
  readonly mode: 'practice' | 'live';
  readonly shapes: BuildingShape[];
  readonly walls: AABB[] = [];
  readonly trees: Circle[];
  /** Static shapes per tile, for quick lookups. */
  private cells: Array<{ walls: number[]; trees: number[] }> = [];
  people: Person[] = [];
  player: Person;
  cars: Car[] = [];
  props: Prop[] = [];
  /** Snowbanks on these tiles (a blizzard's drifts). */
  drifts = new Set<number>();
  /** Live hunt: which tiles Lofi may stand on right now (null: anywhere). */
  gate: ((tx: number, ty: number) => boolean) | null = null;
  /** Cars may be driven by the player (not in the live hunt). */
  canDrive = true;
  heat = 0;
  private heatCool = 0;
  caughtUntil = 0;
  events: OpenEvent[] = [];
  now = 0;
  private r: ReturnType<typeof rng>;
  private lastTile: { tx: number; ty: number };
  private nextId = 1000;

  constructor(town: Town, opts: OpenOptions) {
    this.town = town;
    this.mode = opts.mode;
    this.r = rng((opts.seed ?? town.seed) ^ 0x0be7);
    this.shapes = opts.shapes ?? town.buildings.map(defaultShape);
    this.trees = opts.trees ?? defaultTrees(town);
    for (const s of this.shapes) this.walls.push(...wallsOf(s));
    // The town's edge: a low snow wall beyond the woods.
    const e = BOUND;
    if (opts.obstacles) this.walls.push(...opts.obstacles);
    this.walls.push({ x: 0, z: -e - 1, hx: e + 2, hz: 1 }, { x: 0, z: e + 1, hx: e + 2, hz: 1 }, { x: -e - 1, z: 0, hx: 1, hz: e + 2 }, { x: e + 1, z: 0, hx: 1, hz: e + 2 });
    this.index();
    (opts.props ?? generateProps(town)).forEach((p, i) => {
      const st = PROP_STATS[p.kind];
      this.props.push({ id: i, kind: p.kind, x: p.x, z: p.z, yaw: p.yaw, r: st.r, vx: 0, vz: 0, down: false, tilt: 0, tiltYaw: 0, spin: 0, gone: false, hitAt: -99 });
    });
    const sp = opts.spawn ?? { x: toX(12), z: toZ(19) };
    this.player = this.person('lofi', 'player', 'Lofi', '#4da2ff', sp.x, sp.z);
    this.lastTile = { tx: tileX(sp.x), ty: tileZ(sp.z) };
    const folk = opts.folk ?? (this.mode === 'live' ? 14 : 10);
    for (let i = 0; i < folk; i++) this.spawnFolk('folk', FOLK_NAMES[i % FOLK_NAMES.length]!);
    const traffic = opts.traffic ?? 7;
    for (let i = 0; i < traffic; i++) this.spawnTraffic(i === 0 ? 'plow' : i === 1 ? 'van' : 'car');
    const parked = opts.parked ?? (this.mode === 'live' ? 4 : 6);
    for (let i = 0; i < parked; i++) this.spawnParked();
  }

  // --- Setup ---------------------------------------------------------------------

  private index() {
    this.cells = Array.from({ length: W * H }, () => ({ walls: [], trees: [] }));
    const add = (x0: number, z0: number, x1: number, z1: number, f: (c: { walls: number[]; trees: number[] }) => void) => {
      for (let ty = Math.max(0, tileZ(z0) - 1); ty <= Math.min(H - 1, tileZ(z1) + 1); ty++)
        for (let tx = Math.max(0, tileX(x0) - 1); tx <= Math.min(W - 1, tileX(x1) + 1); tx++) f(this.cells[idx(tx, ty)]!);
    };
    this.walls.forEach((w, i) => add(w.x - w.hx, w.z - w.hz, w.x + w.hx, w.z + w.hz, (c) => c.walls.push(i)));
    this.trees.forEach((t, i) => add(t.x - t.r, t.z - t.r, t.x + t.r, t.z + t.r, (c) => c.trees.push(i)));
  }

  private near(x: number, z: number) {
    const tx = clamp(tileX(x), 0, W - 1);
    const tz = clamp(tileZ(z), 0, H - 1);
    return this.cells[idx(tx, tz)]!;
  }

  private outside(x: number, z: number) {
    const tx = tileX(x);
    const tz = tileZ(z);
    return tx < 0 || tz < 0 || tx >= W || tz >= H;
  }

  person(id: string, role: Role, name: string, coat: string, x: number, z: number): Person {
    const p: Person = {
      id,
      role,
      name,
      coat,
      x,
      z,
      y: 0,
      vx: 0,
      vz: 0,
      vy: 0,
      yaw: Math.PI,
      r: PERSON_R,
      state: 'ok',
      until: 0,
      fallYaw: 0,
      fall: 0,
      grounded: true,
      hidden: false,
      inCar: -1,
      holdUntil: 0,
      puppet: null,
      path: [],
      waitUntil: 0,
      speedPref: 1.15 + this.r.next() * 0.55,
      dodgeCd: 0,
      fleeUntil: 0,
      grudgeUntil: 0,
      bark: null,
      reflex: 0.25 + this.r.next() * 0.55,
      phase: this.r.next() * 10,
      home: -1,
    };
    this.people.push(p);
    return p;
  }

  private randomOpenTile(ok: (i: number) => boolean = () => true) {
    for (let k = 0; k < 400; k++) {
      const i = this.r.int(W * H);
      if (this.town.tiles[i] === Tile.SNOW && !this.town.secret.hazards.has(i) && ok(i)) return i;
    }
    return idx(12, 18);
  }

  spawnFolk(role: Role, name: string, coat?: string): Person {
    const i = this.randomOpenTile();
    const p = this.person(`${role}-${this.nextId++}`, role, name, coat ?? COATS[this.r.int(COATS.length)]!, toX(i % W) + (this.r.next() - 0.5) * 2, toZ(Math.floor(i / W)) + (this.r.next() - 0.5) * 2);
    p.home = i;
    p.yaw = this.r.next() * Math.PI * 2;
    return p;
  }

  addCar(kind: CarKind, x: number, z: number, yaw: number): Car {
    const big = kind === 'plow' || kind === 'van';
    const c: Car = {
      id: this.cars.length,
      kind,
      color: kind === 'plow' ? '#e07a32' : kind === 'constable' ? '#1d3557' : kind === 'van' ? '#e9e4d8' : CAR_COLORS[this.r.int(CAR_COLORS.length)]!,
      x,
      z,
      yaw,
      vx: 0,
      vz: 0,
      w: 0,
      steer: 0,
      throttle: 0,
      hx: big ? 1.08 : CAR_HX,
      hz: big ? 2.45 : CAR_HZ,
      mass: big ? 2400 : 1250,
      driver: 'ai',
      route: [],
      prev: null,
      dir: 0,
      line: ROAD_LINES[0]!,
      stopped: 0,
      passing: 0,
      why: '',
      stuck: 0,
      ignoreCarsUntil: 0,
      hazardUntil: 0,
      honkUntil: 0,
      braking: false,
      damage: 0,
      away: 0,
      chase: false,
    };
    this.cars.push(c);
    return c;
  }

  /** Puts an AI car into its lane on a random street, heading a random way. */
  private placeInLane(c: Car, entry = false) {
    for (let k = 0; k < 40; k++) {
      const line = ROAD_LINES[this.r.int(ROAD_LINES.length)]!;
      const dir = this.r.int(4);
      const along = entry ? (dir === 0 || dir === 3 ? W + 1.5 : -2.5) : 1 + this.r.int(W - 2);
      const horiz = dir === 1 || dir === 3;
      const tx = horiz ? along : line;
      const ty = horiz ? line : along;
      const rr = rightOf(dir);
      const x = (tx + 0.5 - W / 2) * T + rr.x * LANE;
      const z = (ty + 0.5 - H / 2) * T + rr.z * LANE;
      if (!entry && ROAD_LINES.includes(horiz ? tx : ty)) continue; // not in a crossing
      if (this.cars.some((o) => o !== c && Math.hypot(o.x - x, o.z - z) < 9)) continue;
      if (Math.hypot(this.player.x - x, this.player.z - z) < 6) continue;
      c.x = x;
      c.z = z;
      c.dir = dir;
      c.line = line;
      c.yaw = Math.atan2(DIR[dir]!.x, DIR[dir]!.z);
      const sp = entry ? 6 : 0;
      c.vx = DIR[dir]!.x * sp;
      c.vz = DIR[dir]!.z * sp;
      c.w = 0;
      c.route = [];
      c.prev = null;
      c.stopped = 0;
      return;
    }
  }

  private spawnTraffic(kind: CarKind) {
    const c = this.addCar(kind, 0, 0, 0);
    this.placeInLane(c);
  }

  /** A car parked at the kerb, free to borrow. */
  private spawnParked() {
    for (let k = 0; k < 60; k++) {
      const line = ROAD_LINES[this.r.int(ROAD_LINES.length)]!;
      const along = 1 + this.r.int(W - 2);
      if (ROAD_LINES.some((l) => Math.abs(l - along) <= 1)) continue;
      const horiz = this.r.next() < 0.5;
      const side = this.r.next() < 0.5 ? 1 : -1;
      // Pulled right off the lane, onto the snow at the kerb.
      const off = T / 2 + 1.15;
      const x = horiz ? toX(along) : toX(line) + side * off;
      const z = horiz ? toZ(line) + side * off : toZ(along);
      const tx = tileX(x);
      const tz = tileZ(z);
      if (!inside(tx, tz) || this.town.tiles[idx(tx, tz)] !== Tile.SNOW) continue;
      if (this.cars.some((o) => Math.hypot(o.x - x, o.z - z) < 7)) continue;
      if (this.props.some((pr) => Math.hypot(pr.x - x, pr.z - z) < 3.6)) continue;
      if (this.blocked(x, z, 2.2)) continue;
      const yaw = horiz ? (side > 0 ? Math.PI / 2 : -Math.PI / 2) : side > 0 ? Math.PI : 0;
      const c = this.addCar('car', x, z, yaw);
      c.driver = 'none';
      return c;
    }
    return null;
  }

  emit(e: OpenEvent) {
    this.events.push(e);
    if (this.events.length > 300) this.events.shift();
  }

  say(p: Person, text: string, secs = 2.6) {
    p.bark = { text, until: this.now + secs };
    this.emit({ type: 'bark', who: p.id, text });
  }

  // --- Queries ---------------------------------------------------------------------

  surface(x: number, z: number): 'road' | 'snow' | 'ice' | 'bank' {
    const tx = tileX(x);
    const tz = tileZ(z);
    if (!inside(tx, tz)) return Math.abs(x - toX(ROAD_LINES[0]!)) < 2.6 || ROAD_LINES.some((l) => Math.abs(x - toX(l)) < 2.6 || Math.abs(z - toZ(l)) < 2.6) ? 'road' : 'snow';
    const i = idx(tx, tz);
    if (this.drifts.has(i)) return 'bank';
    const v = this.town.tiles[i];
    return v === Tile.ROAD ? 'road' : v === Tile.ICE ? 'ice' : 'snow';
  }

  playerCar(): Car | null {
    return this.player.inCar >= 0 ? this.cars[this.player.inCar] ?? null : null;
  }

  /** The car Lofi could get into right now, if any. */
  enterableCar(): Car | null {
    if (!this.canDrive || this.player.inCar >= 0 || this.player.state !== 'ok') return null;
    let best: Car | null = null;
    let bd = 3.6;
    for (const c of this.cars) {
      if (c.kind === 'constable' || c.away > 0) continue;
      const sp = Math.hypot(c.vx, c.vz);
      if (sp > 4) continue;
      const { lx, lz } = local(c, this.player.x, this.player.z);
      const d = Math.hypot(Math.max(0, Math.abs(lx) - c.hx), Math.max(0, Math.abs(lz) - c.hz));
      if (d < bd) {
        bd = d;
        best = c;
      }
    }
    return best;
  }

  buildingAt(x: number, z: number, pad = 0): BuildingShape | null {
    for (const s of this.shapes) if (insideShape(s, x, z, pad)) return s;
    return null;
  }

  /** Get into the nearest car (pulling its driver out), or out of the one you drive. */
  enterExit(): 'entered' | 'exited' | null {
    const p = this.player;
    const own = this.playerCar();
    if (own) {
      const sp = Math.hypot(own.vx, own.vz);
      if (sp > 6) return null;
      // Step out on the driver's (left) side, or the right if that is blocked.
      const rr = right(own.yaw);
      for (const side of [-1, 1]) {
        const x = own.x + rr.x * side * (own.hx + 0.8);
        const z = own.z + rr.z * side * (own.hx + 0.8);
        if (this.blocked(x, z, p.r)) continue;
        p.x = x;
        p.z = z;
        p.vx = own.vx * 0.5;
        p.vz = own.vz * 0.5;
        p.inCar = -1;
        p.hidden = false;
        p.yaw = own.yaw;
        own.driver = 'none';
        own.throttle = 0;
        this.emit({ type: 'exit', car: own.id });
        return 'exited';
      }
      return null;
    }
    const c = this.enterableCar();
    if (!c) return null;
    let jacked = false;
    if (c.driver === 'ai') {
      jacked = true;
      const rr = right(c.yaw);
      const d = this.person(`folk-${this.nextId++}`, 'folk', FOLK_NAMES[this.r.int(FOLK_NAMES.length)]!, COATS[this.r.int(COATS.length)]!, c.x - rr.x * (c.hx + 0.9), c.z - rr.z * (c.hx + 0.9));
      d.vx = -rr.x * 3;
      d.vz = -rr.z * 3;
      this.knock(d, 0, 'person', 3);
      d.until = this.now + 1.3;
      d.fleeUntil = this.now + 8;
      d.grudgeUntil = this.now + 90;
      this.say(d, JACKED[this.r.int(JACKED.length)]!, 3);
      this.addHeat(1);
    }
    c.driver = 'player';
    c.chase = false;
    c.hazardUntil = 0;
    p.inCar = c.id;
    p.hidden = true;
    p.vx = p.vz = 0;
    this.emit({ type: 'enter', car: c.id, jacked });
    return 'entered';
  }

  private blocked(x: number, z: number, r: number) {
    const c = { x, z, r };
    const cell = this.near(x, z);
    for (const i of cell.walls) if (circleAabb(c, this.walls[i]!)) return true;
    for (const i of cell.trees) if (circleCircle(c, this.trees[i]!)) return true;
    for (const car of this.cars) if (car.away <= 0 && obbCircle(car, c)) return true;
    return false;
  }

  addHeat(n: number) {
    const before = Math.floor(this.heat);
    this.heat = clamp(this.heat + n, 0, 3);
    this.heatCool = 0;
    if (Math.floor(this.heat) !== before) this.emit({ type: 'heat', level: Math.floor(this.heat) });
  }

  // --- Simulation --------------------------------------------------------------------

  step(dtIn: number, input: Input = NO_INPUT) {
    const dt = Math.min(dtIn, 0.05);
    this.now += dt;
    this.updatePlayer(dt, input);
    for (const p of this.people) if (p !== this.player) this.updateWalker(p, dt);
    for (const c of this.cars) this.updateCar(c, dt, input);
    for (const p of this.people) this.integratePerson(p, dt);
    this.collideCars(dt);
    this.collidePeople();
    this.updateProps(dt);
    this.updateHeat(dt);
    this.applyGate();
    this.trackTile();
  }

  private updatePlayer(dt: number, input: Input) {
    const p = this.player;
    if (p.inCar >= 0 || p.state !== 'ok') return;
    const held = this.now < p.holdUntil || this.now < this.caughtUntil;
    let mx = held ? 0 : input.mx;
    let mz = held ? 0 : input.mz;
    const m = Math.hypot(mx, mz);
    if (m > 1) {
      mx /= m;
      mz /= m;
    }
    const surf = this.surface(p.x, p.z);
    const top = (input.sprint ? SPRINT : RUN) * (surf === 'ice' ? 0.92 : 1);
    const tvx = mx * top;
    const tvz = mz * top;
    // Grip on foot: quick on snow and road, slidey on the lake.
    const accel = (p.grounded ? (surf === 'ice' ? 4 : 22) : 5) * dt;
    p.vx += clamp(tvx - p.vx, -accel * 2, accel * 2) * Math.min(1, accel);
    p.vz += clamp(tvz - p.vz, -accel * 2, accel * 2) * Math.min(1, accel);
    if (Math.abs(tvx - p.vx) < accel) p.vx = tvx * 0.5 + p.vx * 0.5;
    if (Math.abs(tvz - p.vz) < accel) p.vz = tvz * 0.5 + p.vz * 0.5;
    if (m > 0.05) p.yaw += wrapAngle(Math.atan2(mx, mz) - p.yaw) * Math.min(1, dt * 12);
    if (input.jump && p.grounded && !held) {
      p.vy = JUMP_V;
      p.grounded = false;
    }
  }

  /** Townsfolk and villagers: wander, cross with care, dodge, flee; rivals follow the rules engine. */
  private updateWalker(p: Person, dt: number) {
    p.dodgeCd = Math.max(0, p.dodgeCd - dt);
    if (p.bark && this.now > p.bark.until) p.bark = null;
    if (p.state === 'down' || p.state === 'getup') return;
    if (p.role === 'elder' || p.inCar >= 0) {
      p.vx *= 0.8;
      p.vz *= 0.8;
      return;
    }
    if (p.state === 'dive') return;
    this.maybeDodge(p);
    if (p.state !== 'ok') return;
    if (this.now < p.holdUntil) {
      p.vx *= 0.7;
      p.vz *= 0.7;
      // Face whoever is talking to them.
      p.yaw += wrapAngle(Math.atan2(this.player.x - p.x, this.player.z - p.z) - p.yaw) * Math.min(1, dt * 6);
      return;
    }
    if (p.puppet) {
      const dx = p.puppet.x - p.x;
      const dz = p.puppet.z - p.z;
      const d = Math.hypot(dx, dz);
      const sp = d > 6 ? RUN * 1.3 : d / Math.max(dt, 0.016) > RUN ? RUN : d / Math.max(dt, 0.016);
      p.vx = d > 0.01 ? (dx / d) * Math.min(sp, d / dt) : 0;
      p.vz = d > 0.01 ? (dz / d) * Math.min(sp, d / dt) : 0;
      if (d > 0.05) p.yaw += wrapAngle(Math.atan2(dx, dz) - p.yaw) * Math.min(1, dt * 10);
      return;
    }
    // Flee from Lofi's car after seeing something.
    if (this.now < p.fleeUntil) {
      const src = this.playerCar() ?? this.player;
      const dx = p.x - src.x;
      const dz = p.z - src.z;
      const d = Math.hypot(dx, dz) || 1;
      if (d < 25) {
        p.vx = (dx / d) * RUN * 0.85;
        p.vz = (dz / d) * RUN * 0.85;
        p.yaw = Math.atan2(p.vx, p.vz);
        p.path = [];
        return;
      }
    }
    if (this.now < p.waitUntil) {
      p.vx *= 0.8;
      p.vz *= 0.8;
      return;
    }
    if (!p.path.length) return this.planWalk(p);
    const tgt = p.path[0]!;
    // Look both ways before stepping onto a road.
    if (this.surface(p.x, p.z) !== 'road' && this.surface(tgt.x, tgt.z) === 'road' && Math.hypot(tgt.x - p.x, tgt.z - p.z) < 4.5 && this.carComing(tgt.x, tgt.z, 16)) {
      p.vx *= 0.6;
      p.vz *= 0.6;
      p.waitUntil = this.now + 0.6;
      return;
    }
    const dx = tgt.x - p.x;
    const dz = tgt.z - p.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.8) {
      p.path.shift();
      if (!p.path.length) p.waitUntil = this.now + 1 + this.r.next() * 4;
      return;
    }
    // Hurry across roads.
    const sp = p.speedPref * (this.surface(p.x, p.z) === 'road' ? 1.8 : 1);
    p.vx += ((dx / d) * sp - p.vx) * Math.min(1, dt * 6);
    p.vz += ((dz / d) * sp - p.vz) * Math.min(1, dt * 6);
    p.yaw += wrapAngle(Math.atan2(dx, dz) - p.yaw) * Math.min(1, dt * 8);
  }

  private planWalk(p: Person) {
    const here = idx(clamp(tileX(p.x), 0, W - 1), clamp(tileZ(p.z), 0, H - 1));
    const hx = here % W;
    const hy = Math.floor(here / W);
    let goal = -1;
    for (let k = 0; k < 12; k++) {
      const gx = clamp(hx + this.r.int(13) - 6, 0, W - 1);
      const gy = clamp(hy + this.r.int(13) - 6, 0, H - 1);
      const g = idx(gx, gy);
      if (g !== here && this.town.tiles[g] === Tile.SNOW && !this.town.secret.hazards.has(g) && !this.drifts.has(g)) {
        goal = g;
        break;
      }
    }
    if (goal < 0) {
      p.waitUntil = this.now + 1.5;
      return;
    }
    const tiles = walkPath(this.town, here, goal, (i) => this.town.secret.hazards.has(i) || this.drifts.has(i));
    if (!tiles) {
      p.waitUntil = this.now + 1.5;
      return;
    }
    const off = () => (this.r.next() - 0.5) * 2.2;
    p.path = tiles.map((i) => ({ x: toX(i % W) + off(), z: toZ(Math.floor(i / W)) + off() }));
    // Keep to the sidewalk edge of road tiles they must cross.
    for (const q of p.path) if (this.surface(q.x, q.z) === 'road') (q.x = toX(tileX(q.x))), (q.z = toZ(tileZ(q.z)));
  }

  /** Is a moving car about to pass (x, z)? */
  private carComing(x: number, z: number, within: number) {
    for (const c of this.cars) {
      if (c.away > 0) continue;
      const sp = Math.hypot(c.vx, c.vz);
      const dx = x - c.x;
      const dz = z - c.z;
      const d = Math.hypot(dx, dz);
      if (d < 3.5) return true;
      if (sp < 1 || d > within) continue;
      if ((c.vx * dx + c.vz * dz) / (sp * d) > 0.55) return true;
    }
    return false;
  }

  /** A car bearing down on someone: they jump aside, or freeze. */
  private maybeDodge(p: Person) {
    if (p.dodgeCd > 0 || p.role === 'rival' || this.now < p.holdUntil) return;
    for (const c of this.cars) {
      if (c.away > 0) continue;
      const sp = Math.hypot(c.vx, c.vz);
      if (sp < 4) continue;
      const vyaw = Math.atan2(c.vx, c.vz);
      const { lx, lz } = local({ x: c.x, z: c.z, yaw: vyaw }, p.x, p.z);
      if (lz < 0 || Math.abs(lx) > c.hx + 1.1) continue;
      const tti = (lz - c.hz) / sp;
      if (tti > p.reflex + 0.35 || tti < 0) continue;
      p.dodgeCd = 2.5;
      if (this.r.next() < 0.25) {
        // Frozen in the headlights.
        this.say(p, SCARED[this.r.int(SCARED.length)]!, 1.4);
        return;
      }
      const side = Math.abs(lx) < 0.15 ? (this.r.next() < 0.5 ? 1 : -1) : Math.sign(lx);
      const rr = right(vyaw);
      p.vx = rr.x * side * 6.2 + c.vx * 0.15;
      p.vz = rr.z * side * 6.2 + c.vz * 0.15;
      p.vy = 3.2;
      p.grounded = false;
      p.state = 'dive';
      p.until = this.now + 0.55;
      p.yaw = Math.atan2(p.vx, p.vz);
      p.path = [];
      this.say(p, SCARED[this.r.int(SCARED.length)]!, 1.4);
      this.emit({ type: 'dodge', who: p.id, x: p.x, z: p.z });
      return;
    }
  }

  /** Someone is knocked off their feet. */
  knock(p: Person, speed: number, by: 'player' | 'car' | 'person', downFor?: number) {
    if (p.state === 'down' || p.inCar >= 0) return;
    p.state = 'down';
    p.until = this.now + (downFor ?? clamp(1.8 + speed * 0.12, 1.8, 4.2));
    p.fallYaw = Math.atan2(p.vx, p.vz);
    p.fall = 0;
    p.vy = Math.min(7, 1.4 + speed * 0.22);
    p.grounded = false;
    p.path = [];
    this.emit({ type: 'knockdown', who: p.id, by, speed, x: p.x, z: p.z });
  }

  private integratePerson(p: Person, dt: number) {
    if (p.inCar >= 0) {
      const c = this.cars[p.inCar];
      if (c) {
        p.x = c.x;
        p.z = c.z;
        p.yaw = c.yaw;
      }
      return;
    }
    const wasAir = !p.grounded;
    if (p.state === 'down') {
      p.fall = Math.min(1, p.fall + dt * 4);
      const fr = (p.grounded ? 7 : 0.5) * dt;
      const sp = Math.hypot(p.vx, p.vz);
      if (sp > 0) {
        const k = Math.max(0, sp - fr) / sp;
        p.vx *= k;
        p.vz *= k;
      }
      if (this.now >= p.until && p.grounded) {
        p.state = 'getup';
        p.until = this.now + 0.8;
      }
    } else if (p.state === 'getup') {
      p.fall = Math.max(0, p.fall - dt * 1.4);
      p.vx *= 0.8;
      p.vz *= 0.8;
      if (this.now >= p.until) {
        p.state = 'ok';
        p.fall = 0;
      }
    } else if (p.state === 'dive') {
      if (this.now >= p.until && p.grounded) {
        p.state = 'ok';
        p.waitUntil = this.now + 0.6;
      }
    }
    p.x += p.vx * dt;
    p.z += p.vz * dt;
    p.vy -= GRAVITY * dt;
    p.y += p.vy * dt;
    if (p.y <= 0) {
      p.y = 0;
      if (p.vy < -3 && p === this.player) this.emit({ type: 'land', x: p.x, z: p.z });
      if (p.state === 'down' && p.vy < -4) p.vy = -p.vy * 0.25;
      else p.vy = 0;
      p.grounded = p.vy <= 0.01;
    } else p.grounded = false;
    if (wasAir && p.grounded && p.state === 'down' && p.fall < 1) p.fall = 1;
    if (p.puppet && p.state === 'ok') return; // rivals go where the rules put them
    this.collideStatic(p);
  }

  private collideStatic(p: Person) {
    const c = { x: p.x, z: p.z, r: p.r };
    const cell = this.near(p.x, p.z);
    for (const i of cell.walls) {
      const h = circleAabb(c, this.walls[i]!);
      if (h) this.pushPerson(p, c, h.nx, h.nz, h.depth);
    }
    for (const i of cell.trees) {
      const h = circleCircle(c, this.trees[i]!);
      if (h) this.pushPerson(p, c, h.nx, h.nz, h.depth);
    }
    // Snowbanks: nobody wades through a blizzard drift.
    const tx = tileX(p.x);
    const tz = tileZ(p.z);
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const x = tx + dx;
        const y = tz + dy;
        if (!inside(x, y) || !this.drifts.has(idx(x, y))) continue;
        if (x === tx && y === tz && p !== this.player) continue;
        const h = circleAabb(c, { x: toX(x), z: toZ(y), hx: T / 2 - 0.2, hz: T / 2 - 0.2 });
        if (h) this.pushPerson(p, c, h.nx, h.nz, h.depth);
      }
    for (const pr of this.props) {
      if (pr.gone || pr.down) continue;
      if (Math.abs(pr.x - p.x) > 2 || Math.abs(pr.z - p.z) > 2) continue;
      const h = circleCircle(c, pr);
      if (!h) continue;
      const st = PROP_STATS[pr.kind];
      if (st.knock === 0) {
        // Light things get shoved.
        pr.vx -= h.nx * 2.5;
        pr.vz -= h.nz * 2.5;
        this.pushPerson(p, c, h.nx, h.nz, h.depth * 0.5);
      } else this.pushPerson(p, c, h.nx, h.nz, h.depth);
    }
  }

  private pushPerson(p: Person, c: Circle, nx: number, nz: number, depth: number) {
    p.x += nx * depth;
    p.z += nz * depth;
    c.x = p.x;
    c.z = p.z;
    const vn = p.vx * nx + p.vz * nz;
    if (vn < 0) {
      p.vx -= vn * nx * (p.state === 'down' ? 1.3 : 1);
      p.vz -= vn * nz * (p.state === 'down' ? 1.3 : 1);
    }
  }

  private collidePeople() {
    const ps = this.people;
    for (let i = 0; i < ps.length; i++) {
      const a = ps[i]!;
      if (a.inCar >= 0 || a.hidden) continue;
      for (let j = i + 1; j < ps.length; j++) {
        const b = ps[j]!;
        if (b.inCar >= 0 || b.hidden) continue;
        if (Math.abs(a.x - b.x) > 1 || Math.abs(a.z - b.z) > 1) continue;
        const h = circleCircle(a, b);
        if (!h) continue;
        const wa = a.puppet || a.role === 'elder' ? 0.1 : 0.5;
        const wb = b.puppet || b.role === 'elder' ? 0.1 : 0.5;
        a.x += h.nx * h.depth * wa;
        a.z += h.nz * h.depth * wa;
        b.x -= h.nx * h.depth * wb;
        b.z -= h.nz * h.depth * wb;
        // A sprinting Lofi bowls people over.
        const rel = (a.vx - b.vx) * h.nx + (a.vz - b.vz) * h.nz;
        if (rel < -SPRINT * 0.85) {
          const victim = a === this.player ? b : b === this.player ? a : null;
          if (victim && victim.role !== 'elder' && !victim.puppet) {
            victim.vx = this.player.vx * 0.6;
            victim.vz = this.player.vz * 0.6;
            this.knock(victim, 2, 'person', 1.4);
            this.say(victim, 'Oof! Mind where you run!', 2);
          }
        }
      }
    }
  }

  // --- Cars ----------------------------------------------------------------------

  private updateCar(c: Car, dt: number, input: Input) {
    if (c.away > 0) {
      c.away -= dt;
      if (c.away <= 0) {
        c.away = 0;
        this.placeInLane(c, true);
      }
      return;
    }
    let throttle = 0;
    let steer = 0;
    let handbrake = false;
    if (c.driver === 'player') {
      const held = this.now < this.caughtUntil;
      throttle = held ? 0 : input.throttle;
      steer = held ? 0 : input.steer;
      handbrake = input.handbrake || held;
      if (input.horn && this.now > c.honkUntil) {
        c.honkUntil = this.now + 0.6;
        this.emit({ type: 'honk', car: c.id, x: c.x, z: c.z });
        for (const p of this.people) if (p !== this.player && Math.hypot(p.x - c.x, p.z - c.z) < 9 && p.state === 'ok' && !p.puppet && p.role !== 'elder') p.fleeUntil = Math.max(p.fleeUntil, this.now + 1.2);
      }
    } else if (c.driver === 'ai') {
      const ai = c.chase ? this.chaseDrive(c, dt) : this.laneDrive(c, dt);
      throttle = ai.throttle;
      steer = ai.steer;
    } else {
      handbrake = true;
    }
    c.throttle = throttle;
    this.drive(c, dt, throttle, steer, handbrake);
    // Cars that leave town come back later from another road.
    if (c.driver === 'ai' && (Math.abs(c.x) > BOUND - 4 || Math.abs(c.z) > BOUND - 4)) {
      if (c.chase && this.heat <= 0) c.chase = false;
      this.releaseClaims(c);
      c.away = c.chase ? 1.5 : 3 + this.r.next() * 6;
      c.x = 9999;
      c.z = 9999;
      c.vx = c.vz = 0;
    }
  }

  /** The arcade car model: throttle, brakes, steering and grip that depends on the surface. */
  drive(c: Car, dt: number, throttle: number, steerIn: number, handbrake: boolean) {
    const f = fwd(c.yaw);
    const r = right(c.yaw);
    let vf = c.vx * f.x + c.vz * f.z;
    let vl = c.vx * r.x + c.vz * r.z;
    const surf = this.surface(c.x, c.z);
    const grip = surf === 'road' ? 9 : surf === 'snow' ? 3.6 : surf === 'bank' ? 3 : 1.1;
    const brakeK = surf === 'road' ? 1 : surf === 'ice' ? 0.25 : 0.6;
    const max = c.kind === 'plow' ? 12 : c.chase ? 20 : CAR_MAX;
    let a = 0;
    c.braking = false;
    if (throttle > 0.02) {
      if (vf < -0.5) {
        a = 16 * throttle * brakeK;
        c.braking = true;
      } else a = throttle * 8.5 * (1 - Math.max(0, vf) / max) * (surf === 'ice' ? 0.45 : surf === 'road' ? 1 : 0.8);
    } else if (throttle < -0.02) {
      if (vf > 0.5) {
        a = 16 * throttle * brakeK;
        c.braking = true;
      } else a = throttle * 5 * (1 - Math.max(0, -vf) / 7);
    }
    vf += a * dt;
    // Rolling resistance and air drag; deep snow and banks drag hard.
    const roll = surf === 'bank' ? 3.2 : surf === 'snow' ? 0.35 : surf === 'ice' ? 0.04 : 0.12;
    vf -= vf * (roll + Math.abs(vf) * 0.004) * dt;
    if (Math.abs(throttle) < 0.02 && Math.abs(vf) < 0.4) vf *= 0.8;
    if (handbrake) {
      const k = Math.max(0, Math.abs(vf) - (surf === 'road' ? 7 : 3) * dt) / (Math.abs(vf) || 1);
      vf *= k;
      if (c.driver !== 'player') vl *= Math.exp(-8 * dt);
    }
    const g = handbrake && c.driver === 'player' ? Math.min(grip, 1.5) : grip;
    vl *= Math.exp(-g * dt);
    // Steering: less lock at speed; the car answers faster with more grip.
    const lock = steerLock(vf);
    c.steer += (clamp(steerIn, -1, 1) * lock - c.steer) * Math.min(1, dt * 7);
    const wTarget = (-vf * Math.tan(c.steer)) / WHEELBASE;
    c.w += (wTarget - c.w) * Math.min(1, dt * g * 1.5);
    if (handbrake && c.driver === 'player' && Math.abs(vf) > 4) c.w += -Math.sign(vf) * c.steer * 2.2 * dt;
    c.yaw = wrapAngle(c.yaw + c.w * dt);
    c.vx = f.x * vf + r.x * vl;
    c.vz = f.z * vf + r.z * vl;
    c.x += c.vx * dt;
    c.z += c.vz * dt;
  }

  /** AI: follow the lane, choose a way at each crossing, brake for anything ahead. */
  private laneDrive(c: Car, dt: number) {
    const f = fwd(c.yaw);
    const vf = c.vx * f.x + c.vz * f.z;
    if (this.now < c.hazardUntil) return { throttle: vf > 0.3 ? -1 : 0, steer: 0 };
    // Wedged against something with nothing in the way: back out, or (out of sight) start over.
    if (c.stuck > 4) {
      const pl = this.playerCar() ?? this.player;
      if (Math.hypot(pl.x - c.x, pl.z - c.z) > 40) {
        this.releaseClaims(c);
        c.away = 2;
        c.x = c.z = 9999;
        c.vx = c.vz = 0;
        c.stuck = 0;
        return { throttle: 0, steer: 0 };
      }
      if (c.stuck > 5.6) c.stuck = 0;
      return { throttle: -0.7, steer: 0 };
    }
    this.extendRoute(c);
    const look = 3.2 + Math.abs(vf) * 0.35;
    // Pass route points once the car is level with them on its lane segment.
    while (c.route.length > 1) {
      const a = c.prev ?? { x: c.x, z: c.z };
      const b = c.route[0]!;
      const sx = b.x - a.x;
      const sz = b.z - a.z;
      const L2 = sx * sx + sz * sz;
      const t = L2 > 1e-6 ? ((c.x - a.x) * sx + (c.z - a.z) * sz) / L2 : 1;
      if (t >= 1 || Math.hypot(b.x - c.x, b.z - c.z) < 1) {
        if (b.exit !== undefined) this.release(b.exit, c.id);
        c.prev = c.route.shift()!;
      } else break;
    }
    const tgt = this.lookahead(c, look);
    let steer = 0;
    if (tgt) {
      // Pull out into the other lane while passing someone standing in the road.
      let tx = tgt.x;
      let tz = tgt.z;
      if (c.passing > 0) {
        const rr = right(c.yaw);
        tx -= rr.x * LANE * 2;
        tz -= rr.z * LANE * 2;
      }
      const { lx, lz } = local(c, tx, tz);
      const alpha = Math.atan2(lx, lz);
      const ld = Math.max(2, Math.hypot(lx, lz));
      const wheel = Math.atan2(2 * WHEELBASE * Math.sin(alpha), ld);
      steer = wheel / steerLock(vf);
    }
    c.passing = Math.max(0, c.passing - dt);
    // Slow down for corners.
    const base = c.kind === 'plow' ? 6.5 : c.kind === 'van' ? 9 : AI_SPEED;
    let cruise = c.passing > 0 ? 3.5 : this.now < c.ignoreCarsUntil ? 2.5 : base;
    // Slow to turning speed before a corner (v² = vt² + 2·a·d).
    let along = 0;
    let px = c.x;
    let pz = c.z;
    for (const p of c.route) {
      along += Math.hypot(p.x - px, p.z - pz);
      px = p.x;
      pz = p.z;
      if (p.turn) {
        cruise = Math.min(cruise, Math.sqrt(4.4 * 4.4 + 2 * 4 * Math.max(0, along - 2)));
        break;
      }
      if (along > 40) break;
    }
    let { dist, who } = this.obstacleAhead(c);
    // Right of way at crossings: wait at the line until it is ours.
    const entry = c.route.find((p) => p.enter !== undefined);
    if (entry && !this.holds(entry.enter!, c.id)) {
      const { lz } = local(c, entry.x, entry.z);
      const toLine = lz - c.hz;
      if (toLine < (vf * vf) / (2 * 6.5) + 6) {
        if (this.claim(entry.enter!, c.id, entry.axis ?? 0, !!entry.turn)) void 0;
        else if (toLine + 2.2 < dist) {
          dist = Math.max(0, toLine + 2.2);
          who = null;
          c.why = `cross${entry.enter}:${(this.claims.get(entry.enter!) ?? []).map((k) => k.car).join('/')}`;
        }
      }
    }
    if (who) c.why = 'kind' in who ? `car${(who as Car).id}` : `person:${(who as Person).id}`;
    else if (!c.why.startsWith('cross')) c.why = dist < Infinity ? 'bank' : '';
    const stopAt = dist - 2.2;
    const safe = stopAt <= 0 ? 0 : Math.sqrt(2 * 6.5 * stopAt);
    const target = Math.min(cruise, safe);
    if (Math.abs(vf) < 0.5 && target < 0.5) {
      c.stopped += dt;
      // A jam nobody is watching sorts itself out.
      const pl = this.playerCar() ?? this.player;
      if (c.stopped > 14 && Math.hypot(pl.x - c.x, pl.z - c.z) > 45) {
        this.releaseClaims(c);
        c.away = 2 + this.r.next() * 3;
        c.x = c.z = 9999;
        c.vx = c.vz = 0;
        c.stopped = 0;
        return { throttle: 0, steer: 0 };
      }
      const person = who && 'role' in who ? (who as Person) : null;
      if (person && person.role !== 'elder' && c.stopped > 1.4 && this.now > c.honkUntil) {
        c.honkUntil = this.now + 2.2 + this.r.next();
        this.emit({ type: 'honk', car: c.id, x: c.x, z: c.z });
      }
      // Someone just standing there: drive round them once the other lane is clear.
      if (person && c.stopped > 2.6 && c.passing <= 0 && this.otherLaneClear(c)) c.passing = 3.2;
      const car = who && 'kind' in who ? (who as Car) : null;
      if (car) {
        const parallel = Math.abs(Math.cos(car.yaw - c.yaw)) > 0.7;
        const still = Math.hypot(car.vx, car.vz) < 0.5;
        // Stuck behind a stalled car: pass it. Nose to nose across a crossing: one creeps through.
        if (parallel && still && c.stopped > 4 && c.passing <= 0 && this.otherLaneClear(c)) c.passing = 4;
        else if (!parallel && c.stopped > 3) c.ignoreCarsUntil = this.now + 1.6 + (c.id % 3) * 0.4;
        // Two cars each waiting on the other: the lower number edges through.
        else if (c.stopped > 6 && ((car.stopped > 3 && c.id < car.id) || c.stopped > 11)) c.ignoreCarsUntil = this.now + 2.5;
      }
    } else c.stopped = 0;
    // Pushing the throttle and going nowhere, with nothing ahead: stuck.
    if (target > 2 && Math.abs(vf) < 0.4) c.stuck += dt;
    else c.stuck = Math.max(0, c.stuck - dt * 2);
    const err = target - vf;
    const throttle = err > 0 ? clamp(err * 0.5, 0, 1) : clamp(err * 0.7, -1, 0);
    return { throttle, steer: clamp(steer, -1, 1) };
  }

  /** The point `look` metres further along the lane from where the car is level with it. */
  private lookahead(c: Car, look: number): V | undefined {
    const pts: V[] = [c.prev ?? { x: c.x, z: c.z }, ...c.route];
    if (pts.length < 2) return pts[0];
    const a = pts[0]!;
    const b = pts[1]!;
    const sx = b.x - a.x;
    const sz = b.z - a.z;
    const L = Math.hypot(sx, sz) || 1;
    let t = clamp(((c.x - a.x) * sx + (c.z - a.z) * sz) / (L * L), 0, 1);
    let left = look;
    let i = 0;
    let px = a.x + sx * t;
    let pz = a.z + sz * t;
    for (;;) {
      const q = pts[i + 1]!;
      const d = Math.hypot(q.x - px, q.z - pz);
      if (d >= left) return { x: px + ((q.x - px) / d) * left, z: pz + ((q.z - pz) / d) * left };
      left -= d;
      px = q.x;
      pz = q.z;
      i++;
      t = 0;
      if (i + 1 >= pts.length) return q;
    }
  }

  private nearCrossing(c: Car, within: number) {
    return ROAD_LINES.some((a) => ROAD_LINES.some((b) => Math.abs(toX(a) - c.x) < within && Math.abs(toZ(b) - c.z) < within));
  }

  /** The oncoming lane next to a car is free for a little way ahead. */
  private otherLaneClear(c: Car) {
    const rr = right(c.yaw);
    const f = fwd(c.yaw);
    for (const o of this.cars) {
      if (o === c || o.away > 0) continue;
      const { lx, lz } = local(c, o.x, o.z);
      if (lx < -LANE * 2 - 2 || lx > 0.5 || lz < -4 || lz > 30) continue;
      return false;
    }
    void rr;
    void f;
    return true;
  }

  // Crossing right of way: cars going straight along one street may share; a turning car has it alone.
  private claims = new Map<number, Array<{ car: number; axis: number; turn: boolean; at: number }>>();
  private holds(cross: number, car: number) {
    return (this.claims.get(cross) ?? []).some((k) => k.car === car);
  }
  private claim(cross: number, car: number, axis: number, turn: boolean) {
    const list = (this.claims.get(cross) ?? []).filter((k) => this.now - k.at < 9 && (this.cars[k.car]?.away ?? 1) <= 0);
    const ok = list.length === 0 || (!turn && list.every((k) => !k.turn && k.axis === axis));
    if (ok) list.push({ car, axis, turn, at: this.now });
    this.claims.set(cross, list);
    return ok;
  }
  private release(cross: number, car: number) {
    const list = this.claims.get(cross);
    if (list) this.claims.set(cross, list.filter((k) => k.car !== car));
  }
  private releaseClaims(c: Car) {
    for (const [k, list] of this.claims) this.claims.set(k, list.filter((x) => x.car !== c.id));
    c.route = [];
    c.prev = null;
  }

  /** The Constable: drive straight at Lofi. */
  private chaseDrive(c: Car, _dt: number) {
    const tgt = this.playerCar() ?? this.player;
    const { lx, lz } = local(c, tgt.x, tgt.z);
    const d = Math.hypot(lx, lz);
    const steer = clamp(Math.atan2(lx, lz) * 1.6, -1, 1);
    const f = fwd(c.yaw);
    const vf = c.vx * f.x + c.vz * f.z;
    const want = d < 7 ? 2 : 17;
    if (lz < 0 && d < 10) return { throttle: -0.8, steer: -steer };
    const err = want - vf;
    return { throttle: err > 0 ? clamp(err * 0.4, 0, 1) : clamp(err * 0.6, -1, 0), steer };
  }

  /** Lane points through the next crossing, choosing straight on, left or right. */
  private extendRoute(c: Car) {
    while (c.route.length < 4) {
      const last = c.route[c.route.length - 1] ?? { x: c.x, z: c.z };
      const d = DIR[c.dir]!;
      const horiz = c.dir === 1 || c.dir === 3;
      const pos = horiz ? last.x : last.z;
      const sign = horiz ? d.x : d.z;
      const crossings = ROAD_LINES.map((l) => (horiz ? toX(l) : toZ(l))).filter((v) => (v - pos) * sign > T * 0.6);
      crossings.sort((a, b) => (a - b) * sign);
      const lineC = horiz ? toZ(c.line) : toX(c.line);
      const rIn = rightOf(c.dir);
      if (!crossings.length) {
        const far = sign * (BOUND + 10);
        c.route.push(horiz ? { x: far, z: lineC + rIn.z * LANE } : { x: lineC + rIn.x * LANE, z: far });
        return;
      }
      const at = crossings[0]!;
      const C = horiz ? { x: at, z: lineC } : { x: lineC, z: at };
      const roll = this.r.next();
      const out = c.kind === 'plow' && this.drifts.size ? this.plowChoice(c, C) : roll < 0.5 ? c.dir : roll < 0.75 ? (c.dir + 1) % 4 : (c.dir + 3) % 4;
      const dOut = DIR[out]!;
      const rOut = rightOf(out);
      const h = T * 0.5 + 0.6;
      const colLine = horiz ? ROAD_LINES.find((l) => Math.abs(toX(l) - at) < 0.1)! : c.line;
      const rowLine = horiz ? c.line : ROAD_LINES.find((l) => Math.abs(toZ(l) - at) < 0.1)!;
      const cross = ROAD_LINES.indexOf(colLine) * 3 + ROAD_LINES.indexOf(rowLine);
      const turn = out !== c.dir;
      if (!turn) {
        c.route.push({ x: C.x - d.x * h + rIn.x * LANE, z: C.z - d.z * h + rIn.z * LANE, enter: cross, axis: horiz ? 1 : 0 });
        c.route.push({ x: C.x + dOut.x * h + rOut.x * LANE, z: C.z + dOut.z * h + rOut.z * LANE, exit: cross });
      } else {
        // A real turning circle: right turns swing wide and may clip the snowy corner.
        const isRight = out === (c.dir + 1) % 4;
        const R = isRight ? 4.8 : 5.2;
        const back = isRight ? R + LANE : R - LANE;
        const a = { x: C.x - d.x * back + rIn.x * LANE, z: C.z - d.z * back + rIn.z * LANE };
        const side = isRight ? 1 : -1;
        const o = { x: a.x + rIn.x * R * side, z: a.z + rIn.z * R * side };
        c.route.push({ ...a, enter: cross, turn: true, axis: horiz ? 1 : 0 });
        for (const t of [0.2, 0.4, 0.6, 0.8, 1]) {
          const ang = (t * Math.PI) / 2;
          // From the start point, rotate about the centre o by a quarter turn.
          const ux = a.x - o.x;
          const uz = a.z - o.z;
          const vx = d.x * R;
          const vz = d.z * R;
          const pt = { x: o.x + ux * Math.cos(ang) + vx * Math.sin(ang), z: o.z + uz * Math.cos(ang) + vz * Math.sin(ang) };
          c.route.push(t === 1 ? { ...pt, exit: cross } : { ...pt, turn: true });
        }
        c.route.push({ x: C.x + dOut.x * (back + 2) + rOut.x * LANE, z: C.z + dOut.z * (back + 2) + rOut.z * LANE });
      }
      const outLine = out === c.dir ? c.line : ROAD_LINES.find((l) => Math.abs((horiz ? toX(l) : toZ(l)) - at) < 0.1)!;
      c.dir = out;
      c.line = outLine;
    }
  }

  /** The plow heads for the nearest drift. */
  private plowChoice(c: Car, C: V) {
    let best = c.dir;
    let bd = Infinity;
    for (const t of this.drifts) {
      const x = toX(t % W);
      const z = toZ(Math.floor(t / W));
      for (const o of [c.dir, (c.dir + 1) % 4, (c.dir + 3) % 4]) {
        const d = DIR[o]!;
        const dd = Math.hypot(C.x + d.x * T * 2 - x, C.z + d.z * T * 2 - z);
        if (dd < bd) {
          bd = dd;
          best = o;
        }
      }
    }
    return best;
  }

  /** The nearest thing in a car's path: forward distance from its bumper. */
  private obstacleAhead(c: Car): { dist: number; who: Person | Car | null } {
    const f = fwd(c.yaw);
    const vf = c.vx * f.x + c.vz * f.z;
    const range = (vf * vf) / (2 * 6.5) + 9;
    let dist = Infinity;
    let who: Person | Car | null = null;
    const consider = (x: number, z: number, r: number, w: Person | Car, depth = 0) => {
      const { lx, lz } = local(c, x, z);
      const ahead = lz - c.hz - depth;
      if (ahead < -0.6 || ahead > range) return;
      // Look a little into the turn.
      const isCar = 'kind' in w;
      const bend = isCar && Math.hypot((w as Car).vx, (w as Car).vz) < 0.3 ? 0 : c.steer * ahead * 0.35;
      if (Math.abs(lx + bend) > c.hx + r + (isCar ? 0.05 : 0.35)) return;
      if (ahead < dist) {
        dist = Math.max(0, ahead);
        who = w;
      }
    };
    const rr = right(c.yaw);
    for (const p of this.people) {
      if (p.inCar >= 0 || p.hidden) continue;
      if (Math.abs(p.x - c.x) > range + 3 || Math.abs(p.z - c.z) > range + 3) continue;
      // Someone waiting on the kerb is not in the way, unless they are stepping out.
      if (this.surface(p.x, p.z) !== 'road' && p !== this.player) {
        const { lx } = local(c, p.x, p.z);
        const toward = -(p.vx * rr.x + p.vz * rr.z) * Math.sign(lx);
        if (toward < 0.6) continue;
      }
      consider(p.x, p.z, p.r, p);
    }
    if (this.now >= c.ignoreCarsUntil)
      for (const o of this.cars) {
        if (o === c || o.away > 0) continue;
        if (Math.abs(o.x - c.x) > range + 6 || Math.abs(o.z - c.z) > range + 6) continue;
        // Its near end, wherever it points.
        const along = Math.abs(Math.cos(o.yaw - c.yaw));
        const depth = o.hz * along + o.hx * (1 - along);
        const side = o.hx * along + o.hz * (1 - along);
        consider(o.x + o.vx * 0.6, o.z + o.vz * 0.6, side * 0.8, o, depth);
        consider(o.x, o.z, side, o, depth);
      }
    // Snowbanks across the road (the plow drives into them on purpose).
    if (c.kind !== 'plow')
      for (const t of this.drifts) {
        const x = toX(t % W);
        const z = toZ(Math.floor(t / W));
        if (Math.abs(x - c.x) > range + 5 || Math.abs(z - c.z) > range + 5) continue;
        const { lx, lz } = local(c, x, z);
        const ahead = lz - c.hz - T / 2;
        if (ahead > -1 && ahead < dist && Math.abs(lx) < T / 2 + c.hx) {
          dist = Math.max(0, ahead);
          who = null;
        }
      }
    return { dist, who };
  }

  private collideCars(dt: number) {
    const cars = this.cars.filter((c) => c.away <= 0);
    for (const c of cars) {
      const sp = Math.hypot(c.vx, c.vz);
      const isPlayer = c.driver === 'player';
      // Walls and town edge.
      const cell = this.near(c.x, c.z);
      const wallIds = this.outside(c.x, c.z) ? this.walls.map((_, i) => i).slice(-4) : cell.walls;
      for (const i of wallIds) {
        const h = obbAabb(c, this.walls[i]!);
        if (h) this.bounceStatic(c, h, 'wall', sp, isPlayer);
      }
      for (const i of cell.trees) {
        const h = obbCircle(c, this.trees[i]!);
        if (h) this.bounceStatic(c, { ...h, nx: -h.nx, nz: -h.nz }, 'tree', sp, isPlayer);
      }
      // The plow clears drifts it touches.
      if (c.kind === 'plow') {
        const t = idx(clamp(tileX(c.x), 0, W - 1), clamp(tileZ(c.z), 0, H - 1));
        if (this.drifts.delete(t)) this.emit({ type: 'plow', tile: t });
      }
      // Props.
      for (const pr of this.props) {
        if (pr.gone || pr.down) continue;
        if (Math.abs(pr.x - c.x) > 4 || Math.abs(pr.z - c.z) > 4) continue;
        const h = obbCircle(c, pr);
        if (!h) continue;
        const st = PROP_STATS[pr.kind];
        if (sp >= st.knock) this.knockProp(pr, c, sp, isPlayer);
        else this.bounceStatic(c, { ...h, nx: -h.nx, nz: -h.nz }, 'prop', sp, isPlayer);
      }
      // People.
      for (const p of this.people) {
        if (p.inCar >= 0 || p.hidden) continue;
        if (Math.abs(p.x - c.x) > 4 || Math.abs(p.z - c.z) > 4) continue;
        const h = obbCircle(c, p);
        if (!h) continue;
        // h.n points from the person towards the car; push the person the other way.
        const nx = -h.nx;
        const nz = -h.nz;
        const rel = (c.vx - p.vx) * nx + (c.vz - p.vz) * nz;
        p.x += nx * h.depth;
        p.z += nz * h.depth;
        if (rel > KNOCK_SPEED && p.role !== 'elder') {
          p.vx = c.vx * 0.85 + nx * 1.5;
          p.vz = c.vz * 0.85 + nz * 1.5;
          this.knock(p, rel, isPlayer ? 'player' : 'car');
          const k = 1 - (90 / c.mass) * 0.9;
          c.vx *= k;
          c.vz *= k;
          if (p === this.player) continue;
          if (isPlayer || c.chase) this.angered(p, isPlayer);
          if (!isPlayer && !c.chase) {
            c.hazardUntil = this.now + 3;
          }
        } else if (rel > 0) {
          p.vx += nx * (rel + 0.8);
          p.vz += nz * (rel + 0.8);
          if (p !== this.player && p.state === 'ok' && isPlayer && p.bark === null) this.say(p, 'Hey! Watch it!', 1.8);
        }
      }
      // The Constable catches a Lofi who is not getting away.
      if (c.chase) {
        const tgt = this.playerCar() ?? this.player;
        const tsp = Math.hypot(tgt.vx, tgt.vz);
        if (Math.hypot(tgt.x - c.x, tgt.z - c.z) < 4.6 && tsp < 3.5 && this.now > this.caughtUntil) {
          this.caughtUntil = this.now + 6;
          this.heat = 0;
          c.chase = false;
          this.emit({ type: 'caught' });
          this.emit({ type: 'heat', level: 0 });
        }
      }
    }
    // Car against car.
    for (let i = 0; i < cars.length; i++)
      for (let j = i + 1; j < cars.length; j++) {
        const a = cars[i]!;
        const b = cars[j]!;
        if (Math.abs(a.x - b.x) > 6 || Math.abs(a.z - b.z) > 6) continue;
        const h = obbObb(a, b);
        if (!h) continue;
        const ma = a.driver === 'none' ? a.mass * 1.6 : a.mass;
        const mb = b.driver === 'none' ? b.mass * 1.6 : b.mass;
        const tot = ma + mb;
        a.x += h.nx * h.depth * (mb / tot);
        a.z += h.nz * h.depth * (mb / tot);
        b.x -= h.nx * h.depth * (ma / tot);
        b.z -= h.nz * h.depth * (ma / tot);
        const rel = (a.vx - b.vx) * h.nx + (a.vz - b.vz) * h.nz;
        if (rel >= 0) continue;
        const e = 0.25;
        const jn = (-(1 + e) * rel) / (1 / ma + 1 / mb);
        a.vx += (jn / ma) * h.nx;
        a.vz += (jn / ma) * h.nz;
        b.vx -= (jn / mb) * h.nx;
        b.vz -= (jn / mb) * h.nz;
        // Spin from an off-centre hit.
        const ta = (h.px - a.x) * h.nz - (h.pz - a.z) * h.nx;
        const tb = (h.px - b.x) * h.nz - (h.pz - b.z) * h.nx;
        a.w += clamp(((ta * jn) / ma) * 0.12, -3, 3);
        b.w -= clamp(((tb * jn) / mb) * 0.12, -3, 3);
        const imp = -rel;
        if (imp > 2.5) {
          const pl = a.driver === 'player' || b.driver === 'player';
          this.emit({ type: 'crash', car: a.id, with: 'car', speed: imp, x: h.px, z: h.pz, player: pl });
          for (const k of [a, b]) {
            k.damage += imp;
            if (k.driver === 'ai' && !k.chase) {
              k.hazardUntil = this.now + 2.5;
              k.honkUntil = this.now + 0.4;
              this.emit({ type: 'honk', car: k.id, x: k.x, z: k.z });
            }
          }
          if (pl && imp > 4) this.addHeat(0.5);
        }
      }
    void dt;
  }

  private bounceStatic(c: Car, h: { nx: number; nz: number; depth: number; px: number; pz: number }, what: 'wall' | 'tree' | 'prop', sp: number, isPlayer: boolean) {
    c.x += h.nx * h.depth;
    c.z += h.nz * h.depth;
    const vn = c.vx * h.nx + c.vz * h.nz;
    if (vn >= 0) return;
    const e = 0.3;
    c.vx -= (1 + e) * vn * h.nx;
    c.vz -= (1 + e) * vn * h.nz;
    // Scrub some speed along the wall too, and spin off the contact point.
    c.vx *= 0.9;
    c.vz *= 0.9;
    const t = (h.px - c.x) * h.nz - (h.pz - c.z) * h.nx;
    c.w += clamp(-t * vn * 0.05, -2.5, 2.5);
    if (-vn > 3) {
      c.damage += -vn;
      this.emit({ type: 'crash', car: c.id, with: what, speed: -vn, x: h.px, z: h.pz, player: isPlayer });
      if (c.driver === 'ai' && !c.chase) c.hazardUntil = this.now + 2;
    }
    void sp;
  }

  private knockProp(pr: Prop, c: Car, sp: number, isPlayer: boolean) {
    const st = PROP_STATS[pr.kind];
    pr.down = true;
    pr.hitAt = this.now;
    pr.tiltYaw = Math.atan2(c.vx, c.vz);
    pr.vx = c.vx * (st.burst ? 0.2 : clamp(220 / st.mass, 0.2, 1.3));
    pr.vz = c.vz * (st.burst ? 0.2 : clamp(220 / st.mass, 0.2, 1.3));
    pr.spin = (this.r.next() - 0.5) * 8;
    if (st.burst) pr.gone = true;
    c.vx *= 1 - st.drag;
    c.vz *= 1 - st.drag;
    if (st.drag > 0.2) {
      c.damage += sp * st.drag;
      this.emit({ type: 'crash', car: c.id, with: 'prop', speed: sp * st.drag * 2, x: pr.x, z: pr.z, player: isPlayer });
    }
    this.emit({ type: 'prop', id: pr.id, kind: pr.kind, x: pr.x, z: pr.z, player: isPlayer });
    if (isPlayer && pr.kind === 'lamp') this.addHeat(0.34);
  }

  /** Someone Lofi hit: angry, holds a grudge, and the town notices. */
  private angered(p: Person, byPlayer: boolean) {
    if (!byPlayer) return;
    p.grudgeUntil = this.now + 75;
    if (p.role !== 'rival') this.addHeat(1);
    // Onlookers scatter.
    for (const o of this.people)
      if (o !== p && o !== this.player && !o.puppet && o.role !== 'elder' && Math.hypot(o.x - p.x, o.z - p.z) < 18) {
        o.fleeUntil = this.now + 4 + this.r.next() * 3;
        if (this.r.next() < 0.3) this.say(o, SCARED[this.r.int(SCARED.length)]!, 1.5);
      }
    // They complain once they are back on their feet.
    this.pendingBarks.push({ p, at: p.until + 0.9, text: ANGRY[this.r.int(ANGRY.length)]! });
  }

  private pendingBarks: Array<{ p: Person; at: number; text: string }> = [];

  private updateProps(dt: number) {
    for (const pr of this.props) {
      if (pr.gone && this.now - pr.hitAt > 3) continue;
      if (pr.down) pr.tilt = Math.min(1, pr.tilt + dt * 3.2);
      const sp = Math.hypot(pr.vx, pr.vz);
      if (sp > 0.01) {
        pr.x += pr.vx * dt;
        pr.z += pr.vz * dt;
        pr.yaw += pr.spin * dt * Math.min(1, sp / 3);
        const fr = Math.max(0, sp - 6 * dt) / sp;
        pr.vx *= fr;
        pr.vz *= fr;
        const c = { x: pr.x, z: pr.z, r: pr.r };
        for (const i of this.near(pr.x, pr.z).walls) {
          const h = circleAabb(c, this.walls[i]!);
          if (!h) continue;
          pr.x += h.nx * h.depth;
          pr.z += h.nz * h.depth;
          const vn = pr.vx * h.nx + pr.vz * h.nz;
          if (vn < 0) {
            pr.vx -= 1.4 * vn * h.nx;
            pr.vz -= 1.4 * vn * h.nz;
          }
        }
      }
    }
    for (let i = this.pendingBarks.length - 1; i >= 0; i--) {
      const b = this.pendingBarks[i]!;
      if (this.now >= b.at && b.p.state === 'ok') {
        this.say(b.p, b.text, 3);
        b.p.fleeUntil = this.now + 3;
        this.pendingBarks.splice(i, 1);
      } else if (this.now > b.at + 8) this.pendingBarks.splice(i, 1);
    }
  }

  private updateHeat(dt: number) {
    if (this.mode === 'live' || !this.canDrive) {
      this.heat = 0;
      return;
    }
    let cop = this.cars.find((c) => c.kind === 'constable');
    if (this.heat >= 1 && (!cop || !cop.chase)) {
      if (!cop) {
        cop = this.addCar('constable', 9999, 9999, 0);
        cop.away = 0.1;
      }
      cop.chase = true;
      cop.driver = 'ai';
    }
    const tgt = this.playerCar() ?? this.player;
    const far = !cop || cop.away > 0 || Math.hypot(cop.x - tgt.x, cop.z - tgt.z) > 30;
    this.heatCool += dt * (far ? 1 : 0.25);
    if (this.heat > 0 && this.heatCool > 14) {
      this.heatCool = 0;
      this.addHeat(-1);
      if (this.heat < 1) this.heat = 0;
    }
    if (cop && cop.chase && this.heat <= 0) cop.chase = false;
  }

  /** Keep Lofi on the lots the chain allows; report gate pushes. */
  private applyGate() {
    if (!this.gate) return;
    const p = this.player;
    const tx = tileX(p.x);
    const ty = tileZ(p.z);
    if (this.gate(tx, ty)) {
      this.gateSafe = { x: p.x, z: p.z };
      return;
    }
    // Slide along the boundary: try keeping one axis.
    const s = this.gateSafe ?? { x: p.x, z: p.z };
    if (this.gate(tileX(p.x), tileZ(s.z))) {
      p.z = s.z;
      p.vz = 0;
    } else if (this.gate(tileX(s.x), tileZ(p.z))) {
      p.x = s.x;
      p.vx = 0;
    } else {
      p.x = s.x;
      p.z = s.z;
      p.vx = p.vz = 0;
    }
    if (this.now - this.lastGateEvent > 1.2) {
      this.lastGateEvent = this.now;
      this.emit({ type: 'gate', tx, ty });
    }
  }
  private gateSafe: V | null = null;
  private lastGateEvent = -9;

  private trackTile() {
    const p = this.player;
    const tx = tileX(p.x);
    const ty = tileZ(p.z);
    if (tx !== this.lastTile.tx || ty !== this.lastTile.ty) {
      this.emit({ type: 'tile', tx, ty, fromX: this.lastTile.tx, fromY: this.lastTile.ty });
      this.lastTile = { tx, ty };
    }
  }

  /** Move Lofi somewhere (respawn, snap back after a refused step). */
  teleport(x: number, z: number) {
    const p = this.player;
    const car = this.playerCar();
    if (car) {
      car.driver = 'none';
      p.inCar = -1;
      p.hidden = false;
    }
    p.x = x;
    p.z = z;
    p.vx = p.vz = p.vy = 0;
    p.y = 0;
    this.gateSafe = { x, z };
    this.lastTile = { tx: tileX(x), ty: tileZ(z) };
  }

  drain(): OpenEvent[] {
    return this.events.splice(0);
  }
}

export { tileX, tileZ, toX, toZ, T };
