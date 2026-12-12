/**
 * Hollowmere, practice night, in the open world. Run, jump, climb into cars and
 * race three rival yetis to the three Embers the elders hid in the town's houses.
 * The town lives: traffic stops for people, people dodge and fall, lamps and
 * snowmen go over, and the Constable comes after a reckless yeti.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FullIcon } from '../components/FullIcon';
import { useFullPage } from '../lib/fullPage';
import { OpenGame, type OpenContext } from '../open/game';
import { NIGHTS, markWon, nightByNumber, nightsWon, type Night } from '../open/nights';
import { drawOpenMap } from '../open/minimap';
import { OpenRenderer, escapeHtml } from '../open/render';
import { fwd, right } from '../open/geom';
import { doorPoint } from '../open/map';
import { NO_INPUT, type Input, type Person } from '../open/sim';
import { HUNT_MS, POT, SHARES, type LogLine } from '../town/sim';
import { generateTown } from '../town/world';
import { TownAudio } from '../town3d/audio';

function newSeed() {
  return Math.floor(Math.random() * 1_000_000) + 1;
}
function clock(ms: number) {
  const s = Math.ceil(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
const ORDINAL = ['1st', '2nd', '3rd'];
const FORWARD = new Set(['KeyW', 'ArrowUp']);
const BACK = new Set(['KeyS', 'ArrowDown']);
const LEFT = new Set(['KeyA', 'ArrowLeft']);
const RIGHT = new Set(['KeyD', 'ArrowRight']);

function actionLabel(c: OpenContext): string | null {
  if (!c) return null;
  switch (c.kind) {
    case 'talk':
      return `Talk to ${c.villager.name}`;
    case 'sulk':
      return `${c.person.name} is angry with you`;
    case 'search': {
      const b = c.building;
      return b.kind === 'cafe' ? 'Hot cocoa' : b.kind === 'store' ? 'Grab a flashlight' : b.kind === 'garage' ? 'Ask the mechanic' : `Search ${b.name}`;
    }
    case 'searched':
      return `${c.building.name}: searched`;
    case 'car':
      return c.locked ? 'Locked car' : c.car.driver === 'ai' ? 'Take the car' : 'Get in';
    case 'exit':
      return 'Get out';
  }
}

export function OpenTown({ seed: seedParam, night: nightParam }: { seed?: string; night?: number }) {
  const night = useMemo(() => (nightParam ? nightByNumber(nightParam) : null), [nightParam]);
  const seed = useMemo(() => {
    const n = Number(seedParam);
    return Number.isInteger(n) && n > 0 ? n : newSeed();
  }, [seedParam]);
  const base = night ? `#/town/night/${night.n}` : '#/town';
  useEffect(() => {
    if (String(seed) !== seedParam) history.replaceState(null, '', `${base}/${seed}`);
  }, [seed, seedParam, base]);
  const [won, setWon] = useState(nightsWon);

  const canvas = useRef<HTMLCanvasElement>(null);
  const labels = useRef<HTMLDivElement>(null);
  const mini = useRef<HTMLCanvasElement>(null);
  const stick = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const full = useFullPage(useCallback(() => stage.current, []));
  const [started, setStarted] = useState(false);
  const startedRef = useRef(false);
  const [, setTick] = useState(0);
  const audio = useMemo(() => new TownAudio(), []);
  const [muted, setMuted] = useState(audio.muted);
  const og = useRef<OpenGame | null>(null);
  const view = useRef<OpenRenderer | null>(null);
  const keys = useRef(new Set<string>());
  const joy = useRef({ x: 0, y: 0, id: -1, ox: 0, oy: 0 });
  const touchBtn = useRef({ sprint: false, jump: false, brake: false });
  const once = useRef({ jump: false, horn: false });
  const coarse = useMemo(() => matchMedia('(pointer: coarse)').matches, []);
  startedRef.current = started;

  useEffect(() => () => audio.dispose(), [audio]);

  // Build the world and run the frame loop.
  useEffect(() => {
    const cv = canvas.current!;
    // The renderer measures the houses first; the game is built on those walls.
    const r = new OpenRenderer(cv, labels.current!, generateTown(seed));
    const game = new OpenGame(seed, r.shapes, night);
    r.attach(game.ow, game.game);
    r.game = game.game;
    og.current = game;
    view.current = r;
    if (import.meta.env.DEV) Object.assign(window, { __open: game, __view: r });
    r.onFootstep = (s) => audio.footstep(s);
    r.look = (p: Person) => look(game, p);
    let raf = 0;
    let last = performance.now();
    const frame = (now: number) => {
      const dt = Math.max(0, Math.min(100, now - last));
      last = now;
      game.started = startedRef.current;
      const input = readInput(game, r);
      game.step(dt, input);
      const g = game.game;
      const ow = game.ow;
      // A story night ends as soon as it is won or lost.
      if (night && game.started && !g.over) {
        const res = night.outcome(g);
        if (res) g.end(res === 'win' ? night.win : night.fail);
      }
      // Sounds and effects.
      const gevs = g.events.splice(0);
      const car = ow.playerCar();
      audio.events(gevs, !!car, g.blizzard.active);
      if (car) {
        const f = fwd(car.yaw);
        audio.engineSpeed(Math.abs(car.vx * f.x + car.vz * f.z), car.throttle);
      }
      const oevs = game.events.splice(0);
      const me = car ?? ow.player;
      audio.world(oevs, (x, z) => Math.max(0, 1 - Math.hypot(x - me.x, z - me.z) / 45));
      r.events(oevs);
      for (const e of gevs) {
        if (e.type === 'found') {
          r.setSearched(e.building);
          if (e.content === 'relic') {
            const who = e.actor === 'you' ? '#4da2ff' : g.bots.find((b) => b.id === e.actor)?.color ?? '#ffcf5a';
            r.burst(e.building, who);
          }
        }
        if (e.type === 'freeze' && e.actor === 'you') r.bump(0.4);
        if (e.type === 'lit' && e.actor === 'you') r.bump(0.15);
      }
      if (input.horn && car) audio.world([{ type: 'honk', car: car.id, x: car.x, z: car.z }], () => 1);
      r.intro = !startedRef.current;
      r.night = r.intro ? 0.15 : Math.min(1, 0.12 + (g.now / (g.rules.limitMs ?? HUNT_MS)) * 0.88);
      r.stormOn = g.blizzard.active;
      const rect = cv.getBoundingClientRect();
      r.resize(Math.round(rect.width), Math.round(rect.height));
      worldLabels(game, r, knockRef.current);
      r.render(dt, now);
      if (mini.current && startedRef.current) drawOpenMap(mini.current, ow, g, now, { camYaw: r.camYaw });
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    const hud = setInterval(() => setTick((n) => n + 1), 120);
    return () => {
      cancelAnimationFrame(raf);
      clearInterval(hud);
      r.dispose();
      og.current = null;
      view.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed, audio, night]);

  /** Keys, the joystick and the touch buttons, turned into physics input. */
  function readInput(game: OpenGame, r: OpenRenderer): Input {
    const k = keys.current;
    const any = (s: Set<string>) => [...s].some((c) => k.has(c));
    let kf = (any(FORWARD) ? 1 : 0) - (any(BACK) ? 1 : 0);
    let kx = (any(RIGHT) ? 1 : 0) - (any(LEFT) ? 1 : 0);
    if (joy.current.id >= 0) {
      kf = -joy.current.y;
      kx = joy.current.x;
    }
    const car = game.ow.playerCar();
    const jump = once.current.jump;
    const horn = once.current.horn || k.has('KeyH');
    once.current.jump = false;
    once.current.horn = false;
    if (car) {
      return {
        ...NO_INPUT,
        throttle: touchBtn.current.brake ? -1 : kf,
        steer: kx,
        handbrake: k.has('Space') || touchBtn.current.jump,
        horn,
      };
    }
    const f = fwd(r.camYaw);
    const rt = right(r.camYaw);
    let mx = f.x * kf + rt.x * kx;
    let mz = f.z * kf + rt.z * kx;
    const m = Math.hypot(mx, mz);
    if (m > 1) {
      mx /= m;
      mz /= m;
    }
    const sprint = k.has('ShiftLeft') || k.has('ShiftRight') || touchBtn.current.sprint || (joy.current.id >= 0 && Math.hypot(joy.current.x, joy.current.y) > 0.92);
    return { ...NO_INPUT, mx, mz, sprint, jump, horn };
  }

  const start = () => {
    audio.start();
    audio.ui();
    setStarted(true);
  };

  // Keyboard.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const game = og.current;
      if (!game) return;
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
      if (!startedRef.current) {
        if (e.code === 'Enter' || e.code === 'Space') start();
        return;
      }
      if (e.repeat) {
        keys.current.add(e.code);
        return;
      }
      keys.current.add(e.code);
      if (e.code === 'Space') once.current.jump = true;
      else if (e.code === 'KeyE' || e.code === 'Enter') game.act();
      else if (e.code === 'KeyF') game.car() ?? game.act();
      else if (e.code === 'KeyQ') game.game.useFlashlight();
      else if (e.code === 'KeyH') once.current.horn = true;
    };
    const up = (e: KeyboardEvent) => keys.current.delete(e.code);
    const blur = () => keys.current.clear();
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Drag the view to look around; wheel or pinch to zoom.
  const drag = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<number | null>(null);
  const tap = useRef<{ id: number; x: number; y: number; t: number } | null>(null);
  const knockRef = useRef<{ id: number; text: string; until: number } | null>(null);
  /** A tap on a house that Lofi is not standing at: knock, and its seal holds. */
  const knockAt = (cx: number, cy: number) => {
    const game = og.current;
    const r = view.current;
    if (!game || !r || !startedRef.current || game.game.over) return;
    const id = r.pickBuilding(cx, cy);
    if (id === null) return;
    const c = game.context();
    if (c && (c.kind === 'search' || c.kind === 'searched') && c.building.id === id) {
      game.act();
      return;
    }
    const text = game.game.knock(game.game.town.buildings[id]!);
    knockRef.current = { id, text, until: performance.now() + 3200 };
  };
  const onDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic pointer */
    }
    tap.current = drag.current.size === 0 ? { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now() } : null;
    drag.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (drag.current.size === 2) {
      const [a, b] = [...drag.current.values()];
      pinch.current = Math.hypot(a!.x - b!.x, a!.y - b!.y);
    }
  };
  const onMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const p = drag.current.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    drag.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (drag.current.size === 2 && pinch.current) {
      const [a, b] = [...drag.current.values()];
      const d = Math.hypot(a!.x - b!.x, a!.y - b!.y);
      view.current?.zoomBy(pinch.current / d);
      pinch.current = d;
      return;
    }
    view.current?.lookBy(dx * (coarse ? 1.4 : 1), dy);
  };
  const onUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const t = tap.current;
    if (e.type === 'pointerup' && t && t.id === e.pointerId && Math.hypot(e.clientX - t.x, e.clientY - t.y) < 8 && performance.now() - t.t < 400) knockAt(e.clientX, e.clientY);
    tap.current = null;
    drag.current.delete(e.pointerId);
    if (drag.current.size < 2) pinch.current = null;
  };
  useEffect(() => {
    const cv = canvas.current!;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      view.current?.zoomBy(Math.exp(e.deltaY * 0.0012));
    };
    cv.addEventListener('wheel', wheel, { passive: false });
    return () => cv.removeEventListener('wheel', wheel);
  }, []);

  // The touch joystick: put a thumb down anywhere in its zone and push.
  const onStick = (e: React.PointerEvent<HTMLDivElement>, kind: 'down' | 'move' | 'up') => {
    const j = joy.current;
    if (kind === 'down') {
      e.currentTarget.setPointerCapture(e.pointerId);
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
  const btn = (key: 'sprint' | 'jump' | 'brake', on: boolean) => (e: React.PointerEvent) => {
    e.preventDefault();
    touchBtn.current[key] = on;
    if (key === 'jump' && on) once.current.jump = true;
  };

  const game = og.current;
  const g = game?.game;
  const ow = game?.ow;
  const ctx = game && started ? game.context() : null;
  const action = actionLabel(ctx);
  const car = ow?.playerCar() ?? null;
  const speed = car ? Math.round(Math.hypot(car.vx, car.vz) * 3.6) : 0;
  const heat = ow ? Math.ceil(ow.heat - 0.01) : 0;
  let hint = night ? night.learn : 'Find the houses the villagers talk about. Walk up to a door and press E.';
  if (g && ow && game) {
    const p = g.player;
    if (g.frozen(p)) hint = `Frozen in the ice! Thawing in ${Math.ceil((p.frozenUntil - g.now) / 1000)} s…`;
    else if (game.inside) hint = `Searching ${g.town.buildings[game.inside.building]!.name}…`;
    else if (ow.now < ow.caughtUntil) hint = `The Constable has you. Free in ${Math.ceil(ow.caughtUntil - ow.now)} s.`;
    else if (p.carrying != null) hint = 'You have an Ember! Carry it to the Great Lantern by the bus stop. Rivals can still beat you there.';
    else if (p.rank !== null) hint = night ? 'The Ember is home.' : `You found Ember #${p.rank}! Watch the others race for the rest.`;
    else if (car) hint = 'W/S drive and brake, A/D steer, Space handbrake, H horn, F to get out.';
    else if (heat > 0) hint = 'The Constable is after you. Lose them, or wait it out somewhere quiet.';
    else if (ctx?.kind === 'car' && ctx.locked) hint = 'Locked. Car keys from a house open parked cars.';
  }
  const log = g ? g.log.slice(-5).reverse() : [];
  const touch = coarse;

  return (
    <div className="town t3d open">
      <div ref={stage} className={`town-stage ${started ? 'live' : 'intro'} ${car ? 'driving' : ''}`}>
        <canvas
          ref={canvas}
          className="town-canvas"
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          aria-label="Hollowmere. Drag to look around."
        />
        <div className="t3-labels" ref={labels} aria-hidden="true" />

        {started && g && (
          <>
            <div className="town-hud top-left">
              {g.rules.limitMs !== null ? (
                <div className={`town-clock ${g.timeLeft < 30_000 ? 'low' : ''}`}>
                  <span className="tele">{night ? `Night ${night.n}` : 'Night'}</span>
                  <b>{clock(g.timeLeft)}</b>
                </div>
              ) : (
                <div className="town-clock story">
                  <span className="tele">Night {night?.n}</span>
                  <b>{night?.title}</b>
                </div>
              )}
              {night && (
                <ul className="ot-goals" aria-label="Goals">
                  {night.goals(g).map((goal) => (
                    <li key={goal.text} className={goal.failed ? 'failed' : goal.done ? 'done' : ''}>
                      <span className="tick" aria-hidden="true">{goal.failed ? '✕' : goal.done ? '✓' : ''}</span>
                      <span className="txt">
                        {goal.text}
                        {goal.bonus && <em className="bonus">bonus</em>}
                      </span>
                      {goal.count && !goal.done && !goal.failed && <span className="cnt">{goal.count}</span>}
                    </li>
                  ))}
                </ul>
              )}
              {g.rules.rivals > 0 && <ol className="town-ladder">
                {SHARES.map((s, i) => {
                  const rr = g.relics[i];
                  return (
                    <li key={i} className={rr ? (rr.by === 'You' ? 'mine' : 'taken') : ''}>
                      <span className="rk">{ORDINAL[i]}</span>
                      <span className="who">{rr ? rr.by : 'Ember unclaimed'}</span>
                      <span className="amt">{(POT * s).toFixed(2)} SUI</span>
                    </li>
                  );
                })}
              </ol>}
              {heat > 0 && (
                <div className="ot-heat" aria-label={`Wanted level ${heat}`}>
                  <span className="tele">Constable</span>
                  <span className="flakes">{[1, 2, 3].map((n) => (n <= heat ? '❄' : '·')).join(' ')}</span>
                </div>
              )}
            </div>

            <div className="town-hud top-right">
              <div className="town-tools">
                <button
                  className="town-icon"
                  onClick={() => {
                    audio.setMuted(!muted);
                    setMuted(!muted);
                  }}
                  aria-label={muted ? 'Turn sound on' : 'Turn sound off'}
                >
                  {muted ? '🔇' : '🔊'}
                </button>
                <button className="town-icon" onClick={full.toggle} aria-label={full.on ? 'Leave full screen' : 'Play full screen'} title={full.on ? 'Leave full screen (Esc)' : 'Play full screen'}>
                  <FullIcon on={full.on} />
                </button>
                <span className="town-zoom">
                  <button className="town-icon" onClick={() => view.current?.zoomBy(0.85)} aria-label="Zoom in">
                    +
                  </button>
                  <button className="town-icon" onClick={() => view.current?.zoomBy(1.18)} aria-label="Zoom out">
                    −
                  </button>
                </span>
              </div>
              <ul className="town-log" aria-live="polite">
                {log.map((l: LogLine) => (
                  <li key={`${l.t}-${l.text}`} className={`k-${l.kind}`}>
                    {l.text}
                  </li>
                ))}
              </ul>
            </div>

            <canvas ref={mini} className="town-mini" aria-label="Town map" />

            {car && (
              <div className="ot-speed" aria-label={`${speed} kilometres an hour`}>
                <b>{speed}</b>
                <span>km/h</span>
              </div>
            )}

            <div className="town-hud bottom">
              <div className="town-hint">{hint}</div>
              <div className="town-bar">
                <div className="town-items">
                  <span className={`chip ${g.player.keys ? 'on' : ''}`} title="Car keys: open parked cars">
                    🔑 <span className="lbl">{g.player.keys ? 'keys' : 'no keys'}</span>
                  </span>
                  <button className={`chip ${g.player.flashlights ? 'on' : ''}`} disabled={!g.player.flashlights} onClick={() => g.useFlashlight()} title="Flashlight (Q): marks dangers, makes a nearby Ember glow">
                    🔦 {g.player.flashlights}
                  </button>
                  <span className={`chip ${g.player.warm ? 'on' : ''}`} title="Hot cocoa: the next fall won't freeze you">
                    ☕ <span className="lbl">{g.player.warm ? 'warm' : 'cold'}</span>
                  </span>
                  {g.player.carrying != null && (
                    <span className="chip on ember" title="Carry the Ember to the Great Lantern">
                      🔥 <span className="lbl">Ember</span>
                    </span>
                  )}
                </div>
                <button className="town-act" disabled={!action} onClick={() => game?.act()}>
                  {action ?? 'Nothing here'} <kbd>E</kbd>
                </button>
              </div>
            </div>

            {touch && (
              <>
                <div
                  className="ot-stick"
                  ref={stick}
                  onPointerDown={(e) => onStick(e, 'down')}
                  onPointerMove={(e) => onStick(e, 'move')}
                  onPointerUp={(e) => onStick(e, 'up')}
                  onPointerCancel={(e) => onStick(e, 'up')}
                >
                  <div className="ot-ring">
                    <div className="ot-knob" />
                  </div>
                </div>
                <div className="ot-btns">
                  {car ? (
                    <>
                      <button onPointerDown={btn('brake', true)} onPointerUp={btn('brake', false)} onPointerCancel={btn('brake', false)} onPointerLeave={btn('brake', false)}>
                        Brake
                      </button>
                      <button onPointerDown={btn('jump', true)} onPointerUp={btn('jump', false)} onPointerCancel={btn('jump', false)} onPointerLeave={btn('jump', false)}>
                        Drift
                      </button>
                      <button onPointerDown={(e) => (e.preventDefault(), (once.current.horn = true))}>Horn</button>
                    </>
                  ) : (
                    <>
                      <button onPointerDown={btn('jump', true)} onPointerUp={btn('jump', false)} onPointerCancel={btn('jump', false)}>
                        Jump
                      </button>
                      <button onPointerDown={btn('sprint', true)} onPointerUp={btn('sprint', false)} onPointerCancel={btn('sprint', false)} onPointerLeave={btn('sprint', false)}>
                        Sprint
                      </button>
                    </>
                  )}
                  {(ctx?.kind === 'car' || ctx?.kind === 'exit') && <button onPointerDown={(e) => (e.preventDefault(), game?.car())}>{car ? 'Exit' : 'Car'}</button>}
                </div>
              </>
            )}
          </>
        )}

        {!started && !night && (
          <div className="town-overlay intro">
            <div className="town-card">
              <span className="tele">Practice night · Hollowmere #{seed}</span>
              <h1>
                Hollow<em>mere</em>
              </h1>
              <p className="lede">
                The Whiteout came down the mountain and buried the town. Before the lamps went cold, the elders hid three Embers in its houses. Find one before
                the last lamp dies, and before the three rival yetis do.
              </p>
              <NightStrip won={won} />
              <a className="btn primary town-start story-go" href={`#/town/night/${Math.min(NIGHTS.length, won + 1)}`}>
                {won === 0 ? 'Begin the story: Night 1' : won >= NIGHTS.length ? 'Replay the story' : `Continue the story: Night ${won + 1}`}
              </a>
              <details className="town-more">
                <summary>How the open night plays</summary>
                <ul className="town-rules">
                  <li>
                    <b>Roam the town.</b> Run, sprint and jump through the snow. Drag the view to look around.
                  </li>
                  <li>
                    <b>Ask the villagers.</b> They point you toward an Ember, its roof colour, a danger, or a house that is empty. Knock one over and they will not talk.
                  </li>
                  <li>
                    <b>Search at the door.</b> Walk up to a house and press <kbd>E</kbd>. Inside: an Ember, car keys, a flashlight, a torn map, or old boots.
                  </li>
                  <li>
                    <b>Take a car.</b> Keys open parked cars. You can also pull a driver out, but the Constable will come after you.
                  </li>
                  <li>
                    <b>Mind the ice.</b> Thin ice and deep drifts freeze you for 9 s. Blizzards bury the roads until the plough comes.
                  </li>
                </ul>
              </details>
              <p className="tele">Ember 1: 0.60 · Ember 2: 0.25 · Ember 3: 0.15 SUI (pretend in practice)</p>
              <button className="btn town-start" onClick={start}>
                Open night: race the rivals <kbd>Enter</kbd>
              </button>
              <p className="town-keys">
                <span>
                  <kbd>WASD</kbd> move · drive
                </span>
                <span>
                  <kbd>Shift</kbd> sprint
                </span>
                <span>
                  <kbd>Space</kbd> jump · handbrake
                </span>
                <span>
                  <kbd>E</kbd> talk · search
                </span>
                <span>
                  <kbd>F</kbd> car
                </span>
                <span>
                  <kbd>Q</kbd> flashlight
                </span>
              </p>
            </div>
          </div>
        )}

        {!started && night && (
          <div className="town-overlay intro">
            <div className="town-card night-card">
              <span className="tele">
                Night {night.n} of {NIGHTS.length} · {night.teller}
              </span>
              <h1>{night.title}</h1>
              <p className="lede story">{night.story}</p>
              <ul className="town-rules">
                <li>
                  <b>Tonight.</b> {night.learn}
                </li>
                <li className="proves">
                  <b>On Sui.</b> {night.proves}
                </li>
              </ul>
              <button className="btn primary town-start" onClick={start} autoFocus>
                Begin night {night.n} <kbd>Enter</kbd>
              </button>
              <NightStrip won={won} current={night.n} />
              <p className="town-keys">
                <span>
                  <kbd>WASD</kbd> move · drive
                </span>
                <span>
                  <kbd>Shift</kbd> sprint
                </span>
                <span>
                  <kbd>Space</kbd> jump
                </span>
                <span>
                  <kbd>E</kbd> talk · search
                </span>
                <span>
                  <kbd>F</kbd> car
                </span>
                <span>
                  <kbd>Q</kbd> flashlight
                </span>
                <span>tap a house: knock</span>
              </p>
            </div>
          </div>
        )}

        {g?.over && (night ? <NightResults game={game!} night={night} seed={seed} onWin={(n) => (markWon(n), setWon(nightsWon()))} /> : <Results game={game!} />)}
      </div>
    </div>
  );
}


/** How the view should pose each person this frame. */
function look(game: OpenGame, p: Person) {
  const g = game.game;
  const ow = game.ow;
  if (p === ow.player) return { frozen: g.frozen(g.player), celebrate: g.player.rank !== null && Math.hypot(p.vx, p.vz) < 0.5 };
  if (p.role === 'rival') {
    const b = g.bots.find((x) => x.id === p.id);
    if (!b) return {};
    return {
      frozen: g.frozen(b),
      searching: !!b.searching,
      celebrate: b.rank !== null,
      tag: `<span style="--c:${b.color}">${escapeHtml(b.name)}</span>`,
    };
  }
  if (p.role === 'villager') {
    const near = Math.hypot(p.x - ow.player.x, p.z - ow.player.z) < 16;
    const talking = g.bubble && g.now < g.bubble.until && game.villagers[g.bubble.villager] === p;
    const sulking = ow.now < p.grudgeUntil;
    return { talking: !!talking, tag: near ? `<span style="--c:${sulking ? '#e0604f' : '#ffd36b'}">${sulking ? '😠 ' : '💬 '}${escapeHtml(p.name)}</span>` : null };
  }
  return {};
}

/** Labels pinned in the world: house badges, the door you can search, search rings. */
function worldLabels(game: OpenGame, r: OpenRenderer, knock: { id: number; text: string; until: number } | null) {
  const g = game.game;
  if (r.intro) return;
  {
    const on = knock && performance.now() < knock.until;
    const top = on ? r.buildingTop(knock!.id) : { x: 0, y: 0, z: 0 };
    r.label('knock', 't3-bubble knock', top.x, top.y * 0.85, top.z, on ? `<b>Elder Maren · Seal</b>${escapeHtml(knock!.text)}` : null);
  }
  for (const b of g.town.buildings) {
    const s = g.searched.get(b.id);
    let html: string | null = null;
    if (s && b.kind === 'house') {
      if (s.found === 'relic') html = `<span class="t3-badge relic">★</span>`;
      else if (s.found === 'empty') html = `<span class="t3-badge empty">✕</span>`;
      else html = `<span class="t3-badge item">${s.found === 'keys' ? '🔑' : s.found === 'flashlight' ? '🔦' : s.found === 'map' ? '🗺' : '•'}</span>`;
    } else if (!s && g.rumouredEmpty.has(b.id)) html = `<span class="t3-badge rumour">?</span>`;
    const top = r.buildingTop(b.id);
    r.label(`b-${b.id}`, 't3-house', top.x, top.y + 1.2, top.z, html);
  }
  const ctx = game.context();
  if (ctx && (ctx.kind === 'search' || ctx.kind === 'searched')) {
    const d = doorPoint(ctx.shape);
    r.label('door', 't3-near', d.x + d.nx * 0.3, 3.1, d.z + d.nz * 0.3, `<span>${escapeHtml(ctx.building.name)}${ctx.kind === 'search' ? ' · <kbd>E</kbd>' : ' · searched'}</span>`);
  }
  const ins = game.inside;
  if (ins) {
    const d = doorPoint(ins.shape);
    const f = game.searchProgress();
    r.label('ring', 't3-status', d.x + d.nx * 0.5, 2.6, d.z + d.nz * 0.5, `<svg class="t3-ring" viewBox="0 0 36 36"><circle cx="18" cy="18" r="14" class="bg"/><circle cx="18" cy="18" r="14" class="fg" style="stroke:#4da2ff;stroke-dasharray:${(f * 88).toFixed(1)} 88"/></svg>`);
  }
  for (const [id, p] of game.rivals) {
    const f = game.rivalProgress(id);
    const b = g.bots.find((x) => x.id === id)!;
    r.label(`rs-${id}`, 't3-status', p.x, 3.1, p.z, f === null ? (g.frozen(b) ? `<span class="t3-pill ice">❄ ${Math.ceil((b.frozenUntil - g.now) / 1000)}s</span>` : null) : `<svg class="t3-ring" viewBox="0 0 36 36"><circle cx="18" cy="18" r="14" class="bg"/><circle cx="18" cy="18" r="14" class="fg" style="stroke:${b.color};stroke-dasharray:${(f * 88).toFixed(1)} 88"/></svg>`);
  }
  const me = game.ow.player;
  if (g.frozen(g.player) && !me.hidden) r.label('me-ice', 't3-status', me.x, 3.2, me.z, `<span class="t3-pill ice">❄ ${Math.ceil((g.player.frozenUntil - g.now) / 1000)}s</span>`);
}

function Results({ game }: { game: OpenGame }) {
  const g = game.game;
  const p = g.player;
  const won = p.rank !== null;
  return (
    <div className="town-overlay">
      <div className="town-card">
        <span className="tele">Night over · {clock(g.now)} played</span>
        <h1>{won ? `You found Ember #${p.rank}!` : 'No Ember this time'}</h1>
        <p className="lede">
          {won ? `In a live night you'd take home ${(POT * SHARES[p.rank! - 1]!).toFixed(2)} SUI.` : 'The rivals got there first. Ask the villagers early: clues beat luck.'}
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
          Houses searched {p.houses} · times frozen {p.freezes} · Constable {game.ow.caughtUntil > 0 ? 'caught you' : 'never caught you'}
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

/** The six story nights, with a tick for each one won on this device. */
function NightStrip({ won, current }: { won: number; current?: number }) {
  return (
    <nav className="night-strip" aria-label="Story nights">
      <span className="tele">Story · {won}/{NIGHTS.length} nights won</span>
      <ol>
        {NIGHTS.map((n) => (
          <li key={n.n} className={`${n.n <= won ? 'won' : ''} ${n.n === current ? 'cur' : ''}`}>
            <a href={`#/town/night/${n.n}`} title={n.title}>
              <b>{n.n <= won ? '✓' : n.n}</b>
              <span>{n.title}</span>
            </a>
          </li>
        ))}
      </ol>
    </nav>
  );
}

function NightResults({ game, night, seed, onWin }: { game: OpenGame; night: Night; seed: number; onWin: (n: number) => void }) {
  const g = game.game;
  const res = night.outcome(g) ?? 'fail';
  const next = nightByNumber(night.n + 1);
  const bonus = night.goals(g).filter((x) => x.bonus);
  useEffect(() => {
    if (res === 'win') onWin(night.n);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [res, night.n]);
  return (
    <div className="town-overlay">
      <div className={`town-card night-card ${res}`}>
        <span className="tele">
          Night {night.n} · {night.title} · {clock(g.now)}
        </span>
        <h1>{res === 'win' ? 'Night won' : 'Not this time'}</h1>
        <p className="lede">{res === 'win' ? night.win : night.fail}</p>
        <ul className="ot-goals big">
          {night.goals(g).map((goal) => (
            <li key={goal.text} className={goal.failed ? 'failed' : goal.done ? 'done' : ''}>
              <span className="tick" aria-hidden="true">{goal.failed ? '✕' : goal.done ? '✓' : ''}</span>
              <span className="txt">
                {goal.text}
                {goal.bonus && <em className="bonus">bonus</em>}
              </span>
            </li>
          ))}
        </ul>
        {res === 'win' && bonus.length > 0 && (
          <p className="tele">
            Bonus goals {bonus.filter((b) => b.done).length}/{bonus.length}
            {bonus.every((b) => b.done) ? ' · a perfect night' : ''}
          </p>
        )}
        {res === 'win' && (
          <p className="proves-line">
            <b>On Sui.</b> {night.proves}
          </p>
        )}
        <div className="town-actions">
          {res === 'win' && next && (
            <a className="btn primary" href={`#/town/night/${next.n}`}>
              Night {next.n}: {next.title}
            </a>
          )}
          {res === 'win' && !next && (
            <a className="btn primary" href="#/town">
              Open night: race for three Embers
            </a>
          )}
          <a className={`btn ${res === 'win' ? '' : 'primary'}`} href={`#/town/night/${night.n}/${seed}`} onClick={() => setTimeout(() => window.location.reload(), 0)}>
            Try again
          </a>
          <a className="btn" href={`#/town/night/${night.n}/${newSeed()}`}>
            New town
          </a>
        </div>
      </div>
    </div>
  );
}
