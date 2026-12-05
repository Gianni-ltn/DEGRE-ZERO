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

  setMasterVolume(v: number) {
    if (this.master) this.master.gain.value = v;
  }
}
