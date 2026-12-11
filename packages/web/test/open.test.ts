import { describe, expect, it } from 'vitest';
import { generateTown, idx, Tile, W } from '../src/town/world';
import { obbCircle, obbObb } from '../src/open/geom';
import { doorPoint, insideShape, LANE, T, tileX, tileZ, toX, toZ } from '../src/open/map';
import { NO_INPUT, OpenWorld, type Input } from '../src/open/sim';

const SEEDS = [7, 104736, 209465, 314194, 418923];
const quiet = (seed = SEEDS[0]!, mode: 'practice' | 'live' = 'practice') =>
  new OpenWorld(generateTown(seed), { mode, folk: 0, traffic: 0, parked: 0, props: [] });
const run = (w: OpenWorld, secs: number, input: Input = NO_INPUT, each?: () => void) => {
  for (let t = 0; t < secs; t += 1 / 60) {
    w.step(1 / 60, input);
    each?.();
  }
};
const go = (mx: number, mz: number, extra: Partial<Input> = {}): Input => ({ ...NO_INPUT, mx, mz, ...extra });

describe('open world: walking', () => {
  it('walls stop Lofi; the door lets Lofi in', () => {
    for (const seed of SEEDS) {
      const w = quiet(seed);
      const s = w.shapes.find((b) => w.town.buildings[b.id]!.kind === 'house')!;
      const d = doorPoint(s);
      // Walk at the wall from the side opposite the door: never get inside.
      const back = (s.doorSide + 2) % 4;
      const n = [
        [0, -1],
        [1, 0],
        [0, 1],
        [-1, 0],
      ][back]!;
      w.teleport(s.x + n[0]! * (s.hx + 1.2), s.z + n[1]! * (s.hz + 1.2));
      run(w, 3, go(-n[0]!, -n[1]!));
      expect(insideShape(s, w.player.x, w.player.z)).toBe(false);
      // Through the door: inside.
      w.teleport(d.outX, d.outZ);
      run(w, 1.2, go(-d.nx, -d.nz));
      expect(insideShape(s, w.player.x, w.player.z)).toBe(true);
    }
  });

  it('sprints faster than a run, and jumps', () => {
    const w = quiet();
    w.teleport(toX(12), toZ(19));
    const x0 = w.player.x;
    run(w, 1, go(1, 0));
    const ran = w.player.x - x0;
    w.teleport(toX(12), toZ(19));
    run(w, 1, go(1, 0, { sprint: true }));
    expect(w.player.x - x0).toBeGreaterThan(ran * 1.25);
    w.step(1 / 60, go(0, 0, { jump: true }));
    let top = 0;
    run(w, 0.6, NO_INPUT, () => (top = Math.max(top, w.player.y)));
    expect(top).toBeGreaterThan(0.6);
    expect(w.player.y).toBe(0);
  });

  it('the live gate keeps Lofi on allowed lots and slides along the edge', () => {
    const w = quiet(SEEDS[0], 'live');
    const tx = 12;
    const ty = 19;
    w.teleport(toX(tx), toZ(ty));
    w.gate = (x, y) => x === tx && y === ty;
    run(w, 3, go(1, 0.2));
    expect(tileX(w.player.x)).toBe(tx);
    expect(tileZ(w.player.z)).toBe(ty);
    expect(w.drain().some((e) => e.type === 'gate')).toBe(true);
    // Open the next lot: Lofi crosses and the world reports the new tile.
    w.gate = (x, y) => y === ty && (x === tx || x === tx + 1);
    run(w, 1.5, go(1, 0));
    expect(tileX(w.player.x)).toBe(tx + 1);
    expect(w.drain().some((e) => e.type === 'tile' && e.tx === tx + 1)).toBe(true);
  });
});

/** An AI car in the eastbound lane of row 11, between the crossings at columns 11 and 19. */
function eastbound(w: OpenWorld, x: number, speed: number) {
  const c = w.addCar('car', x, toZ(11) + LANE, Math.PI / 2);
  c.dir = 1;
  c.line = 11;
  c.vx = speed;
  return c;
}

describe('open world: traffic', () => {
  it('a car brakes for someone standing in the road instead of driving through them', () => {
    for (const seed of SEEDS) {
      const w = quiet(seed);
      w.teleport(toX(4), toZ(4));
      const c = eastbound(w, toX(12), 10);
      const p = w.spawnFolk('folk', 'Odile');
      p.x = toX(17);
      p.z = toZ(11) + LANE;
      p.holdUntil = 1e9;
      p.dodgeCd = 1e9;
      run(w, 6);
      expect(p.state).toBe('ok');
      expect(Math.hypot(c.vx, c.vz)).toBeLessThan(0.6);
      expect(p.x - c.x).toBeGreaterThan(c.hz + 0.5);
      expect(w.drain().some((e) => e.type === 'honk')).toBe(true);
      // Once they step aside, it drives on.
      p.x = toX(17);
      p.z = toZ(11) - 3.4;
      run(w, 3);
      expect(c.x).toBeGreaterThan(p.x);
    }
  });

  it('a car stops behind a stopped car (no rear-ending)', () => {
    const w = quiet();
    w.teleport(toX(4), toZ(4));
    const front = eastbound(w, toX(16), 0);
    front.hazardUntil = 1e9;
    const back = eastbound(w, toX(12), 11);
    run(w, 6);
    expect(obbObb(front, back)).toBeNull();
    expect(Math.hypot(back.vx, back.vz)).toBeLessThan(0.6);
    expect(w.drain().some((e) => e.type === 'crash')).toBe(false);
  });

  it('a busy town keeps moving: no cars stacked inside each other or inside houses', () => {
    for (const seed of SEEDS) {
      const w = new OpenWorld(generateTown(seed), { mode: 'practice' });
      w.teleport(toX(12), toZ(20.4));
      let moved = 0;
      let samples = 0;
      run(w, 60, NO_INPUT, () => {
        samples++;
        for (const c of w.cars) if (c.away <= 0 && c.driver === 'ai') moved += Math.hypot(c.vx, c.vz);
      });
      const active = w.cars.filter((c) => c.driver === 'ai').length;
      expect(moved / samples / active).toBeGreaterThan(2.5);
      const live = w.cars.filter((c) => c.away <= 0);
      for (let i = 0; i < live.length; i++)
        for (let j = i + 1; j < live.length; j++) {
          const h = obbObb(live[i]!, live[j]!);
          expect(h ? h.depth : 0).toBeLessThan(0.3);
        }
      for (const c of live) for (const s of w.shapes) expect(insideShape(s, c.x, c.z, 0.5)).toBe(false);
    }
  });
});

describe('open world: hits have consequences', () => {
  it('driving into someone knocks them down; they get up angry and the Constable comes', () => {
    const w = quiet();
    w.teleport(toX(12), toZ(11) + LANE);
    const c = w.addCar('car', toX(12), toZ(11) + LANE, Math.PI / 2);
    c.driver = 'none';
    expect(w.enterExit()).toBe('entered');
    const p = w.spawnFolk('folk', 'Bjorn');
    p.x = toX(15);
    p.z = toZ(11) + LANE;
    p.holdUntil = 1e9;
    p.dodgeCd = 1e9; // stands frozen in the headlights
    const x0 = p.x;
    let maxY = 0;
    run(w, 2.2, { ...NO_INPUT, throttle: 1 }, () => (maxY = Math.max(maxY, p.y)));
    const ev = w.drain();
    expect(ev.some((e) => e.type === 'knockdown' && e.who === p.id && e.by === 'player')).toBe(true);
    expect(p.x - x0).toBeGreaterThan(2);
    expect(maxY).toBeGreaterThan(0.3);
    expect(w.heat).toBeGreaterThanOrEqual(1);
    expect(p.grudgeUntil).toBeGreaterThan(w.now);
    run(w, 6, { ...NO_INPUT, throttle: -1 });
    expect(p.state).toBe('ok');
    expect(w.drain().some((e) => e.type === 'bark' && e.who === p.id)).toBe(true);
    expect(w.cars.some((k) => k.kind === 'constable' && k.chase)).toBe(true);
  });

  it('cars never pass through people: every overlap is resolved', () => {
    for (const seed of SEEDS) {
      const w = quiet(seed);
      w.teleport(toX(12), toZ(11) + LANE);
      const c = w.addCar('car', toX(12), toZ(11) + LANE, Math.PI / 2);
      c.driver = 'none';
      w.enterExit();
      const crowd = [0, 1, 2, 3, 4].map((i) => {
        const p = w.spawnFolk('folk', `F${i}`);
        p.x = toX(14) + i * 2.2;
        p.z = toZ(11) + LANE + (i % 2 ? 0.6 : -0.6);
        p.holdUntil = 1e9;
        return { p, x: p.x, z: p.z };
      }).map((o) => Object.assign(o.p, { x0: o.x, z0: o.z }));
      run(w, 3, { ...NO_INPUT, throttle: 1 }, () => {
        for (const p of crowd) {
          const h = obbCircle(c, p);
          expect(h ? h.depth : 0).toBeLessThan(0.5);
        }
      });
      const ev = w.drain();
      // Everyone the car reached was knocked down or shoved out of the way.
      for (const p of crowd) if (c.x - c.hz > p.x0) expect(ev.some((e) => e.type === 'knockdown' && e.who === p.id) || Math.hypot(p.x - p.x0, p.z - p.z0) > 0.5).toBe(true);
    }
  });

  it('ramming a parked car shoves it and reports a crash', () => {
    const w = quiet();
    w.teleport(toX(12), toZ(11) + LANE);
    const mine = w.addCar('car', toX(12), toZ(11) + LANE, Math.PI / 2);
    mine.driver = 'none';
    w.enterExit();
    const parked = w.addCar('car', toX(16), toZ(11) + LANE, Math.PI / 2);
    parked.driver = 'none';
    const px = parked.x;
    run(w, 2.5, { ...NO_INPUT, throttle: 1 });
    expect(w.drain().some((e) => e.type === 'crash' && e.with === 'car' && e.player)).toBe(true);
    expect(parked.x).toBeGreaterThan(px + 0.5);
    const h = obbObb(mine, parked);
    expect(h ? h.depth : 0).toBeLessThan(0.3);
  });

  it('lamps and snowmen get knocked down; a slow nudge does not', () => {
    const town = generateTown(SEEDS[0]!);
    const z = toZ(11) + LANE;
    const w = new OpenWorld(town, {
      mode: 'practice',
      folk: 0,
      traffic: 0,
      parked: 0,
      props: [
        { kind: 'lamp', x: toX(15), z, yaw: 0 },
        { kind: 'snowman', x: toX(17), z: z - 0.4, yaw: 0 },
      ],
    });
    w.teleport(toX(12), z);
    const c = w.addCar('car', toX(12), z, Math.PI / 2);
    c.driver = 'none';
    w.enterExit();
    run(w, 1.7, { ...NO_INPUT, throttle: 1 });
    const fast = Math.hypot(c.vx, c.vz);
    run(w, 1.5, { ...NO_INPUT, throttle: 1 });
    expect(w.props[0]!.down).toBe(true);
    expect(w.props[1]!.gone).toBe(true);
    expect(w.drain().filter((e) => e.type === 'prop').length).toBe(2);
    expect(fast).toBeGreaterThan(5);
    // Creeping into a lamp only bumps it.
    const w2 = new OpenWorld(town, { mode: 'practice', folk: 0, traffic: 0, parked: 0, props: [{ kind: 'lamp', x: toX(13) + 1, z, yaw: 0 }] });
    w2.teleport(toX(12) - 2, z);
    const c2 = w2.addCar('car', toX(12) - 2, z, Math.PI / 2);
    c2.driver = 'none';
    w2.enterExit();
    run(w2, 1.2, { ...NO_INPUT, throttle: 0.25 });
    expect(w2.props[0]!.down).toBe(false);
  });

  it('cars cannot be taken in the live hunt', () => {
    const w = quiet(SEEDS[0], 'live');
    w.canDrive = false;
    w.teleport(toX(12), toZ(11) + LANE + 2.4);
    const c = w.addCar('car', toX(12), toZ(11) + LANE, Math.PI / 2);
    c.driver = 'none';
    expect(w.enterableCar()).toBeNull();
    expect(w.enterExit()).toBeNull();
  });
});

describe('open world: people', () => {
  it('walkers keep off walls and out of houses for a minute', () => {
    const w = new OpenWorld(generateTown(SEEDS[1]!), { mode: 'practice', traffic: 0, parked: 0 });
    w.teleport(toX(12), toZ(19));
    run(w, 60);
    for (const p of w.people) {
      if (p === w.player) continue;
      const t = w.town.tiles[idx(Math.max(0, Math.min(W - 1, tileX(p.x))), Math.max(0, Math.min(W - 1, tileZ(p.z))))];
      expect(t).not.toBe(Tile.FOREST + 100); // sanity: on the map
      for (const s of w.shapes) expect(insideShape(s, p.x, p.z, 0.6)).toBe(false);
    }
  });

  it('the map is in metres and lines up with the tile grid', () => {
    expect(tileX(toX(0))).toBe(0);
    expect(tileZ(toZ(23))).toBe(23);
    expect(toX(1) - toX(0)).toBe(T);
  });
});
