import { describe, expect, it } from 'vitest';
import { FREEZE_MS, TownGame, dirWord } from '../src/town/sim';
import { SPAWN, Tile, W, findPath, generateTown, idx, isNextTo, walkable } from '../src/town/world';

const SEEDS = Array.from({ length: 40 }, (_, i) => i * 104729 + 7);

/** Puts the player on a free tile next to building `id` and returns the game. */
function nextTo(g: TownGame, id: number) {
  const t = g.town;
  for (let i = 0; i < W * W; i++) {
    const x = i % W;
    const y = Math.floor(i / W);
    if (walkable(t, x, y) && !t.secret.hazards.has(i) && isNextTo(t, x, y, id)) {
      Object.assign(g.player, { x, y, nx: x, ny: y, prog: 0, path: [] });
      return;
    }
  }
  throw new Error('no free tile next to building');
}
const idleBots = (g: TownGame) => g.bots.forEach((b) => (b.restUntil = Infinity));
const run = (g: TownGame, ms: number) => {
  for (let t = 0; t < ms; t += 50) g.update(50);
};

describe('town generator', () => {
  it('is deterministic per seed', () => {
    const a = generateTown(42);
    const b = generateTown(42);
    expect([...a.tiles]).toEqual([...b.tiles]);
    expect(a.secret.contents).toEqual(b.secret.contents);
  });

  it.each(SEEDS)('seed %i: a fair, connected town', (seed) => {
    const t = generateTown(seed);
    const houses = t.buildings.filter((b) => b.kind === 'house');
    expect(houses.length).toBeGreaterThanOrEqual(18);
    for (const kind of ['cafe', 'store', 'garage'] as const) expect(t.buildings.filter((b) => b.kind === kind)).toHaveLength(1);

    // Exactly three relics, all in houses, none on the bus stop's doorstep.
    const relics = t.buildings.filter((b) => t.secret.contents[b.id] === 'relic');
    expect(relics).toHaveLength(3);
    for (const r of relics) {
      expect(r.kind).toBe('house');
      expect(Math.abs(r.x + 0.5 - SPAWN.x) + Math.abs(r.y + 0.5 - SPAWN.y)).toBeGreaterThanOrEqual(9);
    }
    expect(t.secret.contents.filter((c) => c === 'keys')).toHaveLength(3);

    // Every building can be reached from the bus stop, even avoiding every hazard.
    const avoid = (i: number) => t.secret.hazards.has(i);
    for (const b of t.buildings) {
      const path = findPath(t, SPAWN, (x, y) => isNextTo(t, x, y, b.id), { avoid });
      expect(path, `${b.name} #${b.id} at ${b.x},${b.y} unreachable`).not.toBeNull();
    }
    // Hazards are never on roads or doorsteps.
    for (const h of t.secret.hazards) {
      expect(t.tiles[h]).not.toBe(Tile.ROAD);
      expect(t.buildings.some((b) => idx(b.door.x, b.door.y) === h)).toBe(false);
    }
    // The road network is one piece.
    const start = t.roads[0]!;
    const seen = new Set([start]);
    const q = [start];
    while (q.length) {
      const c = q.pop()!;
      for (const n of [c - 1, c + 1, c - W, c + W]) {
        if (n < 0 || n >= W * W || seen.has(n) || t.tiles[n] !== Tile.ROAD) continue;
        if (Math.abs((n % W) - (c % W)) > 1) continue;
        seen.add(n);
        q.push(n);
      }
    }
    expect(seen.size).toBe(t.roads.length);
  });
});

describe('town rules', () => {
  it('searching a relic house ranks you and pays the ladder', () => {
    const g = new TownGame(7);
    idleBots(g);
    const relic = g.town.buildings.find((b) => g.town.secret.contents[b.id] === 'relic')!;
    nextTo(g, relic.id);
    g.searchAt(relic);
    run(g, 4500);
    expect(g.player.rank).toBe(1);
    expect(g.relics[0]).toMatchObject({ rank: 1, by: 'You', building: relic.id });
    expect(g.log.at(-1)!.text).toContain('0.60 SUI');
    // A searched house cannot be searched again.
    expect(g.canSearch(g.bots[0]!, relic)).toBe(false);
  });

  it('keys let you drive along roads, using fuel', () => {
    const g = new TownGame(11);
    idleBots(g);
    const keys = g.town.buildings.find((b) => g.town.secret.contents[b.id] === 'keys')!;
    nextTo(g, keys.id);
    g.searchAt(keys);
    run(g, 4500);
    expect(g.player.keys).toBe(true);
    expect(g.player.fuel).toBe(3);
    Object.assign(g.player, { x: SPAWN.x, y: SPAWN.y, nx: SPAWN.x, ny: SPAWN.y, prog: 0, path: [] });
    const targets = g.driveTargets();
    expect(targets.size).toBeGreaterThan(10);
    for (const i of targets) expect(g.town.tiles[i]).toBe(Tile.ROAD);
    const far = [...targets].find((i) => Math.abs((i % W) - SPAWN.x) + Math.abs(Math.floor(i / W) - SPAWN.y) >= 10)!;
    g.tap(far % W, Math.floor(far / W));
    expect(g.player.fuel).toBe(2);
    run(g, 2000);
    expect(idx(g.player.x, g.player.y)).toBe(far);
  });

  it('a hidden hazard freezes you, and cocoa saves you once', () => {
    const g = new TownGame(5);
    idleBots(g);
    const h = [...g.town.secret.hazards].find((i) => g.town.tiles[i] === Tile.SNOW)!;
    const hx = h % W;
    const hy = Math.floor(h / W);
    const from = [
      [hx - 1, hy],
      [hx + 1, hy],
      [hx, hy - 1],
      [hx, hy + 1],
    ].find(([x, y]) => walkable(g.town, x!, y!) && !g.town.secret.hazards.has(idx(x!, y!)))!;
    const place = () => Object.assign(g.player, { x: from[0], y: from[1], nx: from[0], ny: from[1], prog: 0, path: [], frozenUntil: 0 });

    place();
    g.player.warm = true;
    g.player.path = [{ x: hx, y: hy }];
    run(g, 400);
    expect(g.frozen(g.player)).toBe(false);
    expect(g.player.warm).toBe(false);
    expect(g.publicHazards.has(h)).toBe(true);

    place();
    g.player.path = [{ x: hx, y: hy }];
    run(g, 400);
    expect(g.frozen(g.player)).toBe(true);
    expect(g.player.freezes).toBe(1);
    run(g, FREEZE_MS);
    expect(g.frozen(g.player)).toBe(false);
  });

  it('villagers give clues that point at a real relic', () => {
    const g = new TownGame(3);
    const v = g.villagers.find((v) => v.clue === 0)!;
    const p = g.player;
    const relic = g.nearestRelic(p.x, p.y)!;
    const text = g.clue(v, p);
    expect(text).toContain(dirWord(p.x, p.y, relic.x + 0.5, relic.y + 0.5));
    const roof = g.clue(g.villagers.find((v) => v.clue === 1)!, p);
    expect(roof).toContain(relic.roof);
  });

  it('the hunt ends when three relics are found, or at the bell', () => {
    const g = new TownGame(9);
    run(g, 4 * 60_000 + 100);
    expect(g.over).toBe(true);
    expect(g.relics.length).toBeLessThanOrEqual(3);
    // Rivals do find relics on their own.
    expect(g.relics.length).toBeGreaterThan(0);
  });

  it('compass words', () => {
    expect(dirWord(5, 5, 5, 0)).toBe('north');
    expect(dirWord(5, 5, 10, 5)).toBe('east');
    expect(dirWord(5, 5, 9, 9)).toBe('south-east');
    expect(dirWord(5, 5, 0, 5)).toBe('west');
  });
});

describe('town names', () => {
  it.each(SEEDS.slice(0, 10))('seed %i: every building has its own name', (seed) => {
    const t = generateTown(seed);
    expect(new Set(t.buildings.map((b) => b.name)).size).toBe(t.buildings.length);
  });
});
