/**
 * Whiteout Town: the rules. A pure simulation (no DOM) of one hunt: the player and
 * rival yetis race through town searching houses for three hidden relics, villagers
 * give clues, cars can be driven with found keys, thin ice and deep drifts freeze
 * whoever steps on them, and blizzards close streets.
 *
 * In this prototype everything runs in the browser. In the on-chain version the
 * positions, searches and payouts are transactions, and `town.secret` is sealed.
 */
import {
  Tile,
  W,
  buildingsNextTo,
  findPath,
  isNextTo,
  generateTown,
  idx,
  inside,
  rng,
  walkable,
  type Building,
  type Content,
  type Town,
} from './world';

export const HUNT_MS = 4 * 60_000;
export const SEARCH_MS = 4000;
export const BOT_SEARCH_MS = 3000;
export const PLAYER_SPEED = 4.5;
export const BOT_SPEED = 2.6;
export const FREEZE_MS = 9000;
export const DRIVE_REACH = 14;
export const POT = 1; // SUI, shown in the prize ladder
export const SHARES = [0.6, 0.25, 0.15];

/**
 * The rules of one night. The open practice night uses `OPEN_NIGHT`; the story nights
 * turn parts of it off (no rivals, no ice, no clock) or on (carry the Ember home).
 */
export interface NightRules {
  /** Embers hidden in town (the rest of the relic houses hold nothing). */
  relics: number;
  /** Which Ember to keep when there is one: the nearest to the bus stop, or the farthest. */
  keep?: 'near' | 'far';
  rivals: number;
  hazards: boolean;
  blizzards: boolean;
  /** The night's length; null for no clock. */
  limitMs: number | null;
  /** An Ember counts only once it is carried to the Great Lantern. */
  carry: boolean;
  /** Villager names for this night (the story's cast). */
  villagers?: string[];
}
export const OPEN_NIGHT: NightRules = { relics: 3, rivals: 3, hazards: true, blizzards: true, limitMs: HUNT_MS, carry: false };

export interface Mover {
  x: number;
  y: number;
  /** Next tile while moving, and progress 0..1 toward it. */
  nx: number;
  ny: number;
  prog: number;
  path: Array<{ x: number; y: number }>;
  speed: number; // tiles per second
  facing: number; // 0 N, 1 E, 2 S, 3 W
}

export interface Actor extends Mover {
  id: string;
  name: string;
  color: string;
  bot: boolean;
  frozenUntil: number;
  warm: boolean;
  keys: boolean;
  fuel: number;
  flashlights: number;
  driving: boolean;
  searching: { building: number; until: number } | null;
  rank: number | null;
  houses: number;
  freezes: number;
  usedShops: Set<number>;
  /** Bots: the building they are heading for, and what to do there. */
  goal?: { building: number; arrive: 'search' } | null;
  skill?: number;
  restUntil?: number;
  /** Held in place by something outside the rules (knocked over by a car). */
  heldUntil?: number;
  /** The house whose Ember this actor is carrying to the Great Lantern. */
  carrying?: number | null;
}

export interface Villager extends Mover {
  id: number;
  name: string;
  coat: string;
  clue: 0 | 1 | 2 | 3;
  idleUntil: number;
  lastTalk: number;
}

export interface Car extends Mover {
  id: number;
  kind: 'car' | 'plow' | 'player';
  color: string;
  prev: number;
}

/** Moments the view and sound react to (drained each frame by the renderer). */
export type GameEvent =
  | { type: 'step'; actor: string; x: number; y: number; driving: boolean }
  | { type: 'search'; actor: string; building: number }
  | { type: 'found'; actor: string; building: number; content: Content }
  | { type: 'freeze'; actor: string; x: number; y: number; ice: boolean; saved: boolean }
  | { type: 'talk'; villager: number }
  | { type: 'drive'; actor: string }
  | { type: 'flashlight' }
  | { type: 'storm'; on: boolean }
  | { type: 'plow'; x: number; y: number }
  | { type: 'lit'; actor: string; rank: number }
  | { type: 'knock'; building: number }
  | { type: 'over' };

export interface LogLine {
  t: number;
  text: string;
  kind: 'info' | 'relic' | 'freeze' | 'item' | 'clue' | 'storm' | 'rival';
}

const COATS = ['#d6453d', '#2f7fb5', '#3f9a6d', '#c8901f', '#7b5bb5', '#e07a32', '#28828a', '#b5476f'];
const VILLAGER_NAMES = ['Mira', 'Oskar', 'Lena', 'Tomas', 'Ines', 'Rolf', 'Saga', 'Pell'];
const RIVALS: Array<{ name: string; color: string; skill: number }> = [
  { name: 'Ava', color: '#d6453d', skill: 0.22 },
  { name: 'Bram', color: '#3f9a6d', skill: 0.16 },
  { name: 'Cyra', color: '#7b5bb5', skill: 0.28 },
];
const DIR_WORDS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];

function mover(x: number, y: number, speed: number): Mover {
  return { x, y, nx: x, ny: y, prog: 0, path: [], speed, facing: 2 };
}

export function dirWord(fromX: number, fromY: number, toX: number, toY: number): string {
  const a = Math.atan2(toX - fromX, -(toY - fromY)); // 0 = north, clockwise
  return DIR_WORDS[(Math.round(a / (Math.PI / 4)) + 8) % 8]!;
}

export function distWord(d: number): string {
  return d <= 4 ? 'just around the corner' : d <= 10 ? 'a couple of blocks' : 'across town';
}

export class TownGame {
  readonly town: Town;
  now = 0;
  player: Actor;
  bots: Actor[];
  villagers: Villager[] = [];
  cars: Car[] = [];
  searched = new Map<number, { by: string; found: Content }>();
  relics: Array<{ rank: number; by: string; building: number }> = [];
  /** Dangers everyone knows about (someone fell in) and those only the player knows. */
  publicHazards = new Set<number>();
  myHazards = new Set<number>();
  /** Houses a villager said were empty (the player's notes). */
  rumouredEmpty = new Set<number>();
  drifts = new Set<number>();
  blizzard = { active: false, until: 0, next: 45_000 };
  glow: { building: number; until: number } | null = null;
  quadrant: { x0: number; y0: number; until: number } | null = null;
  bubble: { villager: number; text: string; until: number } | null = null;
  log: LogLine[] = [];
  events: GameEvent[] = [];
  over = false;
  heldDir: number | null = null;
  readonly rules: NightRules;
  /** The Great Lantern in the square by the bus stop: carry Embers here. */
  readonly lantern: { x: number; y: number };
  /** Villagers the player has talked to. */
  talkedTo = new Set<number>();
  /** Flashlights the player has used, and whether one lit an Ember. */
  lightsUsed = 0;
  glimpsed = false;
  /** Far doors the player knocked on (the seal holds). */
  knocks = 0;
  /** A story night's mission lines: return text to say instead of the usual clue. */
  talkHook: ((v: Villager) => string | null) | null = null;
  /**
   * Set by the open world: it moves the player, the villagers and the traffic
   * itself, and tells the rules about each lot the player steps onto.
   */
  external = false;
  /** Called on arrival of a tap-to-walk path: search or talk there. */
  private onArrive: (() => void) | null = null;
  private r: ReturnType<typeof rng>;

  constructor(seed: number, rules: NightRules = OPEN_NIGHT) {
    this.rules = rules;
    this.town = generateTown(seed);
    this.r = rng(seed ^ 0x5eed);
    const spawn = this.spawnPoints();
    this.lantern = this.findLantern();
    this.applyRules();
    this.player = this.actor('you', 'You', '#2f7fb5', false, spawn[0]!);
    this.bots = RIVALS.slice(0, rules.rivals).map((b, i) => ({
      ...this.actor(`bot${i}`, b.name, b.color, true, spawn[i + 1]!),
      skill: b.skill,
      goal: null,
      restUntil: 3000 + i * 2500,
    }));
    for (let i = 0; i < 8; i++) {
      const p = this.randomTile((v) => v === Tile.ROAD || v === Tile.SNOW);
      this.villagers.push({
        ...mover(p.x, p.y, 0.9 + this.r.next() * 0.3),
        id: i,
        name: rules.villagers?.[i] ?? VILLAGER_NAMES[i]!,
        coat: COATS[i]!,
        clue: (i % 4) as 0 | 1 | 2 | 3,
        idleUntil: 0,
        lastTalk: -60_000,
      });
    }
    const roads = [...this.town.roads];
    this.r.shuffle(roads);
    const carColors = ['#d6453d', '#2f7fb5', '#f2f4f7', '#3f9a6d'];
    for (let i = 0; i < 5; i++) {
      const at = roads[i * 7]!;
      this.cars.push({
        ...mover(at % W, Math.floor(at / W), i === 4 ? 2 : 3.2),
        id: i,
        kind: i === 4 ? 'plow' : 'car',
        color: i === 4 ? '#e07a32' : carColors[i]!,
        prev: -1,
      });
    }
    if (!rules.blizzards) this.blizzard.next = Infinity;
    if (rules === OPEN_NIGHT) this.say('The Whiteout has buried Hollowmere. The elders hid three Embers in its houses. Search, ask around, and get there first.', 'info');
  }

  /** The Great Lantern stands on open snow just south of the bus stop. */
  private findLantern() {
    let best = { x: 12, y: 21 };
    let bd = Infinity;
    for (let y = 17; y < W; y++)
      for (let x = 6; x < 18; x++) {
        if (this.town.tiles[idx(x, y)] !== Tile.SNOW) continue;
        const d = Math.abs(x - 12) + Math.abs(y - 20.5);
        if (d < bd) {
          bd = d;
          best = { x, y };
        }
      }
    return best;
  }

  /** Fewer Embers, no ice, a safe square around the Lantern. */
  private applyRules() {
    const t = this.town;
    const sec = t.secret;
    const relics = sec.contents.map((c, i) => (c === 'relic' ? i : -1)).filter((i) => i >= 0);
    if (this.rules.relics < relics.length) {
      const bus = { x: 12, y: 19 };
      const d = (i: number) => Math.abs(t.buildings[i]!.x - bus.x) + Math.abs(t.buildings[i]!.y - bus.y);
      relics.sort((a, b) => (this.rules.keep === 'far' ? d(b) - d(a) : d(a) - d(b)));
      for (const i of relics.slice(this.rules.relics)) sec.contents[i] = 'empty';
    }
    if (!this.rules.hazards) sec.hazards.clear();
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) sec.hazards.delete(idx(Math.min(W - 1, Math.max(0, this.lantern.x + dx)), Math.min(W - 1, Math.max(0, this.lantern.y + dy))));
  }

  /** How many Embers count so far (carried to the Lantern, when carrying is on). */
  get embersHome() {
    return this.relics.length;
  }

  /** Bring a carried Ember to the Lantern: it counts, and its rank is set now. */
  checkLantern(a: Actor) {
    if (a.carrying == null || this.over) return false;
    if (Math.abs(a.x - this.lantern.x) + Math.abs(a.y - this.lantern.y) > 1) return false;
    const id = a.carrying;
    a.carrying = null;
    const rank = this.relics.length + 1;
    this.relics.push({ rank, by: a.name, building: id });
    a.rank = rank;
    a.path = [];
    this.emit({ type: 'lit', actor: a.id, rank });
    const prize = this.rules.rivals ? ` (${(POT * SHARES[rank - 1]!).toFixed(2)} SUI)` : '';
    this.say(`${a.bot ? a.name : 'You'} lit the Great Lantern with Ember #${rank}!${prize}`, 'relic');
    return true;
  }

  private actor(id: string, name: string, color: string, bot: boolean, at: { x: number; y: number }): Actor {
    return {
      ...mover(at.x, at.y, bot ? BOT_SPEED : PLAYER_SPEED),
      id,
      name,
      color,
      bot,
      frozenUntil: 0,
      warm: false,
      keys: false,
      fuel: 0,
      flashlights: 0,
      driving: false,
      searching: null,
      rank: null,
      houses: 0,
      freezes: 0,
      usedShops: new Set(),
    };
  }

  /** Everyone starts at the bus stop on the south road, spread out a little. */
  private spawnPoints() {
    const y = 19;
    return [10, 12, 13, 14].map((x) => ({ x, y }));
  }

  private randomTile(ok: (v: number) => boolean) {
    for (;;) {
      const i = this.r.int(W * W);
      if (ok(this.town.tiles[i]!) && !this.town.secret.hazards.has(i)) return { x: i % W, y: Math.floor(i / W) };
    }
  }

  emit(e: GameEvent) {
    this.events.push(e);
    if (this.events.length > 200) this.events.shift();
  }

  say(text: string, kind: LogLine['kind']) {
    this.log.push({ t: this.now, text, kind });
    if (this.log.length > 60) this.log.shift();
  }

  get timeLeft() {
    return this.rules.limitMs === null ? Infinity : Math.max(0, this.rules.limitMs - this.now);
  }

  // --- Queries ----------------------------------------------------------------

  isBlocked(i: number) {
    return this.drifts.has(i);
  }
  knownHazard(i: number) {
    return this.publicHazards.has(i) || this.myHazards.has(i);
  }
  /** Where the player can drive to now (road tiles within reach), or empty. */
  driveTargets(): Set<number> {
    const p = this.player;
    const out = new Set<number>();
    if (!p.keys || p.fuel <= 0 || this.frozen(p) || p.path.length || this.town.tiles[idx(p.x, p.y)] !== Tile.ROAD) return out;
    const start = idx(p.x, p.y);
    const dist = new Map<number, number>([[start, 0]]);
    const q = [start];
    for (let qi = 0; qi < q.length; qi++) {
      const c = q[qi]!;
      const d = dist.get(c)!;
      if (d >= DRIVE_REACH) continue;
      for (const [dx, dy] of [
        [0, -1],
        [1, 0],
        [0, 1],
        [-1, 0],
      ] as const) {
        const x = (c % W) + dx;
        const y = Math.floor(c / W) + dy;
        if (!inside(x, y)) continue;
        const n = idx(x, y);
        if (this.town.tiles[n] !== Tile.ROAD || dist.has(n) || this.drifts.has(n)) continue;
        dist.set(n, d + 1);
        q.push(n);
        out.add(n);
      }
    }
    return out;
  }
  frozen(a: Actor) {
    return this.now < a.frozenUntil;
  }
  /** What the action button would do right now. */
  context(): { kind: 'talk'; villager: Villager } | { kind: 'search'; building: Building } | null {
    const p = this.player;
    if (p.path.length || this.frozen(p) || p.searching) return null;
    const v = this.villagers.find((v) => Math.abs(v.x - p.x) + Math.abs(v.y - p.y) <= 1);
    if (v) return { kind: 'talk', villager: v };
    const b = buildingsNextTo(this.town, p.x, p.y).find((b) => this.canSearch(p, b));
    if (b) return { kind: 'search', building: b };
    return null;
  }
  canSearch(a: Actor, b: Building) {
    if (b.kind === 'house') return !this.searched.has(b.id);
    return !a.usedShops.has(b.id) || b.kind === 'garage';
  }
  nearestRelic(x: number, y: number): Building | null {
    let best: Building | null = null;
    let bd = Infinity;
    this.town.buildings.forEach((b, i) => {
      if (this.town.secret.contents[i] !== 'relic' || this.searched.has(i)) return;
      const d = Math.abs(b.x + 0.5 - x) + Math.abs(b.y + 0.5 - y);
      if (d < bd) {
        bd = d;
        best = b;
      }
    });
    return best;
  }

  // --- Player actions ---------------------------------------------------------

  /** One step (keyboard / d-pad). */
  step(dir: number) {
    const p = this.player;
    if (this.over || this.frozen(p) || p.searching || p.rank !== null) return;
    if (p.path.length) return;
    this.onArrive = null;
    const [dx, dy] = [
      [0, -1],
      [1, 0],
      [0, 1],
      [-1, 0],
    ][dir]!;
    p.facing = dir;
    const x = p.x + dx!;
    const y = p.y + dy!;
    if (!walkable(this.town, x, y) || this.isBlocked(idx(x, y))) return;
    p.path = [{ x, y }];
  }

  /** Tap a tile: walk there; tap a house or a villager: walk next to it, then act. */
  tap(x: number, y: number) {
    const p = this.player;
    if (this.over || this.frozen(p) || p.searching || p.rank !== null || !inside(x, y)) return;
    const targets = this.driveTargets();
    if (targets.has(idx(x, y))) return this.drive(x, y);
    const avoid = (i: number) => this.knownHazard(i) || this.isBlocked(i) || (this.town.tiles[i] === Tile.ICE && this.town.tiles[idx(x, y)] !== Tile.ICE);
    const vill = this.villagers.find((v) => v.x === x && v.y === y);
    const b = this.town.buildingAt[idx(x, y)]! >= 0 ? this.town.buildings[this.town.buildingAt[idx(x, y)]!]! : null;
    let path: Array<{ x: number; y: number }> | null;
    if (b) {
      if (isNextTo(this.town, p.x, p.y, b.id)) return this.searchAt(b);
      const goal = (cx: number, cy: number) => isNextTo(this.town, cx, cy, b.id);
      path = findPath(this.town, p, goal, { avoid }) ?? findPath(this.town, p, goal, { avoid: (i) => this.isBlocked(i) });
      this.onArrive = () => this.searchAt(b);
    } else if (vill) {
      if (Math.abs(vill.x - p.x) + Math.abs(vill.y - p.y) <= 1) return this.act();
      const goal = (cx: number, cy: number) => Math.abs(cx - vill.x) + Math.abs(cy - vill.y) <= 1;
      path = findPath(this.town, p, goal, { avoid }) ?? findPath(this.town, p, goal, { avoid: (i) => this.isBlocked(i) });
      this.onArrive = () => this.act();
    } else {
      const goal = (cx: number, cy: number) => cx === x && cy === y;
      path = findPath(this.town, p, goal, { avoid }) ?? findPath(this.town, p, goal, { avoid: (i) => this.isBlocked(i) });
      this.onArrive = null;
    }
    if (path) p.path = path;
  }

  /** The action button: talk to a villager next to you, or search the building. */
  act() {
    const c = this.context();
    if (!c) return;
    if (c.kind === 'talk') return this.talk(c.villager, this.player);
    this.player.searching = { building: c.building.id, until: this.now + SEARCH_MS };
    this.emit({ type: 'search', actor: this.player.id, building: c.building.id });
  }

  /** Search one particular building the player stands next to. */
  searchAt(b: Building) {
    const p = this.player;
    if (p.path.length || this.frozen(p) || p.searching || p.rank !== null) return;
    if (!isNextTo(this.town, p.x, p.y, b.id)) return;
    if (!this.canSearch(p, b)) {
      this.say(b.kind === 'house' ? `The ${b.name} has already been searched.` : `You already visited the ${b.name}.`, 'info');
      return;
    }
    p.searching = { building: b.id, until: this.now + SEARCH_MS };
    this.emit({ type: 'search', actor: p.id, building: b.id });
  }

  useFlashlight() {
    const p = this.player;
    if (p.flashlights <= 0 || this.frozen(p)) return;
    p.flashlights--;
    this.lightsUsed++;
    this.emit({ type: 'flashlight' });
    let found = 0;
    for (const h of this.town.secret.hazards) {
      const hx = h % W;
      const hy = Math.floor(h / W);
      if (Math.max(Math.abs(hx - p.x), Math.abs(hy - p.y)) <= 3 && !this.knownHazard(h)) {
        this.myHazards.add(h);
        found++;
      }
    }
    const relic = this.nearestRelic(p.x, p.y);
    if (relic && Math.abs(relic.x + 0.5 - p.x) + Math.abs(relic.y + 0.5 - p.y) <= 7) {
      this.glow = { building: relic.id, until: this.now + 9000 };
      this.glimpsed = true;
      this.say(`Your flashlight catches a glint in the ${relic.name}!`, 'relic');
    } else {
      this.say(`Your flashlight sweeps the snow${found ? `: ${found} danger${found > 1 ? 's' : ''} marked` : ''}. No glint nearby.`, 'item');
    }
  }

  drive(x: number, y: number) {
    const p = this.player;
    const path = findPath(this.town, p, (cx, cy) => cx === x && cy === y, { roadsOnly: true, avoid: (i) => this.drifts.has(i) });
    if (!path) return;
    p.fuel--;
    p.driving = true;
    this.emit({ type: 'drive', actor: p.id });
    p.speed = 11;
    p.path = path;
    this.onArrive = null;
    this.say(`You drive ${path.length} blocks. Fuel left: ${p.fuel}.`, 'item');
  }

  // --- Simulation -------------------------------------------------------------

  update(dtMs: number) {
    if (this.over) return;
    const dt = Math.min(dtMs, 100);
    this.now += dt;
    this.weather();
    // Held keys keep the player walking.
    if (this.heldDir !== null && !this.player.path.length && this.player.prog === 0) this.step(this.heldDir);
    for (const a of [this.player, ...this.bots]) this.updateActor(a, dt);
    if (!this.external) {
      for (const v of this.villagers) this.updateVillager(v, dt);
      for (const c of this.cars) this.updateCar(c, dt);
    }
    if (this.glow && this.now > this.glow.until) this.glow = null;
    if (this.quadrant && this.now > this.quadrant.until) this.quadrant = null;
    if (this.bubble && this.now > this.bubble.until) this.bubble = null;
    if (this.player.carrying != null) this.checkLantern(this.player);
    const all = this.relics.length >= this.rules.relics;
    if (all || this.timeLeft <= 0) this.end(all ? (this.rules.relics > 1 ? 'All the Embers are home. The night is over.' : 'The Ember is home. The night is over.') : 'The last lamp is out. The night is over.');
  }

  /** End the night now (a story night can also end it: too many falls, too many searches). */
  end(text: string) {
    if (this.over) return;
    this.over = true;
    this.emit({ type: 'over' });
    this.say(text, 'info');
  }

  private weather() {
    const b = this.blizzard;
    if (!b.active && this.now >= b.next) {
      b.active = true;
      b.until = this.now + 14_000;
      b.next = this.now + 60_000;
      const roads = this.town.roads.filter((i) => {
        const x = i % W;
        const y = Math.floor(i / W);
        const crossing = [3, 11, 19].includes(x) && [3, 11, 19].includes(y);
        return !crossing && ![this.player, ...this.bots].some((a) => a.x === x && a.y === y);
      });
      this.r.shuffle(roads);
      roads.slice(0, 9).forEach((i) => this.drifts.add(i));
      this.emit({ type: 'storm', on: true });
      this.say('Blizzard! Snowdrifts block 9 stretches of road. The snowplow is on its way.', 'storm');
    }
    if (b.active && this.now >= b.until) {
      b.active = false;
      this.emit({ type: 'storm', on: false });
      this.say('The blizzard passes.', 'storm');
    }
    // Drifts melt a while after the storm, if the plow hasn't cleared them.
    if (!b.active && this.drifts.size && this.now > b.until + 12_000) this.drifts.clear();
  }

  /** Moves one tile at a time along `path`; returns the tile just entered, if any. */
  private advance(m: Mover, dt: number): { x: number; y: number } | null {
    if (!m.path.length && m.prog === 0) return null;
    if (m.prog === 0) {
      const next = m.path[0]!;
      m.nx = next.x;
      m.ny = next.y;
      m.facing = next.y < m.y ? 0 : next.x > m.x ? 1 : next.y > m.y ? 2 : 3;
    }
    m.prog += (dt / 1000) * m.speed;
    if (m.prog < 1) return null;
    m.prog = 0;
    m.x = m.nx;
    m.y = m.ny;
    m.path.shift();
    return { x: m.x, y: m.y };
  }

  private updateActor(a: Actor, dt: number) {
    if (this.frozen(a) || a.rank !== null || this.now < (a.heldUntil ?? 0)) return;
    if (a.searching) {
      if (this.now >= a.searching.until) this.finishSearch(a, a.searching.building);
      return;
    }
    // A drift that appeared ahead stops the walk.
    const ahead = a.path[0];
    if (ahead && a.prog === 0 && this.drifts.has(idx(ahead.x, ahead.y))) {
      a.path = [];
      if (a.driving) this.stopDriving(a);
      if (!a.bot) this.say('A snowdrift blocks the way.', 'storm');
    }
    const entered = this.advance(a, dt);
    if (entered) {
      this.emit({ type: 'step', actor: a.id, x: entered.x, y: entered.y, driving: a.driving });
      this.enterTile(a, entered.x, entered.y);
      if (!a.path.length) {
        if (a.driving) this.stopDriving(a);
        if (!a.bot && this.onArrive) {
          const f = this.onArrive;
          this.onArrive = null;
          f();
        }
      }
    }
    if (a.bot && !a.path.length && a.prog === 0 && !this.over) this.think(a);
  }

  /** An actor has just stepped onto a lot: thin ice and deep drifts freeze them. Returns true on a fall. */
  enterTile(a: Actor, x: number, y: number): boolean {
    a.x = x;
    a.y = y;
    this.checkLantern(a);
    const i = idx(x, y);
    if (!this.town.secret.hazards.has(i) || this.frozen(a)) return false;
    const ice = this.town.tiles[i] === Tile.ICE;
    this.publicHazards.add(i);
    a.path = [];
    this.emit({ type: 'freeze', actor: a.id, x, y, ice, saved: a.warm });
    if (a.warm) {
      a.warm = false;
      this.say(`${a.bot ? a.name : 'You'} ${ice ? 'cracked through thin ice' : 'sank into a deep drift'}, but the cocoa kept ${a.bot ? 'them' : 'you'} warm.`, 'freeze');
    } else {
      a.frozenUntil = this.now + FREEZE_MS;
      a.freezes++;
      this.say(`${a.bot ? a.name : 'You'} ${ice ? 'fell through thin ice' : 'sank into a deep drift'} and froze for ${FREEZE_MS / 1000} s!`, 'freeze');
    }
    return true;
  }

  /** Ask a villager what they know (the open world checks you are close enough). */
  talkTo(v: Villager) {
    this.talk(v, this.player);
  }

  /**
   * A knock on a house Lofi is not standing at. In the live hunt this asks the Seal key
   * servers for the tile's key, and they refuse; here Elder Maren says so.
   */
  knock(b: Building): string {
    if (b.kind !== 'house') return `The ${b.name} is a shop: walk in through its door.`;
    if (this.searched.has(b.id)) return `The ${b.name} is open: it has been searched.`;
    this.knocks++;
    this.emit({ type: 'knock', building: b.id });
    this.say(`Elder Maren: "The seal on the ${b.name} holds. Stand at its door."`, 'clue');
    return 'The seal holds. Stand at its door.';
  }

  /** Search a building from its door (the open world checks Lofi is at the door). */
  searchFromDoor(b: Building) {
    const p = this.player;
    if (this.over || this.frozen(p) || p.searching || p.rank !== null) return false;
    if (p.carrying != null && b.kind === 'house') {
      this.say('You are carrying an Ember: take it to the Great Lantern first.', 'info');
      return false;
    }
    if (!this.canSearch(p, b)) {
      this.say(b.kind === 'house' ? `The ${b.name} has already been searched.` : `You already visited the ${b.name}.`, 'info');
      return false;
    }
    p.x = b.door.x;
    p.y = b.door.y;
    p.searching = { building: b.id, until: this.now + SEARCH_MS };
    this.emit({ type: 'search', actor: p.id, building: b.id });
    return true;
  }

  private stopDriving(a: Actor) {
    a.driving = false;
    a.speed = a.bot ? BOT_SPEED : PLAYER_SPEED;
  }

  private finishSearch(a: Actor, id: number) {
    a.searching = null;
    if (a.bot) a.restUntil = this.now + 1200 + this.r.next() * 2400;
    const b = this.town.buildings[id]!;
    const content = this.town.secret.contents[id]!;
    const who = a.bot ? a.name : 'You';
    if (b.kind !== 'house' || !this.searched.has(id)) this.emit({ type: 'found', actor: a.id, building: id, content });
    if (b.kind === 'cafe') {
      a.usedShops.add(id);
      a.warm = true;
      return this.say(`${who} warmed up with hot cocoa at ${b.name}: the next fall won't freeze ${a.bot ? 'them' : 'you'}.`, 'item');
    }
    if (b.kind === 'store') {
      a.usedShops.add(id);
      a.flashlights++;
      return this.say(`${who} picked up a flashlight at the ${b.name}.`, 'item');
    }
    if (b.kind === 'garage') {
      if (this.external && !a.bot) {
        if (a.keys) return this.say('The mechanic waves you off: you already have keys.', 'info');
        a.keys = true;
        return this.say(`The mechanic at ${b.name} lends you a spare key. Parked cars open for you now.`, 'item');
      }
      if (!a.keys) return a.bot ? undefined : this.say('The garage has fuel, but you need car keys first.', 'info');
      a.fuel = 3;
      return this.say(`${who} filled the tank: 3 drives.`, 'item');
    }
    if (this.searched.has(id)) return;
    this.searched.set(id, { by: a.name, found: content });
    a.houses++;
    if (content === 'relic' && this.rules.carry) {
      a.carrying = id;
      a.path = [];
      a.goal = null;
      this.say(`${a.bot ? `${a.name} found an Ember in the ${b.name} and is running for the Lantern!` : `You found an Ember in the ${b.name}! Carry it to the Great Lantern by the bus stop.`}`, 'relic');
      this.checkLantern(a);
    } else if (content === 'relic') {
      const rank = this.relics.length + 1;
      this.relics.push({ rank, by: a.name, building: id });
      a.rank = rank;
      const prize = (POT * SHARES[rank - 1]!).toFixed(2);
      this.say(`${a.bot ? a.name : 'You'} found Ember #${rank} in the ${b.name}! (${prize} SUI)`, 'relic');
    } else if (content === 'keys') {
      a.keys = true;
      a.fuel = Math.max(a.fuel, 3);
      this.say(`${who} found car keys in the ${b.name}${a.bot ? '' : this.external ? '. Parked cars open for you now' : '. Stand on a road and tap where to drive'}.`, a.bot ? 'rival' : 'item');
    } else if (content === 'flashlight') {
      a.flashlights++;
      this.say(`${who} found a flashlight in the ${b.name}.`, a.bot ? 'rival' : 'item');
    } else if (content === 'map') {
      const relic = this.nearestRelic(a.x, a.y);
      if (!a.bot && relic) {
        this.quadrant = { x0: relic.x + 1 >= 12 ? 12 : 0, y0: relic.y + 1 >= 12 ? 12 : 0, until: this.now + 20_000 };
        this.say(`A torn map in the ${b.name}! It marks the ${relic.y + 1 >= 12 ? 'south' : 'north'}-${relic.x + 1 >= 12 ? 'east' : 'west'} quarter of town.`, 'clue');
      } else if (a.bot) this.say(`${a.name} found a torn map in the ${b.name}.`, 'rival');
    } else {
      this.say(`${who} searched the ${b.name}: nothing but old boots.`, a.bot ? 'rival' : 'info');
    }
  }

  private talk(v: Villager, a: Actor) {
    const since = this.now - v.lastTalk;
    v.path = [];
    v.prog = 0;
    v.idleUntil = this.now + 3000;
    let text: string;
    const mission = !a.bot && this.talkHook ? this.talkHook(v) : null;
    if (mission) {
      v.lastTalk = this.now;
      text = `${v.name}: "${mission}"`;
    } else if (!a.bot && since < 15_000) {
      text = `${v.name}: "I told you what I know. Ask me again in a bit."`;
    } else {
      if (!a.bot) v.lastTalk = this.now;
      text = `${v.name}: "${this.clue(v, a)}"`;
    }
    if (!a.bot) {
      this.talkedTo.add(v.id);
      this.emit({ type: 'talk', villager: v.id });
      this.bubble = { villager: v.id, text, until: this.now + 5500 };
      this.say(text, 'clue');
    }
  }

  /** What a villager says, from the hidden map and where you stand. */
  clue(v: Villager, a: Actor): string {
    if (a.carrying != null) return `Is that an Ember? Quick, the Great Lantern is ${dirWord(a.x, a.y, this.lantern.x, this.lantern.y)} of here, by the bus stop!`;
    const relic = this.nearestRelic(a.x, a.y);
    if (!relic) return 'Everyone found what they were looking for. Go home, it is cold.';
    const cx = relic.x + 0.5;
    const cy = relic.y + 0.5;
    const d = Math.abs(cx - a.x) + Math.abs(cy - a.y);
    if (v.clue === 0) return `I saw a strange light in a house ${distWord(d)} to the ${dirWord(a.x, a.y, cx, cy)}.`;
    if (v.clue === 1) return `Look for a ${relic.roof} roof, somewhere ${dirWord(a.x, a.y, cx, cy)} of here.`;
    if (v.clue === 2) {
      let hz: number | null = null;
      let hd = Infinity;
      for (const h of this.town.secret.hazards) {
        if (this.knownHazard(h)) continue;
        const dd = Math.abs((h % W) - a.x) + Math.abs(Math.floor(h / W) - a.y);
        if (dd < hd) {
          hd = dd;
          hz = h;
        }
      }
      if (hz === null) return `The ice is solid now. The light was ${dirWord(a.x, a.y, cx, cy)} of here.`;
      if (!a.bot) this.myHazards.add(hz);
      const ice = this.town.tiles[hz] === Tile.ICE;
      return `Careful: ${ice ? 'thin ice' : 'a deep drift'} ${distWord(hd)} to the ${dirWord(a.x, a.y, hz % W, Math.floor(hz / W))}. I marked it for you.`;
    }
    // A rumour that rules a house out.
    const empties = this.town.buildings.filter(
      (b, i) => b.kind === 'house' && !this.searched.has(i) && this.town.secret.contents[i] === 'empty' && !this.rumouredEmpty.has(i),
    );
    if (!empties.length) return `Try ${dirWord(a.x, a.y, cx, cy)}. That's all I know.`;
    const near = empties.sort((p, q) => Math.abs(p.x - a.x) + Math.abs(p.y - a.y) - (Math.abs(q.x - a.x) + Math.abs(q.y - a.y)))[0]!;
    if (!a.bot) this.rumouredEmpty.add(near.id);
    return `The ${near.name}? Nothing in there, I was inside yesterday.`;
  }

  /** Rival yetis: head for a house, sometimes the right one, and search it. */
  private think(a: Actor) {
    if (this.frozen(a) || a.searching || a.rank !== null || this.now < (a.restUntil ?? 0)) return;
    if (a.carrying != null) {
      if (this.checkLantern(a)) return;
      const L = this.lantern;
      const path = findPath(this.town, a, (x, y) => Math.abs(x - L.x) + Math.abs(y - L.y) <= 1, { avoid: (i) => this.publicHazards.has(i) || this.drifts.has(i) });
      if (path?.length) a.path = path;
      else a.restUntil = this.now + 800;
      return;
    }
    if (a.goal) {
      const b = this.town.buildings[a.goal.building]!;
      if (isNextTo(this.town, a.x, a.y, b.id) && this.canSearch(a, b)) {
        a.searching = { building: b.id, until: this.now + BOT_SEARCH_MS };
        this.emit({ type: 'search', actor: a.id, building: b.id });
        a.goal = null;
        return;
      }
      a.goal = null;
    }
    const open = this.town.buildings.filter((b) => b.kind === 'house' && !this.searched.has(b.id));
    if (!open.length) return;
    let target: Building;
    const relic = this.nearestRelic(a.x, a.y);
    // Rivals get sharper as the hunt goes on (they hear the same rumours you do).
    const sharp = (a.skill ?? 0.2) * Math.min(1, (1.3 * this.now) / HUNT_MS);
    if (relic && this.r.next() < sharp) target = relic;
    else {
      const scored = open.map((b) => ({ b, s: Math.abs(b.x - a.x) + Math.abs(b.y - a.y) + this.r.next() * 14 }));
      scored.sort((p, q) => p.s - q.s);
      target = scored[0]!.b;
    }
    const path = findPath(this.town, a, (x, y) => isNextTo(this.town, x, y, target.id), {
      avoid: (i) => this.publicHazards.has(i) || this.drifts.has(i),
    });
    if (isNextTo(this.town, a.x, a.y, target.id)) {
      a.searching = { building: target.id, until: this.now + BOT_SEARCH_MS };
      this.emit({ type: 'search', actor: a.id, building: target.id });
      return;
    }
    if (!path) {
      a.restUntil = this.now + 800;
      return;
    }
    a.path = path;
    a.goal = { building: target.id, arrive: 'search' };
    // Bots chat with villagers they pass, like players do.
    const v = this.villagers.find((v) => Math.abs(v.x - a.x) + Math.abs(v.y - a.y) <= 1);
    if (v && this.r.next() < 0.3) this.talk(v, a);
  }

  private updateVillager(v: Villager, dt: number) {
    if (this.now < v.idleUntil) return;
    if (!v.path.length && v.prog === 0) {
      if (this.r.next() < 0.35) {
        v.idleUntil = this.now + 1500 + this.r.next() * 3000;
        return;
      }
      const tx = Math.max(0, Math.min(W - 1, v.x + this.r.int(9) - 4));
      const ty = Math.max(0, Math.min(W - 1, v.y + this.r.int(9) - 4));
      const path = findPath(this.town, v, (x, y) => x === tx && y === ty, {
        avoid: (i) => this.town.secret.hazards.has(i) || this.town.tiles[i] === Tile.ICE || this.drifts.has(i),
        maxLen: 10,
      });
      if (path) v.path = path;
      else v.idleUntil = this.now + 1000;
      return;
    }
    this.advance(v, dt);
  }

  private updateCar(c: Car, dt: number) {
    if (!c.path.length && c.prog === 0) {
      const here = idx(c.x, c.y);
      const options: number[] = [];
      for (const [dx, dy] of [
        [0, -1],
        [1, 0],
        [0, 1],
        [-1, 0],
      ] as const) {
        const x = c.x + dx;
        const y = c.y + dy;
        if (!inside(x, y)) continue;
        const n = idx(x, y);
        if (this.town.tiles[n] !== Tile.ROAD) continue;
        if (c.kind !== 'plow' && this.drifts.has(n)) continue;
        options.push(n);
      }
      const forward = options.filter((n) => n !== c.prev);
      const pick = (forward.length ? forward : options)[this.r.int((forward.length ? forward : options).length)];
      if (pick === undefined) return;
      c.prev = here;
      c.path = [{ x: pick % W, y: Math.floor(pick / W) }];
    }
    const entered = this.advance(c, dt);
    if (entered && c.kind === 'plow' && this.drifts.delete(idx(entered.x, entered.y))) {
      this.emit({ type: 'plow', x: entered.x, y: entered.y });
      // The plow clears the drift it drives through.
    }
  }
}
