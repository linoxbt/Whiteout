/**
 * The live hunt in 3D: Hollowmere drawn from chain state. Takes the same props as the
 * 2D Mountain (which stays as the fallback without WebGL), plus a tap handler and a
 * speech bubble for door knocks. Loaded lazily so the 2D screens stay light.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { ExplorerStatus, TileKind, type GameState } from '@whiteout/core';
import type { MountainProps } from '../components/Mountain';
import type { GameEvent } from '../town/sim';
import { TownAudio } from './audio';
import { HuntRenderer } from './hunt3d';
import { FullIcon } from '../components/FullIcon';
import { useFullPage } from '../lib/fullPage';
import { LiveWalker, STILL, stepX, stepZ, type WalkInput } from '../open/live';

export interface Say {
  id: number;
  x: number;
  y: number;
  title: string;
  text: string;
  tone?: 'seal' | 'info' | 'warn';
}

export interface HuntTownProps extends MountainProps {
  game?: GameState | null;
  /** A tap on tile (x, y). */
  onTile?: (x: number, y: number) => void;
  say?: Say | null;
  spectator?: boolean;
  /** Show the story prologue (once per device) before the player starts. */
  prologue?: boolean;
  /** Neighbouring lots Lofi may step onto right now (empty while a step settles or Lofi rests). */
  steps?: Array<[number, number]>;
  /** Milliseconds until Lofi may step again. */
  cooldown?: number;
}

const MOVE_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight', 'Space']);
const sameLot = (a: { x: number; y: number } | null | undefined, x: number, y: number) => !!a && a.x === x && a.y === y;

const PROLOGUE_KEY = 'whiteout.prologue.seen';
const PAGES: Array<{ title: string; text: string }> = [
  {
    title: 'The night the Whiteout came',
    text: 'A storm buried Hollowmere. Before the roads closed, the elders hid the town’s three Embers in its cottages, to keep the Great Lantern burning until dawn.',
  },
  {
    title: 'The Sealed Hall',
    text: 'Elder Maren sealed every door. When she came out, her hands were empty and she smiled: “Even I don’t know where they are now. That’s the point.”',
  },
  {
    title: 'Lofi comes down the mountain',
    text: 'Each door opens only for whoever stands on its step. Read the warmth on the doorsteps, step around the thin ice, and carry an Ember to the Lantern before Pip’s lamps go out.',
  },
];

export default function HuntTown(p: HuntTownProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const r = useRef<HuntRenderer | null>(null);
  const audio = useRef<TownAudio | null>(null);
  const onTile = useRef(p.onTile);
  onTile.current = p.onTile;
  const [muted, setMuted] = useState(() => localStorage.getItem('whiteout.town.muted') === '1');
  const prev = useRef<{ tiles: number; finders: number; storm: boolean; me: string } | null>(null);
  const [page, setPage] = useState<number | null>(() => (p.prologue && !localStorage.getItem(PROLOGUE_KEY) ? 0 : null));

  // On foot: the walker, and what the chain allows it right now.
  const onFoot = !!p.onTile && !!p.me && !p.spectator && !p.thaw;
  const walker = useRef<LiveWalker | null>(null);
  const live = useRef({ onFoot, me: p.me ? { x: p.me.x, y: p.me.y } : null, active: p.me?.status === ExplorerStatus.ACTIVE, steps: p.steps ?? [], intro: page !== null });
  live.current = { onFoot, me: p.me ? { x: p.me.x, y: p.me.y } : null, active: p.me?.status === ExplorerStatus.ACTIVE, steps: p.steps ?? [], intro: page !== null };
  /** The lot Lofi walked onto and asked the chain for, and when. */
  const pending = useRef<{ x: number; y: number; at: number } | null>(null);
  /** A lot Lofi may still stand on while walking back or across (a refused step, a tapped lot). */
  const extra = useRef<{ x: number; y: number } | null>(null);
  const keys = useRef(new Set<string>());
  const jumpOnce = useRef(false);
  const joy = useRef({ id: -1, ox: 0, oy: 0, x: 0, y: 0 });
  const touchBtn = useRef({ sprint: false });
  const stick = useRef<HTMLDivElement>(null);
  const [hint, setHint] = useState<string | null>(null);
  const hintTimer = useRef(0);
  const flash = (text: string) => {
    setHint(text);
    clearTimeout(hintTimer.current);
    hintTimer.current = window.setTimeout(() => setHint(null), 2200);
  };
  const flashRef = useRef(flash);
  flashRef.current = flash;
  // Full page takes the board and the side panel (claims, notices) with it.
  const full = useFullPage(useCallback(() => (wrap.current?.closest('.play-layout') as HTMLElement | null) ?? wrap.current, []));
  const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

  useEffect(() => {
    const c = canvas.current!;
    const view = new HuntRenderer(c, overlay.current!);
    r.current = view;
    const a = new TownAudio();
    audio.current = a;
    view.onFootstep = () => a.footstep('snow');
    let raf = 0;
    let last = performance.now();
    const readInput = (): WalkInput => {
      const k = keys.current;
      let f = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
      let x = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
      if (joy.current.id >= 0) {
        f = -joy.current.y;
        x = joy.current.x;
      }
      const fx = Math.sin(view.camYaw);
      const fz = Math.cos(view.camYaw);
      const jump = jumpOnce.current;
      jumpOnce.current = false;
      const sprint = k.has('ShiftLeft') || k.has('ShiftRight') || touchBtn.current.sprint || (joy.current.id >= 0 && Math.hypot(joy.current.x, joy.current.y) > 0.92);
      // Right of the camera's forward (fx, fz) is (-fz, fx).
      return { mx: fx * f - fz * x, mz: fz * f + fx * x, sprint, jump };
    };
    const walk = (dt: number) => {
      const L = live.current;
      if (!L.onFoot || !L.me) {
        walker.current = null;
        view.free = null;
        return;
      }
      let w = walker.current;
      if (!w) {
        w = walker.current = new LiveWalker(L.me.x, L.me.y);
        view.camYaw = Math.PI;
      }
      const pend = pending.current;
      w.gate = (x, y) => sameLot(L.me, x, y) || sameLot(pend, x, y) || sameLot(extra.current, x, y) || (!pend && L.active && L.steps.some(([sx, sy]) => sx === x && sy === y));
      const input = L.intro || !L.active ? STILL : readInput();
      // Small steps, so a slow frame walks as far as a fast one.
      const n = Math.max(1, Math.ceil(dt / 33));
      const evs = [];
      for (let i = 0; i < n; i++) evs.push(...w.step(dt / 1000 / n, i ? { ...input, jump: false } : input));
      for (const e of evs) {
        if (e.type === 'lot') {
          if (sameLot(L.me, e.x, e.y) || pend) continue;
          if (L.steps.some(([sx, sy]) => sx === e.x && sy === e.y)) {
            pending.current = { x: e.x, y: e.y, at: performance.now() };
            extra.current = null;
            onTile.current?.(e.x, e.y);
          }
        } else if (e.type === 'gate') {
          flashRef.current(pend ? 'The chain is settling your step…' : !L.active ? 'Your night is over: watch the others.' : 'Catching my breath: wait for the glowing lots.');
        } else if (e.type === 'arrive') extra.current = null;
      }
      // A step that did not happen: once Lofi may step again from the old lot, walk back.
      if (pend && !sameLot(L.me, pend.x, pend.y) && L.steps.length && performance.now() - pend.at > 2500) {
        pending.current = null;
        extra.current = { x: pend.x, y: pend.y };
        w.auto = { x: stepX(L.me.x), z: stepZ(L.me.y) };
        flashRef.current('The step did not go through: try again.');
      }
      view.free = { x: w.x, z: w.z, y: w.y, yaw: w.yaw };
      if (import.meta.env.DEV) (window as unknown as { __walk: unknown }).__walk = { w, pending: pending.current, extra: extra.current, L };
    };
    const loop = (t: number) => {
      const raw = Math.max(0, t - last);
      const dt = Math.min(100, raw);
      last = t;
      const box = wrap.current;
      if (box) view.resize(Math.max(1, box.clientWidth), Math.max(1, box.clientHeight));
      walk(Math.min(250, raw));
      view.render(dt, t);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);

    // Taps pick a lot; a drag or pinch does not.
    const pts = new Map<number, { x: number; y: number }>();
    let down: { x: number; y: number; t: number } | null = null;
    let pinch = 0;
    const pd = (e: PointerEvent) => {
      a.start();
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 1) down = { x: e.clientX, y: e.clientY, t: performance.now() };
      else down = null;
      if (pts.size === 2) {
        const [p1, p2] = [...pts.values()];
        pinch = Math.hypot(p1!.x - p2!.x, p1!.y - p2!.y);
      }
    };
    const pm = (e: PointerEvent) => {
      const was = pts.get(e.pointerId);
      if (!was) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 1 && live.current.onFoot && (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 8)) {
        view.lookBy((e.clientX - was.x) * (coarse ? 1.4 : 1), e.clientY - was.y);
      }
      if (pts.size === 2 && pinch) {
        const [p1, p2] = [...pts.values()];
        const d = Math.hypot(p1!.x - p2!.x, p1!.y - p2!.y);
        view.zoomBy(pinch / d);
        pinch = d;
      }
    };
    const pu = (e: PointerEvent) => {
      pts.delete(e.pointerId);
      if (pts.size < 2) pinch = 0;
      if (!down) return;
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      if (moved < 10 && performance.now() - down.t < 600) {
        const hit = view.pick(e.clientX, e.clientY);
        if (hit) onTile.current?.(hit.x, hit.y);
      }
      down = null;
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      view.zoomBy(Math.exp(e.deltaY * 0.0012));
    };
    c.addEventListener('pointerdown', pd);
    c.addEventListener('pointermove', pm);
    window.addEventListener('pointerup', pu);
    window.addEventListener('pointercancel', pu);
    c.addEventListener('wheel', wheel, { passive: false });
    return () => {
      cancelAnimationFrame(raf);
      c.removeEventListener('pointerdown', pd);
      c.removeEventListener('pointermove', pm);
      window.removeEventListener('pointerup', pu);
      window.removeEventListener('pointercancel', pu);
      c.removeEventListener('wheel', wheel);
      view.dispose();
      a.dispose();
      r.current = null;
      audio.current = null;
    };
  }, []);

  useEffect(() => {
    audio.current?.setMuted(muted);
  }, [muted]);

  // Chain state into the scene, and a few sounds for what changed.
  useEffect(() => {
    const view = r.current;
    if (!view) return;
    view.spectator = !!p.spectator || !p.me;
    view.intro = page !== null;
    view.setState({
      trail: p.trail,
      me: p.me,
      address: p.address,
      tiles: p.tiles,
      revealing: p.revealing,
      game: p.game ?? null,
      thaw: p.thaw ?? null,
      relics: p.relics ?? null,
      claimed: p.claimed ?? [],
      drifts: p.drifts ?? [],
      driftUntil: p.driftUntil ?? 0,
      now: p.now ?? Date.now(),
    });
    const finders = p.game ? (p.game.relics > 1 ? p.game.finders.length : p.trail.finder ? 1 : 0) : 0;
    const storm = (p.now ?? 0) < (p.driftUntil ?? 0) && (p.drifts?.length ?? 0) > 0;
    const me = p.me ? `${p.me.x},${p.me.y},${p.me.status}` : '';
    const was = prev.current;
    prev.current = { tiles: p.tiles.size, finders, storm, me };
    if (!was) return;
    const evs: GameEvent[] = [];
    if (p.tiles.size > was.tiles && p.me) {
      const here = p.tiles.get(`${p.me.x},${p.me.y}`);
      if (here?.kind === TileKind.RELIC) evs.push({ type: 'found', actor: 'you', building: 0, content: 'relic' });
      else if (here?.kind === TileKind.GOGGLES || here?.kind === TileKind.ROPE) evs.push({ type: 'found', actor: 'you', building: 0, content: 'flashlight' });
      else if (here?.kind === TileKind.CREVASSE) evs.push({ type: 'freeze', actor: 'you', x: p.me.x, y: p.me.y, ice: true, saved: p.me.ropes > 0 });
      else evs.push({ type: 'flashlight' });
    }
    if (finders > was.finders) evs.push({ type: 'found', actor: 'rival', building: 0, content: 'relic' });
    if (storm && !was.storm) evs.push({ type: 'storm', on: true });
    audio.current?.events(evs, false, storm);
  }, [p.trail, p.me, p.address, p.tiles, p.revealing, p.game, p.thaw, p.relics, p.claimed, p.drifts, p.driftUntil, p.now, p.spectator, page]);

  const begin = () => {
    localStorage.setItem(PROLOGUE_KEY, '1');
    audio.current?.start();
    setPage(null);
  };

  useEffect(() => {
    if (p.say) r.current?.say(p.say.x, p.say.y, p.say.title, p.say.text, p.say.tone ?? 'seal');
  }, [p.say]);

  // The chain moved Lofi: a step Lofi walked into, or one made another way (a tap, the arrow buttons).
  const meX = p.me?.x;
  const meY = p.me?.y;
  useEffect(() => {
    const w = walker.current;
    if (meX === undefined || meY === undefined || !w) return;
    const pend = pending.current;
    if (pend && pend.x === meX && pend.y === meY) {
      pending.current = null;
      return;
    }
    pending.current = null;
    const at = w.here;
    if (at.x === meX && at.y === meY) return;
    if (Math.abs(at.x - meX) + Math.abs(at.y - meY) === 1) {
      extra.current = at;
      w.auto = { x: stepX(meX), z: stepZ(meY) };
    } else w.teleport(meX, meY);
  }, [meX, meY]);

  useEffect(() => {
    r.current?.setSteps(onFoot && page === null ? (p.steps ?? []) : []);
  }, [p.steps, onFoot, page]);

  // Keys walk Lofi; they are kept from the page's own step keys while on foot.
  useEffect(() => {
    if (!onFoot) return;
    const typing = (e: KeyboardEvent) => e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement;
    const down = (e: KeyboardEvent) => {
      if (!MOVE_KEYS.has(e.code) || typing(e) || e.ctrlKey || e.metaKey || e.altKey) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      audio.current?.start();
      if (e.code === 'Space' && !e.repeat) jumpOnce.current = true;
      keys.current.add(e.code);
    };
    const up = (e: KeyboardEvent) => keys.current.delete(e.code);
    const blur = () => keys.current.clear();
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up, true);
      window.removeEventListener('blur', blur);
      keys.current.clear();
    };
  }, [onFoot]);

  // The touch joystick: a thumb down anywhere in its zone, then push.
  const onStick = (e: React.PointerEvent<HTMLDivElement>, kind: 'down' | 'move' | 'up') => {
    const j = joy.current;
    if (kind === 'down') {
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* the pointer is already gone */
      }
      audio.current?.start();
      j.id = e.pointerId;
      j.ox = e.clientX;
      j.oy = e.clientY;
      j.x = j.y = 0;
    } else if (e.pointerId !== j.id) return;
    if (kind === 'move') {
      const R = 52;
      let dx = e.clientX - j.ox;
      let dy = e.clientY - j.oy;
      const d = Math.hypot(dx, dy);
      if (d > R) {
        dx *= R / d;
        dy *= R / d;
      }
      j.x = dx / R;
      j.y = dy / R;
    }
    if (kind === 'up') {
      j.id = -1;
      j.x = j.y = 0;
    }
    const knob = stick.current?.querySelector('.ot-knob') as HTMLDivElement | null;
    const ring = stick.current?.querySelector('.ot-ring') as HTMLDivElement | null;
    if (ring && knob) {
      const rect = stick.current!.getBoundingClientRect();
      ring.style.left = `${(j.id >= 0 ? j.ox : rect.left + rect.width / 2) - rect.left}px`;
      ring.style.top = `${(j.id >= 0 ? j.oy : rect.top + rect.height / 2) - rect.top}px`;
      knob.style.transform = `translate(${j.x * 52}px, ${j.y * 52}px)`;
    }
  };
  const active = p.me?.status === ExplorerStatus.ACTIVE;
  const cool = Math.ceil((p.cooldown ?? 0) / 1000);
  const status = !active
    ? null
    : (p.steps?.length ?? 0) > 0
      ? 'Walk onto a glowing doorstep to open its seal.'
      : cool > 0
        ? `Catching my breath: ${cool} s`
        : 'The chain is settling your step…';

  return (
    <div className="hunt3d" ref={wrap}>
      <canvas ref={canvas} aria-label={p.label} role="img" />
      <div className="t3-labels" ref={overlay} />
      <div className="hunt3d-tools">
        <button type="button" aria-label="Zoom in" onClick={() => r.current?.zoomBy(0.8)}>+</button>
        <button type="button" aria-label="Zoom out" onClick={() => r.current?.zoomBy(1.25)}>−</button>
        <button type="button" aria-label={muted ? 'Sound on' : 'Sound off'} onClick={() => (audio.current?.start(), setMuted((m) => !m))}>{muted ? '🔇' : '🔊'}</button>
        <button type="button" className="full" aria-label={full.on ? 'Leave full screen' : 'Play full screen'} title={full.on ? 'Leave full screen (Esc)' : 'Play full screen'} onClick={full.toggle}><FullIcon on={full.on} /></button>
      </div>
      {page !== null && (
        <div className="hunt3d-prologue" role="dialog" aria-label="Prologue">
          <div className="card">
            <span className="eyebrow">Prologue · {page + 1} of {PAGES.length}</span>
            <h3>{PAGES[page]!.title}</h3>
            <p>{PAGES[page]!.text}</p>
            <div className="row">
              <button type="button" className="ghost" onClick={begin}>Skip</button>
              {page < PAGES.length - 1 ? (
                <button type="button" className="primary" onClick={() => (audio.current?.start(), setPage(page + 1))}>Next</button>
              ) : (
                <button type="button" className="primary" onClick={begin}>Begin</button>
              )}
            </div>
          </div>
        </div>
      )}
      {p.thaw && (
        <div className="hunt3d-caption" role="status">
          <b>Dawn in Hollowmere.</b> Every seal breaks and every door opens. The map was fixed before the night began: anyone can check it on the Verify page.
        </div>
      )}
      {onFoot && page === null && (
        <div className="hunt3d-walk" role="status">
          <b>{hint ?? status ?? 'Your night is over: watch the others.'}</b>
          {!coarse && <span><kbd>WASD</kbd> walk · <kbd>Shift</kbd> run · <kbd>Space</kbd> jump · drag to look</span>}
        </div>
      )}
      {onFoot && page === null && coarse && active && (
        <>
          <div className="ot-stick" ref={stick} onPointerDown={(e) => onStick(e, 'down')} onPointerMove={(e) => onStick(e, 'move')} onPointerUp={(e) => onStick(e, 'up')} onPointerCancel={(e) => onStick(e, 'up')}>
            <div className="ot-ring">
              <div className="ot-knob" />
            </div>
          </div>
          <div className="ot-btns hunt3d-btns">
            <button type="button" onPointerDown={(e) => (e.preventDefault(), (jumpOnce.current = true))}>Jump</button>
            <button type="button" onPointerDown={(e) => (e.preventDefault(), (touchBtn.current.sprint = true))} onPointerUp={() => (touchBtn.current.sprint = false)} onPointerCancel={() => (touchBtn.current.sprint = false)} onPointerLeave={() => (touchBtn.current.sprint = false)}>Run</button>
          </div>
        </>
      )}
      {!p.thaw && page === null && !(onFoot && coarse) && (
        <div className="hunt3d-key" aria-hidden>
          <span><i className="seal" />Sealed door</span>
          <span><i className="warm" />Warmth: blue cold, red hot</span>
          <span><i className="ice" />Thin ice</span>
          <span><i className="ember" />Ember</span>
        </div>
      )}
    </div>
  );
}
