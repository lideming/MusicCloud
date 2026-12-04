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
  constructor({processorOptions}) {
    super();
    this.samples = new Float32Array(processorOptions.frames);
    this.position = 0;
    this.port.onmessage = () => { this.samples = null; };
  }
  process(inputs) {
    if (!this.samples) return false;
    const mono = inputs[0][0];
    if (!mono) return true;
    const n = Math.min(mono.length, this.samples.length - this.position);
    this.samples.set(mono.subarray(0, n), this.position);
    this.position += n;
    if (this.position < this.samples.length) return true;
    this.port.postMessage(this.samples, [this.samples.buffer]);
    this.samples = null;
    return false;
  }
}
registerProcessor("lt-capture-processor", LtCaptureProcessor);
`;
const workletLoadedContexts = new WeakSet<AudioContext>();
async function ensureCaptureWorklet(ctx: AudioContext) {
  if (workletLoadedContexts.has(ctx)) return;
  const url = URL.createObjectURL(new Blob([WORKLET_CODE], { type: "application/javascript" }));
  try {
    await ctx.audioWorklet.addModule(url);
    workletLoadedContexts.add(ctx);
  } finally {
    URL.revokeObjectURL(url);
  }
}

// The user gesture owns the stream across both passes. Each pass owns its
// recording nodes. The worklet transfers one buffer and stops itself.
export async function recordMicrophone(
  durationMs: number,
  ctx: AudioContext,
  stream: MediaStream,
  signal: AbortSignal,
) {
  await ensureCaptureWorklet(ctx);
  if (signal.aborted) throw new Error("calibration_interrupted");
  const sampleRate = ctx.sampleRate;
  const frames = Math.ceil((durationMs * sampleRate) / 1000);
  const source = ctx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ctx, "lt-capture-processor", {
    channelCount: 1,
    channelCountMode: "explicit",
    numberOfOutputs: 0,
    processorOptions: { frames },
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort!: () => void;
  try {
    const samples = await new Promise<Float32Array>((resolve, reject) => {
      abort = () => reject(new Error("calibration_interrupted"));
      signal.addEventListener("abort", abort, { once: true });
      timer = setTimeout(() => reject(new Error("capture_incomplete")), durationMs + 1500);
      node.onprocessorerror = () => reject(new Error("mic_failed"));
      node.port.onmessage = (ev) => resolve(ev.data);
      source.connect(node);
    });
    return { samples, sampleRate };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    node.port.onmessage = null;
    node.port.postMessage("stop");
    node.port.close();
    node.disconnect();
    source.disconnect();
  }
}
