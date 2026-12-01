// file: AcousticSync.ts

export interface CalibrationSlotSpec {
  clientId: string;
  emitServerTime: number;
}

export interface CalibrationSlotAnalysis {
  clientId: string;
  offsetMs: number;
  confidence: number;
  detected: boolean;
}

export interface CalibrationAnalysisResult {
  ok: boolean;
  results: CalibrationSlotAnalysis[];
  reason?: string;
}

export interface AnalyzeCalibrationOptions {
  chirp?: Float32Array;
  chirpDurationSec?: number;
  f0?: number;
  f1?: number;
  expectedSlot0Sample?: number;
  searchRadiusMs?: number;
  minConfidence?: number;
}

export interface RecordedAudio {
  samples: Float32Array;
  sampleRate: number;
  startAudioTime: number;
}

const DEFAULT_CHIRP_DURATION_SEC = 0.04;
const DEFAULT_CHIRP_F0 = 1800;
const DEFAULT_CHIRP_F1 = 6200;
const DEFAULT_MIN_CONFIDENCE = 9.0;
const DEFAULT_MAX_SYNC_DELAY_MS = 2000;

/**
 * Generate a Hann-windowed linear FM chirp sweep, unit-peak normalized.
 */
export function generateChirp(
  sampleRate: number,
  durationSec = DEFAULT_CHIRP_DURATION_SEC,
  f0 = DEFAULT_CHIRP_F0,
  f1 = DEFAULT_CHIRP_F1,
): Float32Array {
  const sr = Math.max(8000, sampleRate);
  const dur = Math.max(0.005, durationSec);
  const length = Math.max(16, Math.round(sr * dur));
  const out = new Float32Array(length);
  const sweepRate = (f1 - f0) / dur;
  let maxAbs = 0;

  for (let i = 0; i < length; i++) {
    const t = i / sr;
    const phase = 2 * Math.PI * (f0 * t + 0.5 * sweepRate * t * t);
    const window = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (length - 1)));
    const v = Math.sin(phase) * window;
    out[i] = v;
    const a = Math.abs(v);
    if (a > maxAbs) maxAbs = a;
  }

  if (maxAbs > 0) {
    for (let i = 0; i < length; i++) {
      out[i] /= maxAbs;
    }
  }
  return out;
}

export function nextPow2(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

/**
 * In-place iterative radix-2 Cooley-Tukey FFT / IFFT.
 */
export function fft(
  re: Float64Array,
  im: Float64Array,
  inverse = false,
): void {
  const n = re.length;
  if (n <= 1) return;

  // Bit-reversal permutation
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) {
      j ^= bit;
    }
    j ^= bit;
    if (i < j) {
      let tmp = re[i];
      re[i] = re[j];
      re[j] = tmp;
      tmp = im[i];
      im[i] = im[j];
      im[j] = tmp;
    }
  }

  const sign = inverse ? 1 : -1;
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const angle = (sign * 2 * Math.PI) / len;
    const wStepRe = Math.cos(angle);
    const wStepIm = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
        const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nextWRe = wRe * wStepRe - wIm * wStepIm;
        wIm = wRe * wStepIm + wIm * wStepRe;
        wRe = nextWRe;
      }
    }
  }

  if (inverse) {
    for (let i = 0; i < n; i++) {
      re[i] /= n;
      im[i] /= n;
    }
  }
}

/**
 * Windowed FFT GCC-PHAT cross-correlation with gentle whitening regularization.
 * Returns correlation values for lags 0 .. signal.length - 1 where lag k aligns
 * template[0] with signal[k].
 */
export function gccPhatCorrelate(
  signal: Float32Array,
  template: Float32Array,
  eps = 0.01,
): Float32Array {
  const sigLen = signal.length;
  const tplLen = template.length;
  if (sigLen === 0 || tplLen === 0) return new Float32Array(0);

  const fftSize = nextPow2(sigLen + tplLen);
  const sRe = new Float64Array(fftSize);
  const sIm = new Float64Array(fftSize);
  const tRe = new Float64Array(fftSize);
  const tIm = new Float64Array(fftSize);

  for (let i = 0; i < sigLen; i++) sRe[i] = signal[i];
  for (let i = 0; i < tplLen; i++) tRe[i] = template[i];

  fft(sRe, sIm, false);
  fft(tRe, tIm, false);

  // Cross-power spectrum G = S * conj(T)
  const gRe = new Float64Array(fftSize);
  const gIm = new Float64Array(fftSize);
  let maxMag = 0;
  for (let k = 0; k < fftSize; k++) {
    const re = sRe[k] * tRe[k] + sIm[k] * tIm[k];
    const im = sIm[k] * tRe[k] - sRe[k] * tIm[k];
    gRe[k] = re;
    gIm[k] = im;
    const mag = Math.hypot(re, im);
    if (mag > maxMag) maxMag = mag;
  }

  const out = new Float32Array(sigLen);
  if (maxMag <= 1e-12) return out;

  const reg = Math.max(1e-12, eps * maxMag);
  for (let k = 0; k < fftSize; k++) {
    const mag = Math.hypot(gRe[k], gIm[k]);
    const denom = mag + reg;
    gRe[k] /= denom;
    gIm[k] /= denom;
  }

  fft(gRe, gIm, true);
  for (let i = 0; i < sigLen; i++) {
    out[i] = gRe[i];
  }
  return out;
}

function estimateMedianAbs(
  arr: Float32Array,
  start: number,
  end: number,
): number {
  const len = end - start;
  if (len <= 0) return 0;
  const maxSamples = 4096;
  const stride = len > maxSamples ? Math.floor(len / maxSamples) : 1;
  const sampleCount = Math.ceil(len / stride);
  const buf = new Float32Array(sampleCount);
  let idx = 0;
  for (let i = start; i < end && idx < sampleCount; i += stride) {
    buf[idx++] = Math.abs(arr[i]);
  }
  const slice = idx < sampleCount ? buf.subarray(0, idx) : buf;
  slice.sort();
  const mid = slice.length >> 1;
  return slice.length % 2 === 1
    ? slice[mid]
    : (slice[mid - 1] + slice[mid]) * 0.5;
}

function parabolicRefine(corr: Float32Array, peakIdx: number, end: number): number {
  if (peakIdx <= 0 || peakIdx >= end - 1) return peakIdx;
  const sign = corr[peakIdx] >= 0 ? 1 : -1;
  const y0 = sign * corr[peakIdx - 1];
  const y1 = sign * corr[peakIdx];
  const y2 = sign * corr[peakIdx + 1];
  const denom = y0 - 2 * y1 + y2;
  if (Math.abs(denom) <= 1e-15) return peakIdx;
  const delta = (0.5 * (y0 - y2)) / denom;
  return peakIdx + Math.max(-0.5, Math.min(0.5, delta));
}

interface PeakInfo {
  index: number;
  discreteIndex: number;
  confidence: number;
  detected: boolean;
}

function findDirectPathPeak(
  corr: Float32Array,
  validLen: number,
  sampleRate: number,
  minConfidence: number,
): PeakInfo {
  const end = Math.min(corr.length, validLen);
  if (end <= 0) {
    return { index: 0, discreteIndex: 0, confidence: 0, detected: false };
  }

  let bestIdx = 0;
  let bestAbs = 0;
  for (let i = 0; i < end; i++) {
    const a = Math.abs(corr[i]);
    if (a > bestAbs) {
      bestAbs = a;
      bestIdx = i;
    }
  }

  const medianAbs = estimateMedianAbs(corr, 0, end);
  if (bestAbs <= 1e-6) {
    return { index: bestIdx, discreteIndex: bestIdx, confidence: 0, detected: false };
  }
  const noiseFloor = Math.max(medianAbs, 1e-9);
  const rawConfidence = Math.min(10000, bestAbs / noiseFloor);
  if (rawConfidence < minConfidence) {
    return {
      index: bestIdx,
      discreteIndex: bestIdx,
      confidence: rawConfidence,
      detected: false,
    };
  }

  // Prefer an earlier direct-path arrival if a slightly louder room reflection
  // arrived 2..30 ms later.
  const lookbackMax = Math.round(sampleRate * 0.03);
  const lookbackMin = Math.max(2, Math.round(sampleRate * 0.002));
  const scanStart = Math.max(0, bestIdx - lookbackMax);
  const scanEnd = Math.max(0, bestIdx - lookbackMin);
  const earlyThreshold = Math.max(bestAbs * 0.55, noiseFloor * minConfidence);

  let chosenIdx = bestIdx;
  let chosenAbs = bestAbs;
  let earlyIdx = -1;
  let earlyAbs = 0;
  for (let i = scanStart; i < scanEnd; i++) {
    const a = Math.abs(corr[i]);
    if (a >= earlyThreshold && a > earlyAbs) {
      earlyAbs = a;
      earlyIdx = i;
    }
  }
  if (earlyIdx >= 0) {
    chosenIdx = earlyIdx;
    chosenAbs = earlyAbs;
  }

  const refined = parabolicRefine(corr, chosenIdx, end);
  const confidence = Math.min(10000, chosenAbs / noiseFloor);
  return {
    index: refined,
    discreteIndex: chosenIdx,
    confidence,
    detected: confidence >= minConfidence,
  };
}

function findEarliestSlotPeak(
  corr: Float32Array,
  validLen: number,
  sampleRate: number,
  slotSpacingSamples: number,
  minConfidence: number,
): PeakInfo {
  const end = Math.min(corr.length, validLen);
  if (end <= 0) {
    return { index: 0, discreteIndex: 0, confidence: 0, detected: false };
  }

  const medianAbs = estimateMedianAbs(corr, 0, end);
  const noiseFloor = Math.max(medianAbs, 1e-9);
  const threshold = Math.max(1e-6, noiseFloor * minConfidence);

  // Scan forward to find the earliest cluster exceeding threshold.
  let firstHit = -1;
  for (let i = 0; i < end; i++) {
    if (Math.abs(corr[i]) >= threshold) {
      firstHit = i;
      break;
    }
  }
  if (firstHit < 0) {
    return findDirectPathPeak(corr, end, sampleRate, minConfidence);
  }

  // Within a narrow local window after the first crossing (up to 35 ms or
  // 20% of slotSpacing), take the direct-path peak so we don't jump to slot 1.
  const clusterWidth = Math.min(
    Math.round(sampleRate * 0.035),
    Math.max(Math.round(sampleRate * 0.01), Math.round(slotSpacingSamples * 0.2)),
  );
  const clusterEnd = Math.min(end, firstHit + clusterWidth);
  let peakIdx = firstHit;
  let peakAbs = Math.abs(corr[firstHit]);
  for (let i = firstHit + 1; i < clusterEnd; i++) {
    const a = Math.abs(corr[i]);
    if (a > peakAbs) {
      peakAbs = a;
      peakIdx = i;
    }
  }

  // Re-check for an earlier direct path if a reflection inside the cluster was louder
  const lookbackMin = Math.max(2, Math.round(sampleRate * 0.002));
  const earlyThresh = Math.max(peakAbs * 0.55, threshold);
  for (let i = firstHit; i < peakIdx - lookbackMin; i++) {
    if (Math.abs(corr[i]) >= earlyThresh) {
      // Find local max around i (+/- 1 ms)
      const localHalf = Math.max(1, Math.round(sampleRate * 0.001));
      let lBest = i;
      let lAbs = Math.abs(corr[i]);
      for (
        let j = Math.max(firstHit, i - localHalf);
        j <= Math.min(peakIdx - lookbackMin, i + localHalf);
        j++
      ) {
        const aj = Math.abs(corr[j]);
        if (aj > lAbs) {
          lAbs = aj;
          lBest = j;
        }
      }
      peakIdx = lBest;
      peakAbs = lAbs;
      break;
    }
  }

  const refined = parabolicRefine(corr, peakIdx, end);
  const confidence = Math.min(10000, peakAbs / noiseFloor);
  return {
    index: refined,
    discreteIndex: peakIdx,
    confidence,
    detected: confidence >= minConfidence,
  };
}

/**
 * Analyze a recorded acoustic calibration capture containing sequential chirps
 * emitted by each room member according to `slots`.
 *
 * Relative offset definition:
 *   offsetMs_i = ((n_i - n_0) / sampleRate) * 1000 - (emit_i - emit_0)
 * Positive offset means device i's audio arrived later than slot 0 (higher latency).
 */
export function analyzeCalibrationRecording(
  recording: Float32Array,
  sampleRate: number,
  slots: CalibrationSlotSpec[],
  options: AnalyzeCalibrationOptions = {},
): CalibrationAnalysisResult {
  if (!recording || recording.length === 0 || !Number.isFinite(sampleRate) || sampleRate <= 0) {
    return { ok: false, results: [], reason: "empty_recording" };
  }
  if (!slots || slots.length < 2) {
    return {
      ok: false,
      results: (slots ?? []).map((s) => ({
        clientId: s.clientId,
        offsetMs: 0,
        confidence: 0,
        detected: false,
      })),
      reason: "insufficient_slots",
    };
  }

  const chirp =
    options.chirp ??
    generateChirp(
      sampleRate,
      options.chirpDurationSec ?? DEFAULT_CHIRP_DURATION_SEC,
      options.f0 ?? DEFAULT_CHIRP_F0,
      options.f1 ?? DEFAULT_CHIRP_F1,
    );

  if (recording.length <= chirp.length) {
    return {
      ok: false,
      results: slots.map((s) => ({
        clientId: s.clientId,
        offsetMs: 0,
        confidence: 0,
        detected: false,
      })),
      reason: "recording_too_short",
    };
  }

  // Determine minimum consecutive slot spacing
  let minSpacingMs = Infinity;
  for (let i = 1; i < slots.length; i++) {
    const gap = slots[i].emitServerTime - slots[i - 1].emitServerTime;
    if (gap > 0 && gap < minSpacingMs) minSpacingMs = gap;
  }
  const slotSpacingMs = Number.isFinite(minSpacingMs) ? minSpacingMs : 850;
  const slotSpacingSamples = (slotSpacingMs / 1000) * sampleRate;

  const maxSafeRadiusMs = slotSpacingMs * 0.44;
  const searchRadiusMs = Math.min(
    maxSafeRadiusMs,
    options.searchRadiusMs ?? Math.min(400, slotSpacingMs * 0.42),
  );
  const searchRadiusSamples = Math.max(
    Math.round(sampleRate * 0.05),
    Math.round((searchRadiusMs / 1000) * sampleRate),
  );
  const minConfidence = options.minConfidence ?? DEFAULT_MIN_CONFIDENCE;

  // 1. Locate reference peak n0 for slot 0
  let n0 = 0;
  let slot0Peak: PeakInfo;

  if (
    typeof options.expectedSlot0Sample === "number" &&
    Number.isFinite(options.expectedSlot0Sample)
  ) {
    const w0Start = Math.max(
      0,
      Math.floor(options.expectedSlot0Sample - searchRadiusSamples),
    );
    const w0End = Math.min(
      recording.length,
      Math.ceil(options.expectedSlot0Sample + searchRadiusSamples + chirp.length),
    );
    const seg0 = recording.subarray(w0Start, w0End);
    const valid0 = seg0.length - chirp.length;
    if (valid0 > 4) {
      const corr0 = gccPhatCorrelate(seg0, chirp);
      slot0Peak = findDirectPathPeak(corr0, valid0, sampleRate, minConfidence);
      n0 = w0Start + slot0Peak.index;
    } else {
      slot0Peak = { index: 0, discreteIndex: 0, confidence: 0, detected: false };
    }
  } else {
    const spanSamples =
      ((slots[slots.length - 1].emitServerTime - slots[0].emitServerTime) /
        1000) *
      sampleRate;
    const maxSlot0End = Math.min(
      recording.length,
      Math.max(
        Math.ceil(slotSpacingSamples * 0.95) + chirp.length,
        Math.ceil(recording.length - spanSamples + searchRadiusSamples + chirp.length),
      ),
    );
    const seg0 = recording.subarray(0, maxSlot0End);
    const valid0 = seg0.length - chirp.length;
    if (valid0 > 4) {
      const corr0 = gccPhatCorrelate(seg0, chirp);
      slot0Peak = findEarliestSlotPeak(
        corr0,
        valid0,
        sampleRate,
        slotSpacingSamples,
        minConfidence,
      );
      n0 = slot0Peak.index;
    } else {
      slot0Peak = { index: 0, discreteIndex: 0, confidence: 0, detected: false };
    }
  }

  if (!slot0Peak.detected) {
    return {
      ok: false,
      reason: "reference_slot_not_detected",
      results: slots.map((s) => ({
        clientId: s.clientId,
        offsetMs: 0,
        confidence: s === slots[0] ? slot0Peak.confidence : 0,
        detected: false,
      })),
    };
  }

  const results: CalibrationSlotAnalysis[] = [
    {
      clientId: slots[0].clientId,
      offsetMs: 0,
      confidence: slot0Peak.confidence,
      detected: true,
    },
  ];

  // 2. Locate each subsequent slot i in [n0 + expectedDelta - searchRadius, n0 + expectedDelta + searchRadius]
  const emit0 = slots[0].emitServerTime;
  for (let i = 1; i < slots.length; i++) {
    const slot = slots[i];
    const expectedDeltaMs = slot.emitServerTime - emit0;
    const expectedSample = n0 + (expectedDeltaMs / 1000) * sampleRate;
    const wStart = Math.max(0, Math.floor(expectedSample - searchRadiusSamples));
    const wEnd = Math.min(
      recording.length,
      Math.ceil(expectedSample + searchRadiusSamples + chirp.length),
    );
    const seg = recording.subarray(wStart, wEnd);
    const validLen = seg.length - chirp.length;
    if (validLen <= 4) {
      results.push({
        clientId: slot.clientId,
        offsetMs: 0,
        confidence: 0,
        detected: false,
      });
      continue;
    }

    const corr = gccPhatCorrelate(seg, chirp);
    const peak = findDirectPathPeak(corr, validLen, sampleRate, minConfidence);
    if (!peak.detected) {
      results.push({
        clientId: slot.clientId,
        offsetMs: 0,
        confidence: peak.confidence,
        detected: false,
      });
      continue;
    }

    const ni = wStart + peak.index;
    const offsetMs = ((ni - n0) / sampleRate) * 1000 - expectedDeltaMs;
    results.push({
      clientId: slot.clientId,
      offsetMs,
      confidence: peak.confidence,
      detected: true,
    });
  }

  const detectedCount = results.filter((r) => r.detected).length;
  return {
    ok: detectedCount >= 2,
    reason: detectedCount >= 2 ? undefined : "insufficient_detections",
    results,
  };
}

/**
 * Compute per-device WebAudio sync delays:
 *   delay_i = clamp(maxOffset - offset_i, 0, maxDelayMs)
 * Slowest device (largest offset) receives 0 ms delay; faster devices are delayed to match.
 */
export function computeSyncDelays(
  offsets: Array<{ clientId: string; offsetMs: number }>,
  maxDelayMs = DEFAULT_MAX_SYNC_DELAY_MS,
): Map<string, number> {
  const result = new Map<string, number>();
  if (!offsets || offsets.length === 0) return result;

  let maxOffset = -Infinity;
  for (const item of offsets) {
    if (Number.isFinite(item.offsetMs) && item.offsetMs > maxOffset) {
      maxOffset = item.offsetMs;
    }
  }
  if (!Number.isFinite(maxOffset)) return result;

  for (const item of offsets) {
    if (!Number.isFinite(item.offsetMs)) {
      result.set(item.clientId, 0);
      continue;
    }
    const raw = maxOffset - item.offsetMs;
    const clamped = Math.max(0, Math.min(maxDelayMs, raw));
    result.set(item.clientId, Math.round(clamped * 100) / 100);
  }
  return result;
}

export function isMicrophoneCaptureSupported(): boolean {
  return Boolean(
    typeof navigator !== "undefined" &&
      navigator.mediaDevices &&
      typeof navigator.mediaDevices.getUserMedia === "function",
  );
}

export async function requestMicrophoneStream(): Promise<MediaStream> {
  if (!isMicrophoneCaptureSupported()) {
    throw new Error("mic_unsupported");
  }
  return await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: 1,
    },
  });
}

export function stopMediaStream(stream: MediaStream | null | undefined): void {
  if (!stream) return;
  try {
    for (const track of stream.getTracks()) {
      track.stop();
    }
  } catch {}
}

const WORKLET_CODE = `
class LtCaptureProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input && input[0] && input[0].length > 0) {
      this.port.postMessage(new Float32Array(input[0]));
    }
    return true;
  }
}
registerProcessor("lt-capture-processor", LtCaptureProcessor);
`;

const workletLoadedContexts = new WeakSet<AudioContext>();

async function ensureCaptureWorklet(ctx: AudioContext): Promise<boolean> {
  if (
    !ctx.audioWorklet ||
    typeof AudioWorkletNode === "undefined" ||
    typeof Blob === "undefined" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    return false;
  }
  if (workletLoadedContexts.has(ctx)) return true;
  const blob = new Blob([WORKLET_CODE], { type: "application/javascript" });
  const url = URL.createObjectURL(blob);
  try {
    await ctx.audioWorklet.addModule(url);
    workletLoadedContexts.add(ctx);
    return true;
  } catch (err) {
    console.warn("[AcousticSync] AudioWorklet load failed, falling back", err);
    return false;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Capture raw mono PCM from the microphone for `durationMs`.
 * Always disconnects nodes and stops all MediaStream tracks in `finally`.
 */
export async function recordMicrophone(
  durationMs: number,
  ctx: AudioContext,
  existingStream?: MediaStream,
): Promise<RecordedAudio> {
  const stream = existingStream ?? (await requestMicrophoneStream());
  const sampleRate = ctx.sampleRate || 48000;
  const targetSamples = Math.max(1, Math.ceil((durationMs / 1000) * sampleRate));

  let source: MediaStreamAudioSourceNode | null = null;
  let silentGain: GainNode | null = null;
  let workletNode: AudioWorkletNode | null = null;
  let scriptNode: ScriptProcessorNode | null = null;

  try {
    source = ctx.createMediaStreamSource(stream);
    silentGain = ctx.createGain();
    silentGain.gain.value = 0;
    silentGain.connect(ctx.destination);

    const chunks: Float32Array[] = [];
    let collected = 0;
    const captureInitTime = ctx.currentTime;
    let startAudioTime: number | null = null;

    const useWorklet = await ensureCaptureWorklet(ctx);

    await new Promise<void>((resolve) => {
      let finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        clearTimeout(safetyTimer);
        resolve();
      };

      const pushChunk = (data: Float32Array) => {
        if (finished) return;
        if (startAudioTime === null) {
          startAudioTime = Math.max(
            captureInitTime,
            ctx.currentTime - data.length / sampleRate,
          );
        }
        chunks.push(data);
        collected += data.length;
        if (collected >= targetSamples) {
          done();
        }
      };

      const safetyTimer = setTimeout(done, Math.max(200, durationMs + 500));

      if (useWorklet) {
        workletNode = new AudioWorkletNode(ctx, "lt-capture-processor", {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          channelCount: 1,
        });
        workletNode.port.onmessage = (ev) => {
          if (ev.data instanceof Float32Array) {
            pushChunk(ev.data);
          }
        };
        source!.connect(workletNode);
        workletNode.connect(silentGain!);
      } else {
        scriptNode = ctx.createScriptProcessor(4096, 1, 1);
        scriptNode.onaudioprocess = (ev) => {
          const ch = ev.inputBuffer.getChannelData(0);
          pushChunk(new Float32Array(ch));
        };
        source!.connect(scriptNode);
        scriptNode.connect(silentGain!);
      }
    });

    const totalLen = Math.min(collected, targetSamples);
    const samples = new Float32Array(totalLen);
    let offset = 0;
    for (const chunk of chunks) {
      const remaining = totalLen - offset;
      if (remaining <= 0) break;
      if (chunk.length <= remaining) {
        samples.set(chunk, offset);
        offset += chunk.length;
      } else {
        samples.set(chunk.subarray(0, remaining), offset);
        offset += remaining;
      }
    }

    return {
      samples,
      sampleRate,
      startAudioTime: startAudioTime ?? ctx.currentTime,
    };
  } finally {
    const wn = workletNode as AudioWorkletNode | null;
    if (wn) {
      try {
        wn.port.onmessage = null;
        wn.disconnect();
      } catch {}
    }
    const sn = scriptNode as ScriptProcessorNode | null;
    if (sn) {
      try {
        sn.onaudioprocess = null;
        sn.disconnect();
      } catch {}
    }
    try {
      source?.disconnect();
    } catch {}
    try {
      silentGain?.disconnect();
    } catch {}
    stopMediaStream(stream);
  }
}
