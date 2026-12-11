/** A small top-down map of the town: streets, houses, you, the rivals and the dangers you know about. */
import type { TownGame } from '../town/sim';
import { H, Tile, W } from '../town/world';
import { pos } from './actors';
import { ROOF_HEX } from './world3d';

let base: { seed: number; c: HTMLCanvasElement } | null = null;
const PX = 8;

function baseLayer(g: TownGame) {
  if (base?.seed === g.town.seed) return base.c;
  const c = document.createElement('canvas');
  c.width = W * PX;
  c.height = H * PX;
  const x = c.getContext('2d')!;
  for (let y = 0; y < H; y++)
    for (let i = 0; i < W; i++) {
      const t = g.town.tiles[y * W + i];
      x.fillStyle = t === Tile.ROAD ? '#56657a' : t === Tile.FOREST ? '#2e5a4a' : t === Tile.ICE ? '#9fd0ec' : '#e8eef5';
      x.fillRect(i * PX, y * PX, PX, PX);
    }
  for (const b of g.town.buildings) {
    x.fillStyle = ROOF_HEX[b.roof];
    x.fillRect(b.x * PX + 1, b.y * PX + 1, b.w * PX - 2, b.h * PX - 2);
  }
  base = { seed: g.town.seed, c };
  return c;
}

export function drawMinimap(cv: HTMLCanvasElement, g: TownGame, t: number) {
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
  x.drawImage(baseLayer(g), 0, 0);
  // Searched houses fade; claimed relics get a gold star.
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
  for (const i of g.drifts) {
    x.fillStyle = '#ffffff';
    x.fillRect((i % W) * PX + 1, Math.floor(i / W) * PX + 1, PX - 2, PX - 2);
    x.fillStyle = '#e04030';
    x.fillRect((i % W) * PX + 1, Math.floor(i / W) * PX + PX / 2 - 1, PX - 2, 2);
  }
  const hz = (i: number, c: string) => {
    x.fillStyle = c;
    x.beginPath();
    x.arc((i % W) * PX + PX / 2, Math.floor(i / W) * PX + PX / 2, 2, 0, Math.PI * 2);
    x.fill();
  };
  for (const i of g.publicHazards) hz(i, '#e04848');
  for (const i of g.myHazards) if (!g.publicHazards.has(i)) hz(i, '#ff9a1f');
  for (const v of g.villagers) {
    const p = pos(v);
    x.fillStyle = 'rgba(16,34,51,0.55)';
    x.beginPath();
    x.arc((p.x + 0.5) * PX, (p.y + 0.5) * PX, 1.6, 0, Math.PI * 2);
    x.fill();
  }
  for (const a of [...g.bots, g.player]) {
    const p = pos(a);
    const me = a === g.player;
    x.fillStyle = a.color;
    x.strokeStyle = '#ffffff';
    x.lineWidth = me ? 2 : 1.4;
    x.beginPath();
    x.arc((p.x + 0.5) * PX, (p.y + 0.5) * PX, me ? 4.2 : 3.2, 0, Math.PI * 2);
    x.fill();
    x.stroke();
    if (me) {
      x.strokeStyle = `rgba(255,255,255,${0.5 - ((t / 1200) % 1) * 0.5})`;
      x.beginPath();
      x.arc((p.x + 0.5) * PX, (p.y + 0.5) * PX, 5 + ((t / 1200) % 1) * 9, 0, Math.PI * 2);
      x.stroke();
    }
  }
}

/** Minimap click to tile. */
export function minimapTile(cv: HTMLCanvasElement, clientX: number, clientY: number) {
  const r = cv.getBoundingClientRect();
  return { x: Math.floor(((clientX - r.left) / r.width) * W), y: Math.floor(((clientY - r.top) / r.height) * H) };
}
