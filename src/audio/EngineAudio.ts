/** Fully synthesized engine, wind and tire-scrub audio (no sample assets, no
 * licensing concerns). Layers a fundamental oscillator with harmonics and a
 * filtered noise bed, both driven by RPM, plus a slip-driven tire screech. */
export class EngineAudio {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private engineGain!: GainNode;
  private osc1!: OscillatorNode;
  private osc2!: OscillatorNode;
  private noise!: AudioBufferSourceNode;
  private noiseFilter!: BiquadFilterNode;
  private noiseGain!: GainNode;
  private windGain!: GainNode;
  private windFilter!: BiquadFilterNode;
  private screechGain!: GainNode;
  private screechFilter!: BiquadFilterNode;
  private started = false;
  private opponentVoices: { osc: OscillatorNode; gain: GainNode; panner: StereoPannerNode }[] = [];
  private readonly maxOpponentVoices = 6;
  private readonly opponentAudibleRange = 110;

  init() {
    if (this.started) return;
    const AC = window.AudioContext || (window as any).webkitAudioContext;
    this.ctx = new AC();
    const ctx = this.ctx;

    this.master = ctx.createGain();
    this.master.gain.value = 0.55;
    this.master.connect(ctx.destination);

    this.engineGain = ctx.createGain();
    this.engineGain.gain.value = 0.35;
    this.engineGain.connect(this.master);

    this.osc1 = ctx.createOscillator();
    this.osc1.type = "sawtooth";
    this.osc1.frequency.value = 60;
    this.osc1.connect(this.engineGain);
    this.osc1.start();

    this.osc2 = ctx.createOscillator();
    this.osc2.type = "square";
    this.osc2.frequency.value = 120;
    const osc2Gain = ctx.createGain();
    osc2Gain.gain.value = 0.4;
    this.osc2.connect(osc2Gain);
    osc2Gain.connect(this.engineGain);
    this.osc2.start();

    const bufferSize = 2 * ctx.sampleRate;
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) data[i] = Math.random() * 2 - 1;
    this.noise = ctx.createBufferSource();
    this.noise.buffer = buffer;
    this.noise.loop = true;
    this.noiseFilter = ctx.createBiquadFilter();
    this.noiseFilter.type = "bandpass";
    this.noiseFilter.frequency.value = 400;
    this.noiseFilter.Q.value = 0.7;
    this.noiseGain = ctx.createGain();
    this.noiseGain.gain.value = 0.12;
    this.noise.connect(this.noiseFilter);
    this.noiseFilter.connect(this.noiseGain);
    this.noiseGain.connect(this.master);
    this.noise.start();

    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = "lowpass";
    this.windFilter.frequency.value = 800;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0;
    const windNoise = ctx.createBufferSource();
    windNoise.buffer = buffer;
    windNoise.loop = true;
    windNoise.connect(this.windFilter);
    this.windFilter.connect(this.windGain);
    this.windGain.connect(this.master);
    windNoise.start();

    this.screechFilter = ctx.createBiquadFilter();
    this.screechFilter.type = "bandpass";
    this.screechFilter.frequency.value = 2200;
    this.screechFilter.Q.value = 6;
    this.screechGain = ctx.createGain();
    this.screechGain.gain.value = 0;
    const screechNoise = ctx.createBufferSource();
    screechNoise.buffer = buffer;
    screechNoise.loop = true;
    screechNoise.connect(this.screechFilter);
    this.screechFilter.connect(this.screechGain);
    this.screechGain.connect(this.master);
    screechNoise.start();

    this.started = true;
  }

  resume() {
    this.ctx?.resume();
  }

  /** A short percussive click/thunk for gear changes - real shifts have an
   * audible mechanical cue, and silent instant gear swaps read as the
   * drivetrain not being there at all. */
  playShiftClick() {
    if (!this.ctx || !this.started) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const click = ctx.createBufferSource();
    const size = Math.floor(ctx.sampleRate * 0.06);
    const buffer = ctx.createBuffer(1, size, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < size; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / size);
    click.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.value = 650;
    filter.Q.value = 1.2;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.35, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
    click.connect(filter);
    filter.connect(gain);
    gain.connect(this.master);
    click.start(now);
    click.stop(now + 0.07);
  }

  update(rpm: number, idleRpm: number, redline: number, speedKmh: number, tireSlip01: number) {
    if (!this.ctx || !this.started) return;
    const now = this.ctx.currentTime;
    const rpmNorm = Math.max(0, Math.min(1, (rpm - idleRpm) / (redline - idleRpm)));
    const baseFreq = 30 + rpmNorm * 180;
    this.osc1.frequency.setTargetAtTime(baseFreq, now, 0.03);
    this.osc2.frequency.setTargetAtTime(baseFreq * 2.01, now, 0.03);
    this.engineGain.gain.setTargetAtTime(0.22 + rpmNorm * 0.28, now, 0.05);
    this.noiseFilter.frequency.setTargetAtTime(300 + rpmNorm * 2200, now, 0.05);
    this.noiseGain.gain.setTargetAtTime(0.06 + rpmNorm * 0.1, now, 0.05);

    const windNorm = Math.max(0, Math.min(1, speedKmh / 260));
    this.windFilter.frequency.setTargetAtTime(400 + windNorm * 2500, now, 0.1);
    this.windGain.gain.setTargetAtTime(windNorm * 0.18, now, 0.1);

    this.screechGain.gain.setTargetAtTime(Math.max(0, tireSlip01 - 0.3) * 0.5, now, 0.05);
  }

  /** A short low-pitched thump plus a burst of filtered noise for a car
   * impact (wall or another car) - collisions were completely silent
   * before, which reads as the cars not actually touching anything.
   * `intensity` (roughly 0..1, from relative impact speed) scales both
   * volume and how much high-frequency "crunch" noise is mixed in. */
  playImpact(intensity: number) {
    if (!this.ctx || !this.started) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const amt = Math.max(0, Math.min(1, intensity));

    const thump = ctx.createOscillator();
    thump.type = "sine";
    thump.frequency.setValueAtTime(90, now);
    thump.frequency.exponentialRampToValueAtTime(35, now + 0.18);
    const thumpGain = ctx.createGain();
    thumpGain.gain.setValueAtTime(0.1 + amt * 0.5, now);
    thumpGain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    thump.connect(thumpGain);
    thumpGain.connect(this.master);
    thump.start(now);
    thump.stop(now + 0.22);

    const size = Math.floor(ctx.sampleRate * 0.12);
    const buffer = ctx.createBuffer(1, size, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < size; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / size);
    const crunch = ctx.createBufferSource();
    crunch.buffer = buffer;
    const crunchFilter = ctx.createBiquadFilter();
    crunchFilter.type = "bandpass";
    crunchFilter.frequency.value = 900 + amt * 1400;
    crunchFilter.Q.value = 0.8;
    const crunchGain = ctx.createGain();
    crunchGain.gain.setValueAtTime(0.08 + amt * 0.4, now);
    crunchGain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
    crunch.connect(crunchFilter);
    crunchFilter.connect(crunchGain);
    crunchGain.connect(this.master);
    crunch.start(now);
    crunch.stop(now + 0.14);
  }

  setMasterVolume(v: number) {
    if (this.master) this.master.gain.value = v;
  }

  private ensureOpponentVoices() {
    if (!this.ctx) return;
    while (this.opponentVoices.length < this.maxOpponentVoices) {
      const ctx = this.ctx;
      const osc = ctx.createOscillator();
      osc.type = "sawtooth";
      osc.frequency.value = 70;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      const panner = ctx.createStereoPanner();
      osc.connect(gain);
      gain.connect(panner);
      panner.connect(this.master);
      osc.start();
      this.opponentVoices.push({ osc, gain, panner });
    }
  }

  /** A race with silent opponents feels eerie - this drives a small pool of
   * simplified engine voices (no harmonics/noise layers, just the one
   * oscillator each) for the nearest few AI cars, with per-car pitch from
   * their RPM, stereo pan from their bearing relative to the player, and
   * gain falling off with distance. Reusing one pool rather than a full
   * EngineAudio-per-car keeps the node count bounded regardless of how
   * many opponents are on track. */
  updateOpponents(cars: { rpm: number; idleRpm: number; redline: number; distance: number; pan: number }[]) {
    if (!this.ctx || !this.started) return;
    this.ensureOpponentVoices();
    const now = this.ctx.currentTime;
    const audible = [...cars]
      .filter((c) => c.distance < this.opponentAudibleRange)
      .sort((a, b) => a.distance - b.distance)
      .slice(0, this.maxOpponentVoices);
    for (let i = 0; i < this.opponentVoices.length; i++) {
      const v = this.opponentVoices[i];
      const car = audible[i];
      if (!car) {
        v.gain.gain.setTargetAtTime(0, now, 0.2);
        continue;
      }
      const rpmNorm = Math.max(0, Math.min(1, (car.rpm - car.idleRpm) / (car.redline - car.idleRpm)));
      v.osc.frequency.setTargetAtTime(28 + rpmNorm * 165, now, 0.08);
      const falloff = Math.max(0, 1 - car.distance / this.opponentAudibleRange);
      v.gain.gain.setTargetAtTime(falloff * falloff * 0.22, now, 0.15);
      v.panner.pan.setTargetAtTime(Math.max(-1, Math.min(1, car.pan)), now, 0.15);
    }
  }
}
