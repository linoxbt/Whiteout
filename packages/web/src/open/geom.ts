/**
 * Hollowmere open world: 2D collision maths on the ground plane (x east, z south).
 * Boxes are axis-aligned (buildings, snowbanks) or oriented (cars); people, trees and
 * props are circles. Every test returns the push that separates the pair, or null.
 */

export interface V {
  x: number;
  z: number;
}
export interface AABB {
  x: number;
  z: number;
  hx: number;
  hz: number;
}
/** An oriented box. `yaw` turns local +z (the front) to world (sin yaw, cos yaw). */
export interface OBB extends AABB {
  yaw: number;
}
export interface Circle {
  x: number;
  z: number;
  r: number;
}
/** n: unit normal pointing from B to A; depth: how far A must move along n to separate. */
export interface Hit {
  nx: number;
  nz: number;
  depth: number;
  /** A contact point, for spin. */
  px: number;
  pz: number;
}

export const fwd = (yaw: number): V => ({ x: Math.sin(yaw), z: Math.cos(yaw) });
/** The right-hand side when facing `yaw` (x east, z south, y up). */
export const right = (yaw: number): V => ({ x: -Math.cos(yaw), z: Math.sin(yaw) });
export const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
export const len = (x: number, z: number) => Math.hypot(x, z);
export function wrapAngle(a: number) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function circleAabb(c: Circle, b: AABB): Hit | null {
  const qx = clamp(c.x, b.x - b.hx, b.x + b.hx);
  const qz = clamp(c.z, b.z - b.hz, b.z + b.hz);
  let dx = c.x - qx;
  let dz = c.z - qz;
  const d2 = dx * dx + dz * dz;
  if (d2 > c.r * c.r) return null;
  if (d2 > 1e-9) {
    const d = Math.sqrt(d2);
    return { nx: dx / d, nz: dz / d, depth: c.r - d, px: qx, pz: qz };
  }
  // Centre inside the box: push out the nearest face.
  const ox = b.hx - Math.abs(c.x - b.x);
  const oz = b.hz - Math.abs(c.z - b.z);
  if (ox < oz) {
    dx = Math.sign(c.x - b.x) || 1;
    return { nx: dx, nz: 0, depth: ox + c.r, px: c.x, pz: c.z };
  }
  dz = Math.sign(c.z - b.z) || 1;
  return { nx: 0, nz: dz, depth: oz + c.r, px: c.x, pz: c.z };
}

export function circleCircle(a: Circle, b: Circle): Hit | null {
  const dx = a.x - b.x;
  const dz = a.z - b.z;
  const r = a.r + b.r;
  const d2 = dx * dx + dz * dz;
  if (d2 >= r * r) return null;
  const d = Math.sqrt(d2) || 1e-6;
  const nx = d2 > 1e-12 ? dx / d : 1;
  const nz = d2 > 1e-12 ? dz / d : 0;
  return { nx, nz, depth: r - d, px: b.x + nx * b.r, pz: b.z + nz * b.r };
}

function corners(b: OBB): V[] {
  const f = fwd(b.yaw);
  const r = right(b.yaw);
  const out: V[] = [];
  for (const [sx, sz] of [
    [1, 1],
    [-1, 1],
    [-1, -1],
    [1, -1],
  ] as const)
    out.push({ x: b.x + r.x * b.hx * sx + f.x * b.hz * sz, z: b.z + r.z * b.hx * sx + f.z * b.hz * sz });
  return out;
}

function project(pts: V[], ax: V) {
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of pts) {
    const d = p.x * ax.x + p.z * ax.z;
    if (d < lo) lo = d;
    if (d > hi) hi = d;
  }
  return [lo, hi] as const;
}

/** Separating-axis test between two oriented boxes (an AABB is an OBB with yaw 0). */
export function obbObb(a: OBB, b: OBB): Hit | null {
  const ca = corners(a);
  const cb = corners(b);
  const axes = [fwd(a.yaw), right(a.yaw), fwd(b.yaw), right(b.yaw)];
  let best = Infinity;
  let bn: V = { x: 1, z: 0 };
  for (const ax of axes) {
    const [a0, a1] = project(ca, ax);
    const [b0, b1] = project(cb, ax);
    const o = Math.min(a1, b1) - Math.max(a0, b0);
    if (o <= 0) return null;
    if (o < best) {
      best = o;
      bn = ax;
    }
  }
  // Point the normal from B to A.
  const dx = a.x - b.x;
  const dz = a.z - b.z;
  if (dx * bn.x + dz * bn.z < 0) bn = { x: -bn.x, z: -bn.z };
  // Contact: A's corner deepest along -n, or B's deepest along +n, whichever is inside.
  let p = ca[0]!;
  let lo = Infinity;
  for (const c of ca) {
    const d = c.x * bn.x + c.z * bn.z;
    if (d < lo) {
      lo = d;
      p = c;
    }
  }
  return { nx: bn.x, nz: bn.z, depth: best, px: p.x, pz: p.z };
}

export const obbAabb = (a: OBB, b: AABB) => obbObb(a, { ...b, yaw: 0 });

export function obbCircle(a: OBB, c: Circle): Hit | null {
  const f = fwd(a.yaw);
  const r = right(a.yaw);
  const dx = c.x - a.x;
  const dz = c.z - a.z;
  const lx = dx * r.x + dz * r.z;
  const lz = dx * f.x + dz * f.z;
  const qx = clamp(lx, -a.hx, a.hx);
  const qz = clamp(lz, -a.hz, a.hz);
  let ex = lx - qx;
  let ez = lz - qz;
  const d2 = ex * ex + ez * ez;
  if (d2 > c.r * c.r) return null;
  let depth: number;
  if (d2 > 1e-9) {
    const d = Math.sqrt(d2);
    ex /= d;
    ez /= d;
    depth = c.r - d;
  } else {
    const ox = a.hx - Math.abs(lx);
    const oz = a.hz - Math.abs(lz);
    if (ox < oz) {
      ex = Math.sign(lx) || 1;
      ez = 0;
      depth = ox + c.r;
    } else {
      ex = 0;
      ez = Math.sign(lz) || 1;
      depth = oz + c.r;
    }
  }
  // Normal from the circle towards the box (B = circle, A = box): flip the outward one.
  const wx = -(r.x * ex + f.x * ez);
  const wz = -(r.z * ex + f.z * ez);
  const px = a.x + r.x * qx + f.x * qz;
  const pz = a.z + r.z * qx + f.z * qz;
  return { nx: wx, nz: wz, depth, px, pz };
}

/** Where a point sits in a box's frame: lx to the right, lz forward. */
export function local(a: { x: number; z: number; yaw: number }, x: number, z: number) {
  const f = fwd(a.yaw);
  const r = right(a.yaw);
  const dx = x - a.x;
  const dz = z - a.z;
  return { lx: dx * r.x + dz * r.z, lz: dx * f.x + dz * f.z };
}
