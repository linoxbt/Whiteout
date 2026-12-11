/**
 * Procedural textures for the 3D town, painted on canvases at load: the snow ground
 * with its streets, house siding and shingles, glowing windows and shop signs.
 * Nothing is downloaded, so the town works offline and under a strict CSP.
 */
import * as THREE from 'three';
import { H, Tile, W, idx, type Town } from '../town/world';

function canvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return { c, g: c.getContext('2d')! };
}

function hash(n: number) {
  let x = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

function tex(c: HTMLCanvasElement, srgb = true, repeat = false) {
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.needsUpdate = true;
  return t;
}

/** The town's ground: snow, ploughed streets with tyre tracks, kerbs, and a frozen lake bed. */
export function groundTextures(t: Town) {
  const P = 96; // pixels per tile
  const { c, g } = canvas(W * P, H * P);
  const { c: rc, g: rg } = canvas(W * P, H * P); // roughness
  // Snow with soft drifts.
  g.fillStyle = '#eef3f8';
  g.fillRect(0, 0, c.width, c.height);
  rg.fillStyle = '#e0e0e0';
  rg.fillRect(0, 0, rc.width, rc.height);
  for (let i = 0; i < 2600; i++) {
    const x = hash(i * 3) * c.width;
    const y = hash(i * 7 + 1) * c.height;
    const r = 10 + hash(i * 11) * 60;
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    const shade = hash(i * 13) > 0.5;
    grad.addColorStop(0, shade ? 'rgba(206,218,234,0.35)' : 'rgba(255,255,255,0.55)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  }
  // Sparkle.
  for (let i = 0; i < 9000; i++) {
    g.fillStyle = `rgba(255,255,255,${0.4 + hash(i * 17) * 0.6})`;
    g.fillRect(hash(i * 19) * c.width, hash(i * 23) * c.height, 1.5, 1.5);
  }
  const road = (x: number, y: number) => x >= 0 && y >= 0 && x < W && y < H && t.tiles[idx(x, y)] === Tile.ROAD;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const v = t.tiles[idx(x, y)];
      const px = x * P;
      const py = y * P;
      if (v === Tile.ROAD) {
        // Wet dark asphalt, packed snow at the edges.
        g.fillStyle = '#5b6878';
        g.fillRect(px, py, P, P);
        rg.fillStyle = '#5a5a5a';
        rg.fillRect(px, py, P, P);
        for (let k = 0; k < 140; k++) {
          const n = idx(x, y) * 200 + k;
          g.fillStyle = hash(n) > 0.5 ? 'rgba(255,255,255,0.06)' : 'rgba(20,30,45,0.08)';
          g.fillRect(px + hash(n * 3) * P, py + hash(n * 5) * P, 2 + hash(n * 7) * 5, 2);
        }
      } else if (v === Tile.ICE) {
        g.fillStyle = '#c4d8e6';
        g.fillRect(px, py, P, P);
      }
    }
  // Tyre tracks, slush at the kerbs, lane markings.
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      if (!road(x, y)) continue;
      const px = x * P;
      const py = y * P;
      const h = road(x - 1, y) || road(x + 1, y);
      const v = road(x, y - 1) || road(x, y + 1);
      g.fillStyle = 'rgba(40,52,66,0.35)';
      if (h && !v) for (const o of [0.28, 0.4, 0.6, 0.72]) g.fillRect(px, py + P * o, P, 3);
      if (v && !h) for (const o of [0.28, 0.4, 0.6, 0.72]) g.fillRect(px + P * o, py, 3, P);
      // Snow banks where the road meets snow.
      const bank = (x0: number, y0: number, w: number, hh: number) => {
        const grad = g.createLinearGradient(x0, y0, x0 + (w > hh ? 0 : w), y0 + (w > hh ? hh : 0));
        grad.addColorStop(0, 'rgba(236,242,248,0.95)');
        grad.addColorStop(1, 'rgba(236,242,248,0)');
        g.fillStyle = grad;
        g.fillRect(x0, y0, w, hh);
      };
      if (!road(x, y - 1)) bank(px, py, P, 14);
      if (!road(x, y + 1)) {
        const grad = g.createLinearGradient(0, py + P, 0, py + P - 14);
        grad.addColorStop(0, 'rgba(236,242,248,0.95)');
        grad.addColorStop(1, 'rgba(236,242,248,0)');
        g.fillStyle = grad;
        g.fillRect(px, py + P - 14, P, 14);
      }
      if (!road(x - 1, y)) bank(px, py, 14, P);
      if (!road(x + 1, y)) {
        const grad = g.createLinearGradient(px + P, 0, px + P - 14, 0);
        grad.addColorStop(0, 'rgba(236,242,248,0.95)');
        grad.addColorStop(1, 'rgba(236,242,248,0)');
        g.fillStyle = grad;
        g.fillRect(px + P - 14, py, 14, P);
      }
      g.fillStyle = 'rgba(244,214,120,0.75)';
      if (h && !v) g.fillRect(px + 12, py + P / 2 - 2, P / 2 - 6, 4);
      if (v && !h) g.fillRect(px + P / 2 - 2, py + 12, 4, P / 2 - 6);
      // Crossings get zebra stripes on the approach.
      if (h && v) {
        g.fillStyle = 'rgba(240,244,248,0.55)';
        for (let k = 0; k < 6; k++) g.fillRect(px + 8 + k * 14, py + 4, 7, 10);
      }
    }
  // Footpaths: trodden trails from every door to the street.
  g.strokeStyle = 'rgba(190,204,222,0.55)';
  g.lineWidth = P * 0.28;
  g.lineCap = 'round';
  for (const b of t.buildings) {
    const dx = (b.door.x + 0.5) * P;
    const dy = (b.door.y + 0.5) * P;
    const cx = (b.x + 1) * P;
    const cy = (b.y + 1) * P;
    g.beginPath();
    g.moveTo(cx + (dx - cx) * 0.55, cy + (dy - cy) * 0.55);
    g.lineTo(dx, dy);
    g.stroke();
  }
  return { map: tex(c, true), roughness: tex(rc, false) };
}

/** A pale lake surface with cracks and wind-swept snow streaks. */
export function iceTexture() {
  const S = 1024;
  const { c, g } = canvas(S, S);
  const grad = g.createRadialGradient(S / 2, S / 2, S * 0.1, S / 2, S / 2, S * 0.7);
  grad.addColorStop(0, '#9fc6de');
  grad.addColorStop(1, '#c9e1ee');
  g.fillStyle = grad;
  g.fillRect(0, 0, S, S);
  g.strokeStyle = 'rgba(255,255,255,0.55)';
  for (let i = 0; i < 60; i++) {
    g.lineWidth = 1 + hash(i) * 2;
    let x = hash(i * 3) * S;
    let y = hash(i * 5) * S;
    g.beginPath();
    g.moveTo(x, y);
    for (let k = 0; k < 6; k++) {
      x += (hash(i * 31 + k) - 0.5) * 120;
      y += (hash(i * 37 + k) - 0.5) * 120;
      g.lineTo(x, y);
    }
    g.stroke();
  }
  for (let i = 0; i < 40; i++) {
    g.fillStyle = 'rgba(255,255,255,0.18)';
    g.save();
    g.translate(hash(i * 41) * S, hash(i * 43) * S);
    g.rotate(-0.4);
    g.fillRect(0, 0, 160 + hash(i) * 200, 6 + hash(i * 2) * 10);
    g.restore();
  }
  return tex(c);
}

/** Horizontal clapboard siding in greyscale, tinted by each house's material colour. */
export function sidingTexture() {
  const { c, g } = canvas(256, 256);
  g.fillStyle = '#f2f2f2';
  g.fillRect(0, 0, 256, 256);
  for (let y = 0; y < 256; y += 21) {
    const grad = g.createLinearGradient(0, y, 0, y + 21);
    grad.addColorStop(0, '#ffffff');
    grad.addColorStop(0.85, '#e4e4e4');
    grad.addColorStop(1, '#b9b9b9');
    g.fillStyle = grad;
    g.fillRect(0, y, 256, 21);
  }
  for (let i = 0; i < 300; i++) {
    g.fillStyle = `rgba(0,0,0,${hash(i) * 0.05})`;
    g.fillRect(hash(i * 3) * 256, hash(i * 5) * 256, 20 + hash(i * 7) * 60, 1);
  }
  return tex(c, true, true);
}

/** Roof shingles. */
export function shingleTexture() {
  const { c, g } = canvas(256, 256);
  g.fillStyle = '#d8d8d8';
  g.fillRect(0, 0, 256, 256);
  for (let row = 0; row < 16; row++) {
    const y = row * 16;
    const off = row % 2 ? 0 : 16;
    for (let x = -32; x < 256; x += 32) {
      const n = row * 40 + x;
      const v = 200 + Math.floor(hash(n) * 40);
      g.fillStyle = `rgb(${v},${v},${v})`;
      g.fillRect(x + off + 1, y + 1, 30, 14);
      g.fillStyle = 'rgba(0,0,0,0.25)';
      g.fillRect(x + off + 1, y + 13, 30, 2);
    }
  }
  return tex(c, true, true);
}

/** A window: warm light behind curtains, or dark glass once searched. */
export function windowTexture(lit: boolean) {
  const { c, g } = canvas(128, 160);
  g.fillStyle = '#e9e2d6';
  g.fillRect(0, 0, 128, 160);
  const x0 = 12;
  const y0 = 12;
  const w = 104;
  const h = 136;
  if (lit) {
    const grad = g.createRadialGradient(64, 90, 10, 64, 90, 110);
    grad.addColorStop(0, '#fff1c4');
    grad.addColorStop(0.6, '#ffc66b');
    grad.addColorStop(1, '#e88f3a');
    g.fillStyle = grad;
  } else {
    const grad = g.createLinearGradient(0, y0, 0, y0 + h);
    grad.addColorStop(0, '#3a4d66');
    grad.addColorStop(1, '#1d2838');
    g.fillStyle = grad;
  }
  g.fillRect(x0, y0, w, h);
  if (lit) {
    // Curtains.
    g.fillStyle = 'rgba(176,64,52,0.55)';
    g.fillRect(x0, y0, 22, h);
    g.fillRect(x0 + w - 22, y0, 22, h);
  } else {
    g.fillStyle = 'rgba(255,255,255,0.12)';
    g.beginPath();
    g.moveTo(x0 + 10, y0 + h);
    g.lineTo(x0 + 50, y0);
    g.lineTo(x0 + 70, y0);
    g.lineTo(x0 + 30, y0 + h);
    g.fill();
  }
  // Mullions and frame.
  g.fillStyle = '#efe8dc';
  g.fillRect(x0 + w / 2 - 4, y0, 8, h);
  g.fillRect(x0, y0 + h / 2 - 4, w, 8);
  // Snow on the sill.
  g.fillStyle = '#ffffff';
  g.fillRect(4, 146, 120, 10);
  return tex(c);
}

/** A neon-lit shop sign. */
export function signTexture(text: string, bg: string, fg = '#fff6df') {
  const { c, g } = canvas(512, 128);
  g.fillStyle = bg;
  g.beginPath();
  g.roundRect(6, 6, 500, 116, 22);
  g.fill();
  g.strokeStyle = 'rgba(255,255,255,0.65)';
  g.lineWidth = 5;
  g.stroke();
  g.font = '700 64px "Saira Variable", "Arial Narrow", sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.shadowColor = fg;
  g.shadowBlur = 18;
  g.fillStyle = fg;
  g.fillText(text, 256, 68);
  return tex(c);
}

/** Red-and-white striped awning or barrier. */
export function stripeTexture(a: string, b: string, n = 8) {
  const { c, g } = canvas(256, 64);
  for (let i = 0; i < n; i++) {
    g.fillStyle = i % 2 ? b : a;
    g.fillRect((i * 256) / n, 0, 256 / n + 1, 64);
  }
  return tex(c);
}

/** Soft round glow, for lamp light on the snow and for snowflakes. */
export function glowTexture(inner = 'rgba(255,214,150,1)', outer = 'rgba(255,214,150,0)') {
  const { c, g } = canvas(128, 128);
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, inner);
  grad.addColorStop(1, outer);
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  return tex(c);
}

/** Cracked thin ice, for hazards that have been found. */
export function crackTexture() {
  const { c, g } = canvas(256, 256);
  const grad = g.createRadialGradient(128, 128, 10, 128, 128, 120);
  grad.addColorStop(0, 'rgba(18,42,66,0.95)');
  grad.addColorStop(0.45, 'rgba(40,84,120,0.7)');
  grad.addColorStop(1, 'rgba(40,84,120,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 256, 256);
  g.strokeStyle = 'rgba(235,246,255,0.9)';
  g.lineWidth = 3;
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2 + hash(i) * 0.4;
    g.beginPath();
    g.moveTo(128 + Math.cos(a) * 40, 128 + Math.sin(a) * 40);
    g.lineTo(128 + Math.cos(a + 0.2) * 80, 128 + Math.sin(a + 0.2) * 80);
    g.lineTo(128 + Math.cos(a - 0.1) * 118, 128 + Math.sin(a - 0.1) * 118);
    g.stroke();
  }
  return tex(c);
}

/** A footprint (or tyre mark) decal. */
export function printTexture() {
  const { c, g } = canvas(64, 64);
  g.fillStyle = 'rgba(120,140,170,0.55)';
  g.beginPath();
  g.ellipse(20, 32, 9, 15, 0, 0, Math.PI * 2);
  g.ellipse(44, 32, 9, 15, 0, 0, Math.PI * 2);
  g.fill();
  return tex(c);
}

/** The door seal: a ring of runes with a keyhole, drawn in white for tinting. */
export function sealTexture() {
  const S = 256;
  const { c, g } = canvas(S, S);
  g.clearRect(0, 0, S, S);
  g.translate(S / 2, S / 2);
  const glow = g.createRadialGradient(0, 0, 10, 0, 0, 124);
  glow.addColorStop(0, 'rgba(255,255,255,0.35)');
  glow.addColorStop(0.6, 'rgba(255,255,255,0.12)');
  glow.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = glow;
  g.fillRect(-S / 2, -S / 2, S, S);
  g.strokeStyle = '#ffffff';
  g.lineWidth = 7;
  g.beginPath();
  g.arc(0, 0, 92, 0, Math.PI * 2);
  g.stroke();
  g.lineWidth = 3;
  g.beginPath();
  g.arc(0, 0, 70, 0, Math.PI * 2);
  g.stroke();
  // Runes between the rings.
  for (let i = 0; i < 12; i++) {
    g.save();
    g.rotate((i / 12) * Math.PI * 2);
    g.lineWidth = 4;
    g.beginPath();
    const k = i % 3;
    if (k === 0) {
      g.moveTo(-6, -86);
      g.lineTo(0, -76);
      g.lineTo(6, -86);
    } else if (k === 1) {
      g.moveTo(0, -88);
      g.lineTo(0, -74);
      g.moveTo(-5, -81);
      g.lineTo(5, -81);
    } else {
      g.arc(0, -81, 5, 0, Math.PI * 2);
    }
    g.stroke();
    g.restore();
  }
  // Keyhole.
  g.fillStyle = '#ffffff';
  g.beginPath();
  g.arc(0, -12, 18, 0, Math.PI * 2);
  g.fill();
  g.beginPath();
  g.moveTo(-11, -4);
  g.lineTo(11, -4);
  g.lineTo(16, 36);
  g.lineTo(-16, 36);
  g.closePath();
  g.fill();
  return tex(c);
}

/** Snow with a street grid: packed lanes along the south and east of every lot. */
export function laneTexture(cells: number, px = 48) {
  const S = cells * px;
  const { c, g } = canvas(S, S);
  g.fillStyle = '#f4f7fb';
  g.fillRect(0, 0, S, S);
  for (let i = 0; i < 2600; i++) {
    g.fillStyle = `rgba(150,170,200,${hash(i) * 0.06})`;
    const r = 2 + hash(i * 3) * 10;
    g.beginPath();
    g.arc(hash(i * 5) * S, hash(i * 7) * S, r, 0, Math.PI * 2);
    g.fill();
  }
  // Lanes: a strip on the east side and south side of every cell (canvas y grows south).
  const lane = px * 0.42;
  g.fillStyle = 'rgba(196,208,226,0.32)';
  for (let k = 0; k < cells; k++) {
    g.fillRect(k * px + px - lane, 0, lane, S);
    g.fillRect(0, k * px + px - lane, S, lane);
  }
  // Wheel ruts and footprints in the lanes.
  g.strokeStyle = 'rgba(130,150,180,0.16)';
  g.lineWidth = 2;
  for (let k = 0; k < cells; k++) {
    for (const o of [0.3, 0.7]) {
      g.beginPath();
      g.moveTo(k * px + px - lane + lane * o, 0);
      g.lineTo(k * px + px - lane + lane * o, S);
      g.stroke();
      g.beginPath();
      g.moveTo(0, k * px + px - lane + lane * o);
      g.lineTo(S, k * px + px - lane + lane * o);
      g.stroke();
    }
  }
  const t = tex(c);
  t.anisotropy = 4;
  return t;
}
