/**
 * Effects layered over the static town: snowfall, chimney smoke, footprints,
 * relic beams, revealed hazards, road drifts with barriers, drive targets,
 * the path preview, the torn-map area and the flashlight glow.
 */
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { TownGame } from '../town/sim';
import { H, Tile, W, type Town } from '../town/world';
import { crackTexture, glowTexture, printTexture, stripeTexture } from './textures';
import { wx, wz, type BuildingView } from './world3d';

const bag: Array<{ dispose(): void }> = [];
const keep = <T extends { dispose(): void }>(x: T): T => (bag.push(x), x);

// --- Snowfall ------------------------------------------------------------------------

const SNOW_VERT = /* glsl */ `
  uniform float uTime;
  uniform float uWind;
  uniform float uSize;
  uniform vec3 uCenter;
  uniform float uBox;
  uniform float uMax;
  attribute float aSeed;
  varying float vAlpha;
  void main() {
    vec3 p = position;
    float fall = uTime * (0.55 + aSeed * 0.5);
    p.y = mod(p.y - fall, 14.0);
    p.x += sin(uTime * 0.7 + aSeed * 30.0) * 0.35 + uWind * uTime * (0.6 + aSeed * 0.4);
    p.z += cos(uTime * 0.5 + aSeed * 17.0) * 0.25;
    // Wrap the flakes in a box that follows the camera target.
    p.x = uCenter.x + mod(p.x - uCenter.x + uBox * 0.5, uBox) - uBox * 0.5;
    p.z = uCenter.z + mod(p.z - uCenter.z + uBox * 0.5, uBox) - uBox * 0.5;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = min(uSize * (0.6 + aSeed * 0.8) / -mv.z, uMax);
    // Fade flakes right in front of the lens so they don't smear the view.
    vAlpha = smoothstep(0.0, 1.2, p.y) * (0.55 + aSeed * 0.45) * smoothstep(2.5, 6.0, -mv.z);
  }
`;
const SNOW_FRAG = /* glsl */ `
  varying float vAlpha;
  uniform float uOpacity;
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d = length(c);
    float a = smoothstep(0.5, 0.0, d);
    gl_FragColor = vec4(vec3(1.0), a * vAlpha * uOpacity);
  }
`;

export interface Snowfall {
  points: THREE.Points;
  storm: THREE.Points;
  update(t: number, center: THREE.Vector3, blizzard: number, dpr: number): void;
}

function snowLayer(count: number, box: number, size: number) {
  const pos = new Float32Array(count * 3);
  const seed = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    pos[i * 3] = (Math.random() - 0.5) * box;
    pos[i * 3 + 1] = Math.random() * 14;
    pos[i * 3 + 2] = (Math.random() - 0.5) * box;
    seed[i] = Math.random();
  }
  const g = keep(new THREE.BufferGeometry());
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
  const m = keep(
    new THREE.ShaderMaterial({
      vertexShader: SNOW_VERT,
      fragmentShader: SNOW_FRAG,
      uniforms: {
        uTime: { value: 0 },
        uWind: { value: 0.3 },
        uSize: { value: size },
        uCenter: { value: new THREE.Vector3() },
        uBox: { value: box },
        uOpacity: { value: 1 },
        uMax: { value: 6 },
      },
      transparent: true,
      depthWrite: false,
    }),
  );
  const p = new THREE.Points(g, m);
  p.frustumCulled = false;
  p.renderOrder = 10;
  return p;
}

export function buildSnowfall(quality: 'high' | 'low'): Snowfall {
  const points = snowLayer(quality === 'high' ? 9000 : 3500, 34, 70);
  const storm = snowLayer(quality === 'high' ? 14000 : 5000, 26, 55);
  return {
    points,
    storm,
    update(t, center, blizzard, dpr) {
      for (const [p, wind, op] of [
        [points, 0.25 + blizzard * 1.6, 1],
        [storm, 2.4, blizzard],
      ] as const) {
        const u = (p.material as THREE.ShaderMaterial).uniforms;
        u.uTime!.value = t / 1000;
        u.uWind!.value = wind;
        u.uCenter!.value.copy(center);
        u.uOpacity!.value = op;
        u.uSize!.value = (p === points ? 70 : 55) * dpr;
        u.uMax!.value = (p === points ? 5 : 6) * dpr;
        p.visible = op > 0.01;
      }
    },
  };
}

// --- Chimney smoke -----------------------------------------------------------------------

export interface Smoke {
  mesh: THREE.InstancedMesh;
  update(dt: number, t: number): void;
}

export function buildSmoke(buildings: BuildingView[]): Smoke {
  const sources = buildings.map((b) => b.chimney).filter((c): c is THREE.Vector3 => !!c);
  const per = 7;
  const n = sources.length * per;
  const mat = keep(new THREE.MeshBasicMaterial({ map: keep(glowTexture('rgba(220,226,234,0.55)', 'rgba(220,226,234,0)')), transparent: true, depthWrite: false }));
  const mesh = new THREE.InstancedMesh(keep(new THREE.PlaneGeometry(1, 1)), mat, Math.max(1, n));
  mesh.count = n;
  mesh.frustumCulled = false;
  mesh.renderOrder = 4;
  const life = new Float32Array(n).map(() => Math.random());
  const drift = new Float32Array(n).map(() => Math.random() * 6);
  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  const p = new THREE.Vector3();
  const cam = new THREE.Quaternion();
  return {
    mesh,
    update(dt, t) {
      // Billboard toward the camera: use the camera quaternion set by the renderer.
      cam.copy(mesh.userData.camQuat ?? q);
      for (let i = 0; i < n; i++) {
        const src = sources[Math.floor(i / per)]!;
        life[i] = (life[i]! + dt / 4200) % 1;
        const l = life[i]!;
        p.set(src.x + Math.sin(t / 900 + drift[i]!) * 0.08 + l * 0.7, src.y + l * 1.6, src.z + l * 0.2);
        const size = 0.12 + l * 0.55;
        s.set(size, size, size);
        m4.compose(p, cam, s);
        mesh.setMatrixAt(i, m4);
      }
      mesh.instanceMatrix.needsUpdate = true;
      mat.opacity = 0.9;
    },
  };
}

// --- Footprints --------------------------------------------------------------------------

export interface Prints {
  mesh: THREE.InstancedMesh;
  add(x: number, z: number, yaw: number, left: boolean): void;
}

export function buildPrints(max = 500): Prints {
  const mesh = new THREE.InstancedMesh(
    keep(new THREE.PlaneGeometry(0.09, 0.13).rotateX(-Math.PI / 2)),
    keep(new THREE.MeshStandardMaterial({ map: keep(printTexture()), transparent: true, depthWrite: false, roughness: 1, opacity: 0.8 })),
    max,
  );
  mesh.count = 0;
  mesh.renderOrder = 1;
  mesh.frustumCulled = false;
  mesh.receiveShadow = true;
  let next = 0;
  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const one = new THREE.Vector3(1, 1, 1);
  return {
    mesh,
    add(x, z, yaw, left) {
      q.setFromAxisAngle(up, yaw);
      const ox = Math.cos(yaw) * (left ? -0.06 : 0.06);
      const oz = -Math.sin(yaw) * (left ? -0.06 : 0.06);
      m4.compose(new THREE.Vector3(x + ox, 0.014, z + oz), q, one);
      mesh.setMatrixAt(next, m4);
      next = (next + 1) % max;
      mesh.count = Math.min(max, mesh.count + 1);
      mesh.instanceMatrix.needsUpdate = true;
    },
  };
}

// --- Markers that follow the game state -----------------------------------------------------

export interface Markers {
  root: THREE.Group;
  update(g: TownGame, t: number, buildings: BuildingView[]): void;
  burst(x: number, z: number, color: string): void;
}

export function buildMarkers(town: Town): Markers {
  const root = new THREE.Group();
  const additive = (map: THREE.Texture, color = '#ffffff', opacity = 1) =>
    keep(new THREE.MeshBasicMaterial({ map, color, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity }));
  const flat = (w: number, h: number) => keep(new THREE.PlaneGeometry(w, h).rotateX(-Math.PI / 2));

  // Relic beams: one per possible relic (3).
  const beamGeo = keep(new THREE.CylinderGeometry(0.28, 0.5, 9, 20, 1, true).translate(0, 4.5, 0));
  const beamMat = keep(
    new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uColor: { value: new THREE.Color('#ffc23a') } },
      vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: `uniform float uTime; uniform vec3 uColor; varying vec2 vUv;
        void main(){ float a = pow(1.0 - vUv.y, 1.5) * 0.6 * (0.75 + 0.25 * sin(uTime * 3.0 + vUv.y * 12.0));
        a *= smoothstep(0.0, 0.08, vUv.y); gl_FragColor = vec4(uColor, a); }`,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  );
  const beams: THREE.Mesh[] = [];
  const gold = keep(glowTexture('rgba(255,207,90,1)', 'rgba(255,207,90,0)'));
  const beamPools: THREE.Mesh[] = [];
  for (let i = 0; i < 3; i++) {
    const b = new THREE.Mesh(beamGeo, beamMat);
    b.visible = false;
    b.renderOrder = 6;
    const pool = new THREE.Mesh(flat(3.4, 3.4), additive(gold, '#ffffff', 0.85));
    pool.position.y = 0.03;
    b.add(pool);
    beamPools.push(pool);
    root.add(b);
    beams.push(b);
  }

  // Flashlight / hint glow over a house.
  const glow = new THREE.Mesh(flat(4, 4), additive(gold, '#ffffff', 0.9));
  glow.position.y = 0.04;
  glow.visible = false;
  glow.renderOrder = 5;
  root.add(glow);

  // Drive targets: glowing tiles on the road.
  const tileTex = keep(glowTexture('rgba(90,190,255,0.9)', 'rgba(90,190,255,0.05)'));
  const targets = new THREE.InstancedMesh(flat(0.86, 0.86), additive(tileTex, '#ffffff', 0.8), W * H);
  targets.count = 0;
  targets.renderOrder = 5;
  targets.frustumCulled = false;
  root.add(targets);

  // Path dots.
  const dots = new THREE.InstancedMesh(keep(new THREE.CircleGeometry(0.06, 12).rotateX(-Math.PI / 2)), keep(new THREE.MeshBasicMaterial({ color: '#7cc8ff', transparent: true, opacity: 0.9, depthWrite: false })), 64);
  dots.count = 0;
  dots.renderOrder = 5;
  dots.frustumCulled = false;
  root.add(dots);

  // Torn-map area: a dashed gold outline and a faint fill.
  const quadFill = new THREE.Mesh(flat(12, 12), keep(new THREE.MeshBasicMaterial({ color: '#ffc861', transparent: true, opacity: 0.12, depthWrite: false })));
  quadFill.position.y = 0.03;
  const qpts = [new THREE.Vector3(-6, 0, -6), new THREE.Vector3(6, 0, -6), new THREE.Vector3(6, 0, 6), new THREE.Vector3(-6, 0, 6), new THREE.Vector3(-6, 0, -6)];
  const quadLine = new THREE.Line(keep(new THREE.BufferGeometry().setFromPoints(qpts)), keep(new THREE.LineDashedMaterial({ color: '#ffb020', dashSize: 0.5, gapSize: 0.3, transparent: true, opacity: 0.95 })));
  quadLine.computeLineDistances();
  quadLine.position.y = 0.05;
  const quad = new THREE.Group();
  quad.add(quadFill, quadLine);
  quad.visible = false;
  root.add(quad);

  // Revealed hazards: ice cracks and drift mounds with a flag.
  const crackMat = keep(new THREE.MeshBasicMaterial({ map: keep(crackTexture()), transparent: true, depthWrite: false }));
  const moundGeo = keep(new THREE.SphereGeometry(0.42, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.5, 1));
  const moundMat = keep(new THREE.MeshStandardMaterial({ color: '#f5f9fd', roughness: 0.95 }));
  const poleGeo = keep(new THREE.CylinderGeometry(0.012, 0.012, 0.55, 5).translate(0, 0.275, 0));
  const poleMat = keep(new THREE.MeshStandardMaterial({ color: '#333a44' }));
  const flagGeo = keep(new THREE.PlaneGeometry(0.2, 0.12).translate(0.1, 0, 0));
  const flagPublic = keep(new THREE.MeshStandardMaterial({ color: '#e04848', side: THREE.DoubleSide, emissive: '#7a1010', emissiveIntensity: 0.5 }));
  const flagMine = keep(new THREE.MeshStandardMaterial({ color: '#ff9a1f', side: THREE.DoubleSide, emissive: '#7a3d00', emissiveIntensity: 0.5 }));
  const hazards = new Map<number, THREE.Group>();

  // Road drifts: a big mound with a striped barrier and a blinking light.
  const barrierTex = keep(stripeTexture('#e04030', '#f5f5f0', 6));
  const barrierMat = keep(new THREE.MeshStandardMaterial({ map: barrierTex, roughness: 0.6 }));
  const blinkMat = keep(new THREE.MeshStandardMaterial({ color: '#ffb020', emissive: '#ff9000', emissiveIntensity: 3 }));
  const drifts = new Map<number, { g: THREE.Group; born: number; blink: THREE.Mesh }>();

  // Bursts of sparkles when a relic is found.
  const sparkTex = keep(glowTexture('rgba(255,240,190,1)', 'rgba(255,240,190,0)'));
  type Spark = { m: THREE.Sprite; v: THREE.Vector3; life: number };
  const sparks: Spark[] = [];

  let lastT = 0;
  return {
    root,
    burst(x, z, color) {
      for (let i = 0; i < 40; i++) {
        const m = new THREE.Sprite(keep(new THREE.SpriteMaterial({ map: sparkTex, color, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })));
        m.position.set(x, 1, z);
        m.scale.setScalar(0.18);
        const a = Math.random() * Math.PI * 2;
        const s = 1 + Math.random() * 2.2;
        sparks.push({ m, v: new THREE.Vector3(Math.cos(a) * s, 2 + Math.random() * 3, Math.sin(a) * s), life: 1 });
        root.add(m);
      }
    },
    update(g, t, buildings) {
      const dt = lastT ? Math.min(0.1, (t - lastT) / 1000) : 0;
      lastT = t;
      beamMat.uniforms.uTime!.value = t / 1000;
      // Relic beams on claimed houses.
      g.relics.forEach((r, i) => {
        const b = buildings[r.building];
        const m = beams[i];
        if (!b || !m) return;
        m.visible = true;
        m.position.set(b.center.x, 0, b.center.z);
        const pool = beamPools[i]!;
        (pool.material as THREE.MeshBasicMaterial).opacity = 0.6 + Math.sin(t / 400 + i) * 0.2;
      });
      // Hint glow.
      if (g.glow && g.now < g.glow.until) {
        const b = buildings[g.glow.building];
        if (b) {
          glow.visible = true;
          glow.position.set(b.center.x, 0.04, b.center.z);
          const k = 1 + Math.sin(t / 180) * 0.08;
          glow.scale.set(k, 1, k);
        }
      } else glow.visible = false;
      // Drive targets.
      const tset = g.driveTargets();
      let n = 0;
      const m4 = new THREE.Matrix4();
      const pulse = 0.85 + Math.sin(t / 250) * 0.15;
      for (const i of tset) {
        m4.makeScale(pulse, 1, pulse).setPosition(wx(i % W), 0.035, wz(Math.floor(i / W)));
        targets.setMatrixAt(n++, m4);
      }
      targets.count = n;
      targets.instanceMatrix.needsUpdate = true;
      // Path preview.
      const me = g.player;
      n = 0;
      if (me.path.length > 1 && !me.driving) {
        for (const st of me.path.slice(0, 64)) {
          m4.makeTranslation(wx(st.x), 0.03, wz(st.y));
          dots.setMatrixAt(n++, m4);
        }
      }
      dots.count = n;
      dots.instanceMatrix.needsUpdate = true;
      // Map quadrant.
      if (g.quadrant && g.now < g.quadrant.until) {
        quad.visible = true;
        quad.position.set(g.quadrant.x0 + 6 - W / 2, 0, g.quadrant.y0 + 6 - H / 2);
        (quadFill.material as THREE.MeshBasicMaterial).opacity = 0.1 + Math.sin(t / 500) * 0.04;
      } else quad.visible = false;
      // Hazards.
      const show = new Map<number, boolean>();
      for (const i of g.myHazards) show.set(i, true);
      for (const i of g.publicHazards) show.set(i, false);
      for (const [i, mine] of show) {
        let h = hazards.get(i);
        if (!h) {
          h = new THREE.Group();
          h.position.set(wx(i % W), 0, wz(Math.floor(i / W)));
          const ice = town.tiles[i] === Tile.ICE;
          if (ice) {
            const c = new THREE.Mesh(flat(0.95, 0.95), crackMat);
            c.position.y = 0.022;
            c.renderOrder = 2;
            h.add(c);
          } else {
            const md = new THREE.Mesh(moundGeo, moundMat);
            md.castShadow = true;
            md.receiveShadow = true;
            h.add(md);
          }
          const pole = new THREE.Mesh(poleGeo, poleMat);
          pole.position.set(0.3, 0, -0.3);
          const flag = new THREE.Mesh(flagGeo, mine ? flagMine : flagPublic);
          flag.position.set(0.3, 0.48, -0.3);
          flag.name = 'flag';
          h.add(pole, flag);
          root.add(h);
          hazards.set(i, h);
        }
        const flag = h.getObjectByName('flag') as THREE.Mesh;
        flag.material = mine ? flagMine : flagPublic;
        flag.rotation.y = Math.sin(t / 300 + i) * 0.3;
      }
      // Drifts.
      for (const [i, d] of drifts) {
        if (!g.drifts.has(i)) {
          root.remove(d.g);
          drifts.delete(i);
        }
      }
      for (const i of g.drifts) {
        let d = drifts.get(i);
        if (!d) {
          const grp = new THREE.Group();
          grp.position.set(wx(i % W), 0, wz(Math.floor(i / W)));
          const mound = new THREE.Mesh(moundGeo, moundMat);
          mound.scale.set(1.25, 1.5, 1.25);
          mound.castShadow = true;
          mound.receiveShadow = true;
          const bar = new THREE.Mesh(keep(new RoundedBoxGeometry(0.8, 0.12, 0.04, 2, 0.015)), barrierMat);
          bar.position.set(0, 0.3, 0.45);
          bar.castShadow = true;
          const legs = new THREE.Mesh(keep(new THREE.BoxGeometry(0.03, 0.3, 0.03).translate(-0.34, 0.15, 0.45)), poleMat);
          const legs2 = legs.clone();
          legs2.position.x = 0.68;
          const blink = new THREE.Mesh(keep(new THREE.SphereGeometry(0.035, 8, 6)), blinkMat);
          blink.position.set(-0.34, 0.4, 0.45);
          grp.add(mound, bar, legs, legs2, blink);
          root.add(grp);
          d = { g: grp, born: t, blink };
          drifts.set(i, d);
        }
        const grow = Math.min(1, (t - d.born) / 600);
        d.g.scale.setScalar(0.2 + grow * 0.8);
        d.blink.visible = Math.sin(t / 220 + i) > 0;
      }
      // Sparks.
      for (let i = sparks.length - 1; i >= 0; i--) {
        const s = sparks[i]!;
        s.life -= dt * 0.8;
        s.v.y -= dt * 4;
        s.m.position.addScaledVector(s.v, dt);
        (s.m.material as THREE.SpriteMaterial).opacity = Math.max(0, s.life);
        if (s.life <= 0) {
          root.remove(s.m);
          s.m.material.dispose();
          sparks.splice(i, 1);
        }
      }
    },
  };
}

export function disposeFx() {
  for (const d of bag.splice(0)) d.dispose();
}
