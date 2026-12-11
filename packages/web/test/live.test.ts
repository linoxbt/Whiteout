import { describe, expect, it } from 'vitest';
import { GRID } from '@whiteout/core';
import { LiveWalker, STILL, cottageBox, lotOf, stepX, stepZ, type LiveEvent, type WalkInput } from '../src/open/live';

/** Walk toward a point for up to `secs`, collecting events. */
function walkTo(w: LiveWalker, x: number, z: number, secs = 4, sprint = false) {
  const ev: LiveEvent[] = [];
  for (let t = 0; t < secs; t += 1 / 60) {
    const dx = x - w.x;
    const dz = z - w.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.05) break;
    const input: WalkInput = { mx: dx / d, mz: dz / d, sprint, jump: false };
    ev.push(...w.step(1 / 60, input));
  }
  return ev;
}

describe('live walker', () => {
  it('stands on its doorstep, which is clear of every cottage', () => {
    for (const [x, y] of [[0, 0], [5, 9], [23, 23], [12, 0]] as const) {
      const w = new LiveWalker(x, y);
      expect(lotOf(w.x, w.z)).toEqual({ x, y });
      const b = cottageBox(x, y);
      expect(Math.abs(w.x - b.x) > b.hx || Math.abs(w.z - b.z) > b.hz).toBe(true);
    }
  });

  it('walks from a doorstep straight to each neighbour’s doorstep and reports the lot change', () => {
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const w = new LiveWalker(10, 10);
      const ev = walkTo(w, stepX(10 + dx), stepZ(10 + dy));
      expect(w.here).toEqual({ x: 10 + dx, y: 10 + dy });
      expect(Math.hypot(w.x - stepX(10 + dx), w.z - stepZ(10 + dy))).toBeLessThan(0.1);
      expect(ev.filter((e) => e.type === 'lot')).toEqual([{ type: 'lot', x: 10 + dx, y: 10 + dy, fromX: 10, fromY: 10 }]);
    }
  });

  it('cannot walk through a cottage', () => {
    const w = new LiveWalker(10, 10);
    const b = cottageBox(10, 10);
    walkTo(w, b.x, b.z, 3);
    expect(Math.abs(w.x - b.x) >= b.hx || Math.abs(w.z - b.z) >= b.hz).toBe(true);
  });

  it('the gate keeps Lofi on the allowed lots and says so', () => {
    const w = new LiveWalker(10, 10);
    w.gate = (x, y) => x === 10 && y === 10;
    const ev = walkTo(w, stepX(11), stepZ(10), 3, true);
    expect(w.here).toEqual({ x: 10, y: 10 });
    expect(ev.some((e) => e.type === 'gate')).toBe(true);
    expect(ev.some((e) => e.type === 'lot')).toBe(false);
    // Opening the neighbour lets Lofi through.
    w.gate = (x, y) => y === 10 && (x === 10 || x === 11);
    walkTo(w, stepX(11), stepZ(10), 3);
    expect(w.here).toEqual({ x: 11, y: 10 });
  });

  it('stays inside the town at the edges', () => {
    const w = new LiveWalker(GRID - 1, 0);
    walkTo(w, 999, 999, 3, true);
    expect(lotOf(w.x, w.z)).toEqual({ x: GRID - 1, y: 0 });
  });

  it('walks by itself to a target, and any input takes over', () => {
    const w = new LiveWalker(3, 3);
    w.auto = { x: stepX(3), z: stepZ(4) };
    const ev: LiveEvent[] = [];
    for (let i = 0; i < 240 && w.auto; i++) ev.push(...w.step(1 / 60, STILL));
    expect(w.here).toEqual({ x: 3, y: 4 });
    expect(ev.some((e) => e.type === 'arrive')).toBe(true);
    w.auto = { x: stepX(3), z: stepZ(3) };
    w.step(1 / 60, { mx: 1, mz: 0, sprint: false, jump: false });
    expect(w.auto).toBeNull();
  });

  it('jumps and lands', () => {
    const w = new LiveWalker(3, 3);
    w.step(1 / 60, { ...STILL, jump: true });
    let top = 0;
    const ev: LiveEvent[] = [];
    for (let i = 0; i < 120; i++) {
      ev.push(...w.step(1 / 60, STILL));
      top = Math.max(top, w.y);
    }
    expect(top).toBeGreaterThan(0.3);
    expect(w.y).toBe(0);
    expect(ev.some((e) => e.type === 'land')).toBe(true);
  });
});
