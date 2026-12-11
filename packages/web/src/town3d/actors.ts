/**
 * Animated people and vehicles: yetis (you and the rivals), villagers, cars and
 * the snowplow. Each view is built once and moved every frame from the sim.
 */
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { Actor, Car, Mover, Villager } from '../town/sim';
import { glowTexture } from './textures';
import { wx, wz } from './world3d';

export function pos(m: Mover) {
  return { x: m.x + (m.nx - m.x) * m.prog, y: m.y + (m.ny - m.y) * m.prog };
}

const shared: Array<{ dispose(): void }> = [];
function keep<T extends { dispose(): void }>(x: T): T {
  shared.push(x);
  return x;
}
export function disposeActors() {
  for (const d of shared.splice(0)) d.dispose();
  matCache.clear();
  beam = null;
}

const matCache = new Map<string, THREE.MeshStandardMaterial>();
function mat(color: string, extra: Partial<THREE.MeshStandardMaterialParameters> = {}) {
  const key = color + JSON.stringify(extra);
  let m = matCache.get(key);
  if (!m) {
    m = keep(new THREE.MeshStandardMaterial({ color, roughness: 0.8, ...extra }));
    matCache.set(key, m);
  }
  return m;
}

function mesh(g: THREE.BufferGeometry, m: THREE.Material, cast = true) {
  const x = new THREE.Mesh(keep(g), m);
  x.castShadow = cast;
  return x;
}

/** Shortest signed angle from a to b. */
function angleTo(a: number, b: number) {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/** Heading (rotation.y) for a mover, from where it is going. Model faces +z at 0. */
function heading(m: Mover, fallback: number) {
  const dx = m.nx - m.x;
  const dy = m.ny - m.y;
  if (dx || dy) return Math.atan2(dx, dy);
  return [Math.PI, Math.PI / 2, 0, -Math.PI / 2][m.facing] ?? fallback;
}

// --- Yeti ---------------------------------------------------------------------------

export interface YetiView {
  root: THREE.Group;
  body: THREE.Group;
  armL: THREE.Object3D;
  armR: THREE.Object3D;
  legL: THREE.Object3D;
  legR: THREE.Object3D;
  ice: THREE.Mesh;
  car: CarView;
  marker: THREE.Mesh | null;
  phase: number;
  yaw: number;
  last: { x: number; y: number };
  speed: number;
}

/**
 * A yeti. `lofi` dresses it as Lofi, the hero: a knit beanie with a pom-pom and a
 * longer scarf, so the player always stands out from the rivals.
 */
export function buildYeti(color: string, me: boolean, lofi = me): YetiView {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const fur = mat('#f4f6fa', { roughness: 0.95 });
  const skin = mat('#8fa3bb', { roughness: 0.7 });
  const dark = mat('#141b24', { roughness: 0.3 });
  const horn = mat('#d9c7a3', { roughness: 0.6 });
  const scarf = mat(color, { roughness: 0.85 });

  const torso = mesh(new THREE.CapsuleGeometry(0.19, 0.2, 6, 14), fur);
  torso.position.y = 0.36;
  torso.scale.set(1, 1, 0.9);
  body.add(torso);
  // Shaggy tufts.
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2;
    const t = mesh(new THREE.ConeGeometry(0.05, 0.12, 5), fur);
    t.position.set(Math.sin(a) * 0.17, 0.2, Math.cos(a) * 0.16);
    t.rotation.set(Math.PI + Math.cos(a) * 0.4, 0, -Math.sin(a) * 0.4);
    body.add(t);
  }
  const head = new THREE.Group();
  head.position.y = 0.64;
  body.add(head);
  head.add(mesh(new THREE.SphereGeometry(0.16, 18, 14), fur));
  const face = mesh(new THREE.SphereGeometry(0.11, 16, 12), skin, false);
  face.scale.set(1.05, 0.85, 0.55);
  face.position.set(0, -0.02, 0.1);
  head.add(face);
  for (const s of [-1, 1]) {
    const eye = mesh(new THREE.SphereGeometry(0.022, 10, 8), dark, false);
    eye.position.set(s * 0.045, 0.01, 0.16);
    head.add(eye);
    const glint = mesh(new THREE.SphereGeometry(0.007, 6, 4), mat('#ffffff', { emissive: '#ffffff', emissiveIntensity: 0.6 }), false);
    glint.position.set(s * 0.045 + 0.007, 0.018, 0.178);
    head.add(glint);
    const h = mesh(new THREE.ConeGeometry(0.03, 0.1, 8), horn);
    h.position.set(s * 0.1, 0.12, -0.01);
    h.rotation.z = -s * 0.5;
    h.userData.horn = true;
    head.add(h);
  }
  if (lofi) {
    // Knit beanie in the scarf colour, with a cream band and pom-pom; it hides the horns.
    for (const h of head.children) if (h.userData.horn) h.visible = false;
    const cap = mesh(new THREE.SphereGeometry(0.165, 18, 10, 0, Math.PI * 2, 0, Math.PI / 2), scarf);
    cap.position.y = 0.035;
    cap.scale.set(1.02, 0.95, 1.02);
    head.add(cap);
    const band = mesh(new THREE.TorusGeometry(0.158, 0.03, 8, 22), mat('#f3ead8', { roughness: 0.95 }));
    band.rotation.x = Math.PI / 2;
    band.position.y = 0.04;
    head.add(band);
    const pom = mesh(new THREE.IcosahedronGeometry(0.055, 1), mat('#f3ead8', { roughness: 1 }));
    pom.position.y = 0.21;
    head.add(pom);
  }
  const mouth = mesh(new THREE.TorusGeometry(0.03, 0.007, 6, 12, Math.PI), dark, false);
  mouth.position.set(0, -0.05, 0.155);
  mouth.rotation.z = Math.PI;
  head.add(mouth);
  // Scarf in the yeti's colour, with a tail that flaps.
  const ring = mesh(new THREE.TorusGeometry(0.15, 0.04, 8, 20), scarf);
  ring.rotation.x = Math.PI / 2;
  ring.position.y = 0.52;
  body.add(ring);
  const tail = mesh(new RoundedBoxGeometry(0.07, 0.18, 0.03, 2, 0.012), scarf);
  tail.position.set(0.07, 0.43, 0.15);
  tail.rotation.z = 0.2;
  body.add(tail);

  const limb = (len: number, r: number) => {
    const pivot = new THREE.Group();
    const m = mesh(new THREE.CapsuleGeometry(r, len, 4, 8), fur);
    m.position.y = -len / 2 - r * 0.5;
    pivot.add(m);
    return pivot;
  };
  const armL = limb(0.16, 0.055);
  armL.position.set(-0.21, 0.48, 0);
  armL.rotation.z = -0.25;
  const armR = limb(0.16, 0.055);
  armR.position.set(0.21, 0.48, 0);
  armR.rotation.z = 0.25;
  const legL = limb(0.08, 0.065);
  legL.position.set(-0.09, 0.17, 0);
  const legR = limb(0.08, 0.065);
  legR.position.set(0.09, 0.17, 0);
  body.add(armL, armR, legL, legR);

  // Block of ice for when it falls through.
  const ice = new THREE.Mesh(
    keep(new RoundedBoxGeometry(0.62, 0.95, 0.62, 3, 0.06)),
    keep(new THREE.MeshPhysicalMaterial({ color: '#cfe8f7', roughness: 0.08, transmission: 0.6, thickness: 0.4, transparent: true, opacity: 0.7, clearcoat: 1 })),
  );
  ice.position.y = 0.46;
  ice.visible = false;
  root.add(ice);

  const car = buildCar(color, 'car');
  car.root.visible = false;
  root.add(car.root);

  let marker: THREE.Mesh | null = null;
  if (me) {
    marker = new THREE.Mesh(keep(new THREE.ConeGeometry(0.08, 0.16, 4)), mat(color, { emissive: color, emissiveIntensity: 0.9 }));
    marker.rotation.x = Math.PI;
    marker.position.y = 1.25;
    root.add(marker);
  }
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) o.receiveShadow = true;
  });
  // An x-ray silhouette in the yeti's colour shows through houses and trees.
  // It is drawn in the opaque pass after houses (order 20) but before the yeti's own
  // parts (order 21), so only houses and trees can reveal it, never the yeti itself.
  const ghost = keep(new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(0.8), depthWrite: false, depthFunc: THREE.GreaterDepth }));
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) o.renderOrder = 21;
  });
  for (const part of [torso, head.children[0] as THREE.Mesh]) {
    const g = new THREE.Mesh(part.geometry, ghost);
    g.renderOrder = 20;
    part.add(g);
  }
  body.scale.setScalar(1.3);
  ice.scale.setScalar(1.3);
  ice.position.y = 0.6;
  return { root, body, armL, armR, legL, legR, ice, car, marker, phase: Math.random() * 6, yaw: 0, last: { x: 0, y: 0 }, speed: 0 };
}

export function updateYeti(v: YetiView, a: Actor, now: number, frozen: boolean, dt: number, t: number) {
  const p = pos(a);
  void now;
  poseYeti(v, wx(p.x), wz(p.y), heading(a, v.yaw), {
    frozen,
    searching: !!a.searching,
    celebrate: a.rank !== null,
    driving: a.driving ? laneOffset(a) : null,
  }, dt, t);
}

export interface YetiPose {
  frozen: boolean;
  searching: boolean;
  celebrate: boolean;
  /** Lane offset while driving, or null when on foot. */
  driving: { x: number; z: number } | null;
}

/** Moves and animates a yeti at world position (X, Z), turning toward wantYaw. */
export function poseYeti(v: YetiView, X: number, Z: number, wantYaw: number, o: YetiPose, dt: number, t: number) {
  const frozen = o.frozen;
  const moved = Math.hypot(X - v.last.x, Z - v.last.y);
  v.last = { x: X, y: Z };
  v.speed += ((dt > 0 ? moved / (dt / 1000) : 0) - v.speed) * 0.3;
  v.yaw += angleTo(v.yaw, wantYaw) * Math.min(1, dt / 90);

  v.car.root.visible = !!o.driving;
  v.body.visible = !o.driving;
  if (o.driving) {
    // Keep right on the road like the other cars.
    v.root.position.set(X + o.driving.x, 0, Z + o.driving.z);
    v.root.rotation.y = v.yaw;
    animateCar(v.car, v.speed, t, false);
    v.ice.visible = false;
    if (v.marker) v.marker.position.y = 0.95 + Math.abs(Math.sin(t / 260)) * 0.08;
    return;
  }
  v.root.position.set(X, 0, Z);
  v.root.rotation.y = v.yaw;
  v.ice.visible = frozen;
  const walking = v.speed > 0.3 && !frozen;
  if (walking) v.phase += (dt / 1000) * (6 + v.speed * 2.2);
  const s = walking ? Math.sin(v.phase) : 0;
  const k = Math.min(1, v.speed / 3);
  v.legL.rotation.x = s * 0.7 * k;
  v.legR.rotation.x = -s * 0.7 * k;
  v.armL.rotation.x = -s * 0.6 * k;
  v.armR.rotation.x = s * 0.6 * k;
  v.body.position.y = walking ? Math.abs(Math.cos(v.phase)) * 0.04 : Math.sin(t / 600 + v.phase) * 0.008;
  v.body.rotation.z = walking ? s * 0.06 : 0;
  if (o.searching && !frozen) {
    // Rummage: lean in and dig with both arms.
    const r = Math.sin(t / 90);
    v.body.rotation.x = 0.25;
    v.armL.rotation.x = -1.3 + r * 0.4;
    v.armR.rotation.x = -1.3 - r * 0.4;
  } else if (frozen) {
    v.body.rotation.x = 0;
    v.armL.rotation.x = -0.2;
    v.armR.rotation.x = -0.2;
    v.armL.rotation.z = -1.1;
    v.armR.rotation.z = 1.1;
  } else {
    v.body.rotation.x = walking ? 0.08 : 0;
    v.armL.rotation.z = -0.25;
    v.armR.rotation.z = 0.25;
  }
  if (o.celebrate && !o.searching) {
    // Celebrate: arms up, a little hop.
    v.armL.rotation.z = -2.6 + Math.sin(t / 150) * 0.2;
    v.armR.rotation.z = 2.6 - Math.sin(t / 150) * 0.2;
    v.body.position.y = Math.abs(Math.sin(t / 220)) * 0.06;
  }
  if (v.marker) {
    v.marker.visible = !o.celebrate;
    v.marker.position.y = 1.25 + Math.abs(Math.sin(t / 260)) * 0.08;
    v.marker.rotation.y = t / 500;
  }
}

/** Cars keep right: offset perpendicular to the direction of travel. */
function laneOffset(m: Mover) {
  const dx = m.nx - m.x;
  const dy = m.ny - m.y;
  if (!dx && !dy) return { x: 0, z: 0 };
  // Right of travel direction (dx, dy) in a y-down map = (-dy, dx).
  return { x: -dy * 0.22, z: dx * 0.22 };
}

// --- Villager -------------------------------------------------------------------------

export interface VillagerView {
  root: THREE.Group;
  body: THREE.Group;
  legL: THREE.Object3D;
  legR: THREE.Object3D;
  armL: THREE.Object3D;
  armR: THREE.Object3D;
  phase: number;
  yaw: number;
  last: { x: number; y: number };
  speed: number;
}

const HATS = ['#c0392b', '#2c3e50', '#f1c40f', '#16a085', '#8e44ad', '#e67e22', '#ecf0f1', '#27ae60'];

export function buildVillager(v: Villager): VillagerView {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const coat = mat(v.coat, { roughness: 0.85 });
  const skinTone = ['#f1c9a5', '#d9a47c', '#a8714d', '#7a4b2f'][v.id % 4]!;
  const skin = mat(skinTone, { roughness: 0.6 });
  const hatC = mat(HATS[v.id % HATS.length]!, { roughness: 0.9 });
  const pants = mat('#2d3542', { roughness: 0.8 });
  const boots = mat('#3b2a20', { roughness: 0.6 });

  const torso = mesh(new THREE.CylinderGeometry(0.1, 0.14, 0.3, 12), coat);
  torso.position.y = 0.33;
  body.add(torso);
  const hem = mesh(new THREE.TorusGeometry(0.135, 0.02, 6, 16), mat('#f2eee6'));
  hem.rotation.x = Math.PI / 2;
  hem.position.y = 0.19;
  body.add(hem);
  const head = mesh(new THREE.SphereGeometry(0.085, 14, 12), skin);
  head.position.y = 0.56;
  body.add(head);
  const hat = mesh(new THREE.SphereGeometry(0.09, 14, 10, 0, Math.PI * 2, 0, Math.PI / 2), hatC);
  hat.position.y = 0.58;
  hat.scale.y = 0.9;
  body.add(hat);
  const brim = mesh(new THREE.TorusGeometry(0.083, 0.018, 6, 16), hatC);
  brim.rotation.x = Math.PI / 2;
  brim.position.y = 0.585;
  body.add(brim);
  const pom = mesh(new THREE.SphereGeometry(0.03, 8, 6), mat('#f7f7f2'));
  pom.position.y = 0.67;
  body.add(pom);
  for (const s of [-1, 1]) {
    const eye = mesh(new THREE.SphereGeometry(0.01, 6, 4), mat('#151515'), false);
    eye.position.set(s * 0.03, 0.565, 0.078);
    body.add(eye);
  }
  const scarf = mesh(new THREE.TorusGeometry(0.075, 0.025, 6, 14), mat(HATS[(v.id + 3) % HATS.length]!));
  scarf.rotation.x = Math.PI / 2;
  scarf.position.y = 0.48;
  body.add(scarf);
  const limb = (len: number, r: number, m: THREE.Material, foot?: THREE.Material) => {
    const p = new THREE.Group();
    const l = mesh(new THREE.CapsuleGeometry(r, len, 4, 6), m);
    l.position.y = -len / 2 - r * 0.5;
    p.add(l);
    if (foot) {
      const f = mesh(new RoundedBoxGeometry(0.06, 0.04, 0.09, 2, 0.015), foot);
      f.position.set(0, -len - r, 0.015);
      p.add(f);
    }
    return p;
  };
  const legL = limb(0.12, 0.035, pants, boots);
  legL.position.set(-0.05, 0.2, 0);
  const legR = limb(0.12, 0.035, pants, boots);
  legR.position.set(0.05, 0.2, 0);
  const armL = limb(0.16, 0.03, coat);
  armL.position.set(-0.13, 0.45, 0);
  armL.rotation.z = -0.15;
  const armR = limb(0.16, 0.03, coat);
  armR.position.set(0.13, 0.45, 0);
  armR.rotation.z = 0.15;
  body.add(legL, legR, armL, armR);
  root.scale.setScalar(1.3);
  return { root, body, legL, legR, armL, armR, phase: Math.random() * 6, yaw: 0, last: { x: 0, y: 0 }, speed: 0 };
}

export function updateVillager(view: VillagerView, v: Villager, dt: number, t: number, talking: boolean, faceTo: { x: number; z: number } | null) {
  const p = pos(v);
  const X = wx(p.x);
  const Z = wz(p.y);
  const moved = Math.hypot(X - view.last.x, Z - view.last.y);
  view.last = { x: X, y: Z };
  view.speed += ((dt > 0 ? moved / (dt / 1000) : 0) - view.speed) * 0.3;
  let want = heading(v, view.yaw);
  if (talking && faceTo) want = Math.atan2(faceTo.x - X, faceTo.z - Z);
  view.yaw += angleTo(view.yaw, want) * Math.min(1, dt / 120);
  view.root.position.set(X + 0.18, 0, Z + 0.1);
  view.root.rotation.y = view.yaw;
  const walking = view.speed > 0.15;
  if (walking) view.phase += (dt / 1000) * 9;
  const s = walking ? Math.sin(view.phase) : 0;
  view.legL.rotation.x = s * 0.6;
  view.legR.rotation.x = -s * 0.6;
  view.armL.rotation.x = -s * 0.5;
  view.armR.rotation.x = s * 0.5;
  view.body.position.y = walking ? Math.abs(Math.cos(view.phase)) * 0.02 : 0;
  if (talking) {
    view.armR.rotation.x = -1.2 + Math.sin(t / 140) * 0.35; // waving while they talk
    view.armR.rotation.z = 0.5;
  } else {
    view.armR.rotation.z = 0.15;
  }
}

// --- Cars -------------------------------------------------------------------------------

export interface CarView {
  root: THREE.Group;
  wheels: THREE.Object3D[];
  beacon: THREE.Mesh | null;
  beaconLight: THREE.Mesh | null;
  yaw: number;
  last: { x: number; y: number };
  speed: number;
  spin: number;
}

let beam: THREE.MeshBasicMaterial | null = null;
function beamMaterial() {
  if (!beam) {
    const map = keep(glowTexture('rgba(255,236,190,0.9)', 'rgba(255,236,190,0)'));
    beam = keep(new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.55 }));
  }
  return beam;
}

export function buildCar(color: string, kind: 'car' | 'plow'): CarView {
  const root = new THREE.Group();
  const paint = mat(color, { roughness: 0.35, metalness: 0.4 });
  const glass = mat('#1d2b3c', { roughness: 0.1, metalness: 0.6 });
  const tyre = mat('#1b1e22', { roughness: 0.9 });
  const rim = mat('#b8c0c8', { roughness: 0.3, metalness: 0.8 });
  const snow = mat('#f7fafd', { roughness: 0.9 });
  const head = mat('#fffbe8', { emissive: '#fff1c4', emissiveIntensity: 2.5 });
  const tail = mat('#ff3b30', { emissive: '#ff2a1a', emissiveIntensity: 1.8 });

  const plow = kind === 'plow';
  const L = plow ? 0.74 : 0.66;
  const Wd = plow ? 0.38 : 0.34;
  const body = mesh(new RoundedBoxGeometry(Wd, plow ? 0.2 : 0.15, L, 3, 0.05), paint);
  body.position.y = plow ? 0.2 : 0.16;
  root.add(body);
  const cabin = mesh(new RoundedBoxGeometry(Wd * 0.88, plow ? 0.2 : 0.14, plow ? L * 0.34 : L * 0.52, 3, 0.05), plow ? paint : glass);
  cabin.position.set(0, plow ? 0.39 : 0.29, plow ? 0.06 : -0.03);
  root.add(cabin);
  if (plow) {
    const win = mesh(new THREE.PlaneGeometry(Wd * 0.78, 0.12), glass, false);
    win.position.set(0, 0.41, 0.06 + L * 0.17 + 0.002);
    root.add(win);
  } else {
    const roof = mesh(new RoundedBoxGeometry(Wd * 0.8, 0.035, L * 0.44, 2, 0.015), snow);
    roof.position.set(0, 0.375, -0.03);
    root.add(roof);
  }
  const wheels: THREE.Object3D[] = [];
  for (const sx of [-1, 1])
    for (const sz of [-1, 1]) {
      const w = new THREE.Group();
      const t = mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.06, 14), tyre);
      t.rotation.z = Math.PI / 2;
      const r = mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.062, 8), rim, false);
      r.rotation.z = Math.PI / 2;
      w.add(t, r);
      w.position.set(sx * (Wd / 2 - 0.01), 0.075, sz * L * 0.3);
      root.add(w);
      wheels.push(w);
    }
  for (const sx of [-1, 1]) {
    const h = mesh(new THREE.SphereGeometry(0.028, 8, 6), head, false);
    h.position.set(sx * Wd * 0.32, body.position.y + 0.01, L / 2);
    root.add(h);
    const tl = mesh(new THREE.BoxGeometry(0.06, 0.03, 0.01), tail, false);
    tl.position.set(sx * Wd * 0.34, body.position.y + 0.02, -L / 2 - 0.004);
    root.add(tl);
  }
  // Headlight beams on the snow.
  const beam = new THREE.Mesh(keep(new THREE.PlaneGeometry(0.9, 1.5).rotateX(-Math.PI / 2)), beamMaterial());
  beam.position.set(0, 0.025, L / 2 + 0.7);
  beam.renderOrder = 3;
  root.add(beam);

  let beacon: THREE.Mesh | null = null;
  let beaconLight: THREE.Mesh | null = null;
  if (plow) {
    const blade = mesh(new THREE.BoxGeometry(Wd * 1.5, 0.16, 0.05), mat('#f2c230', { roughness: 0.4, metalness: 0.5 }));
    blade.position.set(0, 0.1, L / 2 + 0.1);
    blade.rotation.x = -0.25;
    root.add(blade);
    const stripes = mesh(new THREE.BoxGeometry(Wd * 1.5, 0.03, 0.052), mat('#1d1d1d'));
    stripes.position.set(0, 0.16, L / 2 + 0.115);
    stripes.rotation.x = -0.25;
    root.add(stripes);
    const spray = mesh(new THREE.SphereGeometry(0.12, 10, 6), snow, false);
    spray.scale.set(1.6, 0.6, 0.8);
    spray.position.set(Wd * 0.75, 0.06, L / 2 + 0.12);
    root.add(spray);
    beacon = mesh(new THREE.CylinderGeometry(0.04, 0.045, 0.06, 10), mat('#ffb020', { emissive: '#ff9500', emissiveIntensity: 3, transparent: true, opacity: 0.95 }), false);
    beacon.position.set(0, 0.52, 0.06);
    root.add(beacon);
    beaconLight = new THREE.Mesh(
      keep(new THREE.PlaneGeometry(2.2, 2.2).rotateX(-Math.PI / 2)),
      keep(new THREE.MeshBasicMaterial({ map: keep(glowTexture('rgba(255,150,30,0.7)', 'rgba(255,150,30,0)')), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })),
    );
    beaconLight.position.y = 0.03;
    beaconLight.renderOrder = 3;
    root.add(beaconLight);
  }
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) o.receiveShadow = true;
  });
  return { root, wheels, beacon, beaconLight, yaw: 0, last: { x: 0, y: 0 }, speed: 0, spin: 0 };
}

function animateCar(v: CarView, speed: number, t: number, flash: boolean) {
  v.spin += speed * 0.016 * 13;
  for (const w of v.wheels) w.rotation.x = v.spin;
  if (v.beacon && v.beaconLight) {
    const on = flash && Math.sin(t / 110) > 0;
    v.beacon.visible = true;
    (v.beaconLight.material as THREE.MeshBasicMaterial).opacity = on ? 1 : 0.15;
    v.beacon.scale.setScalar(on ? 1.15 : 1);
  }
}

export function updateCar(v: CarView, c: Car, dt: number, t: number) {
  const p = pos(c);
  const off = laneOffset(c);
  const X = wx(p.x) + off.x;
  const Z = wz(p.y) + off.z;
  const moved = Math.hypot(X - v.last.x, Z - v.last.y);
  v.last = { x: X, y: Z };
  v.speed += ((dt > 0 ? moved / (dt / 1000) : 0) - v.speed) * 0.25;
  v.yaw += angleTo(v.yaw, heading(c, v.yaw)) * Math.min(1, dt / 140);
  v.root.position.set(X, 0, Z);
  v.root.rotation.y = v.yaw;
  animateCar(v, v.speed, t, true);
}
