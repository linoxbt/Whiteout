/**
 * Whiteout Town (practice): race three rival yetis through a snowed-in town to the
 * three relics hidden in its houses. Everything runs in the browser for now; the
 * on-chain version seals the town's contents and pays the ladder in SUI.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { HUNT_MS, POT, SHARES, TownGame, type LogLine } from '../town/sim';
import { camera, draw, screenToTile, type Camera } from '../town/render';
import { TownAudio } from '../town3d/audio';
import { drawMinimap, minimapTile } from '../town3d/minimap';
import { TownRenderer, webglAvailable } from '../town3d/scene';

const KEY_DIRS: Record<string, number> = {
  ArrowUp: 0,
  KeyW: 0,
  ArrowRight: 1,
  KeyD: 1,
  ArrowDown: 2,
  KeyS: 2,
  ArrowLeft: 3,
  KeyA: 3,
};

function newSeed() {
  return Math.floor(Math.random() * 1_000_000) + 1;
}

function clock(ms: number) {
  const s = Math.ceil(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

const ORDINAL = ['1st', '2nd', '3rd'];

export function Town({ seed: seedParam }: { seed?: string }) {
  const seed = useMemo(() => {
    const n = Number(seedParam);
    return Number.isInteger(n) && n > 0 ? n : newSeed();
  }, [seedParam]);
  // Keep the seed in the address so a town can be shared and replayed.
  useEffect(() => {
    if (String(seed) !== seedParam) history.replaceState(null, '', `#/town/${seed}`);
  }, [seed, seedParam]);

  const game = useMemo(() => new TownGame(seed), [seed]);
  // Handy for playtests in dev builds only.
  if (import.meta.env.DEV) (window as unknown as { __town?: TownGame }).__town = game;
  const [started, setStarted] = useState(false);
  const [, setTick] = useState(0);
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const labels = useRef<HTMLDivElement>(null);
  const mini = useRef<HTMLCanvasElement>(null);
  const startedRef = useRef(false);
  const wideRef = useRef(false);
  const [wide, setWide] = useState(false);
  const use3d = useMemo(() => webglAvailable(), []);
  const audio = useMemo(() => new TownAudio(), []);
  const [muted, setMuted] = useState(audio.muted);
  const view = useRef<{ pick(x: number, y: number): { x: number; y: number } | null; zoom(f: number): void } | null>(null);
  startedRef.current = started;

  useEffect(() => () => audio.dispose(), [audio]);

  // The frame loop: step the rules, then draw (3D when WebGL is there, else the flat map).
  useEffect(() => {
    const cv = canvas.current!;
    let raf = 0;
    let last = performance.now();
    let r3: TownRenderer | null = null;
    let ctx2: CanvasRenderingContext2D | null = null;
    let cam: Camera | null = null;
    if (use3d) {
      r3 = new TownRenderer(cv, labels.current!, game);
      r3.onFootstep = (s) => audio.footstep(s);
      view.current = {
        pick: (x, y) => r3!.pick(x, y),
        zoom: (f) => r3!.zoomBy(f),
      };
    } else {
      ctx2 = cv.getContext('2d')!;
      view.current = {
        pick: (x, y) => {
          if (!cam) return null;
          const rect = cv.getBoundingClientRect();
          return screenToTile(cam, x - rect.left, y - rect.top);
        },
        zoom: () => {},
      };
    }
    const frame = (now: number) => {
      const dt = Math.max(0, Math.min(100, now - last));
      last = now;
      if (startedRef.current) game.update(dt);
      const evs = game.events.splice(0);
      audio.events(evs, game.player.driving, game.blizzard.active);
      const rect = cv.getBoundingClientRect();
      // Wide screens keep the HUD in the side columns; narrower ones leave room for the action bar.
      const isWide = rect.width >= 1180;
      if (wideRef.current !== isWide) {
        wideRef.current = isWide;
        setWide(isWide);
      }
      if (r3) {
        r3.events(evs);
        r3.intro = !startedRef.current;
        r3.resize(Math.round(rect.width), Math.round(rect.height));
        r3.render(dt, now);
      } else if (ctx2) {
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const w = Math.round(rect.width * dpr);
        const h = Math.round(rect.height * dpr);
        if (cv.width !== w || cv.height !== h) {
          cv.width = w;
          cv.height = h;
        }
        const inset = isWide ? { top: 10, bottom: 10 } : rect.width >= 760 ? { top: 70, bottom: 96 } : { top: 70, bottom: 120 };
        cam = camera(game, rect.width, rect.height, cam, inset);
        draw(ctx2, game, cam, rect.width, rect.height, dpr, dt, now);
      }
      if (mini.current && startedRef.current) drawMinimap(mini.current, game, now);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    // The HUD is React; refresh it a few times a second.
    const hud = setInterval(() => setTick((n) => n + 1), 120);
    return () => {
      cancelAnimationFrame(raf);
      clearInterval(hud);
      r3?.dispose();
      view.current = null;
    };
  }, [game, use3d, audio]);

  const start = () => {
    audio.start();
    audio.ui();
    setStarted(true);
  };

  // Keyboard: arrows/WASD to walk (hold to keep walking), E or Space to act, F for the flashlight.
  useEffect(() => {
    const held: number[] = [];
    const down = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const d = KEY_DIRS[e.code];
      if (d !== undefined) {
        e.preventDefault();
        if (!startedRef.current) return;
        if (!held.includes(d)) held.push(d);
        game.heldDir = d;
        game.step(d);
        return;
      }
      if (e.code === 'Space' || e.code === 'KeyE' || e.code === 'Enter') {
        e.preventDefault();
        if (!startedRef.current) {
          if (e.code !== 'KeyE') start();
          return;
        }
        game.act();
      } else if (e.code === 'KeyF' && startedRef.current) game.useFlashlight();
    };
    const up = (e: KeyboardEvent) => {
      const d = KEY_DIRS[e.code];
      if (d === undefined) return;
      const i = held.indexOf(d);
      if (i >= 0) held.splice(i, 1);
      game.heldDir = held.at(-1) ?? null;
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, [game]);

  // Taps walk, search and talk; a wheel or a pinch zooms.
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<number | null>(null);
  const onDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      pinch.current = Math.hypot(a!.x - b!.x, a!.y - b!.y);
      return;
    }
    if (!started) return;
    const tile = view.current?.pick(e.clientX, e.clientY);
    if (tile) game.tap(tile.x, tile.y);
  };
  const onMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2 && pinch.current) {
      const [a, b] = [...pointers.current.values()];
      const d = Math.hypot(a!.x - b!.x, a!.y - b!.y);
      view.current?.zoom(pinch.current / d);
      pinch.current = d;
    }
  };
  const onUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
  };
  useEffect(() => {
    const cv = canvas.current!;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      view.current?.zoom(Math.exp(e.deltaY * 0.0012));
    };
    cv.addEventListener('wheel', wheel, { passive: false });
    return () => cv.removeEventListener('wheel', wheel);
  }, []);
  const onMini = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!started) return;
    const t = minimapTile(e.currentTarget, e.clientX, e.clientY);
    game.tap(t.x, t.y);
  };

  const hold = (d: number | null) => (e: React.PointerEvent) => {
    e.preventDefault();
    game.heldDir = d;
    if (d !== null) game.step(d);
  };

  const g = game;
  const p = g.player;
  const ctx = started ? g.context() : null;
  const driving = g.driveTargets().size > 0;
  let action: string | null = null;
  if (ctx?.kind === 'talk') action = `Talk to ${ctx.villager.name}`;
  else if (ctx?.kind === 'search') {
    const b = ctx.building;
    action = b.kind === 'cafe' ? 'Drink hot cocoa' : b.kind === 'store' ? 'Grab a flashlight' : b.kind === 'garage' ? 'Refuel the car' : `Search ${b.name}`;
  }
  let hint = 'Walk to a house to search it. Villagers know things.';
  if (g.frozen(p)) hint = `Frozen! Thawing in ${Math.ceil((p.frozenUntil - g.now) / 1000)} s…`;
  else if (p.searching) hint = `Searching ${g.town.buildings[p.searching.building]!.name}…`;
  else if (p.rank !== null) hint = `You placed ${ORDINAL[p.rank - 1]}! Watch the others race for the rest.`;
  else if (driving) hint = `Tap a glowing road to drive there (${p.fuel} fuel).`;
  else if (p.keys && p.fuel > 0) hint = 'You have car keys: step onto a road to drive.';
  const log = g.log.slice(-5).reverse();

  return (
    <div className={`town ${use3d ? 't3d' : ''}`}>
      <div className={`town-stage ${wide ? 'wide' : ''} ${started ? 'live' : 'intro'}`} ref={stage}>
        <canvas
          ref={canvas}
          className="town-canvas"
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          aria-label="The snowed-in town. Tap to walk, search and talk."
        />
        <div className="t3-labels" ref={labels} aria-hidden="true" />

        <div className="town-hud top-left">
          <div className={`town-clock ${g.timeLeft < 30_000 ? 'low' : ''}`}>
            <span className="tele">Time</span>
            <b>{clock(started ? g.timeLeft : HUNT_MS)}</b>
          </div>
          <ol className="town-ladder">
            {SHARES.map((s, i) => {
              const r = g.relics[i];
              return (
                <li key={i} className={r ? (r.by === 'You' ? 'mine' : 'taken') : ''}>
                  <span className="rk">{ORDINAL[i]}</span>
                  <span className="who">{r ? r.by : 'open'}</span>
                  <span className="amt">{(POT * s).toFixed(2)} SUI</span>
                </li>
              );
            })}
          </ol>
        </div>

        <div className="town-hud top-right">
          <div className="town-tools">
            <button
              className="town-icon"
              onClick={() => {
                audio.setMuted(!muted);
                setMuted(!muted);
              }}
              title={muted ? 'Sound off' : 'Sound on'}
              aria-label={muted ? 'Turn sound on' : 'Turn sound off'}
            >
              {muted ? '🔇' : '🔊'}
            </button>
            {use3d && (
              <span className="town-zoom">
                <button className="town-icon" onClick={() => view.current?.zoom(0.85)} aria-label="Zoom in">
                  +
                </button>
                <button className="town-icon" onClick={() => view.current?.zoom(1.18)} aria-label="Zoom out">
                  −
                </button>
              </span>
            )}
          </div>
          <ul className="town-log" aria-live="polite">
            {log.map((l: LogLine) => (
              <li key={`${l.t}-${l.text}`} className={`k-${l.kind}`}>
                {l.text}
              </li>
            ))}
          </ul>
        </div>

        {started && <canvas ref={mini} className="town-mini" onPointerDown={onMini} aria-label="Town map: tap to walk there" />}

        <div className="town-hud bottom">
          <div className="town-hint">{hint}</div>
          <div className="town-bar">
            <div className="town-items">
              <span className={`chip ${p.keys ? 'on' : ''}`} title="Car keys: drive along roads">
                🔑 <span className="lbl">{p.keys ? `${p.fuel} fuel` : 'no keys'}</span>
              </span>
              <button className={`chip ${p.flashlights ? 'on' : ''}`} disabled={!started || !p.flashlights} onClick={() => g.useFlashlight()} title="Flashlight (F): marks dangers and makes a nearby relic glow">
                🔦 {p.flashlights}
              </button>
              <span className={`chip ${p.warm ? 'on' : ''}`} title="Hot cocoa: the next fall won't freeze you">
                ☕ <span className="lbl">{p.warm ? 'warm' : 'cold'}</span>
              </span>
            </div>
            <button className="town-act" disabled={!action} onClick={() => g.act()}>
              {action ?? 'Nothing here'} <kbd>E</kbd>
            </button>
          </div>
        </div>

        <div className="town-pad" aria-hidden="true">
          {(
            [
              ['up', 0, '▲'],
              ['left', 3, '◀'],
              ['right', 1, '▶'],
              ['down', 2, '▼'],
            ] as const
          ).map(([cls, d, label]) => (
            <button key={cls} className={cls} onPointerDown={hold(d)} onPointerUp={hold(null)} onPointerLeave={hold(null)} onPointerCancel={hold(null)}>
              {label}
            </button>
          ))}
        </div>

        {!started && (
          <div className="town-overlay intro">
            <div className="town-card">
              <span className="tele">Practice hunt · town #{seed}</span>
              <h1>
                Whiteout <em>Town</em>
              </h1>
              <p className="lede">A blizzard has snowed in the town. Three relics are hidden in its houses, and three rival yetis want them too.</p>
              <ul className="town-rules">
                <li>
                  <b>Search houses.</b> Walk up to one (or tap it) and press <kbd>E</kbd>. You may find a relic, car keys, a flashlight or a torn map.
                </li>
                <li>
                  <b>Ask villagers.</b> Tap someone in a coat. They point you toward a relic, its roof colour, a danger, or a house that's empty.
                </li>
                <li>
                  <b>Drive.</b> With car keys, stand on a road and tap a glowing road to zoom across town.
                </li>
                <li>
                  <b>Watch your step.</b> Thin ice and deep drifts freeze you for 9 s. Blizzards block streets until the plow comes.
                </li>
              </ul>
              <p className="tele">First relic 0.60 · second 0.25 · third 0.15 SUI (pretend in practice)</p>
              <button className="btn primary town-start" onClick={start} autoFocus>
                Start the hunt <kbd>Enter</kbd>
              </button>
              <p className="town-keys">
                <span>
                  <kbd>WASD</kbd> / <kbd>↑↓←→</kbd> walk
                </span>
                <span>
                  <kbd>E</kbd> search · talk
                </span>
                <span>
                  <kbd>F</kbd> flashlight
                </span>
                <span>scroll to zoom</span>
              </p>
            </div>
          </div>
        )}

        {g.over && <Results game={g} />}
      </div>
    </div>
  );
}

function Results({ game: g }: { game: TownGame }) {
  const p = g.player;
  const won = p.rank !== null;
  return (
    <div className="town-overlay">
      <div className="town-card">
        <span className="tele">Hunt over · {clock(g.now)} played</span>
        <h1>{won ? `You placed ${ORDINAL[p.rank! - 1]}!` : 'No relic this time'}</h1>
        <p className="lede">
          {won
            ? `You'd take home ${(POT * SHARES[p.rank! - 1]!).toFixed(2)} SUI in a real hunt.`
            : 'The rivals got there first. Ask villagers early: clues beat luck.'}
        </p>
        <ol className="town-ladder big">
          {SHARES.map((s, i) => {
            const r = g.relics[i];
            return (
              <li key={i} className={r ? (r.by === 'You' ? 'mine' : 'taken') : ''}>
                <span className="rk">{ORDINAL[i]}</span>
                <span className="who">{r ? `${r.by} · ${g.town.buildings[r.building]!.name}` : 'unclaimed'}</span>
                <span className="amt">{(POT * s).toFixed(2)} SUI</span>
              </li>
            );
          })}
        </ol>
        <p className="tele">
          Houses searched {p.houses} · times frozen {p.freezes}
        </p>
        <div className="town-actions">
          <button className="btn primary" onClick={() => (window.location.hash = `#/town/${newSeed()}`)}>
            New town
          </button>
          <button className="btn" onClick={() => window.location.reload()}>
            Replay this town
          </button>
        </div>
      </div>
    </div>
  );
}
