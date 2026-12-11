/** The open world's map: streets and houses, you as an arrow, rivals, villagers, cars and what you know. */
import type { TownGame } from '../town/sim';
import { H, Tile, W, type Town } from '../town/world';
import { ROOF_HEX } from '../town3d/world3d';
import { T } from './map';
import type { OpenWorld } from './sim';

let base: { seed: number; c: HTMLCanvasElement } | null = null;
const PX = 8;

function baseLayer(town: Town) {
  if (base?.seed === town.seed) return base.c;
  const c = document.createElement('canvas');
  c.width = W * PX;
  c.height = H * PX;
  const x = c.getContext('2d')!;
  for (let y = 0; y < H; y++)
    for (let i = 0; i < W; i++) {
      const t = town.tiles[y * W + i];
      x.fillStyle = t === Tile.ROAD ? '#56657a' : t === Tile.FOREST ? '#2e5a4a' : t === Tile.ICE ? '#9fd0ec' : '#e8eef5';
      x.fillRect(i * PX, y * PX, PX, PX);
    }
  for (const b of town.buildings) {
    x.fillStyle = ROOF_HEX[b.roof];
    x.fillRect(b.x * PX + 1, b.y * PX + 1, b.w * PX - 2, b.h * PX - 2);
  }
  base = { seed: town.seed, c };
  return c;
}

/** World metres to map pixels. */
const mx = (x: number) => (x / T + W / 2) * PX;
const mz = (z: number) => (z / T + H / 2) * PX;

export function drawOpenMap(cv: HTMLCanvasElement, ow: OpenWorld, g: TownGame | null, t: number, opts: { villagers?: Set<string>; camYaw?: number } = {}) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const size = cv.clientWidth;
  if (!size) return;
  if (cv.width !== Math.round(size * dpr)) {
    cv.width = Math.round(size * dpr);
    cv.height = Math.round(size * dpr);
  }
  const x = cv.getContext('2d')!;
  const k = (size * dpr) / (W * PX);
  x.setTransform(k, 0, 0, k, 0, 0);
  x.drawImage(baseLayer(ow.town), 0, 0);
  if (g) {
    for (const b of g.town.buildings) {
      const s = g.searched.get(b.id);
      if (!s || b.kind !== 'house') continue;
      x.fillStyle = s.found === 'relic' ? '#ffcf5a' : 'rgba(232,238,245,0.72)';
      x.fillRect(b.x * PX + 1, b.y * PX + 1, b.w * PX - 2, b.h * PX - 2);
    }
    if (g.glow && g.now < g.glow.until) {
      const b = g.town.buildings[g.glow.building]!;
      x.strokeStyle = `rgba(255,207,90,${0.6 + Math.sin(t / 150) * 0.4})`;
      x.lineWidth = 2.5;
      x.strokeRect(b.x * PX - 1, b.y * PX - 1, b.w * PX + 2, b.h * PX + 2);
    }
    if (g.quadrant && g.now < g.quadrant.until) {
      x.strokeStyle = '#ffb020';
      x.setLineDash([4, 3]);
      x.lineWidth = 1.5;
      x.strokeRect(g.quadrant.x0 * PX + 1, g.quadrant.y0 * PX + 1, 12 * PX - 2, 12 * PX - 2);
      x.setLineDash([]);
    }
    const hz = (i: number, c: string) => {
      x.fillStyle = c;
      x.beginPath();
      x.arc((i % W) * PX + PX / 2, Math.floor(i / W) * PX + PX / 2, 2, 0, Math.PI * 2);
      x.fill();
    };
    for (const i of g.publicHazards) hz(i, '#e04848');
    for (const i of g.myHazards) if (!g.publicHazards.has(i)) hz(i, '#ff9a1f');
  }
  for (const i of ow.drifts) {
    x.fillStyle = '#ffffff';
    x.fillRect((i % W) * PX + 1, Math.floor(i / W) * PX + 1, PX - 2, PX - 2);
    x.fillStyle = '#e04030';
    x.fillRect((i % W) * PX + 1, Math.floor(i / W) * PX + PX / 2 - 1, PX - 2, 2);
  }
  for (const c of ow.cars) {
    if (c.away > 0 || ow.player.inCar === c.id) continue;
    x.save();
    x.translate(mx(c.x), mz(c.z));
    x.rotate(-c.yaw);
    x.fillStyle = c.kind === 'constable' ? (Math.sin(t / 100) > 0 ? '#ff3b3b' : '#3b6bff') : c.kind === 'plow' ? '#e07a32' : 'rgba(30,40,55,0.75)';
    x.fillRect(-1.6, -3, 3.2, 6);
    x.restore();
  }
  for (const p of ow.people) {
    if (p.hidden || p === ow.player) continue;
    if (p.role === 'rival') {
      x.fillStyle = p.coat;
      x.strokeStyle = '#ffffff';
      x.lineWidth = 1.4;
      x.beginPath();
      x.arc(mx(p.x), mz(p.z), 3.2, 0, Math.PI * 2);
      x.fill();
      x.stroke();
    } else if (opts.villagers?.has(p.id) || p.role === 'villager') {
      x.fillStyle = '#ffd36b';
      x.strokeStyle = 'rgba(16,34,51,0.8)';
      x.lineWidth = 1;
      x.beginPath();
      x.arc(mx(p.x), mz(p.z), 2.1, 0, Math.PI * 2);
      x.fill();
      x.stroke();
    } else if (p.role === 'elder') {
      x.fillStyle = '#c9a3ff';
      x.beginPath();
      x.arc(mx(p.x), mz(p.z), 2.4, 0, Math.PI * 2);
      x.fill();
    }
  }
  // You: an arrow the way you face (or drive), with a pulse.
  const car = ow.playerCar();
  const px = mx(car ? car.x : ow.player.x);
  const pz = mz(car ? car.z : ow.player.z);
  const yaw = car ? car.yaw : ow.player.yaw;
  const pulse = (t / 1200) % 1;
  x.strokeStyle = `rgba(255,255,255,${0.5 - pulse * 0.5})`;
  x.lineWidth = 1.5;
  x.beginPath();
  x.arc(px, pz, 5 + pulse * 9, 0, Math.PI * 2);
  x.stroke();
  if (opts.camYaw !== undefined) {
    x.fillStyle = 'rgba(255,255,255,0.13)';
    x.beginPath();
    x.moveTo(px, pz);
    x.arc(px, pz, 26, Math.atan2(Math.cos(opts.camYaw), Math.sin(opts.camYaw)) - 0.5, Math.atan2(Math.cos(opts.camYaw), Math.sin(opts.camYaw)) + 0.5);
    x.closePath();
    x.fill();
  }
  x.save();
  x.translate(px, pz);
  x.rotate(-yaw + Math.PI);
  x.fillStyle = '#4da2ff';
  x.strokeStyle = '#ffffff';
  x.lineWidth = 1.6;
  x.beginPath();
  x.moveTo(0, -6);
  x.lineTo(4.6, 5);
  x.lineTo(0, 2.6);
  x.lineTo(-4.6, 5);
  x.closePath();
  x.fill();
  x.stroke();
  x.restore();
}

/** Minimap click to world metres. */
export function openMapPoint(cv: HTMLCanvasElement, clientX: number, clientY: number) {
  const r = cv.getBoundingClientRect();
  return { x: (((clientX - r.left) / r.width) * W - W / 2) * T, z: (((clientY - r.top) / r.height) * H - H / 2) * T };
}
