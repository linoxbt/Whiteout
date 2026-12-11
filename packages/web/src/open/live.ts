/**
 * The live hunt on foot: Lofi walks, runs and jumps between Hollowmere's cottages while
 * the chain decides where Lofi may be. Units match the live 3D town (one lot = CELL).
 *
 * - Every lot has a cottage in its back-left corner; the lanes along each lot's front and
 *   right side are open, so any lot can be reached from its four neighbours.
 * - A gate (from the chain state) says which lots Lofi may stand on right now: the current
 *   lot, plus the neighbouring lots while a step is possible.
 * - Walking onto another lot is reported as a `lot` event; the screen turns it into a step.
 */
import { GRID } from '@whiteout/core';
import { circleAabb, clamp, wrapAngle, type AABB } from './geom';

export const CELL = 2;
const HALF = (GRID * CELL) / 2;
export const lotX = (x: number) => (x - (GRID - 1) / 2) * CELL;
export const lotZ = (y: number) => ((GRID - 1) / 2 - y) * CELL;
/** Where Lofi stands on a lot: the doorstep, front-right of the cottage. */
export const stepX = (x: number) => lotX(x) + 0.58;
export const stepZ = (y: number) => lotZ(y) + 0.58;
export function lotOf(x: number, z: number) {
  return { x: Math.floor((x + HALF) / CELL), y: GRID - 1 - Math.floor((z + HALF) / CELL) };
}
const inGrid = (x: number, y: number) => x >= 0 && y >= 0 && x < GRID && y < GRID;

/** The cottage on lot (x, y), as a wall box (a little larger than the walls, for the eaves). */
export function cottageBox(x: number, y: number): AABB {
  return { x: lotX(x) - 0.42, z: lotZ(y) - 0.44, hx: 0.53, hz: 0.49 };
}

export const LIVE_R = 0.19;
const RUN = 2.7;
const SPRINT = 4.1;
const JUMP_V = 3.9;
const GRAVITY = 13;

export interface WalkInput {
  mx: number;
  mz: number;
  sprint: boolean;
  jump: boolean;
}
export const STILL: WalkInput = { mx: 0, mz: 0, sprint: false, jump: false };

export type LiveEvent =
  | { type: 'lot'; x: number; y: number; fromX: number; fromY: number }
  | { type: 'gate'; x: number; y: number }
  | { type: 'arrive' }
  | { type: 'land' };

export class LiveWalker {
  x: number;
  z: number;
  y = 0;
  vx = 0;
  vz = 0;
  vy = 0;
  yaw = Math.PI;
  grounded = true;
  /** Lots Lofi may stand on right now (null: anywhere on the grid). */
  gate: ((x: number, y: number) => boolean) | null = null;
  /** Walk here on its own (a tapped lot, a step made with the arrow buttons). */
  auto: { x: number; z: number } | null = null;
  private safe: { x: number; z: number };
  private lot: { x: number; y: number };
  private lastGate = -9;
  private t = 0;

  constructor(lx: number, ly: number) {
    this.x = stepX(lx);
    this.z = stepZ(ly);
    this.safe = { x: this.x, z: this.z };
    this.lot = { x: lx, y: ly };
  }

  get speed() {
    return Math.hypot(this.vx, this.vz);
  }

  get here() {
    return { ...this.lot };
  }

  teleport(lx: number, ly: number) {
    this.x = stepX(lx);
    this.z = stepZ(ly);
    this.vx = this.vz = this.vy = 0;
    this.y = 0;
    this.grounded = true;
    this.auto = null;
    this.safe = { x: this.x, z: this.z };
    this.lot = { x: lx, y: ly };
  }

  step(dtIn: number, input: WalkInput): LiveEvent[] {
    const dt = Math.min(dtIn, 0.05);
    this.t += dt;
    const ev: LiveEvent[] = [];
    let { mx, mz } = input;
    let sprint = input.sprint;
    if (this.auto) {
      if (Math.hypot(mx, mz) > 0.1) this.auto = null;
      else {
        const dx = this.auto.x - this.x;
        const dz = this.auto.z - this.z;
        const d = Math.hypot(dx, dz);
        if (d < 0.08) {
          this.auto = null;
          ev.push({ type: 'arrive' });
        } else {
          const k = Math.min(1, d / 0.35);
          mx = (dx / d) * k;
          mz = (dz / d) * k;
          sprint = false;
        }
      }
    }
    const m = Math.hypot(mx, mz);
    if (m > 1) {
      mx /= m;
      mz /= m;
    }
    const top = sprint ? SPRINT : RUN;
    const accel = (this.grounded ? 14 : 3.5) * dt;
    this.vx += (mx * top - this.vx) * Math.min(1, accel);
    this.vz += (mz * top - this.vz) * Math.min(1, accel);
    if (m > 0.05) this.yaw += wrapAngle(Math.atan2(mx, mz) - this.yaw) * Math.min(1, dt * 12);
    if (input.jump && this.grounded) {
      this.vy = JUMP_V;
      this.grounded = false;
    }
    this.x += this.vx * dt;
    this.z += this.vz * dt;
    if (!this.grounded) {
      this.vy -= GRAVITY * dt;
      this.y += this.vy * dt;
      if (this.y <= 0) {
        this.y = 0;
        this.vy = 0;
        this.grounded = true;
        ev.push({ type: 'land' });
      }
    }
    this.collide();
    this.applyGate(ev);
    const now = lotOf(this.x, this.z);
    if (now.x !== this.lot.x || now.y !== this.lot.y) {
      ev.push({ type: 'lot', x: now.x, y: now.y, fromX: this.lot.x, fromY: this.lot.y });
      this.lot = now;
    }
    return ev;
  }

  /** Push out of the cottages around Lofi, and keep inside the town. */
  private collide() {
    const c = { x: this.x, z: this.z, r: LIVE_R };
    const here = lotOf(this.x, this.z);
    for (let pass = 0; pass < 2; pass++) {
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const lx = here.x + dx;
          const ly = here.y + dy;
          if (!inGrid(lx, ly)) continue;
          const h = circleAabb(c, cottageBox(lx, ly));
          if (!h) continue;
          c.x += h.nx * h.depth;
          c.z += h.nz * h.depth;
          const vn = this.vx * h.nx + this.vz * h.nz;
          if (vn < 0) {
            this.vx -= vn * h.nx;
            this.vz -= vn * h.nz;
          }
        }
    }
    this.x = clamp(c.x, -HALF + LIVE_R, HALF - LIVE_R);
    this.z = clamp(c.z, -HALF + LIVE_R, HALF - LIVE_R);
  }

  private applyGate(ev: LiveEvent[]) {
    if (!this.gate) return;
    const at = lotOf(this.x, this.z);
    if (inGrid(at.x, at.y) && this.gate(at.x, at.y)) {
      this.safe = { x: this.x, z: this.z };
      return;
    }
    // Slide along the edge of the allowed lots: keep one axis if that one is fine.
    const s = this.safe;
    const zOnly = lotOf(s.x, this.z);
    const xOnly = lotOf(this.x, s.z);
    if (inGrid(xOnly.x, xOnly.y) && this.gate(xOnly.x, xOnly.y)) {
      this.z = s.z;
      this.vz = 0;
    } else if (inGrid(zOnly.x, zOnly.y) && this.gate(zOnly.x, zOnly.y)) {
      this.x = s.x;
      this.vx = 0;
    } else {
      this.x = s.x;
      this.z = s.z;
      this.vx = this.vz = 0;
    }
    if (this.t - this.lastGate > 1.5) {
      this.lastGate = this.t;
      ev.push({ type: 'gate', x: at.x, y: at.y });
    }
  }
}
