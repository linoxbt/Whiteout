/**
 * Whiteout Town: the canvas renderer. A 3/4 top-down winter town drawn from scratch
 * each frame (the ground is cached), with houses, shops, pine forest, a frozen lake,
 * walking villagers, traffic, the snowplow, the yetis, and falling snow.
 */
import { BOT_SEARCH_MS, SEARCH_MS, type Actor, type Car, type Mover, type TownGame, type Villager } from './sim';
import { H, Tile, W, idx, type Building, type RoofColor, type Town } from './world';

export const S = 32; // world units per tile

const C = {
  snow: '#f3f7fa',
  snowShade: '#e2ebf2',
  road: '#a9b8c6',
  roadEdge: '#c9d5df',
  roadLine: '#f6f8fa',
  ice: '#c7e5f5',
  iceShine: '#e6f4fb',
  crack: '#7fb5d6',
  pine: '#2f6b57',
  pineDark: '#24574a',
  trunk: '#6b4a32',
  wall: '#efe3d2',
  wallShade: '#d9c8b1',
  wood: '#a8724a',
  window: '#ffd66b',
  windowDark: '#4d6478',
  ink: '#102233',
  relic: '#f0b43a',
  danger: '#d6453d',
};
const ROOF: Record<RoofColor, [string, string]> = {
  red: ['#c9473d', '#a63a31'],
  blue: ['#3d74b5', '#305e95'],
  green: ['#3f8a64', '#326f50'],
  yellow: ['#d9a22b', '#b78620'],
  purple: ['#7b5bb5', '#634996'],
  teal: ['#2a8b8f', '#226f73'],
};

export interface Camera {
  scale: number;
  ox: number;
  oy: number;
  follow: boolean;
}

/** Fit the whole town if it is readable, else follow the player. `inset` keeps clear of HUD bars. */
export function camera(g: TownGame, cssW: number, cssH: number, prev: Camera | null, inset = { top: 0, bottom: 0 }): Camera {
  const availH = cssH - inset.top - inset.bottom;
  const fit = Math.min(cssW / (W * S), availH / (H * S));
  const p = pos(g.player);
  if (fit * S >= 25) {
    return { scale: fit, ox: (cssW - W * S * fit) / 2, oy: inset.top + (availH - H * S * fit) / 2, follow: false };
  }
  const scale = Math.max(fit, 34 / S);
  const tx = clamp(cssW / 2 - (p.x + 0.5) * S * scale, cssW - W * S * scale, 0);
  const ty = clamp(inset.top + availH / 2 - (p.y + 0.5) * S * scale, cssH - inset.bottom - H * S * scale, inset.top);
  // Ease the camera so driving doesn't jerk the view.
  const k = prev?.follow ? 0.18 : 1;
  return {
    scale,
    ox: prev?.follow ? prev.ox + (tx - prev.ox) * k : tx,
    oy: prev?.follow ? prev.oy + (ty - prev.oy) * k : ty,
    follow: true,
  };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function pos(m: Mover) {
  return { x: m.x + (m.nx - m.x) * m.prog, y: m.y + (m.ny - m.y) * m.prog };
}

export function screenToTile(cam: Camera, sx: number, sy: number) {
  return { x: Math.floor((sx - cam.ox) / (cam.scale * S)), y: Math.floor((sy - cam.oy) / (cam.scale * S)) };
}

// --- Cached ground --------------------------------------------------------------

let groundCache: { seed: number; canvas: HTMLCanvasElement } | null = null;

function hash(i: number) {
  let x = (i * 374761393) ^ 0x9e3779b9;
  x = Math.imul(x ^ (x >>> 13), 1274126177);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

function ground(t: Town): HTMLCanvasElement {
  if (groundCache?.seed === t.seed) return groundCache.canvas;
  const k = 2; // cache at 2x for crisp zoom
  const cv = document.createElement('canvas');
  cv.width = W * S * k;
  cv.height = H * S * k;
  const c = cv.getContext('2d')!;
  c.scale(k, k);
  c.fillStyle = C.snow;
  c.fillRect(0, 0, W * S, H * S);
  // Soft snow texture.
  for (let i = 0; i < 900; i++) {
    c.fillStyle = hash(i) > 0.5 ? C.snowShade : '#ffffff';
    c.globalAlpha = 0.5;
    c.beginPath();
    c.ellipse(hash(i * 3) * W * S, hash(i * 7) * H * S, 2 + hash(i * 11) * 6, 1 + hash(i * 13) * 2, 0, 0, Math.PI * 2);
    c.fill();
  }
  c.globalAlpha = 1;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const v = t.tiles[idx(x, y)];
      const px = x * S;
      const py = y * S;
      if (v === Tile.ROAD) {
        c.fillStyle = C.road;
        c.fillRect(px, py, S, S);
      } else if (v === Tile.ICE) {
        c.fillStyle = C.ice;
        c.fillRect(px, py, S, S);
        c.strokeStyle = C.iceShine;
        c.lineWidth = 2;
        c.beginPath();
        c.moveTo(px + 6 + hash(x * 31 + y) * 8, py + 8);
        c.lineTo(px + 14 + hash(x * 31 + y) * 8, py + 4);
        c.stroke();
      }
    }
  // Road edges and centre lines.
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      if (t.tiles[idx(x, y)] !== Tile.ROAD) continue;
      const px = x * S;
      const py = y * S;
      const road = (dx: number, dy: number) => {
        const nx = x + dx;
        const ny = y + dy;
        return nx >= 0 && ny >= 0 && nx < W && ny < H && t.tiles[idx(nx, ny)] === Tile.ROAD;
      };
      c.fillStyle = C.roadEdge;
      if (!road(0, -1)) c.fillRect(px, py, S, 3);
      if (!road(0, 1)) c.fillRect(px, py + S - 3, S, 3);
      if (!road(-1, 0)) c.fillRect(px, py, 3, S);
      if (!road(1, 0)) c.fillRect(px + S - 3, py, 3, S);
      c.fillStyle = C.roadLine;
      const h = road(-1, 0) || road(1, 0);
      const v = road(0, -1) || road(0, 1);
      if (h && !v) c.fillRect(px + 4, py + S / 2 - 1, S / 2 - 4, 2);
      if (v && !h) c.fillRect(px + S / 2 - 1, py + 4, 2, S / 2 - 4);
    }
  // Lake shoreline.
  c.strokeStyle = '#9fcbe6';
  c.lineWidth = 2;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      if (t.tiles[idx(x, y)] !== Tile.ICE) continue;
      const edge = (dx: number, dy: number) => t.tiles[idx(x + dx, y + dy)] !== Tile.ICE;
      c.beginPath();
      if (edge(0, -1)) (c.moveTo(x * S, y * S), c.lineTo(x * S + S, y * S));
      if (edge(0, 1)) (c.moveTo(x * S, y * S + S), c.lineTo(x * S + S, y * S + S));
      if (edge(-1, 0)) (c.moveTo(x * S, y * S), c.lineTo(x * S, y * S + S));
      if (edge(1, 0)) (c.moveTo(x * S + S, y * S), c.lineTo(x * S + S, y * S + S));
      c.stroke();
    }
  // Pines, back to front.
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      if (t.tiles[idx(x, y)] !== Tile.FOREST) continue;
      const n = 1 + Math.floor(hash(idx(x, y)) * 2);
      for (let k2 = 0; k2 < n; k2++) {
        const ox = n === 1 ? 0.5 : k2 === 0 ? 0.32 : 0.7;
        const oy = n === 1 ? 0.75 : k2 === 0 ? 0.6 : 0.9;
        pine(c, (x + ox) * S, (y + oy) * S, 0.8 + hash(idx(x, y) * 5 + k2) * 0.35);
      }
    }
  groundCache = { seed: t.seed, canvas: cv };
  return cv;
}

function pine(c: CanvasRenderingContext2D, x: number, y: number, s: number) {
  c.fillStyle = 'rgba(40,70,100,0.12)';
  c.beginPath();
  c.ellipse(x, y, 10 * s, 3.5 * s, 0, 0, Math.PI * 2);
  c.fill();
  c.fillStyle = C.trunk;
  c.fillRect(x - 2 * s, y - 5 * s, 4 * s, 5 * s);
  for (let i = 0; i < 3; i++) {
    const w = (12 - i * 3) * s;
    const top = y - (10 + i * 8) * s - 8 * s;
    const base = y - (4 + i * 8) * s;
    c.fillStyle = i % 2 ? C.pineDark : C.pine;
    c.beginPath();
    c.moveTo(x, top);
    c.lineTo(x + w, base);
    c.lineTo(x - w, base);
    c.closePath();
    c.fill();
    c.fillStyle = '#ffffff';
    c.beginPath();
    c.moveTo(x, top);
    c.lineTo(x + w * 0.45, top + (base - top) * 0.45);
    c.lineTo(x, top + (base - top) * 0.32);
    c.lineTo(x - w * 0.45, top + (base - top) * 0.45);
    c.closePath();
    c.fill();
  }
}

// --- Sprites --------------------------------------------------------------------

function building(c: CanvasRenderingContext2D, g: TownGame, b: Building, t: number) {
  const x = b.x * S;
  const y = b.y * S;
  const w = b.w * S;
  const h = b.h * S;
  const searched = g.searched.get(b.id);
  const [roof, roofDark] = ROOF[b.roof];
  // Shadow.
  c.fillStyle = 'rgba(40,70,100,0.16)';
  c.fillRect(x + 4, y + h - 4, w, 7);
  // Front wall.
  const wallTop = y + h * 0.42;
  c.fillStyle = b.kind === 'garage' ? '#cfd6dd' : C.wall;
  c.fillRect(x + 3, wallTop, w - 6, h - (wallTop - y) - 1);
  c.fillStyle = b.kind === 'garage' ? '#b7c0c9' : C.wallShade;
  c.fillRect(x + 3, y + h - 6, w - 6, 5);
  // Roof (gable seen from the front), snow on top.
  c.fillStyle = roofDark;
  c.beginPath();
  c.moveTo(x - 2, wallTop + 2);
  c.lineTo(x + 8, y - 6);
  c.lineTo(x + w - 8, y - 6);
  c.lineTo(x + w + 2, wallTop + 2);
  c.closePath();
  c.fill();
  c.fillStyle = roof;
  c.beginPath();
  c.moveTo(x + 1, wallTop - 1);
  c.lineTo(x + 9, y - 4);
  c.lineTo(x + w - 9, y - 4);
  c.lineTo(x + w - 1, wallTop - 1);
  c.closePath();
  c.fill();
  c.fillStyle = '#ffffff';
  c.beginPath();
  c.moveTo(x + 7, y - 2);
  c.lineTo(x + 10, y - 7);
  c.lineTo(x + w - 10, y - 7);
  c.lineTo(x + w - 7, y - 2);
  c.quadraticCurveTo(x + w * 0.7, y + 6, x + w * 0.55, y + 1);
  c.quadraticCurveTo(x + w * 0.35, y + 7, x + 7, y - 2);
  c.fill();
  // Chimney with smoke on houses.
  if (b.kind === 'house' || b.kind === 'cafe') {
    c.fillStyle = '#8b5e44';
    c.fillRect(x + w - 18, y - 12, 6, 10);
    c.fillStyle = '#ffffff';
    c.fillRect(x + w - 19, y - 13, 8, 3);
    if (!searched || b.kind === 'cafe')
      for (let i = 0; i < 3; i++) {
        const ph = (t / 1600 + i / 3 + b.id * 0.13) % 1;
        c.fillStyle = `rgba(220,228,236,${0.7 * (1 - ph)})`;
        c.beginPath();
        c.arc(x + w - 15 + Math.sin(ph * 6 + b.id) * 3, y - 14 - ph * 18, 2.5 + ph * 4, 0, Math.PI * 2);
        c.fill();
      }
  }
  const doorX = x + w / 2 - 5;
  const baseY = y + h - 2;
  if (b.kind === 'garage') {
    c.fillStyle = '#7d8a96';
    c.fillRect(x + 10, baseY - 20, w - 20, 19);
    c.strokeStyle = '#6a7784';
    c.lineWidth = 1;
    for (let i = 1; i < 5; i++) (c.beginPath(), c.moveTo(x + 10, baseY - 20 + i * 4), c.lineTo(x + w - 10, baseY - 20 + i * 4), c.stroke());
    sign(c, x + w / 2, wallTop + 6, 'GARAGE', '#305e95');
    return badge(c, g, b, x, y, w, t);
  }
  // Door and windows.
  c.fillStyle = C.wood;
  c.fillRect(doorX, baseY - 15, 10, 14);
  c.fillStyle = '#e4b04a';
  c.fillRect(doorX + 7, baseY - 9, 2, 2);
  const lit = b.kind !== 'house' || !searched;
  const flicker = 0.85 + Math.sin(t / 300 + b.id) * 0.08;
  for (const wx of [x + 8, x + w - 18]) {
    c.fillStyle = lit ? C.window : C.windowDark;
    c.globalAlpha = lit ? flicker : 1;
    c.fillRect(wx, baseY - 17, 10, 9);
    c.globalAlpha = 1;
    c.strokeStyle = '#ffffff';
    c.lineWidth = 1.5;
    c.strokeRect(wx, baseY - 17, 10, 9);
    c.beginPath();
    c.moveTo(wx + 5, baseY - 17);
    c.lineTo(wx + 5, baseY - 8);
    c.stroke();
  }
  if (b.kind === 'cafe' || b.kind === 'store') {
    // Striped awning and sign.
    const col = b.kind === 'cafe' ? '#c9473d' : '#2a8b8f';
    for (let i = 0; i < 6; i++) {
      c.fillStyle = i % 2 ? '#ffffff' : col;
      c.fillRect(x + 4 + (i * (w - 8)) / 6, wallTop + 1, (w - 8) / 6 + 0.5, 6);
    }
    sign(c, x + w / 2, wallTop - 6, b.kind === 'cafe' ? 'CAFÉ' : 'STORE', col);
  }
  badge(c, g, b, x, y, w, t);
}

function sign(c: CanvasRenderingContext2D, cx: number, cy: number, text: string, color: string) {
  c.font = '700 8px "Saira Variable", sans-serif';
  const tw = c.measureText(text).width + 8;
  c.fillStyle = color;
  roundRect(c, cx - tw / 2, cy - 6, tw, 11, 3);
  c.fill();
  c.fillStyle = '#ffffff';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillText(text, cx, cy);
}

/** Over a searched house: a gold star (relic), a grey cross (empty), a blue dot (item). Rumoured-empty houses get a faint "?". */
function badge(c: CanvasRenderingContext2D, g: TownGame, b: Building, x: number, y: number, w: number, t: number) {
  const s = g.searched.get(b.id);
  const cx = x + w / 2;
  const cy = y - 12;
  if (g.glow?.building === b.id) {
    const r = 30 + Math.sin(t / 180) * 5;
    const grad = c.createRadialGradient(cx, y + 20, 4, cx, y + 20, r * 1.6);
    grad.addColorStop(0, 'rgba(255,214,107,0.75)');
    grad.addColorStop(1, 'rgba(255,214,107,0)');
    c.fillStyle = grad;
    c.fillRect(cx - r * 2, y + 20 - r * 2, r * 4, r * 4);
  }
  if (!s) {
    if (g.rumouredEmpty.has(b.id)) {
      c.globalAlpha = 0.75;
      dot(c, cx, cy, '#9aabbb');
      c.fillStyle = '#ffffff';
      c.font = '700 9px "Saira Variable", sans-serif';
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillText('?', cx, cy + 0.5);
      c.globalAlpha = 1;
    }
    return;
  }
  if (b.kind !== 'house') return;
  if (s.found === 'relic') {
    dot(c, cx, cy, C.relic);
    star(c, cx, cy, 5, '#ffffff');
  } else if (s.found === 'empty') {
    dot(c, cx, cy, '#9aabbb');
    c.strokeStyle = '#ffffff';
    c.lineWidth = 1.8;
    c.beginPath();
    c.moveTo(cx - 3, cy - 3);
    c.lineTo(cx + 3, cy + 3);
    c.moveTo(cx + 3, cy - 3);
    c.lineTo(cx - 3, cy + 3);
    c.stroke();
  } else {
    dot(c, cx, cy, '#2f7fb5');
    c.fillStyle = '#ffffff';
    c.beginPath();
    c.arc(cx, cy, 2.2, 0, Math.PI * 2);
    c.fill();
  }
}

function dot(c: CanvasRenderingContext2D, x: number, y: number, color: string) {
  c.fillStyle = 'rgba(16,34,51,0.18)';
  c.beginPath();
  c.arc(x, y + 1.5, 8, 0, Math.PI * 2);
  c.fill();
  c.fillStyle = color;
  c.beginPath();
  c.arc(x, y, 8, 0, Math.PI * 2);
  c.fill();
}

function star(c: CanvasRenderingContext2D, x: number, y: number, r: number, color: string) {
  c.fillStyle = color;
  c.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const rr = i % 2 ? r * 0.45 : r;
    c.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
  }
  c.closePath();
  c.fill();
}

function roundRect(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

function villager(c: CanvasRenderingContext2D, v: Villager, t: number) {
  const p = pos(v);
  const x = (p.x + 0.5) * S;
  const y = (p.y + 0.5) * S + 6;
  const moving = v.prog > 0;
  const bob = moving ? Math.abs(Math.sin(t / 110 + v.id)) * 2 : 0;
  c.fillStyle = 'rgba(40,70,100,0.18)';
  c.beginPath();
  c.ellipse(x, y + 6, 6, 2.2, 0, 0, Math.PI * 2);
  c.fill();
  // Legs.
  c.fillStyle = '#34485c';
  const step = moving ? Math.sin(t / 110 + v.id) * 2 : 0;
  c.fillRect(x - 3 + step, y, 2.5, 6);
  c.fillRect(x + 0.5 - step, y, 2.5, 6);
  // Coat.
  c.fillStyle = v.coat;
  roundRect(c, x - 5, y - 10 - bob, 10, 12, 4);
  c.fill();
  // Head, hat with pompom.
  c.fillStyle = '#f2cfae';
  c.beginPath();
  c.arc(x, y - 14 - bob, 4, 0, Math.PI * 2);
  c.fill();
  c.fillStyle = v.coat;
  c.beginPath();
  c.arc(x, y - 16 - bob, 4.3, Math.PI, 0);
  c.fill();
  c.fillStyle = '#ffffff';
  c.beginPath();
  c.arc(x, y - 21 - bob, 1.8, 0, Math.PI * 2);
  c.fill();
}

function car(c: CanvasRenderingContext2D, k: Car | { kind: 'player'; color: string; facing: number }, x: number, y: number, t: number) {
  const horiz = k.facing === 1 || k.facing === 3;
  const L = 26;
  const Wd = 15;
  const w = horiz ? L : Wd;
  const h = horiz ? Wd : L;
  c.save();
  c.translate(x, y);
  c.fillStyle = 'rgba(40,70,100,0.2)';
  roundRect(c, -w / 2 + 2, -h / 2 + 3, w, h, 5);
  c.fill();
  c.fillStyle = k.color;
  roundRect(c, -w / 2, -h / 2, w, h, 5);
  c.fill();
  // Snow on the roof, windows.
  c.fillStyle = '#ffffff';
  roundRect(c, horiz ? -6 : -5, horiz ? -5 : -6, horiz ? 12 : 10, horiz ? 10 : 12, 3);
  c.fill();
  c.fillStyle = 'rgba(30,60,90,0.55)';
  const fdx = k.facing === 1 ? 1 : k.facing === 3 ? -1 : 0;
  const fdy = k.facing === 2 ? 1 : k.facing === 0 ? -1 : 0;
  c.fillRect(fdx * 8 - (horiz ? 1.5 : 5), fdy * 8 - (horiz ? 5 : 1.5), horiz ? 3 : 10, horiz ? 10 : 3);
  // Headlights, with a beam.
  const hx = fdx * (L / 2);
  const hy = fdy * (L / 2);
  const grad = c.createRadialGradient(hx + fdx * 10, hy + fdy * 10, 1, hx + fdx * 10, hy + fdy * 10, 16);
  grad.addColorStop(0, 'rgba(255,240,180,0.5)');
  grad.addColorStop(1, 'rgba(255,240,180,0)');
  c.fillStyle = grad;
  c.beginPath();
  c.arc(hx + fdx * 10, hy + fdy * 10, 16, 0, Math.PI * 2);
  c.fill();
  c.fillStyle = '#fff3c4';
  for (const s of [-1, 1]) c.fillRect(hx + (horiz ? -1 : s * 4) - 1, hy + (horiz ? s * 4 : -1) - 1, 3, 3);
  if (k.kind === 'plow') {
    // Blade and a flashing beacon.
    c.fillStyle = '#4a5866';
    if (horiz) c.fillRect(fdx * (L / 2 + 2) - 2, -10, 4, 20);
    else c.fillRect(-10, fdy * (L / 2 + 2) - 2, 20, 4);
    c.fillStyle = Math.floor(t / 250) % 2 ? '#ffb020' : '#ff7a1a';
    c.beginPath();
    c.arc(0, 0, 3, 0, Math.PI * 2);
    c.fill();
  }
  c.restore();
}

function yeti(c: CanvasRenderingContext2D, g: TownGame, a: Actor, t: number, me: boolean) {
  const p = pos(a);
  const x = (p.x + 0.5) * S;
  const y = (p.y + 0.5) * S + 4;
  if (a.driving) {
    car(c, { kind: 'player', color: a.color, facing: a.facing }, x, y, t);
    return;
  }
  const moving = a.prog > 0;
  const bob = moving ? Math.abs(Math.sin(t / 90)) * 2.5 : Math.sin(t / 500) * 0.6;
  if (me) {
    c.strokeStyle = 'rgba(47,127,181,0.5)';
    c.lineWidth = 2;
    c.beginPath();
    c.ellipse(x, y + 8, 12 + Math.sin(t / 250) * 1.5, 4.5, 0, 0, Math.PI * 2);
    c.stroke();
  }
  c.fillStyle = 'rgba(40,70,100,0.2)';
  c.beginPath();
  c.ellipse(x, y + 8, 9, 3, 0, 0, Math.PI * 2);
  c.fill();
  // Feet.
  const step = moving ? Math.sin(t / 90) * 2.5 : 0;
  c.fillStyle = '#d9e2ea';
  c.beginPath();
  c.ellipse(x - 4 + step, y + 7, 3.5, 2.5, 0, 0, Math.PI * 2);
  c.ellipse(x + 4 - step, y + 7, 3.5, 2.5, 0, 0, Math.PI * 2);
  c.fill();
  // Furry body.
  c.fillStyle = '#ffffff';
  c.strokeStyle = '#c9d6e1';
  c.lineWidth = 1.2;
  c.beginPath();
  c.ellipse(x, y - 4 - bob, 10, 12, 0, 0, Math.PI * 2);
  c.fill();
  c.stroke();
  for (let i = 0; i < 5; i++) {
    c.beginPath();
    c.arc(x - 9 + i * 4.5, y + 6 - bob, 2.6, 0, Math.PI);
    c.fill();
  }
  // Arms (wave while searching).
  const wave = a.searching ? Math.sin(t / 80) * 4 : 0;
  c.beginPath();
  c.ellipse(x - 10, y - 2 - bob + wave, 3.5, 6, 0.3, 0, Math.PI * 2);
  c.ellipse(x + 10, y - 2 - bob - wave, 3.5, 6, -0.3, 0, Math.PI * 2);
  c.fill();
  c.stroke();
  // Face.
  const fx = a.facing === 1 ? 2 : a.facing === 3 ? -2 : 0;
  const back = a.facing === 0;
  if (!back) {
    c.fillStyle = '#bcd3e6';
    c.beginPath();
    c.ellipse(x + fx, y - 9 - bob, 6, 4.5, 0, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = C.ink;
    c.beginPath();
    c.arc(x + fx - 2.3, y - 10 - bob, 1.2, 0, Math.PI * 2);
    c.arc(x + fx + 2.3, y - 10 - bob, 1.2, 0, Math.PI * 2);
    c.fill();
  }
  // Scarf in the player's colour.
  c.fillStyle = a.color;
  roundRect(c, x - 8, y - 4 - bob, 16, 4, 2);
  c.fill();
  c.fillRect(x + (back ? -5 : 3), y - 2 - bob, 4, 7);
  if (g.frozen(a)) {
    c.fillStyle = 'rgba(160,210,240,0.55)';
    c.strokeStyle = 'rgba(255,255,255,0.9)';
    c.lineWidth = 1.5;
    roundRect(c, x - 13, y - 20, 26, 30, 5);
    c.fill();
    c.stroke();
    c.strokeStyle = 'rgba(255,255,255,0.7)';
    c.beginPath();
    c.moveTo(x - 9, y - 15);
    c.lineTo(x - 4, y - 18);
    c.stroke();
  } else if (a.warm) {
    c.fillStyle = 'rgba(255,170,90,0.25)';
    c.beginPath();
    c.arc(x, y - 4, 16, 0, Math.PI * 2);
    c.fill();
  }
}

/** Name tags, timers and badges: drawn after every sprite so houses never hide them. */
function yetiOverlay(c: CanvasRenderingContext2D, g: TownGame, a: Actor, t: number, me: boolean) {
  const p = pos(a);
  const x = (p.x + 0.5) * S;
  const y = (p.y + 0.5) * S + 4;
  if (me && !a.driving && a.rank === null) {
    // A bouncing marker over your yeti.
    const by = y - 34 - Math.abs(Math.sin(t / 260)) * 4;
    c.fillStyle = '#2f7fb5';
    c.beginPath();
    c.moveTo(x - 6, by - 6);
    c.lineTo(x + 6, by - 6);
    c.lineTo(x, by + 2);
    c.closePath();
    c.fill();
  }
  if (g.frozen(a)) {
    tag(c, x, y - 30, `${Math.ceil((a.frozenUntil - g.now) / 1000)}s`, '#5aa9dc');
  } else if (a.searching) {
    const f = 1 - (a.searching.until - g.now) / (a.bot ? BOT_SEARCH_MS : SEARCH_MS);
    c.strokeStyle = 'rgba(16,34,51,0.15)';
    c.lineWidth = 3;
    c.beginPath();
    c.arc(x, y - 30, 7, 0, Math.PI * 2);
    c.stroke();
    c.strokeStyle = a.color;
    c.beginPath();
    c.arc(x, y - 30, 7, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * clamp(f, 0, 1));
    c.stroke();
  }
  if (a.rank !== null) {
    dot(c, x, y - 30, C.relic);
    c.fillStyle = '#ffffff';
    c.font = '700 9px "Saira Variable", sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(String(a.rank), x, y - 29.5);
  }
  tag(c, x, y + (a.driving ? -18 : 17), a.bot ? a.name : 'You', a.color);
}

function tag(c: CanvasRenderingContext2D, x: number, y: number, text: string, color: string) {
  c.font = '700 8.5px "Saira Variable", sans-serif';
  const tw = c.measureText(text).width + 8;
  c.fillStyle = color;
  roundRect(c, x - tw / 2, y - 5.5, tw, 11, 5.5);
  c.fill();
  c.fillStyle = '#ffffff';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillText(text, x, y + 0.3);
}

function hazardMark(c: CanvasRenderingContext2D, t: Town, i: number, mine: boolean) {
  const x = (i % W) * S;
  const y = Math.floor(i / W) * S;
  if (t.tiles[i] === Tile.ICE) {
    c.fillStyle = 'rgba(40,90,130,0.55)';
    c.beginPath();
    c.ellipse(x + S / 2, y + S / 2, 11, 8, 0.3, 0, Math.PI * 2);
    c.fill();
    c.strokeStyle = C.crack;
    c.lineWidth = 1.5;
    c.beginPath();
    for (let k = 0; k < 5; k++) {
      const a = (k / 5) * Math.PI * 2;
      c.moveTo(x + S / 2 + Math.cos(a) * 9, y + S / 2 + Math.sin(a) * 7);
      c.lineTo(x + S / 2 + Math.cos(a) * 15, y + S / 2 + Math.sin(a) * 12);
    }
    c.stroke();
  } else {
    c.fillStyle = '#ffffff';
    c.strokeStyle = '#c3d3e0';
    c.lineWidth = 1;
    c.beginPath();
    c.ellipse(x + S / 2, y + S / 2 + 4, 13, 8, 0, Math.PI, 0);
    c.fill();
    c.stroke();
  }
  // A little warning flag.
  c.strokeStyle = '#5b6b7a';
  c.lineWidth = 1.5;
  c.beginPath();
  c.moveTo(x + S - 8, y + S - 6);
  c.lineTo(x + S - 8, y + 4);
  c.stroke();
  c.fillStyle = mine ? '#e07a32' : C.danger;
  c.beginPath();
  c.moveTo(x + S - 8, y + 4);
  c.lineTo(x + S - 1, y + 7);
  c.lineTo(x + S - 8, y + 10);
  c.fill();
}

function drift(c: CanvasRenderingContext2D, i: number) {
  const x = (i % W) * S;
  const y = Math.floor(i / W) * S;
  // A snow bank across the road...
  c.fillStyle = 'rgba(40,70,100,0.18)';
  c.beginPath();
  c.ellipse(x + S / 2, y + S - 5, S / 2 + 2, 5, 0, 0, Math.PI * 2);
  c.fill();
  c.fillStyle = '#ffffff';
  c.strokeStyle = '#c3d3e0';
  c.lineWidth = 1.2;
  c.beginPath();
  c.moveTo(x - 1, y + S - 4);
  c.quadraticCurveTo(x + 3, y + 8, x + 12, y + 10);
  c.quadraticCurveTo(x + 18, y + 2, x + 25, y + 9);
  c.quadraticCurveTo(x + S + 2, y + 12, x + S + 1, y + S - 4);
  c.closePath();
  c.fill();
  c.stroke();
  // ...with a striped barrier.
  for (let k = 0; k < 4; k++) {
    c.fillStyle = k % 2 ? '#ffffff' : '#e8702a';
    c.fillRect(x + 3 + k * 6.5, y + S - 12, 6.5, 5);
  }
  c.fillStyle = '#5b6b7a';
  c.fillRect(x + 4, y + S - 7, 2, 5);
  c.fillRect(x + S - 6, y + S - 7, 2, 5);
}

// --- Snow -----------------------------------------------------------------------

interface Flake {
  x: number;
  y: number;
  r: number;
  v: number;
  ph: number;
}
const flakes: Flake[] = [];

function snow(c: CanvasRenderingContext2D, wpx: number, hpx: number, dt: number, t: number, storm: boolean) {
  const want = storm ? 420 : 120;
  while (flakes.length < want) flakes.push({ x: Math.random() * wpx, y: Math.random() * hpx, r: 0.8 + Math.random() * 2.2, v: 20 + Math.random() * 40, ph: Math.random() * 6 });
  if (flakes.length > want) flakes.length = want;
  c.fillStyle = '#ffffff';
  for (const f of flakes) {
    f.y += f.v * (storm ? 2.4 : 1) * (dt / 1000);
    f.x += (Math.sin(t / 900 + f.ph) * 12 + (storm ? 140 : 6)) * (dt / 1000);
    if (f.y > hpx) ((f.y = -4), (f.x = Math.random() * wpx));
    if (f.x > wpx) f.x = 0;
    c.globalAlpha = 0.85;
    c.beginPath();
    c.arc(f.x, f.y, f.r, 0, Math.PI * 2);
    c.fill();
  }
  c.globalAlpha = 1;
}

// --- Frame ----------------------------------------------------------------------

export function draw(c: CanvasRenderingContext2D, g: TownGame, cam: Camera, cssW: number, cssH: number, dpr: number, dt: number, t: number) {
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.fillStyle = '#dfe9f1';
  c.fillRect(0, 0, cssW, cssH);
  c.setTransform(dpr * cam.scale, 0, 0, dpr * cam.scale, dpr * cam.ox, dpr * cam.oy);
  c.imageSmoothingEnabled = true;
  c.drawImage(ground(g.town), 0, 0, W * S, H * S);

  // Map quadrant from a torn map.
  if (g.quadrant) {
    c.fillStyle = 'rgba(240,180,58,0.12)';
    c.fillRect(g.quadrant.x0 * S, g.quadrant.y0 * S, 12 * S, 12 * S);
    c.strokeStyle = 'rgba(200,144,31,0.8)';
    c.setLineDash([8, 6]);
    c.lineWidth = 2.5;
    c.strokeRect(g.quadrant.x0 * S + 2, g.quadrant.y0 * S + 2, 12 * S - 4, 12 * S - 4);
    c.setLineDash([]);
  }
  // Where you can drive.
  const targets = g.driveTargets();
  if (targets.size) {
    c.fillStyle = `rgba(47,127,181,${0.22 + Math.sin(t / 250) * 0.06})`;
    for (const i of targets) c.fillRect((i % W) * S + 2, Math.floor(i / W) * S + 2, S - 4, S - 4);
  }
  // Path preview.
  const me = g.player;
  if (me.path.length > 1 && !me.driving) {
    c.fillStyle = 'rgba(47,127,181,0.45)';
    for (const st of me.path) {
      c.beginPath();
      c.arc((st.x + 0.5) * S, (st.y + 0.5) * S, 2.5, 0, Math.PI * 2);
      c.fill();
    }
  }
  for (const i of g.publicHazards) hazardMark(c, g.town, i, false);
  for (const i of g.myHazards) if (!g.publicHazards.has(i)) hazardMark(c, g.town, i, true);
  for (const i of g.drifts) drift(c, i);

  // Everything with height, back to front.
  type Spr = { y: number; draw: () => void };
  const sprites: Spr[] = [];
  for (const b of g.town.buildings) sprites.push({ y: (b.y + b.h) * S, draw: () => building(c, g, b, t) });
  for (const v of g.villagers) sprites.push({ y: (pos(v).y + 0.5) * S + 6, draw: () => villager(c, v, t) });
  for (const k of g.cars) {
    const p = pos(k);
    sprites.push({ y: (p.y + 0.5) * S, draw: () => car(c, k, (p.x + 0.5) * S, (p.y + 0.5) * S, t) });
  }
  for (const a of [...g.bots, me]) sprites.push({ y: (pos(a).y + 0.5) * S + 5 + (a === me ? 0.1 : 0), draw: () => yeti(c, g, a, t, a === me) });
  sprites.sort((a, b) => a.y - b.y);
  for (const s of sprites) s.draw();
  for (const a of [...g.bots, me]) yetiOverlay(c, g, a, t, a === me);

  // Speech bubble.
  if (g.bubble) {
    const v = g.villagers[g.bubble.villager];
    if (v) {
      const p = pos(v);
      bubble(c, (p.x + 0.5) * S, (p.y + 0.5) * S - 22, g.bubble.text.replace(/^[^:]+: /, ''));
    }
  }

  // Screen-space weather.
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  snow(c, cssW, cssH, dt, t, g.blizzard.active);
  if (g.blizzard.active) {
    const grad = c.createRadialGradient(cssW / 2, cssH / 2, Math.min(cssW, cssH) * 0.25, cssW / 2, cssH / 2, Math.max(cssW, cssH) * 0.75);
    grad.addColorStop(0, 'rgba(255,255,255,0)');
    grad.addColorStop(1, 'rgba(236,244,250,0.85)');
    c.fillStyle = grad;
    c.fillRect(0, 0, cssW, cssH);
  }
}

function bubble(c: CanvasRenderingContext2D, x: number, y: number, text: string) {
  c.font = '600 9px "Saira Variable", sans-serif';
  const maxW = 150;
  const words = text.replace(/^"|"$/g, '').split(' ');
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    const tryLine = line ? `${line} ${w}` : w;
    if (c.measureText(tryLine).width > maxW && line) {
      lines.push(line);
      line = w;
    } else line = tryLine;
  }
  if (line) lines.push(line);
  const bw = Math.min(maxW, Math.max(...lines.map((l) => c.measureText(l).width))) + 14;
  const bh = lines.length * 11 + 9;
  const bx = clamp(x - bw / 2, 4, W * S - bw - 4);
  const by = Math.max(4, y - bh);
  c.fillStyle = 'rgba(16,34,51,0.15)';
  roundRect(c, bx + 1, by + 2, bw, bh, 7);
  c.fill();
  c.fillStyle = '#ffffff';
  roundRect(c, bx, by, bw, bh, 7);
  c.fill();
  c.beginPath();
  c.moveTo(x - 4, by + bh - 0.5);
  c.lineTo(x, by + bh + 6);
  c.lineTo(x + 4, by + bh - 0.5);
  c.fill();
  c.fillStyle = C.ink;
  c.textAlign = 'left';
  c.textBaseline = 'top';
  lines.forEach((l, i) => c.fillText(l, bx + 7, by + 5 + i * 11));
}
