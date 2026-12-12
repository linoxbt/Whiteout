/**
 * The practice night in the open world: the town's rules (TownGame) run on top
 * of the physics (OpenWorld).
 *
 * - Lofi moves by physics; each lot Lofi steps onto is told to the rules, so thin
 *   ice and deep drifts still freeze you.
 * - Searching happens at a house's door: Lofi goes in for a few seconds and comes
 *   back out with whatever was inside.
 * - The eight villagers who know things walk the streets as people; knock one
 *   over and they will not talk to you for a while.
 * - The rival yetis follow the rules' paths at a run; a car that hits one knocks
 *   them over and holds them up.
 * - Car keys from a house open parked cars. Taking a car from its driver works
 *   too, but the Constable comes after you.
 * - The blizzard's drifts are snowbanks in the road until the plough clears them.
 */
import { BOT_SEARCH_MS, OPEN_NIGHT, SEARCH_MS, TownGame, type NightRules, type Villager } from '../town/sim';
import type { Night } from './nights';
import { H, W, type Building } from '../town/world';
import { doorPoint, tileX, tileZ, toX, toZ, type BuildingShape } from './map';
import { NO_INPUT, OpenWorld, type Car, type Input, type OpenEvent, type Person } from './sim';

/** Rivals run at a yeti's pace in metres: about 5.6 m/s, a little slower than Lofi's sprint. */
export const RIVAL_TILES_PER_S = 1.12;
const TALK_REACH = 2.8;
const DOOR_REACH = 2.6;
const KNOCKED_MS = 3500;

export type OpenContext =
  | { kind: 'talk'; villager: Villager; person: Person }
  | { kind: 'sulk'; person: Person }
  | { kind: 'search'; building: Building; shape: BuildingShape }
  | { kind: 'searched'; building: Building; shape: BuildingShape }
  | { kind: 'car'; car: Car; locked: boolean }
  | { kind: 'exit'; car: Car }
  | null;

export class OpenGame {
  readonly game: TownGame;
  readonly ow: OpenWorld;
  /** The open-world person for each rival yeti, by rival id. */
  readonly rivals = new Map<string, Person>();
  /** The open-world person for each villager, by villager id. */
  readonly villagers: Person[] = [];
  private searching: { building: number; shape: BuildingShape } | null = null;
  private wasFrozen = false;
  events: OpenEvent[] = [];
  started = false;

  /** The story night being played, or null for the open night. */
  readonly night: Night | null;

  constructor(seed: number, shapes?: BuildingShape[], night: Night | null = null) {
    const rules: NightRules = night?.rules ?? OPEN_NIGHT;
    this.night = night;
    this.game = new TownGame(seed, rules);
    this.game.external = true;
    if (night) {
      night.start?.(this.game);
      const g = this.game;
      if (night.talk) g.talkHook = (v) => night.talk!(g, v);
    }
    this.game.player.fuel = 0;
    for (const b of this.game.bots) b.speed = RIVAL_TILES_PER_S;
    const sp = this.game.player;
    const L = this.game.lantern;
    this.ow = new OpenWorld(this.game.town, {
      mode: 'practice',
      seed,
      shapes,
      spawn: { x: toX(sp.x), z: toZ(sp.y) + 0.8 },
      // The Great Lantern's stone base.
      obstacles: [{ x: toX(L.x), z: toZ(L.y), hx: 0.55, hz: 0.55 }],
    });
    this.ow.player.yaw = Math.PI;
    // One set of drifts: the rules make them, the plough in the physics clears them.
    this.ow.drifts = this.game.drifts;
    for (const b of this.game.bots) {
      const p = this.ow.person(b.id, 'rival', b.name, b.color, toX(b.x), toZ(b.y) + 0.8);
      p.puppet = { x: p.x, z: p.z };
      p.yaw = Math.PI;
      this.rivals.set(b.id, p);
    }
    for (const v of this.game.villagers) {
      const p = this.ow.spawnFolk('villager', v.name, v.coat);
      this.villagers[v.id] = p;
    }
    this.syncVillagers();
  }

  get player() {
    return this.ow.player;
  }

  /** What E would do right now. */
  context(): OpenContext {
    const ow = this.ow;
    const pl = ow.player;
    const g = this.game;
    const car = ow.playerCar();
    if (car) return { kind: 'exit', car };
    if (!this.started || g.over || this.searching || g.frozen(g.player) || pl.state !== 'ok' || ow.now < ow.caughtUntil) return null;
    // A villager close by.
    let best: { d: number; i: number } | null = null;
    this.villagers.forEach((p, i) => {
      if (p.hidden || p.state !== 'ok') return;
      const d = Math.hypot(p.x - pl.x, p.z - pl.z);
      if (d < TALK_REACH && (!best || d < best.d)) best = { d, i };
    });
    const vb = best as { d: number; i: number } | null;
    if (vb) {
      const person = this.villagers[vb.i]!;
      if (ow.now < person.grudgeUntil) return { kind: 'sulk', person };
      return { kind: 'talk', villager: g.villagers[vb.i]!, person };
    }
    // A door close by.
    let door: { d: number; s: BuildingShape } | null = null;
    for (const s of ow.shapes) {
      const dp = doorPoint(s);
      const d = Math.hypot(dp.outX - pl.x, dp.outZ - pl.z);
      if (d < DOOR_REACH && (!door || d < door.d)) door = { d, s };
    }
    if (door) {
      const b = g.town.buildings[door.s.id]!;
      if (g.canSearch(g.player, b)) return { kind: 'search', building: b, shape: door.s };
      return { kind: 'searched', building: b, shape: door.s };
    }
    const c = ow.enterableCar();
    if (c) return { kind: 'car', car: c, locked: c.driver === 'none' && !g.player.keys };
    return null;
  }

  /** E: talk, search, or get in or out of a car. */
  act(): string | null {
    const c = this.context();
    const g = this.game;
    const ow = this.ow;
    if (!c) return null;
    switch (c.kind) {
      case 'talk': {
        const p = c.person;
        p.holdUntil = ow.now + 4;
        p.path = [];
        g.talkTo(c.villager);
        const text = g.bubble?.text.replace(/^[^:]+: /, '').replace(/^"|"$/g, '');
        if (text) ow.say(p, text, 5.5);
        return 'talk';
      }
      case 'sulk':
        ow.say(c.person, ['Leave me alone. You nearly ran me over!', 'Not a word for you, yeti.', 'Ask someone you have not flattened.'][Math.floor(ow.now) % 3]!, 2.5);
        return 'sulk';
      case 'search': {
        if (!g.searchFromDoor(c.building)) return null;
        this.searching = { building: c.building.id, shape: c.shape };
        const pl = ow.player;
        const d = doorPoint(c.shape);
        pl.x = d.outX;
        pl.z = d.outZ;
        pl.vx = pl.vz = 0;
        pl.yaw = Math.atan2(-d.nx, -d.nz);
        pl.hidden = true;
        pl.holdUntil = ow.now + SEARCH_MS / 1000 + 5;
        return 'search';
      }
      case 'searched':
        g.say(c.building.kind === 'house' ? `The ${c.building.name} has already been searched.` : `You already visited the ${c.building.name}.`, 'info');
        return null;
      case 'car':
        if (c.locked) {
          g.say('Locked. Car keys from a house would open it, or take one from a driver (the Constable will not like that).', 'info');
          return 'locked';
        }
        return ow.enterExit();
      case 'exit':
        return ow.enterExit();
    }
  }

  /** F: get in or out of a car directly (pulling the driver out if need be). */
  car(): string | null {
    const c = this.context();
    if (c?.kind === 'car' || c?.kind === 'exit') return this.act();
    return null;
  }

  step(dtMs: number, input: Input) {
    const g = this.game;
    const ow = this.ow;
    const pl = ow.player;
    const dt = Math.max(0, Math.min(dtMs, 100)) / 1000;
    const busy = !this.started || g.over;
    // Held still while frozen in ice or reading the result of a search.
    if (g.frozen(g.player)) pl.holdUntil = Math.max(pl.holdUntil, ow.now + 0.15);
    ow.step(dt, busy ? NO_INPUT : input);
    const evs = ow.drain();
    for (const e of evs) {
      if (e.type === 'tile' && this.started && !g.over && pl.inCar < 0 && !this.searching) {
        if (e.tx >= 0 && e.ty >= 0 && e.tx < W && e.ty < H && g.enterTile(g.player, e.tx, e.ty)) {
          pl.vx *= 0.1;
          pl.vz *= 0.1;
        }
      }
      if (e.type === 'knockdown') {
        for (const [id, p] of this.rivals)
          if (p.id === e.who) {
            const b = g.bots.find((x) => x.id === id);
            if (b) b.heldUntil = g.now + KNOCKED_MS;
          }
      }
    }
    this.events.push(...evs);
    // The rules see Lofi on the lot Lofi stands on.
    if (!this.searching) {
      const src = ow.playerCar() ?? pl;
      g.player.x = Math.max(0, Math.min(W - 1, tileX(src.x)));
      g.player.y = Math.max(0, Math.min(H - 1, tileZ(src.z)));
      g.player.path = [];
      g.player.prog = 0;
    }
    g.player.fuel = 0;
    this.syncVillagers();
    if (this.started) g.update(Math.max(0, dtMs));
    // Out of the house with whatever was in it.
    if (this.searching && !g.player.searching) {
      const d = doorPoint(this.searching.shape);
      pl.hidden = false;
      pl.holdUntil = 0;
      ow.teleport(d.outX + d.nx * 0.6, d.outZ + d.nz * 0.6);
      pl.yaw = Math.atan2(d.nx, d.nz);
      this.searching = null;
    }
    const frozen = g.frozen(g.player);
    if (frozen && !this.wasFrozen && pl.inCar < 0) pl.vx = pl.vz = 0;
    this.wasFrozen = frozen;
    // Rivals run where the rules put them; held ones lie in the snow.
    for (const b of g.bots) {
      const p = this.rivals.get(b.id)!;
      const t = { x: b.x + (b.nx - b.x) * b.prog, y: b.y + (b.ny - b.y) * b.prog };
      p.puppet = { x: toX(t.x), z: toZ(t.y) };
    }
  }

  /** Lofi is inside a house, searching. */
  get inside() {
    return this.searching;
  }

  searchProgress(): number {
    const s = this.game.player.searching;
    return s ? Math.max(0, Math.min(1, 1 - (s.until - this.game.now) / SEARCH_MS)) : 0;
  }

  rivalProgress(id: string): number | null {
    const b = this.game.bots.find((x) => x.id === id);
    if (!b?.searching) return null;
    return Math.max(0, Math.min(1, 1 - (b.searching.until - this.game.now) / BOT_SEARCH_MS));
  }

  private syncVillagers() {
    const g = this.game;
    this.villagers.forEach((p, i) => {
      const v = g.villagers[i];
      if (!v) return;
      v.x = Math.max(0, Math.min(W - 1, tileX(p.x)));
      v.y = Math.max(0, Math.min(H - 1, tileZ(p.z)));
      v.nx = v.x;
      v.ny = v.y;
      v.prog = 0;
      v.path = [];
    });
  }
}
