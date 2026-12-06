import { fft, nextPow2 } from "./AcousticSync";

export interface MusicPcm { samples: Float32Array; sampleRate: number }
export interface MusicArrival { slot: number; lagMs: number; confidence: number }
interface CaptureLevel { sampleRate: number; durationMs: number; rmsDbFS: number }
interface BandEvidence { hz: number; refPsdDb: number; micPsdDb: number; relativeGuardDb: number; usable: boolean }
interface WindowEvidence {
  startMs: number; bands: BandEvidence[]; lagMs: number | null; runnerLagMs: number | null;
  prominence: number | null; strength: number | null; accepted: boolean;
}
export interface MusicMatchDiagnostics {
  reference: CaptureLevel; mic: CaptureLevel;
  slots: { slot: number; windows: WindowEvidence[]; differenceMs: number | null; jointProminence: number | null;
    outcome: 'invalid_capture' | 'insufficient_bands' | 'weak_peak' | 'inconsistent_lag' | 'matched' }[];
}

export interface MusicMarker {
  input: AudioNode;
  output: AudioNode;
  finish(): MusicPcm;
  dispose(): void;
}

// Eight small islands of *existing* treble. Slot i alone keeps islands whose
// index mod count is i. All devices play the rest of the spectrum normally.
const centers = [6620, 7130, 7640, 8150, 8660, 9170, 9680, 10190];
const notchHalfWidth = 165;
const readHalfWidth = 80; // stay clear of the FIR transitions
const firDelaySeconds = 0.020;
const minSampleRate = 24000;
const referenceSeconds = 6;

function validCount(n: number) { return Number.isInteger(n) && n >= 2 && n <= 4; }

/** Mono impulse applied independently to every speaker channel by ConvolverNode. */
export function musicMarkerImpulse(rate: number, slot: number, count: number): Float32Array {
  if (!validCount(count) || !Number.isInteger(slot) || slot < 0 || slot >= count ||
      !Number.isFinite(rate) || rate < minSampleRate) throw new Error("music_marker_unsupported");
  const half = Math.round(rate * firDelaySeconds);
  const h = new Float32Array(half * 2 + 1);
  h[half] = 1;
  for (let n = 0; n <= half; n++) {
    const w = 0.42 + 0.5 * Math.cos(Math.PI * n / half) + 0.08 * Math.cos(2 * Math.PI * n / half);
    const envelope = n === 0 ? 4 * notchHalfWidth / rate : 2 * Math.sin(2 * Math.PI * notchHalfWidth * n / rate) / (Math.PI * n);
    let remove = 0;
    for (let i = 0; i < centers.length; i++) {
      if (i % count !== slot) remove += Math.cos(2 * Math.PI * centers[i] * n / rate);
    }
    h[half + n] -= w * envelope * remove;
    h[half - n] = h[half + n];
  }
  return h;
}

const captureCode = `
class MusicReferenceTap extends AudioWorkletProcessor {
  constructor() {
    super(); this.data = new Float32Array(2048); this.used = 0; this.stopped = false;
    this.port.onmessage = () => { this.stopped = true; this.port.close(); };
  }
  process(inputs) {
    if (this.stopped) return false;
    const ch = inputs[0][0];
    if (!ch) return true;
    let at = 0;
    while (at < ch.length) {
      const n = Math.min(ch.length - at, this.data.length - this.used);
      this.data.set(ch.subarray(at, at + n), this.used);
      at += n; this.used += n;
      if (this.used === this.data.length) {
        this.port.postMessage(this.data, [this.data.buffer]);
        this.data = new Float32Array(2048); this.used = 0;
      }
    }
    return true;
  }
}
registerProcessor('music-reference-tap', MusicReferenceTap);`;

const moduleLoads = new WeakMap<AudioContext, Promise<void>>();
async function loadReferenceTap(ctx: AudioContext) {
  if (!ctx.audioWorklet) throw new Error("music_reference_unsupported");
  let loading = moduleLoads.get(ctx);
  if (!loading) {
    const url = URL.createObjectURL(new Blob([captureCode], { type: "text/javascript" }));
    loading = ctx.audioWorklet.addModule(url).then(() => { URL.revokeObjectURL(url); }, err => {
      URL.revokeObjectURL(url); moduleLoads.delete(ctx); throw err;
    });
    moduleLoads.set(ctx, loading);
  }
  await loading;
}

export async function createMusicMarker(ctx: AudioContext, slot: number, count: number, captureReference: boolean): Promise<MusicMarker> {
  const impulse = musicMarkerImpulse(ctx.sampleRate, slot, count);
  if (captureReference) await loadReferenceTap(ctx);
  const input = ctx.createGain();
  const output = ctx.createConvolver();
  output.normalize = false;
  const kernel = ctx.createBuffer(1, impulse.length, ctx.sampleRate);
  kernel.getChannelData(0).set(impulse);
  output.buffer = kernel;
  input.connect(output);
  // Only the analysis tap is downmixed. Playback stays stereo.
  const chunks: Float32Array[] = [];
  let length = 0;
  const limit = Math.round(referenceSeconds * ctx.sampleRate);
  const tap = captureReference ? new AudioWorkletNode(ctx, "music-reference-tap", {
    numberOfInputs: 1, numberOfOutputs: 0, channelCountMode: "explicit", channelCount: 1,
  }) : null;
  if (tap) {
    tap.port.onmessage = ev => {
      const chunk: Float32Array = ev.data;
      chunks.push(chunk); length += chunk.length;
      while (length - chunks[0].length >= limit) length -= chunks.shift()!.length;
    };
    input.connect(tap);
  }
  return {
    input, output,
    finish() {
      const samples = new Float32Array(Math.min(limit, length));
      let skip = length - samples.length, at = 0;
      for (const chunk of chunks) {
        const part = chunk.subarray(skip); skip = 0;
        samples.set(part, at); at += part.length;
      }
      return { samples, sampleRate: ctx.sampleRate };
    },
    dispose() {
      input.disconnect(); output.disconnect();
      if (tap) { tap.port.onmessage = null; tap.port.postMessage('stop'); tap.port.close(); tap.disconnect(); }
      chunks.length = length = 0;
    },
  };
}

// Offline only. Resample both recordings to the same timebase. A small
// polyphase low-pass prevents unrelated ultrasonic music aliasing into slots.
const analysisRate = 24000;
function resample({ samples, sampleRate }: MusicPcm): Float32Array {
  if (sampleRate === analysisRate) return samples;
  const scale = sampleRate / analysisRate, cutoff = 0.473 / scale;
  const phases = 128, half = Math.ceil(24 * scale), width = 2 * half;
  const table = new Float32Array(phases * width);
  for (let p = 0; p < phases; p++) for (let j = 0; j < width; j++) {
    const x = j - half + 1 - p / phases;
    const sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
    table[p * width + j] = sinc * (0.5 + 0.5 * Math.cos(Math.PI * x / half));
  }
  const out = new Float32Array(Math.floor(samples.length / scale));
  for (let i = Math.ceil(half / scale); i < out.length - half / scale; i++) {
    const t = i * scale, base = Math.floor(t), start = base - half + 1, p = Math.floor((t - base) * phases) * width;
    let sum = 0;
    for (let j = 0; j < width; j++) sum += samples[start + j] * table[p + j];
    out[i] = sum;
  }
  return out;
}

function spectrum(data: Float32Array, offset: number, length: number, n: number, taper: number) {
  const re = new Float64Array(n), im = new Float64Array(n);
  for (let i = 0; i < length; i++) {
    const edge = Math.min(i, length - 1 - i);
    re[i] = data[offset + i] * (edge >= taper ? 1 : 0.5 - 0.5 * Math.cos(Math.PI * edge / taper));
  }
  fft(re, im);
  return { re, im };
}

/** Align two disjoint snippets of microphone audio against the SAME unmarked
 * music. lag = microphone index minus matching reference index. Subtracting
 * two lags cancels arbitrary recorder start times and common FIR latency. */
export function estimateMusicOffsets(reference: MusicPcm, mic: MusicPcm, count: number,
  report?: (diagnostics: MusicMatchDiagnostics) => void): Array<MusicArrival | null> {
  if (!validCount(count)) throw new Error("music_marker_unsupported");
  // Diagnostics contain only scalar levels and timings. No waveform, spectral bins or track ID.
  const db = (power: number) => Math.round(10 * Math.log10(Math.max(1e-18, power)) * 10) / 10;
  const level = (pcm: MusicPcm): CaptureLevel => {
    let sum = 0;
    for (const x of pcm.samples) sum += x * x;
    return { sampleRate: pcm.sampleRate, durationMs: Math.round(1000 * pcm.samples.length / pcm.sampleRate),
      rmsDbFS: db(sum / Math.max(pcm.samples.length, 1)) };
  };
  const diagnostic: MusicMatchDiagnostics | null = report ? { reference: level(reference), mic: level(mic),
    slots: Array.from({length: count}, (_, slot) => ({slot, windows: [], differenceMs: null, jointProminence: null, outcome: 'invalid_capture'})) } : null;
  const missing = Array<null>(count).fill(null);
  for (const pcm of [reference, mic]) if (!Number.isFinite(pcm.sampleRate) || pcm.sampleRate < minSampleRate ||
    pcm.samples.length < pcm.sampleRate * 1.5 || pcm.samples.length > pcm.sampleRate * 12) {
    if (diagnostic) report!(diagnostic);
    return missing;
  }
  const ref = resample(reference), heard = resample(mic);
  // Use most of the four-second microphone capture. The former 650 ms
  // snippets skipped over half of the recording and could both fall between
  // treble transients. Keep some warm-up/trailing margin and two disjoint
  // windows even if a capture ended early. FFT size and count do not change.
  const n = nextPow2(ref.length);
  const portion = Math.min(Math.round(1.5 * analysisRate), Math.floor(0.375 * Math.min(ref.length, heard.length)));
  const r = spectrum(ref, 0, ref.length, n, analysisRate * 0.02);
  const candidates: { lagMs: number; prominence: number; strength: number }[][] = Array.from({length: count}, () => []);
  function measureWindow(start: number, portion: number, alreadyMatched?: Array<MusicArrival | null>) {
    const m = spectrum(heard, start, portion, n, portion / 5);
    const re = new Float64Array(n), im = new Float64Array(n);
    // Adjacent unmarked treble gives a local measure of playback level. A
    // muted/missing device must not be inferred from residual stopband leakage.
    const bandPower = (sp: typeof r, lo: number, hi: number) => {
      let power = 0;
      for (let k = lo; k <= hi; k++) power += sp.re[k] ** 2 + sp.im[k] ** 2;
      return power / (hi - lo + 1);
    };
    for (let slot = 0; slot < count; slot++) {
      if (alreadyMatched?.[slot]) continue;
      re.fill(0); im.fill(0);
      const window: WindowEvidence | null = diagnostic ? { startMs: 1000 * start / analysisRate,
        bands: [], lagMs: null, runnerLagMs: null, prominence: null, strength: null, accepted: false } : null;
      if (window) diagnostic!.slots[slot].windows.push(window);
      let bands = 0;
      for (let b = slot; b < centers.length; b += count) {
        const bin = (hz: number) => Math.round(hz * n / analysisRate);
        const c = centers[b], lo = bin(c - readHalfWidth), hi = bin(c + readHalfWidth);
        const rp = bandPower(r, lo, hi), mp = bandPower(m, lo, hi);
        const guardLo = bin(c + 211), guardHi = bin(c + 291);
        const rg = bandPower(r, guardLo, guardHi), mg = bandPower(m, guardLo, guardHi);
        // Spectral power / number of real samples approximates PSD. Require
        // finite useful energy and a passband gain above 3% of the guard gain.
        const usable = rp > 1e-10 * ref.length && mp > 1e-11 * portion && mp * rg > 0.0009 * mg * rp;
        if (window) window.bands.push({hz: c, refPsdDb: db(rp / ref.length), micPsdDb: db(mp / portion),
          relativeGuardDb: db(mp * rg / Math.max(1e-30, mg * rp)), usable});
        if (!usable) continue;
        bands++;
        const floor = 0.15 * Math.sqrt(rp * mp);
        for (let k = lo; k <= hi; k++) {
          const cr = r.re[k] * m.re[k] + r.im[k] * m.im[k];
          const ci = r.im[k] * m.re[k] - r.re[k] * m.im[k];
          const weight = 1 / (floor + Math.hypot(cr, ci));
          re[k] = cr * weight; im[k] = ci * weight;
        }
      }
      if (bands < 2) continue;
      // Positive-frequency only: use the analytic envelope to tolerate a
      // polarity reversal or unknown phase at the microphone.
      fft(re, im, true);
      const last = ref.length - portion;
      let best = 0, peak = 0, total = 0;
      for (let j = 0; j <= last; j++) {
        const power = re[j] ** 2 + im[j] ** 2;
        total += power;
        if (power > peak) { peak = power; best = j; }
      }
      let runner = 0, runnerAt = 0;
      for (let j = 0; j <= last; j++) if (Math.abs(j - best) > 0.012 * analysisRate) {
        const power = re[j] ** 2 + im[j] ** 2;
        if (power > runner) { runner = power; runnerAt = j; }
      }
      const prominence = Math.sqrt(peak / Math.max(runner, 1e-30));
      const strength = Math.sqrt(peak / Math.max(total / (last + 1), 1e-30));
      const lagMs = (start - best) * 1000 / analysisRate;
      const accepted = prominence >= 1.45 && strength >= 7;
      if (window) Object.assign(window, {lagMs, runnerLagMs: (start - runnerAt) * 1000 / analysisRate, prominence, strength, accepted});
      candidates[slot].push({lagMs, prominence, strength});
    }
  }
  // Start with the two long ends. If a transient, reflection or capture glitch
  // obscures one end, the unused middle provides a third independent observation.
  const head = 0, tail = heard.length - portion;
  measureWindow(head, portion);
  measureWindow(tail, portion);
  const match = (pair: typeof candidates[number], slot: number): MusicArrival | null => {
    const s = diagnostic?.slots[slot];
    if (pair.length !== 2) { if (s) s.outcome = 'insufficient_bands'; return null; }
    const [a, b] = pair, delta = Math.abs(a.lagMs - b.lagMs);
    const joint = Math.sqrt(a.prominence * b.prominence);
    if (s) { s.differenceMs = delta; s.jointProminence = joint; }
    if (delta > 3) { if (s) s.outcome = 'inconsistent_lag'; return null; }
    // Two disjoint snippets vote for nearly the same lag. Every distant
    // alternative is bounded by each window's runner, so the geometric mean
    // of the peak ratios lower-bounds their combined separation. When using
    // this joint evidence require tighter agreement and one unambiguous vote:
    // one strong window must not rescue a weak or unrelated second recording.
    const standalone = Math.min(a.prominence, b.prominence) >= 1.45;
    const corroborated = delta <= 1 && Math.max(a.prominence, b.prominence) >= 1.45 && joint >= 1.45;
    const strength = Math.min(a.strength, b.strength);
    if (strength < 7 || !(standalone || corroborated)) { if (s) s.outcome = 'weak_peak'; return null; }
    if (s) s.outcome = 'matched';
    return {slot, lagMs: (a.lagMs + b.lagMs) / 2,
      confidence: Math.min(1, (standalone ? Math.min(a.prominence, b.prominence) : joint) / 3, strength / 14)};
  };
  const result = candidates.map(match);
  const gap = tail - portion;
  if (result.some(x => !x) && gap >= 0.7 * analysisRate) {
    const original = candidates.map(pair => pair.slice());
    for (const pair of candidates) pair.length = 0;
    measureWindow(portion, gap, result);
    for (let slot = 0; slot < count; slot++) {
      if (result[slot] || !candidates[slot].length) continue;
      const middle = candidates[slot][0];
      // Accept only an independent corroboration with the same thresholds.
      for (const other of original[slot].reverse()) {
        const found = match([middle, other], slot);
        if (found) { result[slot] = found; break; }
      }
    }
  }
  if (diagnostic) report!(diagnostic);
  return result;
}
