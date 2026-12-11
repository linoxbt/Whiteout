/**
 * Hollowmere on the chain: the live hunt's 24x24 grid drawn as a snowed-in town.
 *
 * Every tile is a cottage lot. Lanes run along the south and east side of each lot,
 * and a yeti stands on the doorstep where they meet. Every front door carries a seal
 * that only opens for whoever stands on its step (Seal releases a tile's key only to
 * the Explorer on it), so doors you are not standing at stay locked. Opened doors
 * show what the chain says the tile holds: thin ice (a crevasse), Hester's lantern
 * (goggles), a flask of cocoa (a rope) or an Ember (a relic). Your own clues glow on
 * the doorstep, cold blue to ember red. The Great Lantern in the square takes a flame
 * for every Ember claimed, and Pip's street lamps go out one by one as the night
 * runs down. After the hunt, the Thaw opens every door from base camp up at dawn.
 */
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { GRID, TileKind, sameId, type ExplorerState, type GameState, type Tile, type Trail } from '@whiteout/core';
import { buildVillager, buildYeti, disposeActors, poseYeti, updateVillager, type VillagerView, type YetiView } from './actors';
import type { Villager } from '../town/sim';
import { buildPrints, buildSmoke, buildSnowfall, disposeFx, type Prints, type Smoke, type Snowfall } from './fx';
import { crackTexture, glowTexture, laneTexture, sealTexture, shingleTexture, sidingTexture, windowTexture } from './textures';
import { ROOF_HEX, type BuildingView } from './world3d';

/** World units per tile. */
export const CELL = 2;
const HALF = (GRID * CELL) / 2;
/** Centre of tile (x, y). North (y up) is -z, so base camp (row 0) is nearest the camera. */
export const cx = (x: number) => (x - (GRID - 1) / 2) * CELL;
export const cz = (y: number) => ((GRID - 1) / 2 - y) * CELL;
/** The doorstep, where lanes cross and a yeti stands. */
const STEP = 0.58;
const sx = (x: number) => cx(x) + STEP;
const sz = (y: number) => cz(y) + STEP;
/** The cottage footprint sits in the lot's north-west corner. */
const HOUSE_W = 0.98;
const HOUSE_D = 0.9;
const HOUSE_H = 0.62;
const hx = (x: number) => cx(x) - 0.42;
const hz = (y: number) => cz(y) - 0.44;
const N = GRID * GRID;
const ti = (x: number, y: number) => y * GRID + x;

/** Warmth 0..5, cold blue to ember red. */
export const WARM = ['#6f9fd8', '#8fc0e8', '#d8e6a0', '#ffd36b', '#ff9a3d', '#ff5a24'];
const SEAL = new THREE.Color('#7fd8ff');
const LOFI = '#4da2ff';
const RIVALS = ['#e0544a', '#3fb27f', '#e6a531', '#a46ad9', '#e06aa6', '#2fb6c2', '#d9783b', '#8a9a3b'];

export interface HuntSceneState {
  trail: Trail;
  me: ExplorerState | null;
  address: string | null;
  tiles: Map<string, Tile>;
  revealing: string | null;
  game: GameState | null;
  /** Full map after the thaw: kinds by index y*24+x. */
  thaw: Uint8Array | null;
  relics: Array<[number, number]> | null;
  claimed: number[];
  drifts: number[];
  driftUntil: number;
  now: number;
}

type Known = { kind: number; mine: Tile | null };

interface Glide {
  fx: number;
  fy: number;
  tx: number;
  ty: number;
  t0: number;
  yaw: number;
}

interface Label {
  el: HTMLDivElement;
  on: boolean;
}

// --- Sky -------------------------------------------------------------------------------

const SKY_VERT = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = normalize(position);
    vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    gl_Position = p.xyww;
  }
`;
const SKY_FRAG = /* glsl */ `
  uniform vec3 uTop;
  uniform vec3 uMid;
  uniform vec3 uLow;
  uniform vec3 uSunDir;
  uniform vec3 uSunCol;
  uniform float uNight;
  uniform float uTime;
  varying vec3 vDir;
  float hash(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 45.164))) * 43758.5453); }
  void main() {
    vec3 d = normalize(vDir);
    float h = d.y;
    vec3 c = mix(uMid, uTop, smoothstep(0.02, 0.55, h));
    c = mix(uLow, c, smoothstep(-0.2, 0.03, h));
    float s = max(dot(d, uSunDir), 0.0);
    c += uSunCol * (pow(s, 6.0) * 0.55 + pow(s, 64.0) * 0.8);
    vec3 cell = floor(d * 260.0);
    float n = hash(cell);
    float tw = 0.6 + 0.4 * sin(uTime * 2.0 + n * 50.0);
    c += vec3(step(0.9975, n) * tw) * uNight * smoothstep(0.08, 0.4, h);
    float north = smoothstep(0.1, -0.7, d.z);
    float band = sin(d.x * 6.0 + uTime * 0.12 + sin(d.x * 13.0 - uTime * 0.2) * 0.6);
    float curtain = smoothstep(0.12, 0.3, h) * smoothstep(0.62, 0.3, h) * (0.5 + 0.5 * band);
    c += vec3(0.15, 0.95, 0.55) * curtain * north * uNight * 0.28;
    c += vec3(0.5, 0.2, 0.9) * curtain * north * uNight * 0.08 * smoothstep(0.35, 0.55, h);
    gl_FragColor = vec4(c, 1.0);
  }
`;

/** Light keys: evening as the hunt opens, deep night as it closes, dawn for the Thaw. */
const KEYS = {
  dusk: { top: '#2b3a6b', mid: '#d98a6a', low: '#e9c7b0', sun: '#ffb27a', hemiSky: '#b9c8ea', hemiGround: '#f1ddd0', fog: '#c9a9a4' },
  night: { top: '#070c1f', mid: '#1c2a52', low: '#2f3f66', sun: '#8fb2ff', hemiSky: '#3d5590', hemiGround: '#5a6a8f', fog: '#25345c' },
  dawn: { top: '#4f74b3', mid: '#f3b08a', low: '#ffe3c8', sun: '#ffd49a', hemiSky: '#c9d8f2', hemiGround: '#fbe7d6', fog: '#e8cfc0' },
};
type Key = Record<keyof typeof KEYS.dusk, THREE.Color>;
const K = Object.fromEntries(
  Object.entries(KEYS).map(([n, v]) => [n, Object.fromEntries(Object.entries(v).map(([k, c]) => [k, new THREE.Color(c)]))]),
) as Record<keyof typeof KEYS, Key>;
const STORM = new THREE.Color('#c9d3df');

// --- Geometry helpers -------------------------------------------------------------------

/** A gable roof prism with its ridge along x. */
function prism(w: number, d: number, h: number) {
  const x = w / 2;
  const z = d / 2;
  // prettier-ignore
  const v = [
    // south slope
    -x, 0, z, x, 0, z, x, h, 0, -x, 0, z, x, h, 0, -x, h, 0,
    // north slope
    x, 0, -z, -x, 0, -z, -x, h, 0, x, 0, -z, -x, h, 0, x, h, 0,
    // gable ends
    x, 0, z, x, 0, -z, x, h, 0,
    -x, 0, -z, -x, 0, z, -x, h, 0,
    // underside
    -x, 0, -z, x, 0, -z, x, 0, z, -x, 0, -z, x, 0, z, -x, 0, z,
  ];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
  // Simple planar UVs so shingles tile across the slopes.
  const uv: number[] = [];
  for (let i = 0; i < v.length; i += 3) uv.push((v[i]! + x) * 2.2, (v[i + 1]! + Math.abs(v[i + 2]!)) * 2.6);
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return g;
}

const RELIC_BEAM_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
`;
const RELIC_BEAM_FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform float uTime;
  uniform float uOpacity;
  varying vec2 vUv;
  void main() {
    float a = pow(1.0 - vUv.y, 1.5) * (0.75 + 0.25 * sin(uTime * 3.0 + vUv.y * 12.0));
    gl_FragColor = vec4(uColor, a * uOpacity);
  }
`;

// --- The renderer -----------------------------------------------------------------------

export class HuntRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  private composer: EffectComposer | null = null;
  private bloom: UnrealBloomPass | null = null;
  private quality: 'high' | 'low';
  private sky: THREE.Mesh;
  private sun: THREE.DirectionalLight;
  private hemi: THREE.HemisphereLight;
  private snow: Snowfall;
  private smoke: Smoke;
  private prints: Prints;
  private disposables: Array<{ dispose(): void }> = [];

  // Instanced town.
  private walls!: THREE.InstancedMesh;
  private roofs!: THREE.InstancedMesh;
  private windows!: THREE.InstancedMesh;
  private doors!: THREE.InstancedMesh;
  private doorways!: THREE.InstancedMesh;
  private seals!: THREE.InstancedMesh;
  private warmth!: THREE.InstancedMesh;
  private lampBulbs!: THREE.InstancedMesh;
  private lampGlows!: THREE.InstancedMesh;
  private lampOrder: number[] = [];
  private lampCount = 0;
  private lanternFlames: THREE.Mesh[] = [];
  private lanternLight!: THREE.PointLight;
  private lanternGlow!: THREE.Mesh;
  private markers = new Map<number, { kind: number; obj: THREE.Object3D; claimed: boolean }>();
  private drifts = new Map<number, THREE.Object3D>();
  private beams: THREE.ShaderMaterial[] = [];
  private folk: Array<{ view: VillagerView; v: Villager; gx: number; gy: number; tx: number; ty: number; k: number; speed: number; still?: { x: number; z: number; face: number } }> = [];

  // Shared materials for markers.
  private mats: Record<string, THREE.Material> = {};
  private geos: Record<string, THREE.BufferGeometry> = {};

  // State.
  private state: HuntSceneState | null = null;
  private known: Array<Known | null> = new Array(N).fill(null);
  private opened = new Uint8Array(N);
  private yetis = new Map<string, { view: YetiView; glide: Glide; color: string; me: boolean }>();
  private lastStep = new Map<string, { x: number; z: number; left: boolean }>();
  private target = new THREE.Vector3();
  private zoom: number;
  private storm = 0;
  private thawStart = 0;
  private thawRows = 0;
  private size = { w: 1, h: 1 };
  private overlay: HTMLDivElement;
  private labels = new Map<string, Label>();
  private ray = new THREE.Raycaster();
  private bubble: { x: number; y: number; title: string; text: string; tone: string; until: number } | null = null;
  private knockFx: { x: number; y: number; t0: number } | null = null;
  private m4 = new THREE.Matrix4();
  private tmpC = new THREE.Color();
  spectator = false;
  /** The prologue: the camera circles high over Hollowmere until the player begins. */
  intro = false;
  onFootstep: (() => void) | null = null;
  /** On foot in the live hunt: Lofi's position comes from the walker, and the camera chases. */
  free: { x: number; z: number; y: number; yaw: number } | null = null;
  camYaw = Math.PI;
  pitch = 0.46;
  private stepRings: THREE.Mesh[] = [];
  private stepLots: Array<[number, number]> = [];

  constructor(
    private canvas: HTMLCanvasElement,
    overlay: HTMLDivElement,
  ) {
    const coarse = matchMedia('(pointer: coarse)').matches;
    this.quality = coarse || Math.min(screen.width, screen.height) < 700 ? 'low' : 'high';
    this.overlay = overlay;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: this.quality === 'high', powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.quality === 'high' ? 2 : 1.5));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.1;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.camera = new THREE.PerspectiveCamera(38, 1, 0.1, 900);
    this.zoom = coarse ? 12.5 : 13.5;

    this.sky = new THREE.Mesh(
      this.keep(new THREE.SphereGeometry(500, 32, 16)),
      this.keep(
        new THREE.ShaderMaterial({
          vertexShader: SKY_VERT,
          fragmentShader: SKY_FRAG,
          side: THREE.BackSide,
          depthWrite: false,
          uniforms: {
            uTop: { value: K.dusk.top.clone() },
            uMid: { value: K.dusk.mid.clone() },
            uLow: { value: K.dusk.low.clone() },
            uSunDir: { value: new THREE.Vector3() },
            uSunCol: { value: K.dusk.sun.clone() },
            uNight: { value: 0 },
            uTime: { value: 0 },
          },
        }),
      ),
    );
    this.sky.renderOrder = -1;
    this.scene.add(this.sky);
    this.scene.fog = new THREE.Fog(K.dusk.fog.clone(), 30, 150);

    this.hemi = new THREE.HemisphereLight(K.dusk.hemiSky, K.dusk.hemiGround, 1.1);
    this.sun = new THREE.DirectionalLight(K.dusk.sun, 2.2);
    this.sun.castShadow = true;
    const sm = this.quality === 'high' ? 2048 : 1024;
    this.sun.shadow.mapSize.set(sm, sm);
    const sc = this.sun.shadow.camera;
    sc.left = -22;
    sc.right = 22;
    sc.top = 22;
    sc.bottom = -22;
    sc.near = 1;
    sc.far = 100;
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 0.02;
    this.scene.add(this.hemi, this.sun, this.sun.target);

    this.buildGround();
    this.buildTown();
    this.buildLamps();
    this.buildLantern();
    this.buildForest();
    this.snow = buildSnowfall(this.quality);
    this.scene.add(this.snow.points, this.snow.storm);
    this.prints = buildPrints(700);
    this.scene.add(this.prints.mesh);
    // Smoke from a scatter of chimneys.
    const chimneys: BuildingView[] = [];
    for (let i = 5; i < N; i += 31) {
      const x = i % GRID;
      const y = Math.floor(i / GRID);
      chimneys.push({ id: i, group: null as never, windows: null as never, center: new THREE.Vector3(), top: 0, chimney: new THREE.Vector3(hx(x) + 0.28, HOUSE_H + 0.5, hz(y) - 0.12), bw: 0, bd: 0, face: 0 });
    }
    this.smoke = buildSmoke(chimneys);
    this.scene.add(this.smoke.mesh);
    this.buildFolk();

    if (this.quality === 'high') {
      this.composer = new EffectComposer(this.renderer);
      this.composer.addPass(new RenderPass(this.scene, this.camera));
      this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.5, 0.6, 0.82);
      this.composer.addPass(this.bloom);
      this.composer.addPass(new OutputPass());
    }
  }

  private keep<T extends { dispose(): void }>(x: T): T {
    this.disposables.push(x);
    return x;
  }

  // --- Building the world ---------------------------------------------------------------

  private buildGround() {
    const lanes = this.keep(laneTexture(GRID));
    const grid = new THREE.Mesh(this.keep(new THREE.PlaneGeometry(GRID * CELL, GRID * CELL)), this.keep(new THREE.MeshStandardMaterial({ map: lanes, roughness: 0.92 })));
    grid.rotation.x = -Math.PI / 2;
    grid.receiveShadow = true;
    this.scene.add(grid);
    const outer = new THREE.Mesh(this.keep(new THREE.RingGeometry(HALF * 1.2, 260, 64, 1)), this.keep(new THREE.MeshStandardMaterial({ color: '#eef3f8', roughness: 0.95 })));
    outer.rotation.x = -Math.PI / 2;
    outer.position.y = -0.005;
    outer.receiveShadow = true;
    this.scene.add(outer);
    // Fill between the grid square and the ring.
    const fill = new THREE.Mesh(this.keep(new THREE.PlaneGeometry(HALF * 2.6, HALF * 2.6)), outer.material);
    fill.rotation.x = -Math.PI / 2;
    fill.position.y = -0.01;
    fill.receiveShadow = true;
    this.scene.add(fill);
    // The town square with the Great Lantern, just south of base camp.
    const square = new THREE.Mesh(this.keep(new THREE.CircleGeometry(5.2, 48)), this.keep(new THREE.MeshStandardMaterial({ color: '#c9d2dd', roughness: 0.85 })));
    square.rotation.x = -Math.PI / 2;
    square.position.set(0, 0.004, HALF + 5.6);
    square.receiveShadow = true;
    this.scene.add(square);
    const ring = new THREE.Mesh(this.keep(new THREE.RingGeometry(5.2, 5.6, 48)), this.keep(new THREE.MeshStandardMaterial({ color: '#9aa8b8', roughness: 0.8 })));
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(0, 0.006, HALF + 5.6);
    this.scene.add(ring);
    // A road from base camp into the square.
    const road = new THREE.Mesh(this.keep(new THREE.PlaneGeometry(2.2, 2.4)), square.material);
    road.rotation.x = -Math.PI / 2;
    road.position.set(0, 0.003, HALF + 0.6);
    this.scene.add(road);
  }

  private buildTown() {
    const siding = this.keep(sidingTexture());
    const shingles = this.keep(shingleTexture());
    const wallG = this.keep(new THREE.BoxGeometry(HOUSE_W, HOUSE_H, HOUSE_D).translate(0, HOUSE_H / 2, 0));
    const chimney = new THREE.BoxGeometry(0.14, 0.34, 0.14).translate(0.28, HOUSE_H + 0.28, -0.12);
    const roofG = this.keep(prism(HOUSE_W + 0.14, HOUSE_D + 0.16, 0.44).translate(0, HOUSE_H, 0));
    const snowCap = this.keep(prism(HOUSE_W + 0.18, (HOUSE_D + 0.16) * 0.34, 0.44 * 0.34).translate(0, HOUSE_H + 0.44 * 0.66 + 0.02, 0));
    const wallsM = this.keep(new THREE.MeshStandardMaterial({ map: siding, roughness: 0.85 }));
    const roofM = this.keep(new THREE.MeshStandardMaterial({ map: shingles, roughness: 0.75 }));
    const snowM = this.keep(new THREE.MeshStandardMaterial({ color: '#fbfdff', roughness: 0.9 }));
    const chimM = this.keep(new THREE.MeshStandardMaterial({ color: '#7d5a4a', roughness: 0.9 }));

    this.walls = new THREE.InstancedMesh(wallG, wallsM, N);
    this.roofs = new THREE.InstancedMesh(roofG, roofM, N);
    const caps = new THREE.InstancedMesh(snowCap, snowM, N);
    const chims = new THREE.InstancedMesh(this.keep(chimney), chimM, N);
    const winG = this.keep(new THREE.PlaneGeometry(0.24, 0.27));
    this.windows = new THREE.InstancedMesh(winG, this.keep(new THREE.MeshBasicMaterial({ map: this.keep(windowTexture(true)) })), N * 2);
    this.doors = new THREE.InstancedMesh(this.keep(new THREE.PlaneGeometry(0.21, 0.38)), this.keep(new THREE.MeshStandardMaterial({ color: '#5b3b2a', roughness: 0.7 })), N);
    this.doorways = new THREE.InstancedMesh(this.keep(new THREE.PlaneGeometry(0.21, 0.38)), this.keep(new THREE.MeshBasicMaterial({ color: '#ffd38a' })), N);
    this.seals = new THREE.InstancedMesh(
      this.keep(new THREE.PlaneGeometry(0.3, 0.3)),
      this.keep(new THREE.MeshBasicMaterial({ map: this.keep(sealTexture()), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.8, toneMapped: false })),
      N,
    );
    this.warmth = new THREE.InstancedMesh(
      this.keep(new THREE.PlaneGeometry(1.15, 1.15)),
      this.keep(new THREE.MeshBasicMaterial({ map: this.keep(glowTexture('rgba(255,255,255,1)', 'rgba(255,255,255,0)')), transparent: true, depthWrite: false, opacity: 0.85, toneMapped: false })),
      N,
    );
    this.warmth.renderOrder = 2;
    this.seals.renderOrder = 3;

    const roofs = Object.values(ROOF_HEX);
    const walls = ['#efe4d2', '#dbe5ee', '#f1ddd6', '#e1ead9', '#f3e8cc', '#ddd6ea', '#e9e9e9'];
    const q = new THREE.Quaternion();
    const one = new THREE.Vector3(1, 1, 1);
    const p = new THREE.Vector3();
    const upQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0));
    for (let i = 0; i < N; i++) {
      const x = i % GRID;
      const y = Math.floor(i / GRID);
      const h = hash(i);
      const X = hx(x);
      const Z = hz(y);
      // Small variety: a quarter turn of nothing, just slight scale.
      const s = 0.94 + h * 0.1;
      this.m4.compose(p.set(X, 0, Z), q.identity(), new THREE.Vector3(s, 0.92 + hash(i * 7) * 0.16, s));
      this.walls.setMatrixAt(i, this.m4);
      this.roofs.setMatrixAt(i, this.m4);
      caps.setMatrixAt(i, this.m4);
      chims.setMatrixAt(i, this.m4);
      this.walls.setColorAt(i, this.tmpC.set(walls[Math.floor(hash(i * 3) * walls.length)]!));
      this.roofs.setColorAt(i, this.tmpC.set(roofs[Math.floor(hash(i * 5) * roofs.length)]!));
      // South window (west of the door) and an east window.
      this.m4.compose(p.set(X - 0.2, 0.36, Z + (HOUSE_D / 2) * s + 0.004), q.identity(), one);
      this.windows.setMatrixAt(i * 2, this.m4);
      this.m4.compose(p.set(X + (HOUSE_W / 2) * s + 0.004, 0.36, Z), q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2), one);
      this.windows.setMatrixAt(i * 2 + 1, this.m4);
      q.identity();
      this.m4.compose(p.set(X + 0.22, 0.19, Z + (HOUSE_D / 2) * s + 0.005), q, one);
      this.doors.setMatrixAt(i, this.m4);
      this.doorways.setMatrixAt(i, this.zero());
      this.m4.compose(p.set(X + 0.22, 0.24, Z + (HOUSE_D / 2) * s + 0.012), q, one);
      this.seals.setMatrixAt(i, this.m4);
      this.seals.setColorAt(i, SEAL);
      this.m4.compose(p.set(sx(x), 0.012, sz(y)), upQ, one);
      this.warmth.setMatrixAt(i, this.zero());
      this.warmth.setColorAt(i, this.tmpC.set('#ffffff'));
    }
    for (const m of [this.walls, this.roofs, caps, chims]) {
      m.castShadow = true;
      m.receiveShadow = true;
    }
    for (const m of [this.walls, this.roofs, caps, chims, this.windows, this.doors, this.doorways, this.seals, this.warmth]) {
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
      this.scene.add(m);
    }
    this.paintWindows();
  }

  private zero() {
    return this.m4.makeScale(0, 0, 0);
  }

  private buildLamps() {
    // A lamp at every third lane crossing; Pip lights them at dusk and they go out as the night runs down.
    const spots: Array<[number, number]> = [];
    for (let y = 1; y < GRID; y += 3) for (let x = 1; x < GRID; x += 3) spots.push([cx(x) + CELL / 2 - 0.12, cz(y) - 0.18]);
    const n = spots.length;
    this.lampCount = n;
    const pole = new THREE.InstancedMesh(this.keep(new THREE.CylinderGeometry(0.03, 0.04, 1.4, 6).translate(0, 0.7, 0)), this.keep(new THREE.MeshStandardMaterial({ color: '#2a3140', roughness: 0.5, metalness: 0.4 })), n);
    this.lampBulbs = new THREE.InstancedMesh(this.keep(new THREE.SphereGeometry(0.085, 10, 8).translate(0, 1.45, 0)), this.keep(new THREE.MeshBasicMaterial({ color: '#ffffff', toneMapped: false })), n);
    this.lampGlows = new THREE.InstancedMesh(
      this.keep(new THREE.PlaneGeometry(2.4, 2.4)),
      this.keep(new THREE.MeshBasicMaterial({ map: this.keep(glowTexture('rgba(255,206,140,0.9)', 'rgba(255,206,140,0)')), transparent: true, depthWrite: false, opacity: 0.55 })),
      n,
    );
    this.lampGlows.renderOrder = 1;
    const upQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0));
    const q = new THREE.Quaternion();
    const one = new THREE.Vector3(1, 1, 1);
    spots.forEach(([x, z], i) => {
      this.m4.compose(new THREE.Vector3(x, 0, z), q, one);
      pole.setMatrixAt(i, this.m4);
      this.lampBulbs.setMatrixAt(i, this.m4);
      this.m4.compose(new THREE.Vector3(x, 0.008, z), upQ, one);
      this.lampGlows.setMatrixAt(i, this.m4);
      this.lampBulbs.setColorAt(i, this.tmpC.set('#ffd9a0'));
    });
    pole.castShadow = true;
    this.lampOrder = spots.map((_, i) => i).sort((a, b) => hash(a * 17 + 3) - hash(b * 17 + 3));
    this.scene.add(pole, this.lampBulbs, this.lampGlows);
  }

  private buildLantern() {
    const at = new THREE.Vector3(0, 0, HALF + 5.6);
    const stone = this.keep(new THREE.MeshStandardMaterial({ color: '#8e98a6', roughness: 0.9 }));
    const iron = this.keep(new THREE.MeshStandardMaterial({ color: '#232a36', roughness: 0.4, metalness: 0.6 }));
    const g = new THREE.Group();
    g.position.copy(at);
    const base = new THREE.Mesh(this.keep(new THREE.CylinderGeometry(1.5, 1.8, 0.5, 8)), stone);
    base.position.y = 0.25;
    const step = new THREE.Mesh(this.keep(new THREE.CylinderGeometry(1.1, 1.3, 0.4, 8)), stone);
    step.position.y = 0.7;
    const pillar = new THREE.Mesh(this.keep(new THREE.CylinderGeometry(0.32, 0.42, 3.2, 8)), stone);
    pillar.position.y = 2.5;
    const cage = new THREE.Mesh(this.keep(new THREE.CylinderGeometry(0.95, 0.75, 1.4, 6, 1, true)), this.keep(new THREE.MeshStandardMaterial({ color: '#cfe6f5', roughness: 0.1, transparent: true, opacity: 0.35, side: THREE.DoubleSide })));
    cage.position.y = 4.8;
    const cap = new THREE.Mesh(this.keep(new THREE.ConeGeometry(1.2, 0.9, 6)), iron);
    cap.position.y = 5.95;
    const ring = new THREE.Mesh(this.keep(new THREE.TorusGeometry(0.9, 0.07, 6, 24)), iron);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 4.1;
    for (const m of [base, step, pillar, cap, ring]) m.castShadow = m.receiveShadow = true;
    g.add(base, step, pillar, cage, cap, ring);
    // One flame per Ember: unlit until that Ember is claimed.
    const flameG = this.keep(new THREE.IcosahedronGeometry(0.22, 1));
    for (let i = 0; i < 3; i++) {
      const f = new THREE.Mesh(flameG, new THREE.MeshBasicMaterial({ color: '#4a5566', toneMapped: false }));
      this.disposables.push(f.material);
      const a = (i / 3) * Math.PI * 2;
      f.position.set(Math.sin(a) * 0.38, 4.75, Math.cos(a) * 0.38);
      g.add(f);
      this.lanternFlames.push(f);
    }
    this.lanternLight = new THREE.PointLight('#ffb35a', 0, 18, 1.6);
    this.lanternLight.position.y = 4.8;
    g.add(this.lanternLight);
    this.lanternGlow = new THREE.Mesh(
      this.keep(new THREE.PlaneGeometry(9, 9)),
      this.keep(new THREE.MeshBasicMaterial({ map: this.keep(glowTexture('rgba(255,190,110,0.9)', 'rgba(255,190,110,0)')), transparent: true, depthWrite: false, opacity: 0 })),
    );
    this.lanternGlow.rotation.x = -Math.PI / 2;
    this.lanternGlow.position.y = 0.02;
    g.add(this.lanternGlow);
    this.scene.add(g);
  }

  private buildForest() {
    const trunk = this.keep(new THREE.CylinderGeometry(0.08, 0.12, 0.6, 6).translate(0, 0.3, 0));
    const crown = this.keep(
      mergeGeometries([
        new THREE.ConeGeometry(0.9, 1.4, 8).translate(0, 1.1, 0),
        new THREE.ConeGeometry(0.7, 1.2, 8).translate(0, 1.7, 0),
        new THREE.ConeGeometry(0.45, 0.9, 8).translate(0, 2.3, 0),
      ])!,
    );
    const snowy = this.keep(new THREE.ConeGeometry(0.5, 0.55, 8).translate(0, 2.55, 0));
    const n = this.quality === 'high' ? 1100 : 520;
    const tM = new THREE.InstancedMesh(trunk, this.keep(new THREE.MeshStandardMaterial({ color: '#5a4030' })), n);
    const cM = new THREE.InstancedMesh(crown, this.keep(new THREE.MeshStandardMaterial({ color: '#2f5a45', roughness: 0.9 })), n);
    const sM = new THREE.InstancedMesh(snowy, this.keep(new THREE.MeshStandardMaterial({ color: '#f6f9fc', roughness: 0.9 })), n);
    let k = 0;
    for (let i = 0; k < n && i < n * 6; i++) {
      const a = hash(i * 11) * Math.PI * 2;
      const r = HALF + 3 + Math.pow(hash(i * 13), 0.7) * 60;
      const x = Math.sin(a) * r;
      const z = Math.cos(a) * r;
      // Keep the town square and the road south clear.
      if (Math.abs(x) < 9 && z > HALF - 1 && z < HALF + 14) continue;
      if (Math.abs(x) < HALF + 1.5 && Math.abs(z) < HALF + 1.5) continue;
      const s = 0.8 + hash(i * 17) * 0.9;
      this.m4.compose(new THREE.Vector3(x, 0, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), hash(i) * 6), new THREE.Vector3(s, s, s));
      tM.setMatrixAt(k, this.m4);
      cM.setMatrixAt(k, this.m4);
      sM.setMatrixAt(k, this.m4);
      k++;
    }
    for (const m of [tM, cM, sM]) {
      m.count = k;
      m.castShadow = true;
      this.scene.add(m);
    }
    // The mountain Lofi came down from, and its neighbours, to the north.
    const rock = this.keep(new THREE.MeshStandardMaterial({ color: '#7c8aa3', roughness: 1, flatShading: true }));
    const cap = this.keep(new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.9, flatShading: true }));
    for (let i = 0; i < 14; i++) {
      const a = -Math.PI / 2 - 0.9 + (i / 13) * 1.8 + (hash(i * 5) - 0.5) * 0.1;
      const r = 150 + hash(i * 7) * 60;
      const h = 30 + hash(i * 3) * 45 + (i === 6 ? 30 : 0);
      const m = new THREE.Mesh(this.keep(new THREE.ConeGeometry(h * 0.9, h, 7)), rock);
      m.position.set(Math.cos(a) * r, h / 2 - 2, Math.sin(a) * r);
      const c = new THREE.Mesh(this.keep(new THREE.ConeGeometry(h * 0.9 * 0.35, h * 0.35, 7)), cap);
      c.position.set(0, h / 2 - h * 0.175 + 0.2, 0);
      m.add(c);
      this.scene.add(m);
    }
  }

  /** Townsfolk out in the snow: they walk the lanes; Elder Maren and Pip wait by the Lantern. */
  private buildFolk() {
    const folk: Array<[string, string]> = [
      ['Odile', '#b5523b'], ['Bjorn', '#3b6fb5'], ['Hester', '#6a8f3b'], ['Gus', '#d08a2e'],
      ['Mira', '#7a4fb0'], ['Tomas', '#2f8a83'], ['Ines', '#c04a7a'], ['Ada', '#4b5d7a'],
      ['Rolf', '#8a5a3b'], ['Lene', '#2e6b4f'], ['Sami', '#a33b3b'], ['Juno', '#5a6ab5'],
    ];
    const still: Array<[string, string, number, number, number]> = [
      ['Maren', '#6b3a8a', -2.4, HALF + 3.4, 0.4],
      ['Pip', '#c9a227', 2.6, HALF + 3.9, -0.5],
    ];
    const make = (id: number, name: string, coat: string): Villager => ({
      id, name, coat, clue: 0, idleUntil: 0, lastTalk: 0, x: 0, y: 0, nx: 0, ny: 0, prog: 0, path: [], speed: 1, facing: 2,
    });
    folk.forEach(([name, coat], i) => {
      const v = make(i, name, coat);
      const view = buildVillager(v);
      view.root.scale.setScalar(1.35);
      const gx = Math.floor(hash(i * 7 + 1) * GRID);
      const gy = Math.floor(hash(i * 9 + 2) * GRID);
      this.folk.push({ view, v, gx, gy, tx: gx, ty: gy, k: 1, speed: 0.55 + hash(i) * 0.35 });
      this.scene.add(view.root);
    });
    still.forEach(([name, coat, x, z, face], i) => {
      const v = make(folk.length + i, name, coat);
      const view = buildVillager(v);
      view.root.scale.setScalar(1.45);
      this.folk.push({ view, v, gx: 0, gy: 0, tx: 0, ty: 0, k: 1, speed: 0, still: { x, z, face } });
      this.scene.add(view.root);
    });
  }

  private walkFolk(dt: number, t: number) {
    for (const f of this.folk) {
      let X: number;
      let Z: number;
      let dx = 0;
      let dz = 0;
      if (f.still) {
        X = f.still.x;
        Z = f.still.z;
        dx = Math.sin(f.still.face);
        dz = Math.cos(f.still.face);
      } else {
        f.k += (dt / 1000) * f.speed / CELL;
        if (f.k >= 1) {
          f.gx = f.tx;
          f.gy = f.ty;
          f.k = 0;
          // Keep walking the same way most of the time; turn at some crossings.
          const dirs: Array<[number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1]];
          const prev = f.v.facing;
          const options = dirs.filter(([a, b]) => f.gx + a >= 0 && f.gx + a < GRID && f.gy + b >= 0 && f.gy + b < GRID);
          const straight = options.find(([a, b]) => dirs[prev]?.[0] === a && dirs[prev]?.[1] === b);
          const pick = straight && Math.random() < 0.7 ? straight : options[Math.floor(Math.random() * options.length)]!;
          f.v.facing = dirs.indexOf(pick);
          f.tx = f.gx + pick[0];
          f.ty = f.gy + pick[1];
        }
        X = sx(f.gx) + (sx(f.tx) - sx(f.gx)) * f.k + 0.28;
        Z = sz(f.gy) + (sz(f.ty) - sz(f.gy)) * f.k + 0.22;
        dx = sx(f.tx) - sx(f.gx);
        dz = sz(f.ty) - sz(f.gy);
      }
      // updateVillager works in the practice town's 1-unit grid: hand it matching coordinates.
      const ux = X - 0.18 - 0.5 + 12;
      const uy = Z - 0.1 - 0.5 + 12;
      f.v.x = ux;
      f.v.y = uy;
      f.v.nx = ux + Math.sign(dx) * (f.still ? 0 : 1);
      f.v.ny = uy + Math.sign(dz) * (f.still ? 0 : 1);
      f.v.prog = 0;
      updateVillager(f.view, f.v, dt, t, !!f.still, f.still ? { x: X + dx, z: Z + dz } : null);
    }
  }

  // --- State --------------------------------------------------------------------------------

  /** New chain state: decide what every door shows. */
  setState(s: HuntSceneState) {
    const prev = this.state;
    this.state = s;
    if (s.thaw && !prev?.thaw) this.thawStart = performance.now();
    const rows = s.thaw ? this.thawRows : 0;
    for (let i = 0; i < N; i++) {
      const x = i % GRID;
      const y = Math.floor(i / GRID);
      const mine = s.tiles.get(`${x},${y}`) ?? null;
      const pub = s.trail.resolved.get(`${x},${y}`);
      const thawed = s.thaw && y < rows ? s.thaw[i]! : undefined;
      const kind = mine?.kind ?? pub ?? thawed;
      this.known[i] = kind === undefined ? null : { kind, mine };
    }
    this.paintDoors();
    this.paintWindows();
    this.paintWarmth();
    this.syncMarkers();
    this.syncDrifts();
    this.syncYetis();
  }

  private paintDoors() {
    const q = new THREE.Quaternion();
    const one = new THREE.Vector3(1, 1, 1);
    const p = new THREE.Vector3();
    for (let i = 0; i < N; i++) {
      const open = this.known[i] ? 1 : 0;
      if (open === this.opened[i]) continue;
      this.opened[i] = open;
      const x = i % GRID;
      const y = Math.floor(i / GRID);
      const s = 0.94 + hash(i) * 0.1;
      if (open) {
        this.doors.setMatrixAt(i, this.zero());
        this.seals.setMatrixAt(i, this.zero());
        this.m4.compose(p.set(hx(x) + 0.22, 0.19, hz(y) + (HOUSE_D / 2) * s + 0.005), q, one);
        this.doorways.setMatrixAt(i, this.m4);
      } else {
        this.m4.compose(p.set(hx(x) + 0.22, 0.19, hz(y) + (HOUSE_D / 2) * s + 0.005), q, one);
        this.doors.setMatrixAt(i, this.m4);
        this.m4.compose(p.set(hx(x) + 0.22, 0.24, hz(y) + (HOUSE_D / 2) * s + 0.012), q, one);
        this.seals.setMatrixAt(i, this.m4);
        this.doorways.setMatrixAt(i, this.zero());
      }
    }
    this.doors.instanceMatrix.needsUpdate = true;
    this.seals.instanceMatrix.needsUpdate = true;
    this.doorways.instanceMatrix.needsUpdate = true;
  }

  /** Sealed windows are frosted dark; opened ones show the clue's warmth or what's inside. */
  private paintWindows() {
    for (let i = 0; i < N; i++) {
      const k = this.known[i];
      let c = '#2c3a55';
      if (k) {
        if (k.kind === TileKind.CREVASSE) c = '#141c2a';
        else if (k.kind === TileKind.RELIC) c = '#ffd36b';
        else if (k.mine && k.mine.clueOk !== false) c = WARM[k.mine.warmth] ?? '#ffe2a8';
        else c = '#b9a27a';
      } else if (hash(i * 29) < 0.18) c = '#4a4a52';
      this.tmpC.set(c);
      this.windows.setColorAt(i * 2, this.tmpC);
      this.windows.setColorAt(i * 2 + 1, this.tmpC);
    }
    if (this.windows.instanceColor) this.windows.instanceColor.needsUpdate = true;
  }

  /** Your clues glow on the doorstep: the warmer, the closer an Ember. */
  private paintWarmth() {
    const upQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0));
    const one = new THREE.Vector3(1, 1, 1);
    const p = new THREE.Vector3();
    for (let i = 0; i < N; i++) {
      const k = this.known[i];
      const show = k?.mine && k.kind === TileKind.SNOW && k.mine.clueOk !== false;
      if (!show) {
        this.warmth.setMatrixAt(i, this.zero());
        continue;
      }
      const x = i % GRID;
      const y = Math.floor(i / GRID);
      this.m4.compose(p.set(sx(x), 0.014, sz(y)), upQ, one);
      this.warmth.setMatrixAt(i, this.m4);
      this.warmth.setColorAt(i, this.tmpC.set(WARM[k!.mine!.warmth] ?? '#ffffff'));
    }
    this.warmth.instanceMatrix.needsUpdate = true;
    if (this.warmth.instanceColor) this.warmth.instanceColor.needsUpdate = true;
  }

  private mat(key: string, make: () => THREE.Material) {
    return (this.mats[key] ??= this.keep(make()));
  }
  private geo(key: string, make: () => THREE.BufferGeometry) {
    return (this.geos[key] ??= this.keep(make()));
  }

  /** What stands on an opened doorstep. */
  private makeMarker(kind: number): THREE.Object3D {
    const g = new THREE.Group();
    if (kind === TileKind.CREVASSE) {
      const ice = new THREE.Mesh(
        this.geo('ice', () => new THREE.CircleGeometry(0.5, 24)),
        this.mat('ice', () => new THREE.MeshStandardMaterial({ color: '#27486b', roughness: 0.15, metalness: 0.1, map: crackTexture(), transparent: true, opacity: 0.92 })),
      );
      ice.rotation.x = -Math.PI / 2;
      ice.position.y = 0.016;
      const pole = new THREE.Mesh(this.geo('pole', () => new THREE.CylinderGeometry(0.012, 0.012, 0.5, 5).translate(0, 0.25, 0)), this.mat('pole', () => new THREE.MeshStandardMaterial({ color: '#333' })));
      pole.position.set(0.38, 0, -0.3);
      const flag = new THREE.Mesh(this.geo('flag', () => new THREE.PlaneGeometry(0.18, 0.11).translate(0.09, 0.44, 0)), this.mat('flag', () => new THREE.MeshStandardMaterial({ color: '#e0473b', side: THREE.DoubleSide })));
      flag.position.copy(pole.position);
      g.add(ice, pole, flag);
    } else if (kind === TileKind.GOGGLES) {
      const post = new THREE.Mesh(this.geo('lpost', () => new THREE.CylinderGeometry(0.02, 0.025, 0.5, 6).translate(0, 0.25, 0)), this.mat('iron', () => new THREE.MeshStandardMaterial({ color: '#2a3140', metalness: 0.5, roughness: 0.4 })));
      const box = new THREE.Mesh(this.geo('lbox', () => new THREE.BoxGeometry(0.13, 0.17, 0.13).translate(0, 0.58, 0)), this.mat('lglass', () => new THREE.MeshBasicMaterial({ color: '#9fe3ff', toneMapped: false })));
      const glow = new THREE.Mesh(this.geo('lglow', () => new THREE.PlaneGeometry(1.1, 1.1)), this.mat('lglowm', () => new THREE.MeshBasicMaterial({ map: glowTexture('rgba(150,220,255,0.9)', 'rgba(150,220,255,0)'), transparent: true, depthWrite: false })));
      glow.rotation.x = -Math.PI / 2;
      glow.position.y = 0.015;
      post.position.set(0.3, 0, -0.32);
      box.position.copy(post.position);
      g.add(post, box, glow);
    } else if (kind === TileKind.ROPE) {
      const mug = new THREE.Mesh(this.geo('mug', () => new THREE.CylinderGeometry(0.09, 0.08, 0.17, 14).translate(0, 0.085, 0)), this.mat('mug', () => new THREE.MeshStandardMaterial({ color: '#c0392b', roughness: 0.5 })));
      const cocoa = new THREE.Mesh(this.geo('cocoa', () => new THREE.CircleGeometry(0.08, 14)), this.mat('cocoa', () => new THREE.MeshStandardMaterial({ color: '#f4ead8', roughness: 0.9 })));
      cocoa.rotation.x = -Math.PI / 2;
      cocoa.position.y = 0.165;
      const handle = new THREE.Mesh(this.geo('handle', () => new THREE.TorusGeometry(0.05, 0.014, 6, 12)), mug.material);
      handle.position.set(0.1, 0.09, 0);
      mug.add(cocoa, handle);
      mug.position.set(0.28, 0, -0.3);
      const glow = new THREE.Mesh(this.geo('lglow', () => new THREE.PlaneGeometry(1.1, 1.1)), this.mat('cglow', () => new THREE.MeshBasicMaterial({ map: glowTexture('rgba(255,180,120,0.6)', 'rgba(255,180,120,0)'), transparent: true, depthWrite: false })));
      glow.rotation.x = -Math.PI / 2;
      glow.position.y = 0.015;
      g.add(mug, glow);
    } else if (kind === TileKind.RELIC) {
      const orb = new THREE.Mesh(this.geo('ember', () => new THREE.IcosahedronGeometry(0.17, 1)), new THREE.MeshBasicMaterial({ color: '#ffb340', toneMapped: false }));
      this.disposables.push(orb.material);
      orb.position.y = 0.75;
      orb.name = 'orb';
      const beamM = new THREE.ShaderMaterial({
        vertexShader: RELIC_BEAM_VERT,
        fragmentShader: RELIC_BEAM_FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        uniforms: { uColor: { value: new THREE.Color('#ffc23a') }, uTime: { value: 0 }, uOpacity: { value: 0.65 } },
      });
      this.disposables.push(beamM);
      this.beams.push(beamM);
      const beam = new THREE.Mesh(this.geo('beam', () => new THREE.CylinderGeometry(0.3, 0.3, 7, 16, 1, true).translate(0, 3.5, 0)), beamM);
      beam.name = 'beam';
      const glow = new THREE.Mesh(this.geo('rglow', () => new THREE.PlaneGeometry(1.8, 1.8)), this.mat('rglowm', () => new THREE.MeshBasicMaterial({ map: glowTexture('rgba(255,190,80,1)', 'rgba(255,190,80,0)'), transparent: true, depthWrite: false })));
      glow.rotation.x = -Math.PI / 2;
      glow.position.y = 0.016;
      g.add(orb, beam, glow);
    }
    return g;
  }

  private syncMarkers() {
    const s = this.state!;
    for (let i = 0; i < N; i++) {
      const k = this.known[i];
      const want = k && k.kind !== TileKind.SNOW ? k.kind : -1;
      const have = this.markers.get(i);
      if (have && have.kind !== want) {
        this.scene.remove(have.obj);
        this.markers.delete(i);
      }
      if (want < 0) continue;
      let m = this.markers.get(i);
      if (!m) {
        const obj = this.makeMarker(want);
        obj.position.set(sx(i % GRID), 0, sz(Math.floor(i / GRID)));
        this.scene.add(obj);
        m = { kind: want, obj, claimed: false };
        this.markers.set(i, m);
      }
      if (want === TileKind.RELIC) {
        // A claimed Ember has been carried to the Great Lantern: only a faint glow is left.
        m.claimed = s.claimed.includes(i) || (!!s.game && s.game.relics <= 1 && !!s.trail.finder);
        const beam = m.obj.getObjectByName('beam');
        const orb = m.obj.getObjectByName('orb');
        if (beam) beam.visible = !m.claimed;
        if (orb) orb.visible = !m.claimed;
      }
    }
  }

  private syncDrifts() {
    const s = this.state!;
    const live = s.now < s.driftUntil ? new Set(s.drifts) : new Set<number>();
    for (const [i, o] of this.drifts) {
      if (!live.has(i)) {
        this.scene.remove(o);
        this.drifts.delete(i);
      }
    }
    for (const i of live) {
      if (this.drifts.has(i)) continue;
      const g = new THREE.Group();
      const mound = new THREE.Mesh(this.geo('mound', () => new THREE.SphereGeometry(0.55, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2)), this.mat('mound', () => new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.95 })));
      mound.scale.set(1.1, 0.7, 1);
      mound.castShadow = mound.receiveShadow = true;
      const bar = new THREE.Mesh(this.geo('bar', () => new THREE.BoxGeometry(0.9, 0.08, 0.04).translate(0, 0.42, 0.45)), this.mat('bar', () => new THREE.MeshStandardMaterial({ color: '#e8862f', roughness: 0.6 })));
      const blink = new THREE.Mesh(this.geo('blink', () => new THREE.SphereGeometry(0.04, 8, 6).translate(0.4, 0.5, 0.45)), this.mat('blink', () => new THREE.MeshBasicMaterial({ color: '#ffb000', toneMapped: false })));
      blink.name = 'blink';
      g.add(mound, bar, blink);
      g.position.set(sx(i % GRID), 0, sz(Math.floor(i / GRID)));
      this.scene.add(g);
      this.drifts.set(i, g);
    }
  }

  private syncYetis() {
    const s = this.state!;
    const seen = new Set<string>();
    let r = 0;
    const ids = [...s.trail.explorers.keys()].sort();
    for (const id of ids) {
      const e = s.trail.explorers.get(id)!;
      if (e.withdrawn) continue;
      const me = (!!s.me && s.me.id === id) || (!!s.address && sameId(e.owner, s.address));
      seen.add(id);
      let y = this.yetis.get(id);
      const at = me && s.me ? { x: s.me.x, y: s.me.y } : { x: e.x, y: e.y };
      if (!y) {
        const color = me ? LOFI : RIVALS[r % RIVALS.length]!;
        const view = buildYeti(color, me, me);
        view.root.scale.setScalar(me ? 1.3 : 1.15);
        this.scene.add(view.root);
        y = { view, color, me, glide: { fx: at.x, fy: at.y, tx: at.x, ty: at.y, t0: 0, yaw: 0 } };
        this.yetis.set(id, y);
        if (me) this.target.set(sx(at.x), 0, sz(at.y));
      } else if (y.glide.tx !== at.x || y.glide.ty !== at.y) {
        const now = performance.now();
        const cur = this.glidePos(y.glide, now);
        const dx = at.x - cur.x;
        const dy = at.y - cur.y;
        y.glide = { fx: cur.x, fy: cur.y, tx: at.x, ty: at.y, t0: now, yaw: Math.atan2(dx, -dy) };
      }
      if (!me) r++;
    }
    for (const [id, y] of this.yetis) {
      if (!seen.has(id)) {
        this.scene.remove(y.view.root);
        this.yetis.delete(id);
      }
    }
  }

  private glidePos(g: Glide, now: number) {
    const dist = Math.hypot(g.tx - g.fx, g.ty - g.fy);
    const dur = 900 * Math.max(1, Math.min(3, dist));
    const k = Math.min(1, (now - g.t0) / dur);
    const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
    return { x: g.fx + (g.tx - g.fx) * e, y: g.fy + (g.ty - g.fy) * e, done: k >= 1 };
  }

  // --- Interaction ------------------------------------------------------------------------

  resize(w: number, h: number) {
    if (w === this.size.w && h === this.size.h) return;
    this.size = { w, h };
    this.renderer.setSize(w, h, false);
    this.composer?.setSize(w, h);
    this.bloom?.setSize(w / 2, h / 2);
    this.camera.aspect = w / h;
    this.camera.fov = w / h < 0.8 ? 50 : 38;
    this.camera.updateProjectionMatrix();
  }

  /** Turn the chase camera (a drag on the view). */
  lookBy(dx: number, dy: number) {
    this.camYaw -= dx * 0.006;
    this.pitch = THREE.MathUtils.clamp(this.pitch + dy * 0.004, 0.12, 1.25);
  }

  /** Lots Lofi may step onto now: a soft ring on each doorstep. */
  setSteps(lots: Array<[number, number]>) {
    this.stepLots = lots;
  }

  private paintSteps(t: number) {
    const show = this.free && !this.intro && !this.state?.thaw ? this.stepLots : [];
    while (this.stepRings.length < show.length) {
      const ring = new THREE.Mesh(
        this.geo('stepRing', () => new THREE.RingGeometry(0.2, 0.3, 40).rotateX(-Math.PI / 2)),
        this.mat('stepRing', () => new THREE.MeshBasicMaterial({ color: '#7fd8ff', transparent: true, opacity: 0.8, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false })),
      );
      ring.renderOrder = 4;
      this.scene.add(ring);
      this.stepRings.push(ring);
    }
    this.stepRings.forEach((r, i) => {
      const lot = show[i];
      r.visible = !!lot;
      if (!lot) return;
      r.position.set(sx(lot[0]), 0.03, sz(lot[1]));
      r.scale.setScalar(1 + Math.sin(t / 260 + i) * 0.12);
    });
  }

  zoomBy(f: number) {
    this.zoom = THREE.MathUtils.clamp(this.zoom * f, 7, 80);
  }

  /** Screen point to a tile: a cottage hit counts as its lot. */
  pick(clientX: number, clientY: number): { x: number; y: number } | null {
    const r = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    this.ray.setFromCamera(ndc, this.camera);
    const hit = this.ray.intersectObjects([this.walls, this.roofs], false)[0];
    if (hit && hit.instanceId !== undefined) return { x: hit.instanceId % GRID, y: Math.floor(hit.instanceId / GRID) };
    const p = new THREE.Vector3();
    if (!this.ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), p)) return null;
    const x = Math.floor((p.x + HALF) / CELL);
    const y = GRID - 1 - Math.floor((p.z + HALF) / CELL);
    if (x < 0 || y < 0 || x >= GRID || y >= GRID) return null;
    return { x, y };
  }

  /** A speech bubble over a door, e.g. Elder Maren: "The seal holds." */
  say(x: number, y: number, title: string, text: string, tone = 'seal', ms = 4200) {
    this.bubble = { x, y, title, text, tone, until: performance.now() + ms };
    if (tone === 'seal') this.knockFx = { x, y, t0: performance.now() };
  }

  // --- Frame --------------------------------------------------------------------------------

  render(dt: number, t: number) {
    const s = this.state;
    if (!s) return;
    const now = performance.now();
    // The thaw opens doors row by row from base camp.
    if (s.thaw && this.thawRows < GRID) {
      const rows = Math.min(GRID, Math.floor((now - this.thawStart) / 260));
      if (rows !== this.thawRows) {
        this.thawRows = rows;
        this.setState(s);
      }
    }
    const g = s.game;
    const span = g ? Math.max(1, g.endsAt - g.openAt) : 1;
    const left = g ? THREE.MathUtils.clamp((g.endsAt - s.now) / span, 0, 1) : 1;
    const night = s.thaw ? 0 : THREE.MathUtils.clamp(0.15 + (1 - left) * 0.85, 0, 1);
    const blizzard = s.now < s.driftUntil && s.drifts.length > 0 && !s.thaw;
    this.storm += ((blizzard ? 1 : 0) - this.storm) * Math.min(1, dt / 900);
    this.light(night, !!s.thaw, t);
    this.lamps(s.thaw ? 0 : left, t);
    this.lantern(t);

    // Yetis.
    let mePos: { x: number; y: number } | null = null;
    for (const [id, y] of this.yetis) {
      const e = s.trail.explorers.get(id);
      // On foot the camera is close: yetis to cottage scale.
      y.view.root.scale.setScalar(this.free ? (y.me ? 0.92 : 0.86) : y.me ? 1.3 : 1.15);
      if (y.me && this.free) {
        const f = this.free;
        const still = y.view.speed < 0.3;
        poseYeti(y.view, f.x, f.z, f.yaw, { frozen: !!e?.frozen, searching: still && !!s.revealing, celebrate: !!e?.finder && still, driving: null }, dt, t);
        y.view.root.position.y = f.y;
        if (f.y < 0.02) this.footprints(id, y.view, true);
        mePos = { x: 0, y: 0 };
        continue;
      }
      const p = this.glidePos(y.glide, now);
      const walking = !p.done;
      const frozen = !!e?.frozen && !walking;
      const finder = !!e?.finder && !walking;
      const searching = y.me && !walking && !!s.revealing;
      poseYeti(y.view, sx(p.x), sz(p.y), walking ? y.glide.yaw : y.view.yaw, { frozen, searching, celebrate: finder, driving: null }, dt, t);
      this.footprints(id, y.view, y.me);
      if (y.me) mePos = p;
    }
    this.paintSteps(t);

    // Camera: follow Lofi. Spectators follow the pack; the Thaw sweeps north with the dawn.
    const wide = this.spectator || !mePos;
    let want: THREE.Vector3;
    let zoom = this.zoom;
    let tiltDeg = this.camera.aspect < 0.8 ? 47 : 40;
    if (this.intro) {
      const a = t / 16000;
      want = new THREE.Vector3(Math.sin(a) * 6, 0, Math.cos(a) * 6);
      zoom = 46;
      tiltDeg = 34;
    } else if (s.thaw) {
      const front = Math.min(GRID - 1, this.thawRows);
      want = this.thawRows < GRID ? new THREE.Vector3(0, 0, cz(front) + 4) : new THREE.Vector3(0, 0, 2);
      zoom = this.thawRows < GRID ? Math.max(this.zoom, 30) : Math.max(this.zoom, 50);
      tiltDeg = 46;
    } else if (wide) {
      // The middle of the active yetis, so the camera sits where the hunt is.
      let n = 0;
      const c = new THREE.Vector3();
      for (const [id, y] of this.yetis) {
        const e = s.trail.explorers.get(id);
        if (!e || e.frozen || e.finder) continue;
        c.add(y.view.root.position);
        n++;
      }
      want = n ? c.multiplyScalar(1 / n) : new THREE.Vector3(0, 0, 8);
      zoom = Math.max(this.zoom, 30);
      tiltDeg = 46;
    } else if (this.free) want = new THREE.Vector3(this.free.x, 0, this.free.z);
    else want = new THREE.Vector3(sx(mePos!.x), 0, sz(mePos!.y));
    const chase = !!this.free && !this.intro && !s.thaw && !wide;
    this.target.lerp(want, 1 - Math.exp(-dt / (s.thaw ? 500 : chase ? 60 : 220)));
    if (chase) {
      // Behind Lofi's shoulder, turned with a drag; zoom pulls back.
      const d = THREE.MathUtils.clamp(this.zoom * 0.42, 2.6, 22);
      const fx = Math.sin(this.camYaw);
      const fz = Math.cos(this.camYaw);
      const cam = new THREE.Vector3(this.target.x - fx * d * Math.cos(this.pitch), 0.7 + d * Math.sin(this.pitch), this.target.z - fz * d * Math.cos(this.pitch));
      this.camera.position.lerp(cam, 1 - Math.exp(-dt / 70));
      this.camera.lookAt(this.target.x + fx * 0.6, 0.62, this.target.z + fz * 0.6);
    } else {
      const tilt = THREE.MathUtils.degToRad(tiltDeg);
      const cam = new THREE.Vector3(this.target.x, Math.sin(tilt) * zoom, this.target.z + Math.cos(tilt) * zoom);
      this.camera.position.lerp(cam, 1 - Math.exp(-dt / 160));
      this.camera.lookAt(this.target.x, 0.3, this.target.z);
    }
    this.sky.position.copy(this.camera.position);
    this.sun.target.position.copy(this.target);
    const sunDir = (this.sky.material as THREE.ShaderMaterial).uniforms.uSunDir!.value as THREE.Vector3;
    this.sun.position.copy(this.target).addScaledVector(sunDir, 50);
    const shadowSpan = wide || s.thaw ? 40 : 22;
    const sc = this.sun.shadow.camera;
    if (sc.right !== shadowSpan) {
      sc.left = sc.bottom = -shadowSpan;
      sc.right = sc.top = shadowSpan;
      sc.updateProjectionMatrix();
    }

    // Seals pulse; the one you knocked on flares.
    const sealM = this.seals.material as THREE.MeshBasicMaterial;
    sealM.opacity = this.intro ? 0.75 + Math.sin(t / 300) * 0.25 : (s.thaw ? 0.4 : 0.62) + Math.sin(t / 700) * 0.18;
    if (this.knockFx) {
      const k = (now - this.knockFx.t0) / 900;
      const i = ti(this.knockFx.x, this.knockFx.y);
      if (k >= 1 || this.opened[i]) {
        this.seals.setColorAt(i, SEAL);
        this.knockFx = null;
      } else {
        this.seals.setColorAt(i, this.tmpC.set('#ffffff').lerp(SEAL, k).multiplyScalar(1 + (1 - k) * 2));
      }
      if (this.seals.instanceColor) this.seals.instanceColor.needsUpdate = true;
    }
    for (const b of this.beams) b.uniforms.uTime!.value = t / 1000;
    for (const m of this.markers.values()) {
      if (m.kind !== TileKind.RELIC || m.claimed) continue;
      const orb = m.obj.getObjectByName('orb');
      if (orb) {
        orb.position.y = 0.75 + Math.sin(t / 500) * 0.06;
        orb.rotation.y = t / 900;
      }
    }
    this.walkFolk(dt, t);
    for (const d of this.drifts.values()) {
      const b = d.getObjectByName('blink');
      if (b) b.visible = Math.floor(t / 450) % 2 === 0;
    }

    this.smoke.mesh.userData.camQuat = this.camera.quaternion;
    this.smoke.update(dt, t);
    this.snow.update(t, this.target, this.storm, this.renderer.getPixelRatio());

    if (this.composer) this.composer.render(dt / 1000);
    else this.renderer.render(this.scene, this.camera);
    this.updateLabels(now);
  }

  private light(night: number, dawn: boolean, t: number) {
    const u = (this.sky.material as THREE.ShaderMaterial).uniforms;
    const k = THREE.MathUtils.smoothstep(night, 0, 1);
    const a = dawn ? K.dawn : K.dusk;
    const mix = (from: THREE.Color, to: THREE.Color, out: THREE.Color) => out.copy(from).lerp(to, k).lerp(STORM, this.storm * 0.75);
    mix(a.top, K.night.top, u.uTop!.value);
    mix(a.mid, K.night.mid, u.uMid!.value);
    mix(a.low, K.night.low, u.uLow!.value);
    u.uSunCol!.value.copy(a.sun).lerp(K.night.sun, k).multiplyScalar(1 - this.storm * 0.8);
    u.uNight!.value = k * (1 - this.storm);
    u.uTime!.value = t / 1000;
    const sunEl = dawn ? 0.18 : THREE.MathUtils.lerp(0.32, 0.55, k);
    const az = dawn ? 1.1 : THREE.MathUtils.lerp(-0.9, 0.7, k);
    (u.uSunDir!.value as THREE.Vector3).set(Math.sin(az) * Math.cos(sunEl), Math.sin(sunEl), Math.cos(az) * Math.cos(sunEl)).normalize();
    this.sun.color.copy(a.sun).lerp(K.night.sun, k);
    this.sun.intensity = THREE.MathUtils.lerp(dawn ? 2.6 : 2.3, 0.55, k) * (1 - this.storm * 0.6);
    this.hemi.color.copy(a.hemiSky).lerp(K.night.hemiSky, k).lerp(STORM, this.storm * 0.5);
    this.hemi.groundColor.copy(a.hemiGround).lerp(K.night.hemiGround, k);
    this.hemi.intensity = THREE.MathUtils.lerp(1.15, 0.75, k) + this.storm * 0.3;
    const fog = this.scene.fog as THREE.Fog;
    mix(a.fog, K.night.fog, fog.color);
    fog.near = THREE.MathUtils.lerp(30, 4, this.storm);
    fog.far = THREE.MathUtils.lerp(150, 30, this.storm);
    (this.doorways.material as THREE.MeshBasicMaterial).color.set('#ffd38a').multiplyScalar(0.7 + k * 0.5);
    this.renderer.toneMappingExposure = THREE.MathUtils.lerp(1.1, 1.3, k);
    if (this.bloom) this.bloom.strength = 0.35 + k * 0.35;
  }

  /** Pip's lamps are the clock: they go out one by one as the night runs down. */
  private lampsLit = -1;
  private lamps(left: number, t: number) {
    const lit = Math.ceil(this.lampCount * left);
    if (lit === this.lampsLit) return;
    this.lampsLit = lit;
    const upQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0));
    let changed = false;
    this.lampOrder.forEach((i, rank) => {
      const on = rank < lit;
      const c = on ? '#ffd9a0' : '#3a3f4a';
      this.lampBulbs.setColorAt(i, this.tmpC.set(c));
      const p = new THREE.Vector3();
      this.lampBulbs.getMatrixAt(i, this.m4);
      p.setFromMatrixPosition(this.m4);
      this.m4.compose(p.setY(0.008), upQ, new THREE.Vector3(1, 1, 1).multiplyScalar(on ? 1 : 0));
      this.lampGlows.setMatrixAt(i, this.m4);
      changed = true;
    });
    if (changed) {
      if (this.lampBulbs.instanceColor) this.lampBulbs.instanceColor.needsUpdate = true;
      this.lampGlows.instanceMatrix.needsUpdate = true;
    }
    void t;
  }

  /** One flame for every Ember claimed. */
  private lantern(t: number) {
    const s = this.state!;
    const total = Math.max(1, Math.min(3, s.game?.relics ?? 1));
    const found = s.game ? (s.game.relics > 1 ? s.game.finders.length : s.trail.finder ? 1 : 0) : 0;
    this.lanternFlames.forEach((f, i) => {
      f.visible = i < total;
      const on = i < found;
      (f.material as THREE.MeshBasicMaterial).color.set(on ? '#ffb340' : '#4a5566');
      f.scale.setScalar(on ? 1 + Math.sin(t / 160 + i) * 0.12 : 0.8);
    });
    const k = found / total;
    this.lanternLight.intensity = k * 30;
    (this.lanternGlow.material as THREE.MeshBasicMaterial).opacity = k * 0.8;
  }

  private footprints(id: string, v: YetiView, me: boolean) {
    const x = v.root.position.x;
    const z = v.root.position.z;
    const last = this.lastStep.get(id);
    if (!last) {
      this.lastStep.set(id, { x, z, left: false });
      return;
    }
    if (Math.hypot(x - last.x, z - last.z) < 0.22) return;
    last.left = !last.left;
    last.x = x;
    last.z = z;
    this.prints.add(x, z, v.yaw, last.left);
    if (me) this.onFootstep?.();
  }

  // --- Labels --------------------------------------------------------------------------------

  private label(key: string, cls: string): Label {
    let l = this.labels.get(key);
    if (!l) {
      const el = document.createElement('div');
      el.className = cls;
      this.overlay.appendChild(el);
      l = { el, on: true };
      this.labels.set(key, l);
    }
    return l;
  }

  private place(l: Label, x: number, y: number, z: number, html: string | null) {
    const v = new THREE.Vector3(x, y, z).project(this.camera);
    const visible = html !== null && v.z < 1 && Math.abs(v.x) < 1.15 && Math.abs(v.y) < 1.15;
    if (visible !== l.on) {
      l.el.style.display = visible ? '' : 'none';
      l.on = visible;
    }
    if (!visible) return;
    if (l.el.dataset.html !== html) {
      l.el.innerHTML = html!;
      l.el.dataset.html = html!;
    }
    const px = ((v.x + 1) / 2) * this.size.w;
    const py = ((1 - v.y) / 2) * this.size.h;
    l.el.style.transform = `translate3d(${px.toFixed(1)}px, ${py.toFixed(1)}px, 0) translate(-50%, -100%)`;
  }

  private updateLabels(now: number) {
    const s = this.state!;
    const wide = this.spectator;
    // Name tags.
    const finders = s.game?.finders ?? [];
    for (const [id, y] of this.yetis) {
      const e = s.trail.explorers.get(id);
      const { x, z } = y.view.root.position;
      const rank = e?.finder ? finders.findIndex((f) => sameId(f, e.owner)) : -1;
      const name = y.me ? 'Lofi' : `Yeti ${e ? shortAddr(e.owner) : ''}`;
      this.place(this.label(`tag-${id}`, 't3-tag'), x, y.me ? 1.95 : 1.7, z, wide && !y.me ? null : `<span style="--c:${y.color}">${name}${y.me ? ' <em>you</em>' : ''}</span>`);
      let status: string | null = null;
      if (e?.frozen) status = `<span class="t3-pill ice">❄ frozen</span>`;
      else if (e?.finder) status = `<span class="t3-rank">${rank >= 0 ? rank + 1 : '★'}</span>`;
      else if (y.me && s.revealing) status = `<span class="t3-pill seal">opening the seal…</span>`;
      this.place(this.label(`st-${id}`, 't3-status'), x, y.me ? 2.45 : 2.15, z, status);
    }
    // Clues on doorsteps you can read now: your tile and any your lantern reaches.
    const me = s.me;
    const want = new Set<string>();
    if (me && !s.thaw) {
      const r = me.vision;
      for (let dy = -r; dy <= r; dy++)
        for (let dx = -r; dx <= r; dx++) {
          const x = me.x + dx;
          const y = me.y + dy;
          const tile = s.tiles.get(`${x},${y}`);
          if (!tile || tile.clueOk === false) continue;
          const key = `clue-${x},${y}`;
          want.add(key);
          const kind = tile.kind;
          const html =
            kind === TileKind.SNOW
              ? `<span class="t3-clue" style="--w:${WARM[tile.warmth]}"><b>${tile.warmth}</b>${tile.hazards ? `<i>⚠ ${tile.hazards}</i>` : ''}</span>`
              : `<span class="t3-clue k${kind}">${KIND_WORD[kind] ?? ''}</span>`;
          this.place(this.label(key, 't3-cluewrap'), sx(x), 0.05, sz(y) + 0.62, html);
        }
    }
    for (const [key, l] of this.labels) {
      if (key.startsWith('clue-') && !want.has(key)) this.place(l, 0, 0, 0, null);
    }
    // Bubble.
    const b = this.bubble && now < this.bubble.until ? this.bubble : null;
    this.place(
      this.label('bubble', 't3-bubble'),
      b ? hx(b.x) + 0.22 : 0,
      1.25,
      b ? hz(b.y) + HOUSE_D / 2 : 0,
      b ? `<b>${esc(b.title)}</b>${esc(b.text)}` : null,
    );
    const lb = this.labels.get('bubble');
    if (lb && b) lb.el.dataset.tone = b.tone;
  }

  dispose() {
    for (const l of this.labels.values()) l.el.remove();
    this.labels.clear();
    for (const d of this.disposables.splice(0)) d.dispose();
    for (const m of [this.walls, this.roofs, this.windows, this.doors, this.doorways, this.seals, this.warmth, this.lampBulbs, this.lampGlows]) m?.dispose();
    disposeActors();
    disposeFx();
    this.composer?.dispose();
    this.renderer.dispose();
  }
}

const KIND_WORD: Record<number, string> = { 1: 'Thin ice', 2: 'Lantern', 3: 'Cocoa', 4: 'Ember' };

function shortAddr(a: string) {
  return a.length > 10 ? `${a.slice(2, 6)}` : a;
}

function esc(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function hash(n: number) {
  let x = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}
