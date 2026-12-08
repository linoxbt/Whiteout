/**
 * Whiteout Town: the map. A snowed-in mountain town on a 24 x 24 grid with streets,
 * houses, shops, a garage, a frozen lake and pine forest.
 *
 * The layout (what you can see) is public. What is inside each building and which
 * tiles are dangerous are secret: in the on-chain version they are sealed per tile and
 * revealed only to the player who searches or steps there. The generator keeps the two
 * apart (`Town.layout` vs `Town.secret`) so the same seed can be dealt and sealed.
 */

export const W = 24;
export const H = 24;

export const Tile = {
  SNOW: 0,
  ROAD: 1,
  BUILDING: 2,
  FOREST: 3,
  ICE: 4,
} as const;
export type TileValue = (typeof Tile)[keyof typeof Tile];

export type BuildingKind = 'house' | 'cafe' | 'store' | 'garage';
export type Content = 'relic' | 'keys' | 'flashlight' | 'map' | 'empty' | 'cocoa' | 'shop' | 'fuel';

export interface Building {
  id: number;
  kind: BuildingKind;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Roof colour, also used by villagers' clues ("a house with a red roof"). */
  roof: RoofColor;
  name: string;
  /** The walkable tile in front of the door. */
  door: { x: number; y: number };
}

export const ROOFS = ['red', 'blue', 'green', 'yellow', 'purple', 'teal'] as const;
export type RoofColor = (typeof ROOFS)[number];

export interface Town {
  seed: number;
  tiles: Uint8Array;
  /** Building index per tile, -1 where none. */
  buildingAt: Int16Array;
  buildings: Building[];
  /** Road tiles, for traffic and driving. */
  roads: number[];
  /** Hidden: what each building holds, and the dangerous tiles (thin ice, deep drifts). */
  secret: { contents: Content[]; hazards: Set<number> };
}

export const idx = (x: number, y: number) => y * W + x;
export const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < W && y < H;
export const DIRS: Array<[number, number]> = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
];

/** xorshift32: deterministic, so a seed is a whole town. */
export function rng(seed: number) {
  let s = seed >>> 0 || 0x9e3779b9;
  const next = () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
  return {
    next,
    int: (n: number) => Math.floor(next() * n),
    pick: <T,>(a: readonly T[]) => a[Math.floor(next() * a.length)]!,
    shuffle: <T,>(a: T[]) => {
      for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [a[i], a[j]] = [a[j]!, a[i]!];
      }
      return a;
    },
  };
}

/** Streets run along these rows and columns. */
export const ROAD_LINES = [3, 11, 19];
/** The bus stop on the south street where every hunter starts. */
export const SPAWN = { x: 12, y: 19 };
const SPANS: Array<[number, number]> = [
  [0, 2],
  [4, 10],
  [12, 18],
  [20, 23],
];

const STREET_NAMES = ['Pine', 'Frost', 'Lantern', 'Birch', 'Cedar', 'Hollow', 'Summit', 'Ember', 'Willow', 'Alder', 'Fir', 'Glacier'];
/** Street name × kind keeps every house name unique (up to 48 houses). */
const HOUSE_KINDS = ['cottage', 'lodge', 'cabin', 'chalet'];
const SHOP_NAMES: Record<Exclude<BuildingKind, 'house'>, string> = { cafe: 'Café Aurora', store: 'General Store', garage: 'Garage' };

export function generateTown(seed: number): Town {
  const r = rng(seed);
  const tiles = new Uint8Array(W * H).fill(Tile.SNOW);
  const buildingAt = new Int16Array(W * H).fill(-1);
  const buildings: Building[] = [];

  for (const line of ROAD_LINES) {
    for (let i = 0; i < W; i++) {
      tiles[idx(i, line)] = Tile.ROAD;
      tiles[idx(line, i)] = Tile.ROAD;
    }
  }

  const place = (kind: BuildingKind, x: number, y: number) => {
    for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) if (tiles[idx(x + dx, y + dy)] !== Tile.SNOW) return;
    const id = buildings.length;
    for (let dy = 0; dy < 2; dy++)
      for (let dx = 0; dx < 2; dx++) {
        tiles[idx(x + dx, y + dy)] = Tile.BUILDING;
        buildingAt[idx(x + dx, y + dy)] = id;
      }
    const street = STREET_NAMES[id % STREET_NAMES.length]!;
    buildings.push({
      id,
      kind,
      x,
      y,
      w: 2,
      h: 2,
      roof: kind === 'house' ? r.pick(ROOFS) : kind === 'cafe' ? 'red' : kind === 'store' ? 'teal' : 'blue',
      name: kind === 'house' ? `${street} ${HOUSE_KINDS[Math.floor(id / STREET_NAMES.length) % HOUSE_KINDS.length]}` : SHOP_NAMES[kind],
      door: { x: -1, y: -1 },
    });
  };
  const forest = (x0: number, y0: number, x1: number, y1: number, density: number) => {
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) if (tiles[idx(x, y)] === Tile.SNOW && r.next() < density) tiles[idx(x, y)] = Tile.FOREST;
  };

  // The four big blocks in the middle: one lake, one main square, two of houses.
  const inner: Array<[number, number]> = [
    [4, 4],
    [12, 4],
    [4, 12],
    [12, 12],
  ];
  const roles = r.shuffle(['lake', 'square', 'houses', 'houses']);
  inner.forEach(([bx, by], i) => {
    const role = roles[i]!;
    if (role === 'lake') {
      for (let y = by + 1; y <= by + 5; y++) for (let x = bx + 1; x <= bx + 5; x++) tiles[idx(x, y)] = Tile.ICE;
    } else if (role === 'square') {
      place('cafe', bx + 1, by + 1);
      place('store', bx + 4, by + 1);
      place('garage', bx + 1, by + 4);
      place('house', bx + 4, by + 4);
    } else {
      for (const [ox, oy] of [
        [1, 1],
        [4, 1],
        [1, 4],
        [4, 4],
      ] as const)
        place('house', bx + ox, by + oy);
    }
  });

  // Outer blocks along the edges: houses, or pine forest.
  for (const [x0, x1] of SPANS)
    for (const [y0, y1] of SPANS) {
      const isInner = x0 > 0 && x1 < 23 && y0 > 0 && y1 < 23;
      if (isInner) continue;
      const wide = x1 - x0 + 1;
      const tall = y1 - y0 + 1;
      const corner = (x0 === 0 || x1 === 23) && (y0 === 0 || y1 === 23);
      if (corner) {
        if (r.next() < 0.55) place('house', x0 === 0 ? x0 : x1 - 1, y0 === 0 ? y0 : y1 - 1);
        forest(x0, y0, x1, y1, 0.55);
        continue;
      }
      if (r.next() < 0.22) {
        forest(x0, y0, x1, y1, 0.75);
        continue;
      }
      if (wide >= tall) {
        const y = y0 === 0 ? y0 : y1 - 1;
        place('house', x0 + 1, y);
        place('house', x0 + 4, y);
      } else {
        const x = x0 === 0 ? x0 : x1 - 1;
        place('house', x, y0 + 1);
        place('house', x, y0 + 4);
      }
      forest(x0, y0, x1, y1, 0.18);
    }

  // Doors face the nearest street; keep the tile in front of each door clear.
  for (const b of buildings) {
    let best: { x: number; y: number; d: number } | null = null;
    for (let y = b.y - 1; y <= b.y + b.h; y++)
      for (let x = b.x - 1; x <= b.x + b.w; x++) {
        const edge = (x === b.x - 1 || x === b.x + b.w) !== (y === b.y - 1 || y === b.y + b.h);
        if (!edge || !inside(x, y)) continue;
        const t = tiles[idx(x, y)];
        if (t === Tile.BUILDING) continue;
        const d = Math.min(...ROAD_LINES.map((l) => Math.min(Math.abs(l - x), Math.abs(l - y))));
        if (!best || d < best.d) best = { x, y, d };
      }
    b.door = { x: best!.x, y: best!.y };
    if (tiles[idx(best!.x, best!.y)] === Tile.FOREST) tiles[idx(best!.x, best!.y)] = Tile.SNOW;
  }
  // No tree may wall a building in: clear trees next to any building.
  for (const b of buildings)
    for (let y = b.y - 1; y <= b.y + b.h; y++)
      for (let x = b.x - 1; x <= b.x + b.w; x++) if (inside(x, y) && tiles[idx(x, y)] === Tile.FOREST) tiles[idx(x, y)] = Tile.SNOW;

  // No house is lost in the woods: if trees cut one off, clear a trail to it.
  {
    const open = { tiles: tiles.map((v) => (v === Tile.FOREST ? Tile.SNOW : v)), buildingAt, buildings } as unknown as Town;
    const real = { tiles, buildingAt, buildings } as unknown as Town;
    for (const b of buildings) {
      const goal = (x: number, y: number) => isNextTo(real, x, y, b.id);
      if (findPath(real, SPAWN, goal)) continue;
      for (const step of findPath(open, SPAWN, goal) ?? []) if (tiles[idx(step.x, step.y)] === Tile.FOREST) tiles[idx(step.x, step.y)] = Tile.SNOW;
    }
  }

  // Secrets: three relics, keys, flashlights and torn maps in houses; shops give their goods.
  // Relics are never on the doorstep of the bus stop where everyone starts (12, 19).
  const far = (id: number) => Math.abs(buildings[id]!.x + 0.5 - SPAWN.x) + Math.abs(buildings[id]!.y + 0.5 - SPAWN.y) >= 9;
  const houses = buildings.filter((b) => b.kind === 'house').map((b) => b.id);
  r.shuffle(houses);
  const contents: Content[] = buildings.map((b) => (b.kind === 'cafe' ? 'cocoa' : b.kind === 'store' ? 'shop' : b.kind === 'garage' ? 'fuel' : 'empty'));
  const farHouses = houses.filter(far);
  const relicHouses = (farHouses.length >= 3 ? farHouses : houses).slice(0, 3);
  for (const h of relicHouses) contents[h] = 'relic';
  const rest = houses.filter((h) => !relicHouses.includes(h));
  const goods: Content[] = ['keys', 'keys', 'keys', 'flashlight', 'flashlight', 'map', 'map'];
  goods.forEach((c, i) => {
    const h = rest[i];
    if (h !== undefined) contents[h] = c;
  });

  // Hazards: thin patches on the lake, and deep drifts in a few snowy lanes (never a door).
  const hazards = new Set<number>();
  const doors = new Set(buildings.map((b) => idx(b.door.x, b.door.y)));
  const ice: number[] = [];
  const lanes: number[] = [];
  for (let i = 0; i < W * H; i++) {
    if (tiles[i] === Tile.ICE) ice.push(i);
    else if (tiles[i] === Tile.SNOW && !doors.has(i)) lanes.push(i);
  }
  r.shuffle(ice)
    .slice(0, 7)
    .forEach((i) => hazards.add(i));
  r.shuffle(lanes)
    .slice(0, 9)
    .forEach((i) => hazards.add(i));

  // Hazards may slow you down but never wall a house off: if one can only be reached
  // across a hazard, the hazards on the shortest way in are removed.
  const town0 = { seed, tiles, buildingAt, buildings, roads: [], secret: { contents, hazards } } as Town;
  for (const b of buildings) {
    const goal = (x: number, y: number) => isNextTo(town0, x, y, b.id);
    if (findPath(town0, SPAWN, goal, { avoid: (i) => hazards.has(i) })) continue;
    for (const step of findPath(town0, SPAWN, goal) ?? []) hazards.delete(idx(step.x, step.y));
  }

  const roads: number[] = [];
  for (let i = 0; i < W * H; i++) if (tiles[i] === Tile.ROAD) roads.push(i);
  return { seed, tiles, buildingAt, buildings, roads, secret: { contents, hazards } };
}

export function walkable(t: Town, x: number, y: number): boolean {
  if (!inside(x, y)) return false;
  const v = t.tiles[idx(x, y)];
  return v === Tile.SNOW || v === Tile.ROAD || v === Tile.ICE;
}

/** Shortest path (4-way) from a to b, avoiding `avoid` tiles; null if none. b may be a blocked goal reached by adjacency. */
export function findPath(
  t: Town,
  from: { x: number; y: number },
  goal: (x: number, y: number) => boolean,
  opts: { avoid?: (i: number) => boolean; maxLen?: number; roadsOnly?: boolean } = {},
): Array<{ x: number; y: number }> | null {
  const start = idx(from.x, from.y);
  const prev = new Int32Array(W * H).fill(-2);
  prev[start] = -1;
  const q = [start];
  for (let qi = 0; qi < q.length; qi++) {
    const cur = q[qi]!;
    const cx = cur % W;
    const cy = Math.floor(cur / W);
    if (goal(cx, cy) && cur !== start) {
      const path: Array<{ x: number; y: number }> = [];
      for (let p = cur; p !== start; p = prev[p]!) path.push({ x: p % W, y: Math.floor(p / W) });
      return path.reverse();
    }
    if (opts.maxLen !== undefined) {
      let len = 0;
      for (let p = cur; p !== start; p = prev[p]!) len++;
      if (len >= opts.maxLen) continue;
    }
    for (const [dx, dy] of DIRS) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (!inside(nx, ny)) continue;
      const ni = idx(nx, ny);
      if (prev[ni] !== -2) continue;
      if (opts.roadsOnly ? t.tiles[ni] !== Tile.ROAD : !walkable(t, nx, ny)) continue;
      if (opts.avoid?.(ni)) continue;
      prev[ni] = cur;
      q.push(ni);
    }
  }
  return null;
}

/** The building whose footprint touches (x, y) on a side, if any. */
export function buildingNextTo(t: Town, x: number, y: number): Building | null {
  for (const [dx, dy] of DIRS) {
    const nx = x + dx;
    const ny = y + dy;
    if (!inside(nx, ny)) continue;
    const b = t.buildingAt[idx(nx, ny)]!;
    if (b >= 0) return t.buildings[b]!;
  }
  return null;
}

/** Every building whose footprint touches (x, y) on a side (a lane between two houses touches both). */
export function buildingsNextTo(t: Town, x: number, y: number): Building[] {
  const out: Building[] = [];
  for (const [dx, dy] of DIRS) {
    const nx = x + dx;
    const ny = y + dy;
    if (!inside(nx, ny)) continue;
    const b = t.buildingAt[idx(nx, ny)]!;
    if (b >= 0 && !out.some((o) => o.id === b)) out.push(t.buildings[b]!);
  }
  return out;
}

export const isNextTo = (t: Town, x: number, y: number, id: number) => buildingsNextTo(t, x, y).some((b) => b.id === id);
