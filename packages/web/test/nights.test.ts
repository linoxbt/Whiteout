import { describe, expect, it } from 'vitest';
import { OpenGame } from '../src/open/game';
import { doorPoint, toX, toZ } from '../src/open/map';
import { NIGHTS, nightByNumber } from '../src/open/nights';
import { NO_INPUT } from '../src/open/sim';
import { OPEN_NIGHT, TownGame } from '../src/town/sim';

const steps = (g: OpenGame, secs: number) => {
  for (let t = 0; t < secs; t += 1 / 30) g.step(1000 / 30, NO_INPUT);
};
const relicHouses = (g: TownGame) => g.town.secret.contents.map((c, i) => (c === 'relic' ? i : -1)).filter((i) => i >= 0);

/** Lofi searches a house at its door and waits until the search is done. */
function search(og: OpenGame, id: number) {
  const s = og.ow.shapes.find((x) => x.id === id)!;
  const d = doorPoint(s);
  og.ow.teleport(d.outX, d.outZ);
  steps(og, 0.1);
  expect(og.act()).toBe('search');
  steps(og, 4.5);
}

describe('story nights', () => {
  it('six nights, each with a story, a lesson and the piece of Sui it stands for', () => {
    expect(NIGHTS.map((n) => n.n)).toEqual([1, 2, 3, 4, 5, 6]);
    for (const n of NIGHTS) {
      expect(n.story.length).toBeGreaterThan(40);
      expect(n.proves.length).toBeGreaterThan(40);
      expect(n.goals(new TownGame(5, n.rules)).length).toBeGreaterThan(0);
    }
  });

  it('a night sets the rules: one Ember, no rivals, no ice on night one', () => {
    const n1 = nightByNumber(1)!;
    const g = new TownGame(42, n1.rules);
    expect(relicHouses(g)).toHaveLength(1);
    expect(g.bots).toHaveLength(0);
    expect(g.town.secret.hazards.size).toBe(0);
    expect(g.timeLeft).toBe(Infinity);
    const open = new TownGame(42, OPEN_NIGHT);
    expect(relicHouses(open)).toHaveLength(3);
    expect(open.bots).toHaveLength(3);
  });

  it('night one: find the Ember, carry it to the Great Lantern, and the night is won', () => {
    const night = nightByNumber(1)!;
    const og = new OpenGame(42, undefined, night);
    og.started = true;
    const g = og.game;
    const id = relicHouses(g)[0]!;
    search(og, id);
    expect(g.player.carrying).toBe(id);
    expect(g.player.rank).toBeNull();
    expect(night.outcome(g)).toBeNull();
    // A carried Ember stops further house searches.
    const other = g.town.buildings.find((b) => b.kind === 'house' && b.id !== id)!;
    expect(g.searchFromDoor(other)).toBe(false);
    // Walk it home.
    og.ow.teleport(toX(g.lantern.x) + 2.2, toZ(g.lantern.y));
    steps(og, 0.2);
    expect(g.player.carrying).toBeNull();
    expect(g.player.rank).toBe(1);
    expect(night.outcome(g)).toBe('win');
  });

  it('the Great Lantern stands in the world as a solid post', () => {
    const og = new OpenGame(42, undefined, nightByNumber(1));
    const L = og.game.lantern;
    expect(og.ow.walls.some((w) => w.x === toX(L.x) && w.z === toZ(L.y))).toBe(true);
  });

  it('a knock on a far door: the seal holds; a shop is just a shop', () => {
    const g = new TownGame(42, nightByNumber(1)!.rules);
    const house = g.town.buildings.find((b) => b.kind === 'house')!;
    expect(g.knock(house)).toMatch(/seal holds/i);
    expect(g.knocks).toBe(1);
    const shop = g.town.buildings.find((b) => b.kind !== 'house')!;
    expect(g.knock(shop)).toMatch(/shop/);
    expect(g.knocks).toBe(1);
    expect(nightByNumber(1)!.goals(g)[0]!.done).toBe(true);
  });

  it('night three is lost after four empty searches', () => {
    const night = nightByNumber(3)!;
    const og = new OpenGame(42, undefined, night);
    og.started = true;
    const g = og.game;
    const relic = relicHouses(g)[0]!;
    const empties = g.town.buildings.filter((b) => b.kind === 'house' && b.id !== relic).slice(0, 4);
    for (const b of empties.slice(0, 3)) search(og, b.id);
    expect(night.outcome(g)).toBeNull();
    search(og, empties[3]!.id);
    expect(night.outcome(g)).toBe('fail');
  });

  it('night four: Bjorn lends his car keys', () => {
    const night = nightByNumber(4)!;
    const og = new OpenGame(42, undefined, night);
    og.started = true;
    const g = og.game;
    const bj = g.villagers.find((v) => v.name === 'Bjorn')!;
    expect(bj).toBeTruthy();
    expect(g.player.keys).toBe(false);
    g.talkTo(bj);
    expect(g.player.keys).toBe(true);
    expect(g.rules.limitMs).toBe(150_000);
  });

  it('night six: rivals race, and an Ember only counts at the Lantern', () => {
    const night = nightByNumber(6)!;
    const g = new TownGame(209465, night.rules);
    expect(g.bots).toHaveLength(3);
    for (let i = 0; i < 6000 && !g.over; i++) g.update(50);
    expect(g.over).toBe(true);
    // Every Ember that counted was carried home and lit the Lantern.
    for (const r of g.relics) expect(r.rank).toBeGreaterThan(0);
    expect(night.outcome(g)).toBe('fail');
  });
});
