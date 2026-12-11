/**
 * The live hunt in 3D: Hollowmere drawn from chain state. Takes the same props as the
 * 2D Mountain (which stays as the fallback without WebGL), plus a tap handler and a
 * speech bubble for door knocks. Loaded lazily so the 2D screens stay light.
 */
import { useEffect, useRef, useState } from 'react';
import { TileKind, type GameState } from '@whiteout/core';
import type { MountainProps } from '../components/Mountain';
import type { GameEvent } from '../town/sim';
import { TownAudio } from './audio';
import { HuntRenderer } from './hunt3d';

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
}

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

  useEffect(() => {
    const c = canvas.current!;
    const view = new HuntRenderer(c, overlay.current!);
    r.current = view;
    const a = new TownAudio();
    audio.current = a;
    view.onFootstep = () => a.footstep('snow');
    let raf = 0;
    let last = performance.now();
    const loop = (t: number) => {
      const dt = Math.min(100, t - last);
      last = t;
      const box = wrap.current;
      if (box) view.resize(Math.max(1, box.clientWidth), Math.max(1, box.clientHeight));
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
      if (!pts.has(e.pointerId)) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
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

  return (
    <div className="hunt3d" ref={wrap}>
      <canvas ref={canvas} aria-label={p.label} role="img" />
      <div className="t3-labels" ref={overlay} />
      <div className="hunt3d-tools">
        <button type="button" aria-label="Zoom in" onClick={() => r.current?.zoomBy(0.8)}>+</button>
        <button type="button" aria-label="Zoom out" onClick={() => r.current?.zoomBy(1.25)}>−</button>
        <button type="button" aria-label={muted ? 'Sound on' : 'Sound off'} onClick={() => (audio.current?.start(), setMuted((m) => !m))}>{muted ? '🔇' : '🔊'}</button>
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
      {!p.thaw && page === null && (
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
