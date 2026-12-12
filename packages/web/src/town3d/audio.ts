/**
 * Procedural sound for the town, made with WebAudio (no files to load): wind,
 * a slow ambient score, crunchy footsteps, search rummaging, chimes for finds,
 * an ice crack for falls, villager chatter, a car engine and blizzard gusts.
 */
import type { OpenEvent } from '../open/sim';
import type { GameEvent } from '../town/sim';

const MUTE_KEY = 'whiteout.town.muted';

export class TownAudio {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private sfx!: GainNode;
  private music!: GainNode;
  private reverb!: ConvolverNode;
  private windGain!: GainNode;
  private windFilter!: BiquadFilterNode;
  private engine: { osc: OscillatorNode; gain: GainNode; filter: BiquadFilterNode } | null = null;
  private noise!: AudioBuffer;
  private musicTimer = 0;
  private chord = 0;
  private lastStep = 0;
  private lastHonk = 0;
  muted = localStorage.getItem(MUTE_KEY) === '1';

  /** Must be called from a user gesture (browsers block audio until then). */
  start() {
    if (this.ctx) {
      void this.ctx.resume();
      return;
    }
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    this.ctx = ctx;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18;
    comp.ratio.value = 4;
    comp.connect(ctx.destination);
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.9;
    this.master.connect(comp);
    this.sfx = ctx.createGain();
    this.sfx.gain.value = 0.8;
    this.sfx.connect(this.master);
    this.music = ctx.createGain();
    this.music.gain.value = 0.0001;
    this.music.gain.setTargetAtTime(0.22, ctx.currentTime, 3);
    this.music.connect(this.master);

    // A generated hall reverb.
    this.reverb = ctx.createConvolver();
    const len = ctx.sampleRate * 3.2;
    const ir = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = ir.getChannelData(c);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.6);
    }
    this.reverb.buffer = ir;
    const wet = ctx.createGain();
    wet.gain.value = 0.55;
    this.reverb.connect(wet).connect(this.master);

    // Noise for wind and effects.
    this.noise = ctx.createBuffer(1, ctx.sampleRate * 4, ctx.sampleRate);
    const nd = this.noise.getChannelData(0);
    let b = 0;
    for (let i = 0; i < nd.length; i++) {
      // Brown-ish noise: smoother than white, like wind.
      b = (b + 0.02 * (Math.random() * 2 - 1)) / 1.02;
      nd[i] = b * 3.5;
    }
    const wind = ctx.createBufferSource();
    wind.buffer = this.noise;
    wind.loop = true;
    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.frequency.value = 500;
    this.windFilter.Q.value = 0.6;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0.0001;
    this.windGain.gain.setTargetAtTime(0.35, ctx.currentTime, 2);
    wind.connect(this.windFilter).connect(this.windGain).connect(this.master);
    wind.start();
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.08;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 220;
    lfo.connect(lfoGain).connect(this.windFilter.frequency);
    lfo.start();

    this.musicTimer = window.setInterval(() => this.tickMusic(), 250);
    this.nextChordAt = ctx.currentTime + 0.5;
    this.nextNoteAt = ctx.currentTime + 3;
  }

  setMuted(m: boolean) {
    this.muted = m;
    localStorage.setItem(MUTE_KEY, m ? '1' : '0');
    if (this.ctx) this.master.gain.setTargetAtTime(m ? 0 : 0.9, this.ctx.currentTime, 0.1);
  }

  // --- Music: slow pad chords with a sparse music-box melody ---------------------------

  private nextChordAt = 0;
  private nextNoteAt = 0;
  private static CHORDS = [
    [50, 57, 62, 65, 69], // Dm9-ish
    [46, 53, 58, 62, 65], // Bbmaj7
    [41, 48, 53, 57, 64], // Fmaj7
    [48, 55, 60, 64, 67], // C
  ];
  private static SCALE = [62, 64, 65, 67, 69, 72, 74, 76, 77, 81];

  private tickMusic() {
    const ctx = this.ctx;
    if (!ctx) return;
    const now = ctx.currentTime;
    if (now >= this.nextChordAt) {
      const notes = TownAudio.CHORDS[this.chord % TownAudio.CHORDS.length]!;
      this.chord++;
      for (const n of notes) this.pad(n, this.nextChordAt, 7.5);
      this.nextChordAt += 7;
    }
    if (now >= this.nextNoteAt) {
      const scale = TownAudio.SCALE;
      const n = scale[Math.floor(Math.random() * scale.length)]!;
      this.bell(n + 12, this.nextNoteAt, 0.05, this.music);
      if (Math.random() < 0.35) this.bell(scale[Math.floor(Math.random() * scale.length)]! + 12, this.nextNoteAt + 0.35, 0.035, this.music);
      this.nextNoteAt += 1.6 + Math.random() * 2.6;
    }
  }

  private freq(midi: number) {
    return 440 * Math.pow(2, (midi - 69) / 12);
  }

  private pad(midi: number, at: number, dur: number) {
    const ctx = this.ctx!;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.linearRampToValueAtTime(0.05, at + 2.2);
    g.gain.setTargetAtTime(0.0001, at + dur - 2.5, 1.2);
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 1200;
    g.connect(f);
    f.connect(this.music);
    f.connect(this.reverb);
    for (const det of [-7, 6]) {
      const o = ctx.createOscillator();
      o.type = 'triangle';
      o.frequency.value = this.freq(midi);
      o.detune.value = det;
      o.connect(g);
      o.start(at);
      o.stop(at + dur + 2);
    }
  }

  private bell(midi: number, at: number, vol: number, out: AudioNode) {
    const ctx = this.ctx!;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(vol, at + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, at + 2.2);
    g.connect(out);
    g.connect(this.reverb);
    for (const [mul, v] of [
      [1, 1],
      [2.76, 0.35],
      [5.4, 0.12],
    ] as const) {
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.value = this.freq(midi) * mul;
      const og = ctx.createGain();
      og.gain.value = v;
      o.connect(og).connect(g);
      o.start(at);
      o.stop(at + 2.4);
    }
  }

  // --- Effects -------------------------------------------------------------------------

  private burst(at: number, dur: number, type: BiquadFilterType, freq: number, vol: number, q = 1) {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, at);
    g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    src.connect(f).connect(g).connect(this.sfx);
    src.start(at, Math.random() * 3, dur + 0.05);
  }

  private tone(at: number, midi: number, dur: number, vol: number, type: OscillatorType = 'sine', slideTo?: number) {
    const ctx = this.ctx!;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(this.freq(midi), at);
    if (slideTo !== undefined) o.frequency.exponentialRampToValueAtTime(this.freq(slideTo), at + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(vol, at + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    o.connect(g);
    g.connect(this.sfx);
    g.connect(this.reverb);
    o.start(at);
    o.stop(at + dur + 0.05);
  }

  footstep(surface: string) {
    const ctx = this.ctx;
    if (!ctx || ctx.currentTime - this.lastStep < 0.12) return;
    this.lastStep = ctx.currentTime;
    const at = ctx.currentTime;
    if (surface === 'road') this.burst(at, 0.06, 'bandpass', 900, 0.1, 1.5);
    else if (surface === 'ice') this.burst(at, 0.05, 'highpass', 3500, 0.06);
    else {
      // Snow crunch: two quick grainy bursts.
      this.burst(at, 0.09, 'bandpass', 1800 + Math.random() * 600, 0.55, 0.9);
      this.burst(at + 0.03, 0.07, 'highpass', 4000, 0.12);
    }
  }

  ui() {
    const ctx = this.ctx;
    if (!ctx) return;
    this.tone(ctx.currentTime, 84, 0.08, 0.05, 'triangle');
  }

  events(evs: GameEvent[], driving: boolean, storm: boolean) {
    const ctx = this.ctx;
    if (!ctx) return;
    const now = ctx.currentTime;
    for (const e of evs) {
      const mine = 'actor' in e && e.actor === 'you';
      switch (e.type) {
        case 'search':
          if (mine) for (let i = 0; i < 6; i++) this.burst(now + i * 0.32 + Math.random() * 0.1, 0.18, 'bandpass', 600 + Math.random() * 900, 0.18, 0.7);
          break;
        case 'found':
          if (e.content === 'relic') {
            if (mine) [60, 64, 67, 72, 76, 79, 84].forEach((n, i) => this.bell(n, now + i * 0.09, 0.12, this.sfx));
            else [57, 53, 50].forEach((n, i) => this.tone(now + i * 0.22, n, 0.9, 0.08, 'triangle'));
          } else if (mine) {
            if (e.content === 'empty') this.tone(now, 55, 0.25, 0.05, 'triangle', 50);
            else [72, 79].forEach((n, i) => this.bell(n, now + i * 0.12, 0.09, this.sfx));
          }
          break;
        case 'freeze':
          if (mine || e.actor === 'you') {
            this.burst(now, 0.35, 'highpass', 2500, 0.5);
            this.tone(now, 96, 0.6, 0.06, 'sine', 72);
            if (!e.saved) this.tone(now + 0.08, 88, 0.9, 0.04, 'sine', 64);
          }
          break;
        case 'talk':
          for (let i = 0; i < 5; i++) this.tone(now + i * 0.075, 70 + Math.floor(Math.random() * 9), 0.06, 0.04, 'square');
          break;
        case 'flashlight':
          this.tone(now, 76, 0.4, 0.05, 'sine', 88);
          break;
        case 'drive':
          if (mine) this.burst(now, 0.4, 'lowpass', 300, 0.4);
          break;
        case 'storm':
          if (e.on) this.burst(now, 3, 'bandpass', 700, 0.5, 0.4);
          break;
        case 'plow':
          this.burst(now, 0.5, 'lowpass', 400, 0.25);
          break;
        case 'lit':
          if (e.actor === 'you') [60, 67, 72, 76, 79, 84, 88].forEach((n, i) => this.bell(n, now + i * 0.11, 0.13, this.sfx));
          else [62, 57].forEach((n, i) => this.tone(now + i * 0.25, n, 0.8, 0.07, 'triangle'));
          break;
        case 'knock':
          for (let i = 0; i < 3; i++) this.burst(now + i * 0.16, 0.06, 'lowpass', 260, 0.5);
          this.tone(now + 0.55, 84, 0.5, 0.04, 'sine', 79);
          break;
        case 'over':
          [72, 67, 64, 60].forEach((n, i) => this.bell(n, now + i * 0.25, 0.1, this.sfx));
          break;
      }
    }
    // Wind rises in a blizzard.
    this.windGain.gain.setTargetAtTime(storm ? 0.9 : 0.35, now, 1.2);
    this.windFilter.Q.value = storm ? 0.3 : 0.6;
    // Engine hum while you drive.
    if (driving && !this.engine) {
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.value = 55;
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 260;
      const gain = ctx.createGain();
      gain.gain.value = 0.0001;
      gain.gain.setTargetAtTime(0.07, now, 0.2);
      osc.frequency.setTargetAtTime(85, now, 0.6);
      osc.connect(filter).connect(gain).connect(this.sfx);
      osc.start();
      this.engine = { osc, gain, filter };
    } else if (!driving && this.engine) {
      const e = this.engine;
      e.gain.gain.setTargetAtTime(0.0001, now, 0.25);
      e.osc.stop(now + 1.2);
      this.engine = null;
    }
  }

  /** Open-world sounds: horns, crashes, people knocked over, props, the Constable. */
  world(evs: OpenEvent[], near: (x: number, z: number) => number) {
    const ctx = this.ctx;
    if (!ctx) return;
    const now = ctx.currentTime;
    for (const e of evs) {
      const vol = 'x' in e ? near(e.x, e.z) : 1;
      if (vol <= 0.02) continue;
      switch (e.type) {
        case 'honk':
          if (now - this.lastHonk < 0.5) break;
          this.lastHonk = now;
          this.tone(now, 58, 0.32, 0.07 * vol, 'square');
          this.tone(now, 62, 0.32, 0.05 * vol, 'square');
          break;
        case 'crash': {
          const k = Math.min(1, e.speed / 14) * vol;
          if (k < 0.08) break;
          if (e.with === 'bank' || e.with === 'tree') this.burst(now, 0.35, 'lowpass', 500, 0.5 * k);
          else {
            this.burst(now, 0.25 + k * 0.3, 'lowpass', 900, 0.7 * k);
            this.burst(now, 0.12, 'highpass', 3000, 0.25 * k);
            if (k > 0.4) for (let i = 0; i < 4; i++) this.tone(now + 0.04 + i * 0.03, 90 + Math.floor(Math.random() * 8), 0.25, 0.02 * k, 'triangle');
          }
          break;
        }
        case 'knockdown':
          this.burst(now, 0.18, 'lowpass', 700, 0.45 * vol);
          this.burst(now + 0.05, 0.35, 'bandpass', 1800, 0.25 * vol, 0.8);
          break;
        case 'prop':
          if (e.kind === 'snowman') this.burst(now, 0.5, 'bandpass', 1600, 0.5 * vol, 0.6);
          else if (e.kind === 'lamp' || e.kind === 'hydrant' || e.kind === 'sign') {
            this.tone(now, 79, 0.5, 0.05 * vol, 'triangle', 74);
            this.burst(now, 0.2, 'highpass', 2500, 0.3 * vol);
          } else this.burst(now, 0.15, 'bandpass', 1100, 0.3 * vol);
          break;
        case 'land':
          this.burst(now, 0.08, 'bandpass', 1500, 0.3 * vol, 0.9);
          break;
        case 'enter':
          this.burst(now, 0.1, 'lowpass', 400, 0.4);
          this.burst(now + 0.25, 0.08, 'lowpass', 300, 0.35);
          break;
        case 'exit':
          this.burst(now, 0.1, 'lowpass', 400, 0.35);
          break;
        case 'heat':
          if (e.level > 0) [76, 72, 76, 72].forEach((n, i) => this.tone(now + i * 0.22, n, 0.2, 0.03, 'sawtooth'));
          break;
        case 'caught':
          [64, 60, 55].forEach((n, i) => this.tone(now + i * 0.18, n, 0.35, 0.05, 'triangle'));
          break;
        case 'gate':
          this.tone(now, 67, 0.12, 0.03, 'triangle');
          break;
      }
    }
  }

  /** Engine pitch follows the car's speed and throttle. */
  engineSpeed(speed: number, throttle: number) {
    const ctx = this.ctx;
    if (!ctx || !this.engine) return;
    const now = ctx.currentTime;
    const gear = speed % 8;
    this.engine.osc.frequency.setTargetAtTime(48 + gear * 7 + speed * 1.6 + Math.max(0, throttle) * 10, now, 0.08);
    this.engine.filter.frequency.setTargetAtTime(220 + speed * 18 + Math.max(0, throttle) * 200, now, 0.1);
    this.engine.gain.gain.setTargetAtTime(0.05 + Math.max(0, throttle) * 0.05, now, 0.1);
  }

  dispose() {
    clearInterval(this.musicTimer);
    void this.ctx?.close();
    this.ctx = null;
  }
}
