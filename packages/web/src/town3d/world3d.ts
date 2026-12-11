/**
 * Builds the static 3D town from the generated map: snow ground and streets,
 * houses with gable roofs under snow, the café, store and garage, street lamps,
 * the frozen lake, pine forest, and mountains on the horizon.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { H, ROAD_LINES, Tile, W, idx, inside, rng, type Building, type RoofColor, type Town } from '../town/world';
import { glowTexture, groundTextures, iceTexture, shingleTexture, sidingTexture, signTexture, stripeTexture, windowTexture } from './textures';

/** Tile (x, y) centre in world units: one tile = one unit, town centred on the origin. */
export const wx = (x: number) => x + 0.5 - W / 2;
export const wz = (y: number) => y + 0.5 - H / 2;

export const ROOF_HEX: Record<RoofColor, string> = {
  red: '#b8352a',
  blue: '#2f62a8',
  green: '#2f8a4e',
  yellow: '#e0a526',
  purple: '#7550a8',
  teal: '#1f8f91',
};
const WALLS = ['#efe6d6', '#e4e8ec', '#dccdb4', '#c7ae8e', '#e9dfd0', '#d6dde4'];

export interface BuildingView {
  id: number;
  group: THREE.Group;
  windows: THREE.Mesh;
  center: THREE.Vector3;
  top: number;
  chimney: THREE.Vector3 | null;
  /** Body width (along the door wall) and depth in tile units, and the turn toward the door. */
  bw: number;
  bd: number;
  face: number;
}

export interface WorldOptions {
  /** Street lamps (the open world places its own, knockable ones). */
  lamps?: boolean;
  /** Put each door right in front of its door tile. */
  alignDoors?: boolean;
}

export interface WorldView {
  root: THREE.Group;
  buildings: BuildingView[];
  pickables: THREE.Object3D[];
  ground: THREE.Mesh;
  lampLights: THREE.InstancedMesh;
  lampGlows: THREE.InstancedMesh;
  windowLit: THREE.MeshStandardMaterial;
  windowDark: THREE.MeshStandardMaterial;
  setSearched(id: number): void;
  dispose(): void;
}

const disposables: Array<{ dispose(): void }> = [];
function track<T extends { dispose(): void }>(x: T): T {
  disposables.push(x);
  return x;
}

function std(params: THREE.MeshStandardMaterialParameters) {
  return track(new THREE.MeshStandardMaterial(params));
}

/** Scale a geometry's UVs so a repeating texture keeps a constant size. */
function uvScale(g: THREE.BufferGeometry, su: number, sv: number) {
  const uv = g.getAttribute('uv') as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * su, uv.getY(i) * sv);
  return g;
}

function colorize(g: THREE.BufferGeometry, hex: string) {
  const c = new THREE.Color(hex);
  const n = g.getAttribute('position').count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) arr.set([c.r, c.g, c.b], i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

/** A low-poly pine with snow on its boughs, as one vertex-coloured geometry. */
function pineGeometry() {
  const parts: THREE.BufferGeometry[] = [];
  const trunk = new THREE.CylinderGeometry(0.05, 0.07, 0.3, 6).translate(0, 0.15, 0);
  parts.push(colorize(trunk.toNonIndexed(), '#5a3e2b'));
  const tiers: Array<[number, number, number]> = [
    [0.42, 0.5, 0.3],
    [0.33, 0.45, 0.6],
    [0.22, 0.4, 0.88],
  ];
  tiers.forEach(([r, h, y], i) => {
    const cone = new THREE.ConeGeometry(r, h, 7).translate(0, y + h / 2, 0);
    parts.push(colorize(cone.toNonIndexed(), i % 2 ? '#2c5a49' : '#2f6450'));
    const cap = new THREE.ConeGeometry(r * 0.72, h * 0.55, 7).translate(0, y + h * 0.72, 0);
    parts.push(colorize(cap.toNonIndexed(), '#f4f8fc'));
  });
  const g = mergeGeometries(parts)!;
  g.computeVertexNormals();
  return g;
}

function mountainGeometry(r: number, h: number, seed: number) {
  const g = new THREE.ConeGeometry(r, h, 9, 5).toNonIndexed();
  const pos = g.getAttribute('position') as THREE.BufferAttribute;
  const rr = rng(seed);
  const jitter = new Map<string, [number, number, number]>();
  for (let i = 0; i < pos.count; i++) {
    const key = `${pos.getX(i).toFixed(3)},${pos.getY(i).toFixed(3)},${pos.getZ(i).toFixed(3)}`;
    if (!jitter.has(key)) jitter.set(key, [(rr.next() - 0.5) * r * 0.18, (rr.next() - 0.5) * h * 0.08, (rr.next() - 0.5) * r * 0.18]);
    const [jx, jy, jz] = jitter.get(key)!;
    if (pos.getY(i) < h / 2 - 0.01) pos.setXYZ(i, pos.getX(i) + jx, pos.getY(i) + jy, pos.getZ(i) + jz);
  }
  g.translate(0, h / 2, 0);
  const colors = new Float32Array(pos.count * 3);
  const rock = new THREE.Color('#56657a');
  const snow = new THREE.Color('#f1f5fa');
  for (let i = 0; i < pos.count; i += 3) {
    const y = (pos.getY(i) + pos.getY(i + 1) + pos.getY(i + 2)) / 3;
    const c = y > h * 0.42 + Math.sin(i) * h * 0.06 ? snow : rock;
    for (let k = 0; k < 3; k++) colors.set([c.r, c.g, c.b], (i + k) * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  g.computeVertexNormals();
  return g;
}

export function buildWorld(town: Town, quality: 'high' | 'low', opts: WorldOptions = {}): WorldView {
  disposables.length = 0;
  const root = new THREE.Group();
  const r = rng(town.seed ^ 0xa11ce);

  // --- Ground -------------------------------------------------------------------
  const { map, roughness } = groundTextures(town);
  track(map);
  track(roughness);
  const ground = new THREE.Mesh(
    track(new THREE.PlaneGeometry(W, H)).rotateX(-Math.PI / 2),
    std({ map, roughnessMap: roughness, roughness: 1, metalness: 0 }),
  );
  ground.receiveShadow = true;
  ground.name = 'ground';
  root.add(ground);

  // Snowfields beyond town, fading into fog.
  const outer = new THREE.Mesh(
    track(new THREE.RingGeometry(Math.SQRT2 * 0, 260, 64, 1)).rotateX(-Math.PI / 2),
    std({ color: '#e9eff6', roughness: 1 }),
  );
  outer.position.y = -0.02;
  outer.receiveShadow = true;
  root.add(outer);
  // Roads leading out of town.
  const asphalt = std({ color: '#5b6878', roughness: 0.55 });
  for (const line of ROAD_LINES) {
    for (const [dx, dz, rot] of [
      [-1, 0, 0],
      [1, 0, 0],
      [0, -1, 1],
      [0, 1, 1],
    ] as const) {
      const len = 70;
      const g = track(new THREE.PlaneGeometry(rot ? 1 : len, rot ? len : 1)).rotateX(-Math.PI / 2);
      const m = new THREE.Mesh(g, asphalt);
      m.position.set(dx ? dx * (W / 2 + len / 2) : wx(line), -0.01, dz ? dz * (H / 2 + len / 2) : wz(line));
      m.receiveShadow = true;
      root.add(m);
    }
  }

  // --- Frozen lake ----------------------------------------------------------------
  const ice: number[] = [];
  for (let i = 0; i < W * H; i++) if (town.tiles[i] === Tile.ICE) ice.push(i);
  if (ice.length) {
    const xs = ice.map((i) => i % W);
    const ys = ice.map((i) => Math.floor(i / W));
    const x0 = Math.min(...xs);
    const x1 = Math.max(...xs);
    const y0 = Math.min(...ys);
    const y1 = Math.max(...ys);
    const shape = new THREE.Shape();
    const w = x1 - x0 + 1;
    const h = y1 - y0 + 1;
    const rr = 0.9;
    shape.moveTo(rr, 0);
    shape.lineTo(w - rr, 0);
    shape.quadraticCurveTo(w, 0, w, rr);
    shape.lineTo(w, h - rr);
    shape.quadraticCurveTo(w, h, w - rr, h);
    shape.lineTo(rr, h);
    shape.quadraticCurveTo(0, h, 0, h - rr);
    shape.lineTo(0, rr);
    shape.quadraticCurveTo(0, 0, rr, 0);
    const lg = track(new THREE.ShapeGeometry(shape, 12));
    lg.rotateX(Math.PI / 2);
    const uv = lg.getAttribute('uv') as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) / w, uv.getY(i) / h);
    const lake = new THREE.Mesh(
      lg,
      track(
        new THREE.MeshPhysicalMaterial({
          map: track(iceTexture()),
          roughness: 0.12,
          metalness: 0,
          clearcoat: 1,
          clearcoatRoughness: 0.08,
          color: '#e6f2fa',
        }),
      ),
    );
    lake.position.set(x0 - W / 2, 0.012, y0 - H / 2);
    lake.receiveShadow = true;
    root.add(lake);
    // A snowy rim.
    const rim = new THREE.Mesh(
      track(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(shape.getPoints(40).map((p) => new THREE.Vector3(p.x, 0, p.y)), true), 80, 0.12, 6, true)),
      std({ color: '#f6f9fc', roughness: 0.95 }),
    );
    rim.position.copy(lake.position);
    rim.scale.y = 0.45;
    rim.receiveShadow = true;
    rim.castShadow = true;
    root.add(rim);
  }

  // --- Buildings --------------------------------------------------------------------
  const siding = track(sidingTexture());
  const shingles = track(shingleTexture());
  const windowLit = std({ map: track(windowTexture(true)), emissive: '#ffffff', emissiveMap: track(windowTexture(true)), emissiveIntensity: 1.6, roughness: 0.4 });
  const windowDark = std({ map: track(windowTexture(false)), roughness: 0.2, metalness: 0.1 });
  const snowMat = std({ color: '#f7fafd', roughness: 0.9 });
  const trimMat = std({ color: '#f3efe8', roughness: 0.8 });
  const doorMat = std({ color: '#6b4530', roughness: 0.7 });
  const brick = std({ color: '#8a5b48', roughness: 0.9 });
  const lampBulb = std({ color: '#fff3d6', emissive: '#ffcf86', emissiveIntensity: 2 });
  const roofMats = new Map<string, THREE.MeshStandardMaterial>();
  const roofMat = (hex: string) => {
    if (!roofMats.has(hex)) roofMats.set(hex, std({ color: hex, map: shingles, roughness: 0.75 }));
    return roofMats.get(hex)!;
  };
  const wallMats = new Map<string, THREE.MeshStandardMaterial>();
  const wallMat = (hex: string) => {
    if (!wallMats.has(hex)) wallMats.set(hex, std({ color: hex, map: siding, roughness: 0.85 }));
    return wallMats.get(hex)!;
  };

  const views: BuildingView[] = [];
  const pickables: THREE.Object3D[] = [];
  for (const b of town.buildings) {
    const v = buildBuilding(b, r, { wallMat, roofMat, windowLit, snowMat, trimMat, doorMat, brick, lampBulb, track, alignDoors: !!opts.alignDoors });
    root.add(v.group);
    views.push(v);
    v.group.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) {
        o.userData.building = b.id;
        pickables.push(o);
      }
    });
  }

  // --- Street lamps ----------------------------------------------------------------
  const lampSpots: THREE.Vector3[] = [];
  const free = (x: number, y: number) => inside(x, y) && (town.tiles[idx(x, y)] === Tile.SNOW || town.tiles[idx(x, y)] === Tile.FOREST);
  for (const line of ROAD_LINES) {
    for (let k = 1; k < W; k += 4) {
      if (ROAD_LINES.some((l) => Math.abs(l - k) <= 1)) continue;
      const side = (k >> 2) % 2 ? 1 : -1;
      // Horizontal street: lamp above or below; vertical: left or right.
      for (const [tx, ty, ox, oz] of [
        [k, line + side, 0, -side * 0.42],
        [line + side, k, -side * 0.42, 0],
      ] as const) {
        if (!free(tx, ty)) continue;
        lampSpots.push(new THREE.Vector3(wx(tx) + ox, 0, wz(ty) + oz));
      }
    }
  }
  const poleGeo = track(
    mergeGeometries([
      new THREE.CylinderGeometry(0.03, 0.045, 1.25, 6).translate(0, 0.625, 0),
      new THREE.CylinderGeometry(0.07, 0.09, 0.08, 6).translate(0, 0.04, 0),
      new THREE.BoxGeometry(0.05, 0.12, 0.05).translate(0, 1.31, 0),
    ])!,
  );
  const poles = new THREE.InstancedMesh(poleGeo, std({ color: '#2a3442', roughness: 0.5, metalness: 0.6 }), lampSpots.length);
  const lampLights = new THREE.InstancedMesh(track(new THREE.SphereGeometry(0.085, 10, 8)), lampBulb, lampSpots.length);
  const lampGlows = new THREE.InstancedMesh(
    track(new THREE.PlaneGeometry(2.1, 2.1)).rotateX(-Math.PI / 2),
    track(new THREE.MeshBasicMaterial({ map: track(glowTexture('rgba(255,200,130,0.45)', 'rgba(255,200,130,0)')), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })),
    lampSpots.length,
  );
  const m4 = new THREE.Matrix4();
  lampSpots.forEach((p, i) => {
    poles.setMatrixAt(i, m4.makeTranslation(p.x, 0, p.z));
    lampLights.setMatrixAt(i, m4.makeTranslation(p.x, 1.4, p.z));
    lampGlows.setMatrixAt(i, m4.makeTranslation(p.x, 0.02, p.z));
  });
  poles.castShadow = true;
  lampGlows.renderOrder = 2;
  if (opts.lamps !== false) root.add(poles, lampLights, lampGlows);

  // --- Pines: the town's forest tiles, and woods all around ------------------------------
  const pines: THREE.Matrix4[] = [];
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const addPine = (x: number, z: number, s: number) => {
    q.setFromAxisAngle(up, r.next() * Math.PI * 2);
    pines.push(new THREE.Matrix4().compose(new THREE.Vector3(x, 0, z), q, new THREE.Vector3(s, s * (0.9 + r.next() * 0.35), s)));
  };
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      if (town.tiles[idx(x, y)] !== Tile.FOREST) continue;
      const n = 1 + Math.floor(r.next() * 2.2);
      for (let k = 0; k < n; k++) addPine(wx(x) + (r.next() - 0.5) * 0.7, wz(y) + (r.next() - 0.5) * 0.7, 0.8 + r.next() * 0.5);
    }
  const roadOut = (x: number, z: number) => ROAD_LINES.some((l) => Math.abs(x - wx(l)) < 1.2 || Math.abs(z - wz(l)) < 1.2);
  const ringCount = quality === 'high' ? 1400 : 650;
  for (let i = 0; i < ringCount; i++) {
    const a = r.next() * Math.PI * 2;
    const d = 13.5 + Math.pow(r.next(), 0.7) * 30;
    const x = Math.cos(a) * d;
    const z = Math.sin(a) * d;
    if (Math.abs(x) < W / 2 + 0.8 && Math.abs(z) < H / 2 + 0.8) continue;
    if (roadOut(x, z)) continue;
    addPine(x, z, 0.9 + r.next() * 0.9);
  }
  const pineMesh = new THREE.InstancedMesh(track(pineGeometry()), std({ vertexColors: true, roughness: 0.9, flatShading: true }), pines.length);
  pines.forEach((m, i) => pineMesh.setMatrixAt(i, m));
  pineMesh.castShadow = true;
  pineMesh.receiveShadow = true;
  root.add(pineMesh);

  // --- Mountains -----------------------------------------------------------------------
  const mountMat = std({ vertexColors: true, roughness: 1, flatShading: true });
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2 + r.next() * 0.3;
    const d = 70 + r.next() * 40;
    const h = 14 + r.next() * 22;
    const m = new THREE.Mesh(track(mountainGeometry(h * 1.1, h, town.seed + i)), mountMat);
    m.position.set(Math.cos(a) * d, -1, Math.sin(a) * d);
    root.add(m);
  }

  return {
    root,
    buildings: views,
    pickables,
    ground,
    lampLights,
    lampGlows,
    windowLit,
    windowDark,
    setSearched(id: number) {
      const v = views[id];
      if (v && v.windows.material !== windowDark && town.buildings[id]?.kind === 'house') v.windows.material = windowDark;
    },
    dispose() {
      for (const d of disposables.splice(0)) d.dispose();
    },
  };
}

interface Kit {
  wallMat(hex: string): THREE.Material;
  roofMat(hex: string): THREE.Material;
  windowLit: THREE.Material;
  snowMat: THREE.Material;
  trimMat: THREE.Material;
  doorMat: THREE.Material;
  brick: THREE.Material;
  lampBulb: THREE.Material;
  alignDoors: boolean;
  track<T extends { dispose(): void }>(x: T): T;
}

/** A gable roof (ridge along X) with snow on the upper slopes; returns [roof, snow] geometries. */
function gableRoof(len: number, depth: number, rise: number, overhang: number) {
  const half = depth / 2 + overhang;
  const slope = Math.hypot(half, rise);
  const ang = Math.atan2(rise, half);
  const t = 0.06;
  const roofParts: THREE.BufferGeometry[] = [];
  const snowParts: THREE.BufferGeometry[] = [];
  for (const s of [-1, 1]) {
    const slab = uvScale(new THREE.BoxGeometry(len + overhang * 2, t, slope), (len + overhang * 2) * 1.6, slope * 1.6);
    slab.rotateX(s * ang);
    slab.translate(0, rise / 2, (s * half) / 2);
    roofParts.push(slab);
    const snowLen = slope * 0.42;
    const snow = new THREE.BoxGeometry(len + overhang * 2 + 0.02, 0.07, snowLen);
    snow.translate(0, t / 2 + 0.03, -s * (slope / 2 - snowLen / 2));
    snow.rotateX(s * ang);
    snow.translate(0, rise / 2, (s * half) / 2);
    snowParts.push(snow);
  }
  // Ridge cap of snow.
  snowParts.push(new THREE.CylinderGeometry(0.07, 0.07, len + overhang * 2 + 0.02, 8).rotateZ(Math.PI / 2).translate(0, rise + 0.03, 0));
  return { roof: mergeGeometries(roofParts)!, snow: mergeGeometries(snowParts)! };
}

function gableWalls(len: number, depth: number, rise: number) {
  // Two triangles closing the roof ends.
  const g = new THREE.BufferGeometry();
  const x = len / 2;
  const d = depth / 2;
  const v = [-x, 0, -d, -x, 0, d, -x, rise, 0, x, 0, d, x, 0, -d, x, rise, 0];
  g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, depth * 2, 0, depth, rise * 2, 0, 0, depth * 2, 0, depth, rise * 2], 2));
  g.computeVertexNormals();
  return g;
}

function buildBuilding(b: Building, r: ReturnType<typeof rng>, k: Kit): BuildingView {
  const group = new THREE.Group();
  const cx = b.x + 1 - W / 2;
  const cz = b.y + 1 - H / 2;
  group.position.set(cx, 0, cz);
  // Face the door.
  const dx = b.door.x + 0.5 - (b.x + 1);
  const dz = b.door.y + 0.5 - (b.y + 1);
  const face = Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? Math.PI / 2 : -Math.PI / 2) : dz > 0 ? 0 : Math.PI;
  group.rotation.y = face;

  const shop = b.kind !== 'house';
  const two = !shop && r.next() < 0.45;
  const bw = shop ? 1.7 : 1.35 + r.next() * 0.2;
  const bd = shop ? 1.45 : 1.2 + r.next() * 0.15;
  const wh = shop ? 0.95 : two ? 1.25 : 0.8;
  const rise = shop ? 0.42 : 0.5 + r.next() * 0.18;
  const wall = shop ? (b.kind === 'garage' ? '#c9d0d8' : '#efe7da') : WALLS[Math.floor(r.next() * WALLS.length)]!;
  // Ridge along the front for shops, either way for houses.
  const ridgeX = shop || r.next() < 0.6;

  const body = new THREE.Mesh(uvScale(new THREE.BoxGeometry(bw, wh, bd), bw * 1.6, wh * 1.6).translate(0, wh / 2, 0), k.wallMat(wall));
  body.castShadow = true;
  body.receiveShadow = true;
  group.add(body);
  // Corner trim and a stone foundation.
  const trimParts: THREE.BufferGeometry[] = [];
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) trimParts.push(new THREE.BoxGeometry(0.06, wh, 0.06).translate((sx * bw) / 2, wh / 2, (sz * bd) / 2));
  const trim = new THREE.Mesh(k.track(mergeGeometries(trimParts)!), k.trimMat);
  group.add(trim);
  const base = new THREE.Mesh(k.track(new THREE.BoxGeometry(bw + 0.06, 0.12, bd + 0.06).translate(0, 0.06, 0)), k.brick);
  base.receiveShadow = true;
  group.add(base);

  const roofLen = ridgeX ? bw : bd;
  const roofDepth = ridgeX ? bd : bw;
  const { roof, snow } = gableRoof(roofLen, roofDepth, rise, 0.14);
  const gw = gableWalls(roofLen, roofDepth, rise);
  for (const g of [roof, snow, gw]) {
    if (!ridgeX) g.rotateY(Math.PI / 2);
    g.translate(0, wh, 0);
    k.track(g);
  }
  const roofMesh = new THREE.Mesh(roof, k.roofMat(ROOF_HEX[b.roof]));
  roofMesh.castShadow = true;
  roofMesh.receiveShadow = true;
  const snowMesh = new THREE.Mesh(snow, k.snowMat);
  snowMesh.castShadow = true;
  snowMesh.receiveShadow = true;
  const gables = new THREE.Mesh(gw, k.wallMat(wall));
  gables.castShadow = true;
  group.add(roofMesh, snowMesh, gables);

  let doorX = shop ? 0 : -0.3 * bw * 0.62;
  if (k.alignDoors) {
    // The door tile's centre, turned into the building's own frame.
    const lx = dx * Math.cos(face) - dz * Math.sin(face);
    doorX = Math.max(-bw / 2 + 0.25, Math.min(bw / 2 - 0.25, lx));
  }
  // Windows on every side, door at the front (+z).
  const winParts: THREE.BufferGeometry[] = [];
  const rows = two ? [0.42, 0.92] : shop ? [0.5] : [0.45];
  const wwin = shop ? 0.42 : 0.24;
  const hwin = shop ? 0.42 : 0.3;
  const sides: Array<[number, number, number, number]> = [
    // [x, z, rotY, width of the face]
    [0, bd / 2 + 0.006, 0, bw],
    [0, -bd / 2 - 0.006, Math.PI, bw],
    [bw / 2 + 0.006, 0, Math.PI / 2, bd],
    [-bw / 2 - 0.006, 0, -Math.PI / 2, bd],
  ];
  sides.forEach(([sx, sz, ry, faceW], si) => {
    const slots = faceW > 1.3 ? [-0.36, 0.36] : [-0.3, 0.3];
    for (const y of rows)
      for (const s of slots) {
        if (si === 0 && y === rows[0] && Math.abs(s * faceW * 0.62 - doorX) < (wwin + 0.26) / 2 + 0.02) continue; // the door goes here
        const p = new THREE.PlaneGeometry(wwin, hwin);
        p.rotateY(ry);
        const off = s * faceW * 0.62;
        p.translate(sx + (ry === 0 || ry === Math.PI ? off : 0), y + (shop ? 0 : 0), sz + (ry === 0 || ry === Math.PI ? 0 : off));
        winParts.push(p);
      }
  });
  const windows = new THREE.Mesh(k.track(mergeGeometries(winParts)!), k.windowLit);
  group.add(windows);

  // Door with a porch light and a little canopy.
  const door = new THREE.Mesh(k.track(new THREE.PlaneGeometry(0.26, 0.46).translate(doorX, 0.35, bd / 2 + 0.008)), b.kind === 'garage' ? k.trimMat : k.doorMat);
  group.add(door);
  const canopy = new THREE.Mesh(k.track(new THREE.BoxGeometry(0.42, 0.04, 0.22).translate(doorX, 0.66, bd / 2 + 0.1)), k.snowMat);
  canopy.castShadow = true;
  group.add(canopy);
  const porch = new THREE.Mesh(k.track(new THREE.SphereGeometry(0.035, 8, 6).translate(doorX + 0.2, 0.56, bd / 2 + 0.04)), k.lampBulb);
  group.add(porch);
  // A welcome mat of trodden snow and a step.
  const step = new THREE.Mesh(k.track(new THREE.BoxGeometry(0.4, 0.06, 0.16).translate(doorX, 0.03, bd / 2 + 0.08)), k.brick);
  step.receiveShadow = true;
  group.add(step);

  // Shop dressing.
  if (b.kind === 'cafe' || b.kind === 'store') {
    const stripes = k.track(b.kind === 'cafe' ? stripeTexture('#b8382c', '#f6efe4') : stripeTexture('#24777a', '#f6efe4'));
    const aw = new THREE.Mesh(
      k.track(new THREE.PlaneGeometry(bw * 0.92, 0.36).rotateX(-Math.PI / 3).translate(0, wh * 0.86, bd / 2 + 0.16)),
      k.track(new THREE.MeshStandardMaterial({ map: stripes, side: THREE.DoubleSide, roughness: 0.8 })),
    );
    aw.castShadow = true;
    group.add(aw);
    const sign = new THREE.Mesh(
      k.track(new THREE.PlaneGeometry(1.1, 0.27).translate(0, wh + 0.2, bd / 2 + 0.03)),
      k.track(
        new THREE.MeshStandardMaterial({
          map: k.track(signTexture(b.kind === 'cafe' ? 'CAFÉ AURORA' : 'GENERAL STORE', b.kind === 'cafe' ? '#5b1d18' : '#163f42')),
          emissive: '#ffffff',
          emissiveMap: k.track(signTexture(b.kind === 'cafe' ? 'CAFÉ AURORA' : 'GENERAL STORE', b.kind === 'cafe' ? '#5b1d18' : '#163f42')),
          emissiveIntensity: 0.9,
        }),
      ),
    );
    group.add(sign);
  }
  if (b.kind === 'garage') {
    const rollDoor = new THREE.Mesh(
      k.track(new THREE.PlaneGeometry(0.9, 0.62).translate(0.25, 0.33, bd / 2 + 0.009)),
      k.track(new THREE.MeshStandardMaterial({ map: k.track(stripeTexture('#7d8894', '#6b7682', 1)), color: '#9aa6b2', roughness: 0.5, metalness: 0.4 })),
    );
    group.add(rollDoor);
    const sign = new THREE.Mesh(
      k.track(new THREE.PlaneGeometry(0.9, 0.22).translate(0, wh + 0.16, bd / 2 + 0.03)),
      k.track(new THREE.MeshStandardMaterial({ map: k.track(signTexture('GARAGE', '#1c3554')), emissive: '#ffffff', emissiveMap: k.track(signTexture('GARAGE', '#1c3554')), emissiveIntensity: 0.9 })),
    );
    group.add(sign);
    // Fuel pump.
    const pump = new THREE.Mesh(k.track(new THREE.BoxGeometry(0.16, 0.38, 0.12).translate(-bw / 2 + 0.05, 0.19, bd / 2 + 0.32)), k.track(new THREE.MeshStandardMaterial({ color: '#c0392b', roughness: 0.5 })));
    pump.castShadow = true;
    const screen = new THREE.Mesh(k.track(new THREE.PlaneGeometry(0.1, 0.07).translate(-bw / 2 + 0.05, 0.3, bd / 2 + 0.381)), k.lampBulb);
    group.add(pump, screen);
  }

  // Chimney.
  let chimney: THREE.Vector3 | null = null;
  if (b.kind === 'house' || b.kind === 'cafe') {
    const chx = ridgeX ? bw * 0.25 : 0.12;
    const chz = ridgeX ? -0.12 : bd * 0.25;
    const chH = rise + 0.3;
    const ch = new THREE.Mesh(k.track(new THREE.BoxGeometry(0.16, chH, 0.16).translate(chx, wh + chH / 2, chz)), k.brick);
    ch.castShadow = true;
    const cap = new THREE.Mesh(k.track(new THREE.BoxGeometry(0.2, 0.05, 0.2).translate(chx, wh + chH + 0.02, chz)), k.snowMat);
    group.add(ch, cap);
    chimney = new THREE.Vector3(chx, wh + chH + 0.05, chz);
  }

  // Snow piled against the walls.
  const pileParts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 5; i++) {
    const side = Math.floor(r.next() * 4);
    const t = (r.next() - 0.5) * 0.8;
    const [px, pz] = side === 0 ? [t * bw, -bd / 2 - 0.05] : side === 1 ? [bw / 2 + 0.05, t * bd] : side === 2 ? [-bw / 2 - 0.05, t * bd] : [t * bw * 0.4 + 0.3, bd / 2 + 0.06];
    pileParts.push(new THREE.SphereGeometry(0.16 + r.next() * 0.1, 10, 6).scale(1.4, 0.45, 1).translate(px, 0, pz));
  }
  const piles = new THREE.Mesh(k.track(mergeGeometries(pileParts)!), k.snowMat);
  piles.receiveShadow = true;
  group.add(piles);

  group.updateMatrixWorld(true);
  const chimneyWorld = chimney ? chimney.clone().applyMatrix4(group.matrixWorld) : null;
  return { id: b.id, group, windows, center: new THREE.Vector3(cx, 0, cz), top: wh + rise + 0.2, chimney: chimneyWorld, bw, bd, face };
}
