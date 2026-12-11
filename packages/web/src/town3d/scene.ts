/**
 * The 3D town renderer. Owns the WebGL scene, lights the town from dusk into
 * night across the hunt, follows the player with a smooth camera, turns taps
 * into tiles, and keeps HTML name tags and badges pinned over the 3D world.
 */
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { BOT_SEARCH_MS, HUNT_MS, SEARCH_MS, type Actor, type GameEvent, type TownGame } from '../town/sim';
import { H, Tile, W, idx } from '../town/world';
import { buildCar, buildVillager, buildYeti, disposeActors, pos, updateCar, updateVillager, updateYeti, type CarView, type VillagerView, type YetiView } from './actors';
import { buildMarkers, buildPrints, buildSmoke, buildSnowfall, disposeFx, type Markers, type Prints, type Smoke, type Snowfall } from './fx';
import { buildWorld, wx, wz, type WorldView } from './world3d';

export function webglAvailable() {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') || c.getContext('webgl'));
  } catch {
    return false;
  }
}

export const SKY_VERT = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = normalize(position);
    vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    gl_Position = p.xyww;
  }
`;
export const SKY_FRAG = /* glsl */ `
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
    // Stars.
    vec3 cell = floor(d * 260.0);
    float n = hash(cell);
    float tw = 0.6 + 0.4 * sin(uTime * 2.0 + n * 50.0);
    c += vec3(step(0.9975, n) * tw) * uNight * smoothstep(0.08, 0.4, h);
    // Aurora: soft green curtains over the northern sky.
    float north = smoothstep(0.1, -0.7, d.z);
    float band = sin(d.x * 6.0 + uTime * 0.12 + sin(d.x * 13.0 - uTime * 0.2) * 0.6);
    float curtain = smoothstep(0.12, 0.3, h) * smoothstep(0.62, 0.3, h) * (0.5 + 0.5 * band);
    c += vec3(0.15, 0.95, 0.55) * curtain * north * uNight * 0.28;
    c += vec3(0.5, 0.2, 0.9) * curtain * north * uNight * 0.08 * smoothstep(0.35, 0.55, h);
    gl_FragColor = vec4(c, 1.0);
  }
`;

/** Sky and light keys from dusk (0) to night (1). */
export const DUSK = {
  top: new THREE.Color('#2b3a6b'),
  mid: new THREE.Color('#d98a6a'),
  low: new THREE.Color('#e9c7b0'),
  sun: new THREE.Color('#ffb27a'),
  hemiSky: new THREE.Color('#b9c8ea'),
  hemiGround: new THREE.Color('#f1ddd0'),
  fog: new THREE.Color('#d9b4a6'),
};
export const NIGHT = {
  top: new THREE.Color('#070c1f'),
  mid: new THREE.Color('#1c2a52'),
  low: new THREE.Color('#2f3f66'),
  sun: new THREE.Color('#8fb2ff'),
  hemiSky: new THREE.Color('#3d5590'),
  hemiGround: new THREE.Color('#5a6a8f'),
  fog: new THREE.Color('#25345c'),
};
export const STORM = new THREE.Color('#c9d3df');

export type Pick = { kind: 'tile'; x: number; y: number } | null;

interface Label {
  el: HTMLDivElement;
  on: boolean;
}

export class TownRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  private composer: EffectComposer | null = null;
  private bloom: UnrealBloomPass | null = null;
  private world: WorldView;
  private sky: THREE.Mesh;
  private sun: THREE.DirectionalLight;
  private hemi: THREE.HemisphereLight;
  private snow: Snowfall;
  private smoke: Smoke;
  private prints: Prints;
  private markers: Markers;
  private yetis = new Map<string, YetiView>();
  private villagers: VillagerView[] = [];
  private cars: CarView[] = [];
  private target = new THREE.Vector3();
  private zoom: number;
  private storm = 0;
  private quality: 'high' | 'low';
  private labels = new Map<string, Label>();
  private overlay: HTMLDivElement;
  private ray = new THREE.Raycaster();
  private lastStep = new Map<string, { x: number; z: number; left: boolean }>();
  private size = { w: 1, h: 1 };
  intro = true;
  onFootstep: ((who: string) => void) | null = null;

  constructor(
    private canvas: HTMLCanvasElement,
    overlay: HTMLDivElement,
    private game: TownGame,
  ) {
    const coarse = matchMedia('(pointer: coarse)').matches;
    this.quality = coarse || Math.min(screen.width, screen.height) < 700 ? 'low' : 'high';
    this.overlay = overlay;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: this.quality === 'high', powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.quality === 'high' ? 2 : 1.5));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    this.camera = new THREE.PerspectiveCamera(38, 1, 0.1, 900);
    this.zoom = coarse ? 12 : 14;

    // Sky dome.
    this.sky = new THREE.Mesh(
      new THREE.SphereGeometry(500, 32, 16),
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
    this.scene.fog = new THREE.Fog(DUSK.fog.clone(), 18, 120);

    this.hemi = new THREE.HemisphereLight(DUSK.hemiSky, DUSK.hemiGround, 1.1);
    this.scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight(DUSK.sun, 2.2);
    this.sun.castShadow = true;
    const sm = this.quality === 'high' ? 2048 : 1024;
    this.sun.shadow.mapSize.set(sm, sm);
    const sc = this.sun.shadow.camera;
    sc.left = -18;
    sc.right = 18;
    sc.top = 18;
    sc.bottom = -18;
    sc.near = 1;
    sc.far = 80;
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 0.02;
    this.sun.shadow.radius = 3;
    this.scene.add(this.sun, this.sun.target);

    this.world = buildWorld(game.town, this.quality);
    this.scene.add(this.world.root);
    this.snow = buildSnowfall(this.quality);
    this.scene.add(this.snow.points, this.snow.storm);
    this.smoke = buildSmoke(this.world.buildings);
    this.scene.add(this.smoke.mesh);
    this.prints = buildPrints();
    this.scene.add(this.prints.mesh);
    this.markers = buildMarkers(game.town);
    this.scene.add(this.markers.root);

    for (const a of [game.player, ...game.bots]) {
      const v = buildYeti(a.color, a === game.player);
      this.yetis.set(a.id, v);
      this.scene.add(v.root);
    }
    for (const v of game.villagers) {
      const view = buildVillager(v);
      view.root.userData.villager = v.id;
      this.villagers.push(view);
      this.scene.add(view.root);
    }
    for (const c of game.cars) {
      const view = buildCar(c.color, c.kind === 'plow' ? 'plow' : 'car');
      this.cars.push(view);
      this.scene.add(view.root);
    }

    if (this.quality === 'high') {
      this.composer = new EffectComposer(this.renderer);
      this.composer.addPass(new RenderPass(this.scene, this.camera));
      this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.55, 0.6, 0.82);
      this.composer.addPass(this.bloom);
      this.composer.addPass(new OutputPass());
    }
    // Start framed on the player.
    const p = pos(game.player);
    this.target.set(wx(p.x), 0, wz(p.y));
    for (const s of game.searched.keys()) this.world.setSearched(s);
  }

  resize(w: number, h: number) {
    if (w === this.size.w && h === this.size.h) return;
    this.size = { w, h };
    this.renderer.setSize(w, h, false);
    this.composer?.setSize(w, h);
    this.bloom?.setSize(w / 2, h / 2);
    this.camera.aspect = w / h;
    // Portrait screens need a wider view to show the street.
    this.camera.fov = w / h < 0.8 ? 50 : 38;
    this.camera.updateProjectionMatrix();
  }

  zoomBy(f: number) {
    this.zoom = THREE.MathUtils.clamp(this.zoom * f, 7, 28);
  }

  /** React to rule events: dark windows on searched houses, sparks on relics. */
  events(evs: GameEvent[]) {
    for (const e of evs) {
      if (e.type === 'found') {
        this.world.setSearched(e.building);
        if (e.content === 'relic') {
          const b = this.world.buildings[e.building];
          const who = e.actor === 'you' ? this.game.player : this.game.bots.find((x) => x.id === e.actor);
          if (b) this.markers.burst(b.center.x, b.center.z, who?.color ?? '#ffcf5a');
        }
      }
    }
  }

  /** Screen point to a map tile (houses and villagers resolve to their own tile). */
  pick(clientX: number, clientY: number): Pick {
    const r = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    this.ray.setFromCamera(ndc, this.camera);
    // Villagers first: they're small, so test against a generous sphere.
    let best: { d: number; id: number } | null = null;
    for (const v of this.villagers) {
      const c = v.root.position.clone().setY(0.35);
      const d = this.ray.ray.distanceSqToPoint(c);
      if (d < 0.12 && (!best || d < best.d)) best = { d, id: v.root.userData.villager as number };
    }
    if (best) {
      const v = this.game.villagers[best.id]!;
      return { kind: 'tile', x: Math.round(pos(v).x), y: Math.round(pos(v).y) };
    }
    const hits = this.ray.intersectObjects(this.world.pickables, false);
    const hb = hits[0]?.object.userData.building as number | undefined;
    if (hb !== undefined) {
      const b = this.game.town.buildings[hb]!;
      return { kind: 'tile', x: b.x, y: b.y };
    }
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const hit = new THREE.Vector3();
    if (!this.ray.ray.intersectPlane(plane, hit)) return null;
    const x = Math.floor(hit.x + W / 2);
    const y = Math.floor(hit.z + H / 2);
    if (x < 0 || y < 0 || x >= W || y >= H) return null;
    return { kind: 'tile', x, y };
  }

  render(dt: number, t: number) {
    const g = this.game;
    const night = this.intro ? 0.12 : THREE.MathUtils.clamp(0.12 + (g.now / HUNT_MS) * 0.88, 0, 1);
    this.storm += ((g.blizzard.active ? 1 : 0) - this.storm) * Math.min(1, dt / 900);
    this.light(night, t);

    // Camera.
    const me = g.player;
    const p = pos(me);
    const want = new THREE.Vector3(wx(p.x), 0, wz(p.y));
    if (this.intro) {
      const a = t / 14000;
      const d = 24;
      this.target.lerp(new THREE.Vector3(0, 0, 0), Math.min(1, dt / 600));
      this.camera.position.set(Math.sin(a) * d, 13, Math.cos(a) * d);
      this.camera.lookAt(this.target.x, 0.5, this.target.z);
    } else {
      // A little lead in the direction of travel, eased.
      if (me.nx !== me.x || me.ny !== me.y) want.add(new THREE.Vector3(me.nx - me.x, 0, me.ny - me.y).multiplyScalar(me.driving ? 1.6 : 0.5));
      this.target.lerp(want, 1 - Math.exp(-dt / (me.driving ? 260 : 180)));
      const zoom = this.zoom * (me.driving ? 1.25 : 1);
      const tilt = THREE.MathUtils.degToRad(this.camera.aspect < 0.8 ? 56 : 50);
      const cam = new THREE.Vector3(this.target.x, Math.cos(tilt) * zoom, this.target.z + Math.sin(tilt) * zoom);
      this.camera.position.lerp(cam, 1 - Math.exp(-dt / 140));
      this.camera.lookAt(this.target.x, 0.3, this.target.z);
    }
    this.sky.position.copy(this.camera.position);
    this.sun.target.position.copy(this.target);
    const sunDir = (this.sky.material as THREE.ShaderMaterial).uniforms.uSunDir!.value as THREE.Vector3;
    this.sun.position.copy(this.target).addScaledVector(sunDir, 40);

    // Actors.
    for (const a of [me, ...g.bots]) {
      const v = this.yetis.get(a.id)!;
      updateYeti(v, a, g.now, g.frozen(a), dt, t);
      this.footprints(a, v);
    }
    const talking = g.bubble && g.now < g.bubble.until ? g.bubble.villager : -1;
    const meAt = { x: wx(p.x), z: wz(p.y) };
    g.villagers.forEach((v, i) => updateVillager(this.villagers[i]!, v, dt, t, i === talking, meAt));
    g.cars.forEach((c, i) => updateCar(this.cars[i]!, c, dt, t));

    // Effects.
    this.smoke.mesh.userData.camQuat = this.camera.quaternion;
    this.smoke.update(dt, t);
    this.markers.update(g, t, this.world.buildings);
    this.snow.update(t, this.target, this.storm, this.renderer.getPixelRatio());

    if (this.composer) this.composer.render(dt / 1000);
    else this.renderer.render(this.scene, this.camera);
    this.updateLabels(t);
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
    // The sun sets in the south-west; the moon rises in the south-east.
    const sunEl = THREE.MathUtils.lerp(0.32, 0.55, k);
    const az = THREE.MathUtils.lerp(-0.9, 0.7, k);
    (u.uSunDir!.value as THREE.Vector3).set(Math.sin(az) * Math.cos(sunEl), Math.sin(sunEl), Math.cos(az) * Math.cos(sunEl)).normalize();
    this.sun.color.copy(DUSK.sun).lerp(NIGHT.sun, k);
    this.sun.intensity = THREE.MathUtils.lerp(2.3, 0.55, k) * (1 - this.storm * 0.6);
    this.hemi.color.copy(DUSK.hemiSky).lerp(NIGHT.hemiSky, k).lerp(STORM, this.storm * 0.5);
    this.hemi.groundColor.copy(DUSK.hemiGround).lerp(NIGHT.hemiGround, k);
    this.hemi.intensity = THREE.MathUtils.lerp(1.15, 0.75, k) + this.storm * 0.3;
    const fog = this.scene.fog as THREE.Fog;
    mix(DUSK.fog, NIGHT.fog, fog.color);
    fog.near = THREE.MathUtils.lerp(18, 3, this.storm);
    fog.far = THREE.MathUtils.lerp(120, 26, this.storm);
    // Lamps and windows warm up as it gets dark.
    const lit = 0.4 + k * 0.45;
    (this.world.lampLights.material as THREE.MeshStandardMaterial).emissiveIntensity = 2 + k * 3;
    (this.world.lampGlows.material as THREE.MeshBasicMaterial).opacity = lit;
    this.world.windowLit.emissiveIntensity = 0.85 + k * 1.0;
    this.renderer.toneMappingExposure = THREE.MathUtils.lerp(1.05, 1.25, k);
    if (this.bloom) this.bloom.strength = 0.4 + k * 0.3;
  }

  private footprints(a: Actor, v: YetiView) {
    if (a.driving) return;
    const x = v.root.position.x;
    const z = v.root.position.z;
    const last = this.lastStep.get(a.id);
    if (!last) {
      this.lastStep.set(a.id, { x, z, left: false });
      return;
    }
    if (Math.hypot(x - last.x, z - last.z) < 0.2) return;
    const tx = Math.floor(x + W / 2);
    const ty = Math.floor(z + H / 2);
    const tile = this.game.town.tiles[idx(Math.max(0, Math.min(W - 1, tx)), Math.max(0, Math.min(H - 1, ty)))];
    last.left = !last.left;
    last.x = x;
    last.z = z;
    if (tile === Tile.SNOW || tile === Tile.FOREST) this.prints.add(x, z, v.yaw, last.left);
    if (a === this.game.player) this.onFootstep?.(tile === Tile.ROAD ? 'road' : tile === Tile.ICE ? 'ice' : 'snow');
  }

  // --- HTML labels -------------------------------------------------------------------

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
    const sx = ((v.x + 1) / 2) * this.size.w;
    const sy = ((1 - v.y) / 2) * this.size.h;
    l.el.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -100%)`;
  }

  private updateLabels(t: number) {
    const g = this.game;
    const hide = this.intro;
    for (const a of [g.player, ...g.bots]) {
      const v = this.yetis.get(a.id)!;
      const { x, z } = v.root.position;
      const me = a === g.player;
      const head = a.driving ? 0.75 : 1.2;
      this.place(this.label(`tag-${a.id}`, 't3-tag'), x, head + (me && !a.driving && a.rank === null ? 0.32 : 0.1), z, hide ? null : `<span style="--c:${a.color}">${me ? 'Lofi <em>you</em>' : a.name}</span>`);
      let status: string | null = null;
      if (g.frozen(a)) status = `<span class="t3-pill ice">❄ ${Math.ceil((a.frozenUntil - g.now) / 1000)}s</span>`;
      else if (a.searching) {
        const f = THREE.MathUtils.clamp(1 - (a.searching.until - g.now) / (a.bot ? BOT_SEARCH_MS : SEARCH_MS), 0, 1);
        status = `<svg class="t3-ring" viewBox="0 0 36 36"><circle cx="18" cy="18" r="14" class="bg"/><circle cx="18" cy="18" r="14" class="fg" style="stroke:${a.color};stroke-dasharray:${(f * 88).toFixed(1)} 88"/></svg>`;
      } else if (a.rank !== null) status = `<span class="t3-rank">${a.rank}</span>`;
      this.place(this.label(`st-${a.id}`, 't3-status'), x, head + 0.62, z, hide ? null : status);
    }
    // Searched houses get a badge over the roof; rumoured-empty ones a faint "?".
    for (const b of g.town.buildings) {
      const s = g.searched.get(b.id);
      let html: string | null = null;
      if (s && b.kind === 'house') {
        if (s.found === 'relic') html = `<span class="t3-badge relic">★</span>`;
        else if (s.found === 'empty') html = `<span class="t3-badge empty">✕</span>`;
        else html = `<span class="t3-badge item">${s.found === 'keys' ? '🔑' : s.found === 'flashlight' ? '🔦' : s.found === 'map' ? '🗺' : '•'}</span>`;
      } else if (!s && g.rumouredEmpty.has(b.id)) html = `<span class="t3-badge rumour">?</span>`;
      const v = this.world.buildings[b.id]!;
      this.place(this.label(`b-${b.id}`, 't3-house'), v.center.x, v.top + 0.25, v.center.z, hide ? null : html);
    }
    // Shop signs are readable in 3D; add the house name for the one you're next to.
    const ctx = !hide && g.context();
    const near = ctx && ctx.kind === 'search' ? ctx.building : null;
    const nv = near ? this.world.buildings[near.id] : null;
    this.place(this.label('near', 't3-near'), nv?.center.x ?? 0, (nv?.top ?? 0) + 0.85, nv?.center.z ?? 0, near ? `<span>${near.name}</span>` : null);
    // Speech bubble.
    const bub = g.bubble && g.now < g.bubble.until ? g.bubble : null;
    const vv = bub ? this.villagers[bub.villager] : null;
    this.place(
      this.label('bubble', 't3-bubble'),
      vv?.root.position.x ?? 0,
      1.15,
      vv?.root.position.z ?? 0,
      bub && vv ? `<b>${g.villagers[bub.villager]!.name}</b>${escapeHtml(bub.text.replace(/^[^:]+: /, ''))}` : null,
    );
    void t;
  }

  dispose() {
    for (const l of this.labels.values()) l.el.remove();
    this.labels.clear();
    this.world.dispose();
    disposeActors();
    disposeFx();
    this.sky.geometry.dispose();
    (this.sky.material as THREE.Material).dispose();
    this.composer?.dispose();
    this.renderer.dispose();
  }
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
