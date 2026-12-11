import { describe, expect, it } from 'vitest';
import { OpenGame } from '../src/open/game';
import { doorPoint, toX, toZ } from '../src/open/map';
import { NO_INPUT } from '../src/open/sim';
import { W } from '../src/town/world';

const steps = (g: OpenGame, secs: number) => {
  for (let t = 0; t < secs; t += 1 / 30) g.step(1000 / 30, NO_INPUT);
};

describe('practice night in the open world', () => {
  it('searches a house from its door: Lofi goes in, comes out with what was there', () => {
    const g = new OpenGame(7);
    g.started = true;
    const s = g.ow.shapes.find((x) => g.game.town.buildings[x.id]!.kind === 'house')!;
    const d = doorPoint(s);
    g.ow.teleport(d.outX, d.outZ);
    steps(g, 0.1);
    expect(g.context()?.kind).toBe('search');
    expect(g.act()).toBe('search');
    expect(g.ow.player.hidden).toBe(true);
    steps(g, 4.5);
    expect(g.ow.player.hidden).toBe(false);
    expect(g.game.searched.has(s.id)).toBe(true);
    expect(g.context()?.kind).not.toBe('search');
  });

  it('a villager close by gives a clue; one you knocked over sulks', () => {
    const g = new OpenGame(104736);
    g.started = true;
    const v = g.villagers[0]!;
    v.holdUntil = g.ow.now + 30;
    g.ow.teleport(v.x + 1.4, v.z);
    steps(g, 0.1);
    expect(g.context()?.kind).toBe('talk');
    g.act();
    expect(v.bark?.text.length).toBeGreaterThan(10);
    v.grudgeUntil = g.ow.now + 60;
    expect(g.context()?.kind).toBe('sulk');
  });

  it('stepping onto thin ice or a deep drift freezes Lofi', () => {
    const g = new OpenGame(7);
    g.started = true;
    const h = [...g.game.town.secret.hazards][0]!;
    const hx = h % W;
    const hy = Math.floor(h / W);
    g.ow.teleport(toX(hx) - 5, toZ(hy));
    // Walk east into the hazard.
    for (let t = 0; t < 3 && !g.game.frozen(g.game.player); t += 1 / 30) g.step(1000 / 30, { ...NO_INPUT, mx: 1 });
    expect(g.game.frozen(g.game.player) || g.game.player.warm === false).toBe(true);
    expect(g.game.publicHazards.has(h)).toBe(true);
  });

  it('rivals run the rules and search houses; a knocked-over rival is held up', () => {
    const g = new OpenGame(209465);
    g.started = true;
    steps(g, 20);
    expect(g.game.searched.size).toBeGreaterThan(0);
    const [id, p] = [...g.rivals][0]!;
    g.ow.knock(p, 6, 'car');
    steps(g, 0.1);
    const b = g.game.bots.find((x) => x.id === id)!;
    expect((b.heldUntil ?? 0) > g.game.now).toBe(true);
  });

  it('parked cars are locked without keys and open with them', () => {
    const g = new OpenGame(7);
    g.started = true;
    const c = g.ow.cars.find((x) => x.driver === 'none')!;
    g.ow.teleport(c.x + Math.cos(c.yaw) * (c.hx + 0.7), c.z - Math.sin(c.yaw) * (c.hx + 0.7));
    steps(g, 0.05);
    const ctx = g.context();
    expect(ctx?.kind).toBe('car');
    expect(g.act()).toBe('locked');
    g.game.player.keys = true;
    expect(g.act()).toBe('entered');
    expect(g.ow.playerCar()).toBe(c);
  });
});
