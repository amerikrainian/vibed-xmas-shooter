const NAMES = ['rifle', 'shotgun', 'launcher', 'explosion', 'step0', 'step1', 'step2', 'step3', 'wood0', 'wood1', 'wood2', 'wood3',
  'hurt', 'death', 'hit', 'kill', 'land', 'click', 'health', 'ammo', 'reload', 'empty', 'win', 'lose', 'count', 'go'] as const;
/** Placed sounds playing at once. HRTF is costly on phones, and beyond this nobody can tell them apart. */
const MAX_PLACED = 24;
export type SoundName = (typeof NAMES)[number];

/** Web Audio playback with 3D placement. Silent until the first user gesture, as browsers require. */
export class Audio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private readonly buffers = new Map<SoundName, AudioBuffer>();
  private volume = 0.7;
  private placed = 0;

  constructor() {
    const unlock = (): void => { this.unlock(); };
    for (const t of ['pointerup', 'touchend', 'keydown', 'click']) addEventListener(t, unlock, { capture: true, passive: true });
  }

  get running(): boolean { return this.ctx?.state === 'running'; }

  private unlock(): void {
    if (!this.ctx) {
      if (typeof AudioContext === 'undefined') return;
      this.ctx = new AudioContext({ latencyHint: 'interactive' });
      this.master = this.ctx.createGain();
      this.master.gain.value = this.volume;
      const limiter = this.ctx.createDynamicsCompressor();
      this.master.connect(limiter).connect(this.ctx.destination);
      for (const n of NAMES) void this.load(this.ctx, n);
    }
    // iOS suspends the context after calls and app switches, so every gesture may resume it.
    if (this.ctx.state !== 'running') void this.ctx.resume().catch(() => undefined);
  }

  private async load(ctx: AudioContext, n: SoundName): Promise<void> {
    try {
      const r = await fetch(`${import.meta.env.BASE_URL}assets/audio/${n}.mp3`);
      if (r.ok) this.buffers.set(n, await ctx.decodeAudioData(await r.arrayBuffer()));
    } catch { /* one missing sound must not stop the game */ }
  }

  setVolume(v: number): void {
    this.volume = v;
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02);
  }

  listen(x: number, y: number, z: number, yaw: number): void {
    const l = this.ctx?.listener;
    if (!l) return;
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    if ('positionX' in l) {
      l.positionX.value = x; l.positionY.value = y; l.positionZ.value = z;
      l.forwardX.value = fx; l.forwardY.value = 0; l.forwardZ.value = fz;
      l.upX.value = 0; l.upY.value = 1; l.upZ.value = 0;
    } else {
      const old = l as unknown as { setPosition(x: number, y: number, z: number): void; setOrientation(...v: number[]): void };
      old.setPosition(x, y, z);
      old.setOrientation(fx, 0, fz, 0, 1, 0);
    }
  }

  play(n: SoundName, gain = 1, at?: { x: number; y: number; z: number }, rate = 1): void {
    const buf = this.buffers.get(n);
    if (!buf || !this.ctx || !this.master || this.ctx.state !== 'running' || (at && this.placed >= MAX_PLACED)) return;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate * (0.96 + Math.random() * 0.08);
    const g = this.ctx.createGain();
    g.gain.value = gain;
    src.connect(g);
    if (at) {
      this.placed++;
      src.onended = (): void => { this.placed--; };
      const p = this.ctx.createPanner();
      p.panningModel = 'HRTF';
      p.distanceModel = 'inverse';
      p.refDistance = 4;
      p.rolloffFactor = 1.2;
      p.positionX.value = at.x; p.positionY.value = at.y; p.positionZ.value = at.z;
      g.connect(p).connect(this.master);
    } else g.connect(this.master);
    src.start();
  }
}
