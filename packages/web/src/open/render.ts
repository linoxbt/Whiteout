/**
 * Hollowmere open world in 3D. Draws the OpenWorld physics state every frame:
 * the town (reused from the 3D town, scaled to metres), knockable street props,
 * people with walk, dodge and ragdoll poses, cars with steering wheels, brake
 * lights and hazard blinkers, the Constable's light bar, snow, smoke and puffs.
 * A third-person camera follows Lofi on foot or in a car, can be dragged to look
 * around, and pulls in rather than clip through a house.
 */
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import type { TownGame, Villager } from '../town/sim';
import { Tile, W, H, idx, type Town } from '../town/world';
import { buildCar, buildVillager, buildYeti, disposeActors, poseYeti, type CarView, type VillagerView, type YetiView } from '../town3d/actors';
import { buildMarkers, buildPrints, buildSmoke, buildSnowfall, disposeFx, type Markers, type Prints, type Smoke, type Snowfall } from '../town3d/fx';
import { DUSK, NIGHT, SKY_FRAG, SKY_VERT, STORM } from '../town3d/scene';
import { glowTexture, signTexture } from '../town3d/textures';
import { buildWorld, type BuildingView, type WorldView } from '../town3d/world3d';
import { fwd } from './geom';
import { T, doorOf, toX, toZ, type BuildingShape } from './map';
import type { Car, OpenEvent, OpenWorld, Person, Prop } from './sim';

const SNOW_S = 1.6;
const YETI_S = 2.25;
const LOFI_S = 2.45;
const FOLK_S = 2.55;

/** Wall boxes for the physics, measured from the 3D houses (solid: Lofi searches from the door). */
export function shapeFromView(town: Town, v: BuildingView): BuildingShape {
  const b = town.buildings[v.id]!;
  const ns = Math.abs(Math.sin(v.face)) < 0.5;
  const hw = (v.bw / 2) * T + 0.06;
  const hd = (v.bd / 2) * T + 0.06;
  const { side, along } = doorOf(b);
  return { id: b.id, x: v.center.x * T, z: v.center.z * T, hx: ns ? hw : hd, hz: ns ? hd : hw, doorSide: side, doorAt: along, doorW: 0 };
}

/** Per-person look the screen decides (frozen in ice, rummaging, cheering, talking). */
export interface PersonLook {
  frozen?: boolean;
  searching?: boolean;
  celebrate?: boolean;
  talking?: boolean;
  /** A coloured name tag over the head (rivals, villagers near you). */
  tag?: string | null;
}

type PersonView =
  | { kind: 'yeti'; v: YetiView; root: THREE.Group; step: { x: number; z: number; left: boolean } }
  | { kind: 'folk'; v: VillagerView; root: THREE.Group; step: { x: number; z: number; left: boolean } };

interface CarRig {
  v: CarView;
  kind: Car['kind'];
  brake: THREE.MeshStandardMaterial;
  blink: THREE.MeshStandardMaterial;
  blinkers: THREE.Mesh[];
  bar: { red: THREE.MeshStandardMaterial; blue: THREE.MeshStandardMaterial; glow: THREE.Mesh } | null;
  spin: number;
}

interface PropView {
  root: THREE.Group;
  bulb?: THREE.Mesh;
  glow?: THREE.Mesh;
}

interface Puff {
  m: THREE.Mesh;
  born: number;
  life: number;
  size: number;
  vy: number;
}

interface Label {
  el: HTMLDivElement;
  on: boolean;
  used: boolean;
}

const bag: Array<{ dispose(): void }> = [];
const keep = <T extends { dispose(): void }>(x: T): T => (bag.push(x), x);
const matCache = new Map<string, THREE.MeshStandardMaterial>();
function mat(color: string, extra: Partial<THREE.MeshStandardMaterialParameters> = {}) {
  const key = color + JSON.stringify(extra);
  let m = matCache.get(key);
  if (!m) {
    m = keep(new THREE.MeshStandardMaterial({ color, roughness: 0.75, ...extra }));
    matCache.set(key, m);
  }
  return m;
}
function part(g: THREE.BufferGeometry, m: THREE.Material, x = 0, y = 0, z = 0) {
  const o = new THREE.Mesh(keep(g), m);
  o.position.set(x, y, z);
  o.castShadow = true;
  o.receiveShadow = true;
  return o;
}

const Y_AXIS = new THREE.Vector3(0, 1, 0);
const qa = new THREE.Quaternion();
const qb = new THREE.Quaternion();
const axis = new THREE.Vector3();

/** Lean a root by `amount` (0 upright, 1 flat) toward the direction `dirYaw`, after turning it to `yaw`. */
function tiltTo(root: THREE.Object3D, yaw: number, dirYaw: number, amount: number) {
  qa.setFromAxisAngle(Y_AXIS, yaw);
  if (amount > 0.001) {
    // Falling toward d = (sin, cos) turns about up x d = (dz, 0, -dx).
    axis.set(Math.cos(dirYaw), 0, -Math.sin(dirYaw)).normalize();
    qb.setFromAxisAngle(axis, amount * Math.PI * 0.5);
    root.quaternion.copy(qb).multiply(qa);
  } else root.quaternion.copy(qa);
}

function angleTo(a: number, b: number) {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

export class OpenRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly town: Town;
  readonly world: WorldView;
  readonly shapes: BuildingShape[];
  readonly quality: 'high' | 'low';
  private ow: OpenWorld | null = null;
  private composer: EffectComposer | null = null;
  private bloom: UnrealBloomPass | null = null;
  private sky: THREE.Mesh;
  private sun: THREE.DirectionalLight;
  private hemi: THREE.HemisphereLight;
  private tileRoot = new THREE.Group();
  private snowRoot = new THREE.Group();
  private snow: Snowfall;
  private smoke: Smoke;
  private prints: Prints;
  private markers: Markers | null = null;
  private people = new Map<string, PersonView>();
  private cars = new Map<number, CarRig>();
  private props: PropView[] = [];
  private puffs: Puff[] = [];
  private puffMat: THREE.MeshBasicMaterial;
  private puffGeo: THREE.PlaneGeometry;
  private lamps: THREE.PointLight[] = [];
  private banks = new Map<number, THREE.Group>();
  private labels = new Map<string, Label>();
  private overlay: HTMLDivElement;
  private size = { w: 1, h: 1 };
  private target = new THREE.Vector3();
  private camPos = new THREE.Vector3();
  private storm = 0;
  /** Camera heading (the way the camera looks), pitch and distance. */
  camYaw = Math.PI;
  private pitch = 0.3;
  private dist = 8;
  private zoom = 1;
  private lookedAt = -1e9;
  private carYawLag = 0;
  private shake = 0;
  private clock = 0;
  intro = true;
  night = 0.12;
  stormOn = false;
  look: (p: Person) => PersonLook = () => ({});
  onFootstep: ((surface: string) => void) | null = null;

  constructor(
    private canvas: HTMLCanvasElement,
    overlay: HTMLDivElement,
    town: Town,
  ) {
    this.town = town;
    this.overlay = overlay;
    const coarse = matchMedia('(pointer: coarse)').matches;
    this.quality = coarse || Math.min(screen.width, screen.height) < 700 ? 'low' : 'high';
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: this.quality === 'high', powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.quality === 'high' ? 2 : 1.5));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.camera = new THREE.PerspectiveCamera(55, 1, 0.15, 4000);

    this.sky = new THREE.Mesh(
      new THREE.SphereGeometry(2500, 32, 16),
      new THREE.ShaderMaterial({
        vertexShader: SKY_VERT,
        fragmentShader: SKY_FRAG,
        side: THREE.BackSide,
        depthWrite: false,
        uniforms: {
          uTop: { value: DUSK.top.clone() },
          uMid: { value: DUSK.mid.clone() },
          uLow: { value: DUSK.low.clone() },
          uSunDir: { value: new THREE.Vector3() },
          uSunCol: { value: DUSK.sun.clone() },
          uNight: { value: 0 },
          uTime: { value: 0 },
        },
      }),
    );
    this.sky.renderOrder = -1;
    this.scene.add(this.sky);
    this.scene.fog = new THREE.Fog(DUSK.fog.clone(), 70, 650);
    this.hemi = new THREE.HemisphereLight(DUSK.hemiSky, DUSK.hemiGround, 1.1);
    this.scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight(DUSK.sun, 2.2);
    this.sun.castShadow = true;
    const sm = this.quality === 'high' ? 2048 : 1024;
    this.sun.shadow.mapSize.set(sm, sm);
    const sc = this.sun.shadow.camera;
    sc.left = -38;
    sc.right = 38;
    sc.top = 38;
    sc.bottom = -38;
    sc.near = 1;
    sc.far = 300;
    this.sun.shadow.bias = -0.0005;
    this.sun.shadow.normalBias = 0.05;
    this.scene.add(this.sun, this.sun.target);

    // The town, built in tile units and scaled to metres.
    this.world = buildWorld(town, this.quality, { lamps: false, alignDoors: true });
    this.tileRoot.scale.setScalar(T);
    this.tileRoot.add(this.world.root);
    this.scene.add(this.tileRoot);
    this.shapes = this.world.buildings.map((v) => shapeFromView(town, v));
    this.smoke = buildSmoke(this.world.buildings);
    this.tileRoot.add(this.smoke.mesh);
    this.prints = buildPrints(700);
    this.tileRoot.add(this.prints.mesh);
    this.snow = buildSnowfall(this.quality);
    this.snowRoot.scale.setScalar(SNOW_S);
    this.snowRoot.add(this.snow.points, this.snow.storm);
    this.scene.add(this.snowRoot);

    this.puffGeo = keep(new THREE.PlaneGeometry(1, 1));
    this.puffMat = keep(new THREE.MeshBasicMaterial({ map: keep(glowTexture('rgba(255,255,255,0.95)', 'rgba(255,255,255,0)')), transparent: true, depthWrite: false }));
    // A few real lights that follow the lamps nearest the camera.
    const nLamps = this.quality === 'high' ? 6 : 3;
    for (let i = 0; i < nLamps; i++) {
      const l = new THREE.PointLight('#ffc98a', 0, 22, 1.6);
      this.lamps.push(l);
      this.scene.add(l);
    }

    if (this.quality === 'high') {
      this.composer = new EffectComposer(this.renderer);
      this.composer.addPass(new RenderPass(this.scene, this.camera));
      this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.5, 0.6, 0.85);
      this.composer.addPass(this.bloom);
      this.composer.addPass(new OutputPass());
    }
  }

  /** Hand over the physics world (built with this renderer's measured shapes). */
  attach(ow: OpenWorld, game?: TownGame) {
    this.ow = ow;
    for (const p of ow.props) this.props.push(this.buildProp(p));
    if (game) {
      this.markers = buildMarkers(game.town);
      this.tileRoot.add(this.markers.root);
      this.buildLantern(game);
    }
    this.camYaw = ow.player.yaw;
    this.target.set(ow.player.x, 1.4, ow.player.z);
    this.camPos.set(ow.player.x - Math.sin(this.camYaw) * 8, 4, ow.player.z - Math.cos(this.camYaw) * 8);
  }

  resize(w: number, h: number) {
    if (w === this.size.w && h === this.size.h) return;
    this.size = { w, h };
    this.renderer.setSize(w, h, false);
    this.composer?.setSize(w, h);
    this.bloom?.setSize(w / 2, h / 2);
    this.camera.aspect = w / h;
    this.camera.fov = w / h < 0.8 ? 68 : 55;
    this.camera.updateProjectionMatrix();
  }

  /** Drag to look around: dx turns, dy tilts. */
  lookBy(dx: number, dy: number) {
    this.camYaw -= dx * 0.006;
    this.pitch = THREE.MathUtils.clamp(this.pitch + dy * 0.004, 0.05, 1.1);
    this.lookedAt = this.clock;
  }

  zoomBy(f: number) {
    this.zoom = THREE.MathUtils.clamp(this.zoom * f, 0.55, 2.2);
  }

  /** Camera shake from a crash or a fall. */
  bump(n: number) {
    this.shake = Math.min(1, this.shake + n);
  }

  // --- The Great Lantern --------------------------------------------------------------

  private lantern: { root: THREE.Group; flames: THREE.Mesh[]; glass: THREE.MeshStandardMaterial; light: THREE.PointLight; halo: THREE.Sprite; x: number; z: number } | null = null;

  /** The town's Great Lantern by the bus stop: one flame for each Ember brought home. */
  private buildLantern(game: TownGame) {
    const x = toX(game.lantern.x);
    const z = toZ(game.lantern.y);
    const root = new THREE.Group();
    root.position.set(x, 0, z);
    const stone = mat('#8d8f99', { roughness: 0.95 });
    const iron = mat('#26272d', { roughness: 0.5, metalness: 0.6 });
    const add = (m: THREE.Mesh, y: number) => {
      m.position.y = y;
      m.castShadow = true;
      m.receiveShadow = true;
      root.add(m);
      return m;
    };
    add(new THREE.Mesh(keep(new THREE.BoxGeometry(1.3, 0.35, 1.3)), stone), 0.17);
    add(new THREE.Mesh(keep(new THREE.BoxGeometry(0.9, 0.5, 0.9)), stone), 0.6);
    add(new THREE.Mesh(keep(new THREE.CylinderGeometry(0.09, 0.13, 3.1, 10)), iron), 2.4);
    add(new THREE.Mesh(keep(new THREE.BoxGeometry(1.15, 0.08, 1.15)), iron), 3.95);
    const glass = keep(new THREE.MeshStandardMaterial({ color: '#fff3d6', emissive: new THREE.Color('#ffb04a'), emissiveIntensity: 0.1, transparent: true, opacity: 0.35, roughness: 0.1 }));
    add(new THREE.Mesh(keep(new THREE.BoxGeometry(0.95, 1.05, 0.95)), glass), 4.5).castShadow = false;
    for (const [dx, dz] of [[-0.48, -0.48], [0.48, -0.48], [-0.48, 0.48], [0.48, 0.48]] as const) {
      const bar = add(new THREE.Mesh(keep(new THREE.BoxGeometry(0.06, 1.1, 0.06)), iron), 4.5);
      bar.position.x = dx;
      bar.position.z = dz;
    }
    add(new THREE.Mesh(keep(new THREE.ConeGeometry(0.78, 0.55, 4)), iron), 5.3).rotation.y = Math.PI / 4;
    add(new THREE.Mesh(keep(new THREE.SphereGeometry(0.1, 8, 6)), iron), 5.65);
    // One flame for each Ember the night asks for.
    const n = Math.max(1, game.rules.relics);
    const flameGeo = keep(new THREE.SphereGeometry(0.13, 10, 8));
    const flames: THREE.Mesh[] = [];
    for (let i = 0; i < n; i++) {
      const m = new THREE.Mesh(flameGeo, keep(new THREE.MeshBasicMaterial({ color: '#4a3a2a' })));
      const a = (i / n) * Math.PI * 2;
      m.position.set(n > 1 ? Math.cos(a) * 0.22 : 0, 4.4, n > 1 ? Math.sin(a) * 0.22 : 0);
      m.scale.set(1, 1.6, 1);
      root.add(m);
      flames.push(m);
    }
    const halo = new THREE.Sprite(keep(new THREE.SpriteMaterial({ map: keep(glowTexture('rgba(255,190,90,0.9)', 'rgba(255,150,40,0)')), transparent: true, depthWrite: false, opacity: 0 })));
    halo.position.y = 4.5;
    halo.scale.setScalar(5);
    root.add(halo);
    const light = new THREE.PointLight('#ffb766', 0, 26, 1.5);
    light.position.y = 4.4;
    root.add(light);
    this.scene.add(root);
    this.lantern = { root, flames, glass, light, halo, x, z };
  }

  private syncLantern(tMs: number) {
    const L = this.lantern;
    const g = this.game;
    if (!L || !g) return;
    const lit = Math.min(g.relics.length, L.flames.length);
    const k = lit / L.flames.length;
    L.flames.forEach((f, i) => {
      const on = i < lit;
      (f.material as THREE.MeshBasicMaterial).color.set(on ? '#ffd27a' : '#4a3a2a');
      const flick = on ? 1 + Math.sin(tMs / 90 + i * 1.7) * 0.12 : 0.8;
      f.scale.set(flick, 1.6 * flick, flick);
    });
    const carrying = g.player.carrying != null;
    const pulse = carrying ? 0.5 + 0.5 * Math.sin(tMs / 260) : 0;
    L.glass.emissiveIntensity = 0.1 + k * 2.2 + pulse * 0.6;
    L.light.intensity = k * 26 + pulse * 6;
    (L.halo.material as THREE.SpriteMaterial).opacity = Math.min(1, k * 0.9 + pulse * 0.35);
    L.halo.scale.setScalar(4 + k * 4 + pulse);
    const html = carrying ? 'Great Lantern · bring the Ember here' : `Great Lantern · ${lit}/${L.flames.length}`;
    this.label('lantern', 'ot-label ot-lantern', L.x, 6.4, L.z, this.intro ? null : html);
  }

  /** The building under a screen point (a tap on a house), or null. */
  pickBuilding(clientX: number, clientY: number): number | null {
    const r = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const hits = ray.intersectObjects(this.world.buildings.map((b) => b.group), true);
    for (const h of hits) {
      let o: THREE.Object3D | null = h.object;
      while (o) {
        const v = this.world.buildings.find((b) => b.group === o);
        if (v) return v.id;
        o = o.parent;
      }
    }
    return null;
  }

  // --- Building pieces --------------------------------------------------------------

  private buildProp(p: Prop): PropView {
    const root = new THREE.Group();
    const v: PropView = { root };
    const dark = mat('#2a3442', { roughness: 0.5, metalness: 0.6 });
    const snow = mat('#f7fafd', { roughness: 0.95 });
    switch (p.kind) {
      case 'lamp': {
        root.add(part(new THREE.CylinderGeometry(0.07, 0.11, 4.4, 8), dark, 0, 2.2, 0));
        root.add(part(new THREE.CylinderGeometry(0.2, 0.26, 0.3, 8), dark, 0, 0.15, 0));
        const arm = part(new THREE.BoxGeometry(0.08, 0.08, 0.9), dark, 0, 4.3, 0.4);
        root.add(arm);
        root.add(part(new THREE.ConeGeometry(0.32, 0.3, 10, 1, true), dark, 0, 4.25, 0.85));
        v.bulb = part(new THREE.SphereGeometry(0.17, 12, 8), mat('#fff3d6', { emissive: '#ffcf86', emissiveIntensity: 3 }), 0, 4.08, 0.85);
        v.bulb.castShadow = false;
        root.add(v.bulb);
        root.add(part(new THREE.BoxGeometry(0.34, 0.06, 0.34), snow, 0, 4.42, 0.85));
        v.glow = new THREE.Mesh(
          keep(new THREE.PlaneGeometry(8, 8).rotateX(-Math.PI / 2)),
          keep(new THREE.MeshBasicMaterial({ map: keep(glowTexture('rgba(255,200,130,0.5)', 'rgba(255,200,130,0)')), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })),
        );
        v.glow.renderOrder = 2;
        this.scene.add(v.glow);
        break;
      }
      case 'mailbox': {
        root.add(part(new THREE.BoxGeometry(0.1, 1.05, 0.1), mat('#5a3e2b'), 0, 0.52, 0));
        root.add(part(new THREE.CylinderGeometry(0.2, 0.2, 0.55, 10, 1, false, 0, Math.PI).rotateZ(Math.PI / 2).rotateY(Math.PI / 2), mat('#2f62a8', { metalness: 0.4, roughness: 0.4 }), 0, 1.08, 0));
        root.add(part(new THREE.BoxGeometry(0.4, 0.22, 0.55), mat('#2f62a8', { metalness: 0.4, roughness: 0.4 }), 0, 0.97, 0));
        root.add(part(new THREE.BoxGeometry(0.04, 0.2, 0.06), mat('#d6453d'), 0.22, 1.12, 0.12));
        root.add(part(new THREE.BoxGeometry(0.42, 0.06, 0.56), snow, 0, 1.3, 0));
        break;
      }
      case 'bench': {
        const wood = mat('#8a5b3a', { roughness: 0.85 });
        root.add(part(new THREE.BoxGeometry(1.7, 0.08, 0.5), wood, 0, 0.48, 0));
        root.add(part(new THREE.BoxGeometry(1.7, 0.4, 0.07), wood, 0, 0.78, -0.24));
        for (const sx of [-0.72, 0.72]) root.add(part(new THREE.BoxGeometry(0.08, 0.48, 0.46), dark, sx, 0.24, 0));
        root.add(part(new THREE.BoxGeometry(1.6, 0.07, 0.45), snow, 0, 0.55, 0.02));
        break;
      }
      case 'snowman': {
        root.add(part(new THREE.SphereGeometry(0.5, 14, 12), snow, 0, 0.45, 0));
        root.add(part(new THREE.SphereGeometry(0.36, 14, 12), snow, 0, 1.12, 0));
        root.add(part(new THREE.SphereGeometry(0.26, 14, 12), snow, 0, 1.62, 0));
        root.add(part(new THREE.ConeGeometry(0.05, 0.28, 8).rotateX(Math.PI / 2), mat('#e8752a'), 0, 1.62, 0.36));
        root.add(part(new THREE.CylinderGeometry(0.2, 0.2, 0.28, 12), mat('#1d1d22'), 0, 1.92, 0));
        root.add(part(new THREE.CylinderGeometry(0.3, 0.3, 0.03, 14), mat('#1d1d22'), 0, 1.79, 0));
        root.add(part(new THREE.TorusGeometry(0.26, 0.06, 6, 14).rotateX(Math.PI / 2), mat('#c0392b'), 0, 1.4, 0));
        for (const s of [-1, 1]) root.add(part(new THREE.SphereGeometry(0.035, 6, 4), mat('#151515'), s * 0.09, 1.7, 0.22));
        break;
      }
      case 'bin': {
        root.add(part(new THREE.CylinderGeometry(0.34, 0.3, 0.95, 12), mat('#2f6b4a', { roughness: 0.6 }), 0, 0.48, 0));
        root.add(part(new THREE.CylinderGeometry(0.37, 0.37, 0.07, 12), mat('#24543a'), 0, 0.98, 0));
        root.add(part(new THREE.CylinderGeometry(0.3, 0.33, 0.1, 12), snow, 0, 1.06, 0));
        break;
      }
      case 'hydrant': {
        const red = mat('#c0392b', { roughness: 0.45, metalness: 0.3 });
        root.add(part(new THREE.CylinderGeometry(0.17, 0.2, 0.65, 10), red, 0, 0.33, 0));
        root.add(part(new THREE.SphereGeometry(0.18, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2), red, 0, 0.65, 0));
        root.add(part(new THREE.CylinderGeometry(0.07, 0.07, 0.5, 8).rotateZ(Math.PI / 2), red, 0, 0.45, 0));
        root.add(part(new THREE.SphereGeometry(0.16, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2), snow, 0, 0.72, 0));
        break;
      }
      case 'barrel': {
        root.add(part(new THREE.CylinderGeometry(0.3, 0.3, 0.9, 12), mat('#3a6ea5', { roughness: 0.5, metalness: 0.4 }), 0, 0.45, 0));
        for (const y of [0.2, 0.7]) root.add(part(new THREE.TorusGeometry(0.305, 0.02, 4, 16).rotateX(Math.PI / 2), dark, 0, y, 0));
        root.add(part(new THREE.CylinderGeometry(0.26, 0.29, 0.08, 12), snow, 0, 0.94, 0));
        break;
      }
      case 'sign': {
        root.add(part(new THREE.BoxGeometry(0.12, 2.2, 0.12), mat('#5a3e2b'), -1.1, 1.1, 0));
        root.add(part(new THREE.BoxGeometry(0.12, 2.2, 0.12), mat('#5a3e2b'), 1.1, 1.1, 0));
        const tex = keep(signTexture('HOLLOWMERE', '#22344f'));
        const board = new THREE.Mesh(keep(new THREE.BoxGeometry(2.6, 0.9, 0.1)), [mat('#22344f'), mat('#22344f'), mat('#f7fafd'), mat('#22344f'), keep(new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6 })), keep(new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6 }))]);
        board.position.y = 1.85;
        board.castShadow = true;
        root.add(board);
        root.add(part(new THREE.BoxGeometry(2.66, 0.1, 0.16), snow, 0, 2.33, 0));
        break;
      }
    }
    root.position.set(p.x, 0, p.z);
    root.rotation.y = p.yaw;
    if (v.glow) v.glow.position.set(p.x + Math.sin(p.yaw) * 0.85, 0.03, p.z + Math.cos(p.yaw) * 0.85);
    this.scene.add(root);
    return v;
  }

  private buildPerson(p: Person): PersonView {
    if (p.role === 'player' || p.role === 'rival') {
      const me = p.role === 'player';
      const v = buildYeti(p.coat, me, me);
      v.car.root.visible = false;
      // The third-person camera always shows Lofi: no floating marker needed.
      v.marker?.removeFromParent();
      v.marker = null;
      v.root.scale.setScalar(me ? LOFI_S : YETI_S);
      this.scene.add(v.root);
      return { kind: 'yeti', v, root: v.root, step: { x: p.x, z: p.z, left: false } };
    }
    let h = 0;
    for (let i = 0; i < p.id.length; i++) h = (h * 31 + p.id.charCodeAt(i)) >>> 0;
    const v = buildVillager({ id: h % 97, coat: p.coat } as unknown as Villager);
    v.root.scale.setScalar(p.role === 'constable' ? FOLK_S * 1.06 : FOLK_S);
    if (p.role === 'constable') {
      // A peaked cap and a badge.
      const cap = new THREE.Mesh(keep(new THREE.CylinderGeometry(0.095, 0.1, 0.06, 14)), mat('#14213d'));
      cap.position.y = 0.63;
      const peak = new THREE.Mesh(keep(new THREE.BoxGeometry(0.12, 0.012, 0.07)), mat('#0b1222'));
      peak.position.set(0, 0.605, 0.08);
      const badge = new THREE.Mesh(keep(new THREE.CircleGeometry(0.025, 8)), mat('#f2c230', { metalness: 0.8, roughness: 0.3, emissive: '#5a4300' }));
      badge.position.set(0.05, 0.4, 0.13);
      v.body.add(cap, peak, badge);
    }
    this.scene.add(v.root);
    return { kind: 'folk', v, root: v.root, step: { x: p.x, z: p.z, left: false } };
  }

  private buildCarRig(c: Car): CarRig {
    const plow = c.kind === 'plow';
    const v = buildCar(c.color, plow ? 'plow' : 'car');
    const Wd = plow ? 0.38 : 0.34;
    const L = plow ? 0.74 : 0.66;
    const by = plow ? 0.2 : 0.16;
    v.root.scale.set((c.hx * 2) / Wd, c.kind === 'van' ? 6.4 : plow ? 4.6 : 4.7, (c.hz * 2) / L);
    for (const w of v.wheels) w.rotation.order = 'YXZ';
    const brake = keep(new THREE.MeshStandardMaterial({ color: '#ff3b30', emissive: '#ff1a0a', emissiveIntensity: 0.5 }));
    for (const sx of [-1, 1]) {
      const m = new THREE.Mesh(keep(new THREE.BoxGeometry(0.07, 0.035, 0.012)), brake);
      m.position.set(sx * Wd * 0.34, by + 0.02, -L / 2 - 0.008);
      v.root.add(m);
    }
    const blink = keep(new THREE.MeshStandardMaterial({ color: '#ffb020', emissive: '#ff9a00', emissiveIntensity: 0 }));
    const blinkers: THREE.Mesh[] = [];
    for (const sx of [-1, 1])
      for (const sz of [-1, 1]) {
        const m = new THREE.Mesh(keep(new THREE.SphereGeometry(0.016, 6, 4)), blink);
        m.position.set(sx * Wd * 0.47, by + 0.03, sz * (L / 2 - 0.02));
        v.root.add(m);
        blinkers.push(m);
      }
    let bar: CarRig['bar'] = null;
    if (c.kind === 'constable') {
      const red = keep(new THREE.MeshStandardMaterial({ color: '#ff2a2a', emissive: '#ff1010', emissiveIntensity: 0.3 }));
      const blue = keep(new THREE.MeshStandardMaterial({ color: '#2a6bff', emissive: '#1050ff', emissiveIntensity: 0.3 }));
      const r = new THREE.Mesh(keep(new THREE.BoxGeometry(0.1, 0.035, 0.05)), red);
      r.position.set(-0.06, 0.41, -0.03);
      const b = new THREE.Mesh(keep(new THREE.BoxGeometry(0.1, 0.035, 0.05)), blue);
      b.position.set(0.06, 0.41, -0.03);
      // White doors with a stripe.
      const stripe = new THREE.Mesh(keep(new THREE.BoxGeometry(Wd + 0.004, 0.03, L * 0.6)), mat('#f2f4f7'));
      stripe.position.set(0, by + 0.01, 0);
      const glow = new THREE.Mesh(
        keep(new THREE.PlaneGeometry(1.6, 1.6).rotateX(-Math.PI / 2)),
        keep(new THREE.MeshBasicMaterial({ map: keep(glowTexture('rgba(90,140,255,0.8)', 'rgba(90,140,255,0)')), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0 })),
      );
      glow.position.y = 0.01;
      glow.renderOrder = 3;
      v.root.add(r, b, stripe, glow);
      bar = { red, blue, glow };
    }
    v.root.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) o.castShadow = true;
    });
    this.scene.add(v.root);
    return { v, kind: c.kind, brake, blink, blinkers, bar, spin: 0 };
  }

  // --- Events from the world ---------------------------------------------------------

  /** Puffs of snow and camera shakes for knocks, crashes and bursts. */
  events(evs: OpenEvent[]) {
    const ow = this.ow;
    if (!ow) return;
    for (const e of evs) {
      if (e.type === 'knockdown') {
        this.puff(e.x, 0.6, e.z, 1.6, 6);
        if (e.who === ow.player.id) this.bump(0.5);
      } else if (e.type === 'crash') {
        if (e.speed > 3) this.puff(e.x, 0.8, e.z, 1.2 + Math.min(2.5, e.speed / 6), e.with === 'bank' ? 10 : 5);
        if (e.player) this.bump(Math.min(1, e.speed / 14));
      } else if (e.type === 'prop') {
        this.puff(e.x, e.kind === 'snowman' ? 1 : 0.5, e.z, e.kind === 'snowman' ? 2.6 : 1.2, e.kind === 'snowman' ? 12 : 4);
      } else if (e.type === 'land') {
        this.puff(e.x, 0.15, e.z, 0.9, 3);
      } else if (e.type === 'plow') {
        this.puff(toX(e.tile % W), 0.8, toZ(Math.floor(e.tile / W)), 3.2, 8);
      }
    }
  }

  private puff(x: number, y: number, z: number, size: number, n: number) {
    for (let i = 0; i < n; i++) {
      let p = this.puffs.find((q) => !q.m.visible);
      if (!p) {
        if (this.puffs.length >= 80) return;
        const m = new THREE.Mesh(this.puffGeo, this.puffMat.clone());
        bag.push(m.material as THREE.Material);
        m.renderOrder = 12;
        this.scene.add(m);
        p = { m, born: 0, life: 1, size: 1, vy: 0 };
        this.puffs.push(p);
      }
      p.m.visible = true;
      p.m.position.set(x + (Math.random() - 0.5) * size * 0.8, y + Math.random() * size * 0.3, z + (Math.random() - 0.5) * size * 0.8);
      p.born = this.clock;
      p.life = 0.7 + Math.random() * 0.7;
      p.size = size * (0.5 + Math.random() * 0.6);
      p.vy = 0.4 + Math.random() * 1.2;
    }
  }

  // --- Frame -----------------------------------------------------------------------------

  render(dtMs: number, tMs: number) {
    const ow = this.ow;
    if (!ow) return;
    const dt = dtMs / 1000;
    this.clock += dt;
    this.storm += ((this.stormOn ? 1 : 0) - this.storm) * Math.min(1, dt / 0.9);
    this.light(this.night, tMs);
    this.updateCamera(dt, tMs);
    this.sky.position.copy(this.camera.position);
    const sunDir = (this.sky.material as THREE.ShaderMaterial).uniforms.uSunDir!.value as THREE.Vector3;
    this.sun.target.position.copy(this.target).setY(0);
    this.sun.position.copy(this.sun.target.position).addScaledVector(sunDir, 140);

    this.syncPeople(dt, tMs);
    this.syncCars(dt, tMs);
    this.syncProps();
    this.syncBanks();
    this.syncLamps();
    this.syncLantern(tMs);
    this.updatePuffs();

    this.smoke.mesh.userData.camQuat = this.camera.quaternion;
    this.smoke.update(dtMs, tMs);
    if (this.markers && this.game) this.markers.update(this.game, tMs, this.world.buildings);
    this.snow.update(tMs, this.target.clone().divideScalar(SNOW_S), this.storm, this.renderer.getPixelRatio());

    if (this.composer) this.composer.render(dt);
    else this.renderer.render(this.scene, this.camera);
    this.sweepLabels();
  }

  /** The practice game, for relic beams, drifts and revealed dangers. */
  game: TownGame | null = null;

  private updateCamera(dt: number, t: number) {
    const ow = this.ow!;
    const pl = ow.player;
    const car = ow.playerCar();
    if (this.intro) {
      const a = t / 16000;
      this.target.lerp(new THREE.Vector3(0, 0, 0), Math.min(1, dt * 1.5));
      this.camera.position.set(Math.sin(a) * 105, 48, Math.cos(a) * 105);
      this.camera.lookAt(0, 4, 0);
      this.camPos.copy(this.camera.position);
      return;
    }
    let sx: number;
    let sz: number;
    let sy: number;
    let dist: number;
    let pitch = this.pitch;
    const looking = this.clock - this.lookedAt < 2.2;
    if (car) {
      sx = car.x;
      sz = car.z;
      sy = 1.3;
      const f = fwd(car.yaw);
      const vf = car.vx * f.x + car.vz * f.z;
      // Follow the car's heading; look back when reversing fast.
      const want = vf < -4 ? car.yaw + Math.PI : car.yaw;
      this.carYawLag += angleTo(this.carYawLag, want) * Math.min(1, dt * 4);
      if (!looking) this.camYaw += angleTo(this.camYaw, this.carYawLag) * Math.min(1, dt * 3.2);
      dist = (10.5 + Math.min(4, Math.abs(vf) * 0.12)) * this.zoom;
      if (!looking) pitch += (0.26 - pitch) * Math.min(1, dt * 2);
      this.pitch = pitch;
    } else {
      this.carYawLag = pl.yaw;
      sx = pl.x;
      sz = pl.z;
      sy = 1.5 + pl.y * 0.6;
      dist = 7.2 * this.zoom;
      // Gentle follow when running straight away from the camera.
      const sp = Math.hypot(pl.vx, pl.vz);
      if (!looking && sp > 3 && pl.state === 'ok') {
        const d = angleTo(this.camYaw, Math.atan2(pl.vx, pl.vz));
        if (Math.abs(d) < 1.2) this.camYaw += d * Math.min(1, dt * 0.9);
      }
    }
    this.dist += (dist - this.dist) * Math.min(1, dt * 3);
    const want = new THREE.Vector3(sx, sy, sz);
    this.target.lerp(want, 1 - Math.exp(-dt * (car ? 14 : 12)));
    const f = fwd(this.camYaw);
    const horiz = Math.cos(pitch);
    let d = this.dist;
    // Pull in rather than clip into a house between the camera and the subject.
    const hit = this.blockAlong(this.target.x, this.target.z, -f.x, -f.z, d * horiz);
    if (hit < d * horiz) d = Math.max(2.2, hit / horiz - 0.3);
    const cam = new THREE.Vector3(this.target.x - f.x * d * horiz, this.target.y + Math.sin(pitch) * d + 0.6, this.target.z - f.z * d * horiz);
    this.camPos.lerp(cam, 1 - Math.exp(-dt * 10));
    this.camera.position.copy(this.camPos);
    if (this.shake > 0.001) {
      const s = this.shake * 0.35;
      this.camera.position.x += (Math.random() - 0.5) * s;
      this.camera.position.y += (Math.random() - 0.5) * s;
      this.camera.position.z += (Math.random() - 0.5) * s;
      this.shake *= Math.exp(-dt * 6);
    }
    this.camera.lookAt(this.target.x, this.target.y + 0.4, this.target.z);
  }

  /** Distance along a ray from (x, z) to the first house wall, or Infinity. */
  private blockAlong(x: number, z: number, dx: number, dz: number, max: number) {
    let best = Infinity;
    for (const s of this.shapes) {
      const x0 = s.x - s.hx - 0.3;
      const x1 = s.x + s.hx + 0.3;
      const z0 = s.z - s.hz - 0.3;
      const z1 = s.z + s.hz + 0.3;
      let tmin = 0;
      let tmax = max;
      if (Math.abs(dx) < 1e-6) {
        if (x < x0 || x > x1) continue;
      } else {
        let a = (x0 - x) / dx;
        let b = (x1 - x) / dx;
        if (a > b) [a, b] = [b, a];
        tmin = Math.max(tmin, a);
        tmax = Math.min(tmax, b);
      }
      if (Math.abs(dz) < 1e-6) {
        if (z < z0 || z > z1) continue;
      } else {
        let a = (z0 - z) / dz;
        let b = (z1 - z) / dz;
        if (a > b) [a, b] = [b, a];
        tmin = Math.max(tmin, a);
        tmax = Math.min(tmax, b);
      }
      if (tmin <= tmax && tmin < best) best = tmin;
    }
    // Pines: their canopy is wider than the trunk the physics uses.
    for (const tr of this.ow?.trees ?? []) {
      const R = 1.5;
      const ox = x - tr.x;
      const oz = z - tr.z;
      const b = ox * dx + oz * dz;
      const c = ox * ox + oz * oz - R * R;
      const disc = b * b - c;
      if (disc < 0) continue;
      const t0 = -b - Math.sqrt(disc);
      if (t0 > 0 && t0 < max && t0 < best) best = t0;
    }
    return best;
  }

  private syncPeople(dt: number, t: number) {
    const ow = this.ow!;
    const seen = new Set<string>();
    for (const p of ow.people) {
      seen.add(p.id);
      let pv = this.people.get(p.id);
      if (!pv) {
        pv = this.buildPerson(p);
        this.people.set(p.id, pv);
      }
      pv.root.visible = !p.hidden;
      const look = this.look(p);
      if (p.hidden) {
        this.tag(p, null, look);
        continue;
      }
      const down = p.state === 'down' || p.state === 'getup' ? p.fall : 0;
      if (pv.kind === 'yeti') {
        poseYeti(pv.v, p.x, p.z, p.yaw, { frozen: !!look.frozen, searching: !!look.searching, celebrate: !!look.celebrate && down === 0, driving: null }, dt * 1000, t);
        if (pv.v.speed > 0.4) pv.v.phase += dt * pv.v.speed * 0.4;
        if (p.state === 'dive') pv.v.body.rotation.x = 0.5;
      } else this.poseFolk(pv.v, p, dt, t, look);
      pv.root.position.y = p.y;
      const yawNow = pv.kind === 'yeti' ? pv.v.yaw : pv.v.yaw;
      tiltTo(pv.root, yawNow, p.fallYaw, down);
      // Footprints and footsteps.
      if (pv.kind === 'yeti' && p.grounded && down === 0) {
        const st = pv.step;
        if (Math.hypot(p.x - st.x, p.z - st.z) > (p.role === 'player' ? 0.9 : 1.1)) {
          st.left = !st.left;
          st.x = p.x;
          st.z = p.z;
          const surf = ow.surface(p.x, p.z);
          if (surf === 'snow' || surf === 'bank') this.prints.add(p.x / T, p.z / T, pv.v.yaw, st.left);
          if (p.role === 'player') this.onFootstep?.(surf === 'road' ? 'road' : surf === 'ice' ? 'ice' : 'snow');
        }
      }
      this.tag(p, pv, look);
    }
    for (const [id, pv] of this.people)
      if (!seen.has(id)) {
        pv.root.removeFromParent();
        this.people.delete(id);
      }
  }

  private poseFolk(v: VillagerView, p: Person, dt: number, t: number, look: PersonLook) {
    const sp = Math.hypot(p.vx, p.vz);
    v.speed += (sp - v.speed) * Math.min(1, dt * 8);
    let want = sp > 0.3 ? Math.atan2(p.vx, p.vz) : p.yaw;
    if (look.talking) {
      const pl = this.ow!.player;
      want = Math.atan2(pl.x - p.x, pl.z - p.z);
    }
    v.yaw += angleTo(v.yaw, want) * Math.min(1, dt * 9);
    v.root.position.set(p.x, 0, p.z);
    const walking = v.speed > 0.3 && p.state === 'ok';
    if (walking) v.phase += dt * (5 + v.speed * 2.6);
    const s = walking ? Math.sin(v.phase) : 0;
    const k = Math.min(1, v.speed / 2.5);
    v.legL.rotation.x = s * 0.75 * k;
    v.legR.rotation.x = -s * 0.75 * k;
    v.armL.rotation.x = -s * 0.65 * k;
    v.armR.rotation.x = s * 0.65 * k;
    v.armL.rotation.z = -0.15;
    v.armR.rotation.z = 0.15;
    v.body.position.y = walking ? Math.abs(Math.cos(v.phase)) * 0.025 : 0;
    v.body.rotation.x = walking ? Math.min(0.25, v.speed * 0.04) : 0;
    const now = this.ow!.now;
    if (p.state === 'dive') {
      v.armL.rotation.z = -2.4;
      v.armR.rotation.z = 2.4;
      v.body.rotation.x = 0.4;
    } else if (p.state === 'down' || p.state === 'getup') {
      v.armL.rotation.z = -1.3;
      v.armR.rotation.z = 1.3;
      v.legL.rotation.x = 0.3;
      v.legR.rotation.x = -0.2;
    } else if (now < p.fleeUntil) {
      v.armL.rotation.z = -2.6 + Math.sin(t / 90) * 0.3;
      v.armR.rotation.z = 2.6 - Math.sin(t / 90) * 0.3;
    } else if (p.bark && now < p.bark.until && now < p.grudgeUntil) {
      // Shake a fist.
      v.armR.rotation.x = -2.6 + Math.sin(t / 70) * 0.35;
      v.armR.rotation.z = 0.3;
    } else if (look.talking) {
      v.armR.rotation.x = -1.2 + Math.sin(t / 140) * 0.35;
      v.armR.rotation.z = 0.5;
    }
  }

  private tag(p: Person, pv: PersonView | null, look: PersonLook) {
    const ow = this.ow!;
    const head = pv ? (pv.kind === 'yeti' ? (p.role === 'player' ? 2.25 : 2.05) : 2.0) + p.y : 0;
    const x = p.x;
    const z = p.z;
    const lying = p.state === 'down' || p.state === 'getup';
    const html = pv && look.tag && !lying ? look.tag : null;
    this.label(`tag-${p.id}`, 't3-tag', x, head + 0.25, z, this.intro ? null : html);
    const bark = p.bark && ow.now < p.bark.until && !p.hidden ? p.bark.text : null;
    this.label(`bark-${p.id}`, 't3-bubble', x, (lying ? 0.9 : head) + 0.55, z, this.intro || !bark ? null : `<b>${escapeHtml(p.name)}</b>${escapeHtml(bark)}`);
  }

  private syncCars(dt: number, t: number) {
    const ow = this.ow!;
    const seen = new Set<number>();
    for (const c of ow.cars) {
      seen.add(c.id);
      let r = this.cars.get(c.id);
      if (!r || r.kind !== c.kind) {
        r?.v.root.removeFromParent();
        r = this.buildCarRig(c);
        this.cars.set(c.id, r);
      }
      const away = c.away > 0;
      r.v.root.visible = !away;
      if (away) continue;
      r.v.root.position.set(c.x, 0, c.z);
      r.v.root.rotation.y = c.yaw;
      const f = fwd(c.yaw);
      const vf = c.vx * f.x + c.vz * f.z;
      // Wheels: radius about 0.075 model units times the car's scale.
      r.spin += (vf * dt) / (0.075 * r.v.root.scale.y);
      r.v.wheels.forEach((w, i) => {
        w.rotation.x = r.spin;
        w.rotation.y = i % 2 === 1 ? c.steer * 0.9 : 0;
      });
      // A little pitch on hard braking and lean in corners.
      const lean = THREE.MathUtils.clamp(-c.w * vf * 0.004, -0.05, 0.05);
      r.v.root.rotation.z = lean;
      r.brake.emissiveIntensity = c.braking || (c.driver !== 'none' && Math.abs(vf) < 0.3 && c.throttle <= 0) ? 3.2 : 0.5;
      const hazard = ow.now < c.hazardUntil;
      const on = hazard && Math.sin(t / 170) > 0;
      r.blink.emissiveIntensity = on ? 4 : 0;
      if (r.v.beacon && r.v.beaconLight) {
        const flash = c.kind === 'plow' && Math.sin(t / 110) > 0;
        (r.v.beaconLight.material as THREE.MeshBasicMaterial).opacity = flash ? 1 : 0.15;
        r.v.beacon.scale.setScalar(flash ? 1.15 : 1);
      }
      if (r.bar) {
        const ph = Math.sin(t / 95) > 0;
        r.bar.red.emissiveIntensity = c.chase ? (ph ? 5 : 0.2) : 0.3;
        r.bar.blue.emissiveIntensity = c.chase ? (ph ? 0.2 : 5) : 0.3;
        (r.bar.glow.material as THREE.MeshBasicMaterial).opacity = c.chase ? (ph ? 0.2 : 0.9) : 0;
      }
      void dt;
    }
    for (const [id, r] of this.cars)
      if (!seen.has(id)) {
        r.v.root.removeFromParent();
        this.cars.delete(id);
      }
  }

  private syncProps() {
    const ow = this.ow!;
    ow.props.forEach((p, i) => {
      const v = this.props[i];
      if (!v) return;
      v.root.visible = !p.gone;
      if (v.glow) v.glow.visible = !p.gone && !p.down;
      if (v.bulb) v.bulb.material = p.down ? mat('#776a55') : mat('#fff3d6', { emissive: '#ffcf86', emissiveIntensity: 3 });
      if (p.gone) return;
      v.root.position.set(p.x, 0, p.z);
      tiltTo(v.root, p.yaw, p.tiltYaw, p.tilt);
    });
  }

  /** Snowbanks on drift tiles (a blizzard's drifts the plow has not cleared yet). */
  private syncBanks() {
    const ow = this.ow!;
    if (this.markers && this.game) return; // the practice markers draw these
    for (const [i, g] of this.banks)
      if (!ow.drifts.has(i)) {
        g.removeFromParent();
        this.banks.delete(i);
      }
    for (const i of ow.drifts) {
      if (this.banks.has(i)) continue;
      const g = new THREE.Group();
      const snow = mat('#f4f8fc', { roughness: 0.95 });
      for (let k = 0; k < 5; k++) {
        const m = part(new THREE.SphereGeometry(1, 12, 8), snow, (k - 2) * 1.0 + (Math.random() - 0.5) * 0.6, 0, (Math.random() - 0.5) * 1.6);
        m.scale.set(1.3 + Math.random() * 0.6, 0.6 + Math.random() * 0.5, 1.2 + Math.random() * 0.5);
        g.add(m);
      }
      g.position.set(toX(i % W), 0, toZ(Math.floor(i / W)));
      const vertical = this.town.tiles[idx((i % W), Math.max(0, Math.floor(i / W) - 1))] === Tile.ROAD && this.town.tiles[idx(i % W, Math.min(H - 1, Math.floor(i / W) + 1))] === Tile.ROAD;
      g.rotation.y = vertical ? Math.PI / 2 : 0;
      this.scene.add(g);
      this.banks.set(i, g);
    }
  }

  /** Point the few real lights at the standing lamps nearest the camera's subject. */
  private syncLamps() {
    const ow = this.ow!;
    const lit = this.night > 0.25 ? Math.min(1, (this.night - 0.25) / 0.4) : 0;
    const near: Array<{ d: number; p: Prop }> = [];
    for (const p of ow.props) {
      if (p.kind !== 'lamp' || p.down || p.gone) continue;
      near.push({ d: (p.x - this.target.x) ** 2 + (p.z - this.target.z) ** 2, p });
    }
    near.sort((a, b) => a.d - b.d);
    this.lamps.forEach((l, i) => {
      const n = near[i];
      if (!n || lit <= 0) {
        l.intensity = 0;
        return;
      }
      l.position.set(n.p.x + Math.sin(n.p.yaw) * 0.85, 3.9, n.p.z + Math.cos(n.p.yaw) * 0.85);
      l.intensity = 38 * lit;
    });
  }

  private updatePuffs() {
    for (const p of this.puffs) {
      if (!p.m.visible) continue;
      const age = (this.clock - p.born) / p.life;
      if (age >= 1) {
        p.m.visible = false;
        continue;
      }
      p.m.position.y += p.vy * 0.016;
      p.m.scale.setScalar(p.size * (0.6 + age * 1.4));
      p.m.quaternion.copy(this.camera.quaternion);
      (p.m.material as THREE.MeshBasicMaterial).opacity = (1 - age) * 0.85;
    }
  }

  private light(night: number, t: number) {
    const u = (this.sky.material as THREE.ShaderMaterial).uniforms;
    const k = THREE.MathUtils.smoothstep(night, 0, 1);
    const mix = (a: THREE.Color, b: THREE.Color, out: THREE.Color) => out.copy(a).lerp(b, k).lerp(STORM, this.storm * 0.75);
    mix(DUSK.top, NIGHT.top, u.uTop!.value);
    mix(DUSK.mid, NIGHT.mid, u.uMid!.value);
    mix(DUSK.low, NIGHT.low, u.uLow!.value);
    u.uSunCol!.value.copy(DUSK.sun).lerp(NIGHT.sun, k).multiplyScalar(1 - this.storm * 0.8);
    u.uNight!.value = k * (1 - this.storm);
    u.uTime!.value = t / 1000;
    const sunEl = THREE.MathUtils.lerp(0.28, 0.55, k);
    const az = THREE.MathUtils.lerp(-0.9, 0.7, k);
    (u.uSunDir!.value as THREE.Vector3).set(Math.sin(az) * Math.cos(sunEl), Math.sin(sunEl), Math.cos(az) * Math.cos(sunEl)).normalize();
    this.sun.color.copy(DUSK.sun).lerp(NIGHT.sun, k);
    this.sun.intensity = THREE.MathUtils.lerp(2.3, 0.5, k) * (1 - this.storm * 0.6);
    this.hemi.color.copy(DUSK.hemiSky).lerp(NIGHT.hemiSky, k).lerp(STORM, this.storm * 0.5);
    this.hemi.groundColor.copy(DUSK.hemiGround).lerp(NIGHT.hemiGround, k);
    this.hemi.intensity = THREE.MathUtils.lerp(1.15, 0.7, k) + this.storm * 0.3;
    const fog = this.scene.fog as THREE.Fog;
    mix(DUSK.fog, NIGHT.fog, fog.color);
    fog.near = THREE.MathUtils.lerp(70, 6, this.storm);
    fog.far = THREE.MathUtils.lerp(650, 85, this.storm);
    this.world.windowLit.emissiveIntensity = 0.85 + k * 1.0;
    for (const v of this.props) if (v.glow) (v.glow.material as THREE.MeshBasicMaterial).opacity = 0.35 + k * 0.6;
    this.renderer.toneMappingExposure = THREE.MathUtils.lerp(1.05, 1.25, k);
    if (this.bloom) this.bloom.strength = 0.38 + k * 0.32;
  }

  // --- HTML labels ------------------------------------------------------------------------

  /** Pin an HTML label over a world point for this frame (null hides it). */
  label(key: string, cls: string, x: number, y: number, z: number, html: string | null) {
    let l = this.labels.get(key);
    if (!l) {
      if (html === null) return;
      const el = document.createElement('div');
      el.className = cls;
      this.overlay.appendChild(el);
      l = { el, on: true, used: true };
      this.labels.set(key, l);
    }
    l.used = true;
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
    const sx = ((v.x + 1) / 2) * this.size.w;
    const sy = ((1 - v.y) / 2) * this.size.h;
    l.el.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -100%)`;
  }

  private sweepLabels() {
    for (const l of this.labels.values()) {
      if (!l.used && l.on) {
        l.el.style.display = 'none';
        l.on = false;
      }
      l.used = false;
    }
  }

  /** Searched-house badges and the like, placed by the screen. */
  buildingTop(id: number) {
    const v = this.world.buildings[id]!;
    return { x: v.center.x * T, y: v.top * T, z: v.center.z * T };
  }

  setSearched(id: number) {
    this.world.setSearched(id);
  }

  burst(id: number, color: string) {
    const v = this.world.buildings[id];
    if (v && this.markers) this.markers.burst(v.center.x, v.center.z, color);
  }

  dispose() {
    for (const l of this.labels.values()) l.el.remove();
    this.labels.clear();
    this.world.dispose();
    disposeActors();
    disposeFx();
    for (const d of bag.splice(0)) d.dispose();
    matCache.clear();
    this.sky.geometry.dispose();
    (this.sky.material as THREE.Material).dispose();
    this.composer?.dispose();
    this.renderer.dispose();
  }
}

export function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
