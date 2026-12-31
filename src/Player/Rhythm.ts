// Music-driven cover motion. Only the existing player's output is sampled.
const SETTING_KEY = 'mcloud-rhythm-enabled';
let enabled = true;
try {
  enabled = localStorage.getItem(SETTING_KEY) !== '0';
} catch {}

export function rhythmEnabled() {
  return enabled;
}

let onChange: ((enabled: boolean) => void) | undefined;
export function onRhythmSettingChanged(fn: (enabled: boolean) => void) {
  onChange = fn;
}

export function setRhythmEnabled(next: boolean) {
  if (next === enabled) return;
  enabled = next;
  try {
    localStorage.setItem(SETTING_KEY, next ? '1' : '0');
  } catch {}
  if (!next) resetRhythm();
  onChange?.(next);
}

export interface RhythmVisual {
  phase: number;
  pulse: number;
  ambient: number;
  bands: Float32Array;
  spectrum: Float32Array;
  waveform?: Float32Array;
}

// Approximate logarithmic ranges. Keep the entire kick range in the first
// channel, with separate low-mid, mid, presence and treble envelopes.
const edgesHz = [20, 160, 500, 1600, 5000, 20000];
const attack = [25, 65, 90, 100, 115];
const release = [100, 200, 240, 260, 300];
const knee = [0.031, 0.021, 0.018, 0.015, 0.012];

export class RhythmEnvelope {
  private levels = new Float32Array(5);
  private bands = new Float32Array(5);
  private bed = 0;
  private phase = 0;
  private last: number | undefined;
  private bins: number[];
  private detailBins: number[];
  private spectrum: Float32Array;
  private power: Float32Array;

  constructor(sampleRate: number, fftSize: number) {
    const bin = (hz: number) =>
      Math.min(fftSize / 2, Math.ceil((hz * fftSize) / sampleRate));
    this.bins = edgesHz.map(bin);
    this.power = new Float32Array(fftSize / 2);
    // Merge coincident edges: low octaves have fewer resolvable FFT bins.
    const top = Math.min(20000, sampleRate / 2);
    this.detailBins = [
      ...new Set(
        Array.from({ length: 73 }, (_, i) => bin(20 * (top / 20) ** (i / 72))),
      ),
    ];
    this.spectrum = new Float32Array(this.detailBins.length - 1);
  }

  sample(db: Float32Array, now: number): RhythmVisual {
    const dt = this.last == null ? 16 : Math.min(100, now - this.last);
    this.last = now;
    // The analyser returns dB magnitudes. Integrate power, so the response to
    // a tone stays comparable across differently sized frequency ranges.
    for (let k = this.bins[0]; k < this.power.length; k++)
      this.power[k] = 10 ** (db[k] / 10);
    for (let i = 0; i < this.spectrum.length; i++) {
      let power = 0;
      for (let k = this.detailBins[i]; k < this.detailBins[i + 1]; k++)
        power += this.power[k];
      const magnitude = Math.sqrt(power);
      const target = magnitude / (magnitude + 0.009);
      this.spectrum[i] +=
        (target - this.spectrum[i]) *
        (1 - Math.exp(-dt / (target > this.spectrum[i] ? 55 : 210)));
    }
    for (let band = 0; band < this.levels.length; band++) {
      let power = 0;
      for (let k = this.bins[band]; k < this.bins[band + 1]; k++)
        power += this.power[k];
      const magnitude = Math.sqrt(power);
      const target = magnitude / (magnitude + knee[band]);
      const level = this.levels[band];
      const tau = target > level ? attack[band] : release[band];
      this.levels[band] += (target - level) * (1 - Math.exp(-dt / tau));
    }
    this.bands.set(this.levels);
    const level = this.bands[0];
    this.bed += (level - this.bed) * (1 - Math.exp(-dt / 240));
    const pulse = Math.min(1, level + Math.max(0, level - this.bed) * 0.5);
    this.phase = (this.phase + (dt * (1 + pulse * 2)) / 1000) % 1;
    return {
      phase: this.phase,
      pulse,
      ambient: this.bed,
      bands: this.bands,
      spectrum: this.spectrum,
    };
  }
}

function createTap(output: GainNode) {
  const ctx = output.context;
  const analyser = ctx.createAnalyser();
  // About 43 ms at 48 kHz. Avoid losing frequency resolution at high rates.
  analyser.fftSize = 2 ** Math.round(Math.log2(ctx.sampleRate * 0.043));
  analyser.smoothingTimeConstant = 0;
  const db = new Float32Array(analyser.frequencyBinCount);
  const waveform = new Float32Array(analyser.fftSize);
  const envelope = new RhythmEnvelope(ctx.sampleRate, analyser.fftSize);
  // This tap needs no downstream connection. Other analysers remain independent.
  output.connect(analyser);
  return {
    sample(needWaveform: boolean) {
      analyser.getFloatFrequencyData(db);
      const visual = envelope.sample(db, performance.now());
      if (needWaveform) {
        analyser.getFloatTimeDomainData(waveform);
        visual.waveform = waveform;
      }
      return visual;
    },
    dispose() {
      output.disconnect(analyser);
    },
  };
}

let tap: ReturnType<typeof createTap> | undefined;
let unavailable = false;
export function resetRhythm() {
  tap?.dispose();
  tap = undefined;
}

// Sample at paint time. Frame.refresh already schedules the next animation frame.
export function getRhythmVisual(
  output?: GainNode,
  needWaveform = false,
): RhythmVisual | null {
  if (
    !enabled ||
    !output ||
    output.context.state !== 'running' ||
    unavailable
  ) {
    resetRhythm();
    return null;
  }
  try {
    if (!tap) tap = createTap(output);
    return tap.sample(needWaveform);
  } catch (error) {
    unavailable = true;
    resetRhythm();
    console.warn('[Rhythm] audio analysis unavailable', error);
    return null;
  }
}
