import { Dialog, Ref, Timer, View } from "../Infra/viewlib";
import { ui } from "../Infra/UI";
import { playerCore } from "./PlayerCore";

export const playerFX = new (class PlayerFX {
  ctx: AudioContext;
  source: MediaElementAudioSourceNode;
  syncDelayNode: DelayNode | null = null;
  analyser: AnalyserNode;
  gainNode: GainNode;
  private _syncDelayMs = 0;
  private _calibrationDucked = false;

  get webAudioInited() {
    return !!this.ctx;
  }
  get isNativeAudioBypass() {
    return Boolean(
      typeof window !== "undefined" &&
        window.mcloudNative?.audio &&
        playerCore.audio === window.mcloudNative.audio,
    );
  }
  get syncDelayMs() {
    return this._syncDelayMs;
  }

  private computeGainValue() {
    const base = playerCore.volumeByGainNode
      ? playerCore.getEffectiveGain()
      : 1;
    return this._calibrationDucked ? base * 0.08 : base;
  }

  init() {}
  initWebAudio() {
    if (this.webAudioInited) return;
    console.info("[PlayerFX] switching to WebAudio");
    this.ctx = new AudioContext({ latencyHint: "playback" });
    this.source = this.ctx.createMediaElementSource(playerCore.audio);
    this.gainNode = this.ctx.createGain();
    this.gainNode.gain.value = this.computeGainValue();
    if (typeof this.ctx.createDelay === "function") {
      this.syncDelayNode = this.ctx.createDelay(2.0);
      this.syncDelayNode.delayTime.value = this._syncDelayMs / 1000;
      this.source.connect(this.syncDelayNode);
      this.syncDelayNode.connect(this.gainNode);
    } else {
      this.source.connect(this.gainNode);
    }
    this.gainNode.connect(this.ctx.destination);

    // iOS background playing fix
    let lastHiddenTime = -Infinity;
    Ref.effect(() => {
      if (!ui.isVisible.value) {
        lastHiddenTime = performance.now();
      }
    });
    this.ctx.addEventListener("statechange", () => {
      console.info("[PlayerFX] audio ctx state", this.ctx.state);
      if (
        this.ctx.state === ("interrupted" as any) &&
        (playerCore.state === "playing" || playerCore.state === "stalled") &&
        !ui.isVisible.value &&
        performance.now() - lastHiddenTime < 1000
      ) {
        console.info("[PlayerFX] try resuming");
        this.resumeWebAudio();
      }
    });
    playerCore.onStateChanged.add(() => {
      if (playerCore.state === "playing") {
        this.resumeWebAudio();
      } else if (
        playerCore.state === "paused" &&
        this.ctx.state === "running" &&
        !this._calibrationDucked
      ) {
        this.suspendTimer.timeout(1000); // wait for fading effect
      }
    });
  }
  resumeWebAudio() {
    this.suspendTimer.tryCancel();
    if (this.ctx && this.ctx.state !== "running") {
      void this.ctx.resume().catch((error) =>
        console.warn("[PlayerFX] unable to resume WebAudio", error),
      );
    }
  }
  setSyncDelayMs(ms: number) {
    const clamped = Number.isFinite(ms) ? Math.max(0, Math.min(2000, ms)) : 0;
    this._syncDelayMs = clamped;
    if (clamped <= 0 && !this.webAudioInited) return;
    if (this.isNativeAudioBypass) return;
    this.initWebAudio();
    this.resumeWebAudio();
    if (this.syncDelayNode) {
      this.syncDelayNode.delayTime.value = clamped / 1000;
    }
  }
  setCalibrationDucking(ducked: boolean) {
    this._calibrationDucked = ducked;
    if (ducked && this.webAudioInited) {
      this.suspendTimer.tryCancel();
    }
    if (!this.webAudioInited || !this.gainNode) return;
    this.gainNode.gain.value = this.computeGainValue();
  }
  scheduleCalibrationChirp(
    audioTime: number,
    samples: Float32Array,
    gain = 0.7,
  ): AudioBufferSourceNode | null {
    if (this.isNativeAudioBypass) return null;
    this.initWebAudio();
    this.resumeWebAudio();
    const sr = this.ctx.sampleRate || 48000;
    const buffer = this.ctx.createBuffer(1, samples.length, sr);
    buffer.getChannelData(0).set(samples);
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    const g = this.ctx.createGain();
    g.gain.value = gain;
    src.connect(g);
    g.connect(this.ctx.destination);
    src.onended = () => {
      try {
        src.disconnect();
        g.disconnect();
      } catch {}
    };
    const startAt = Math.max(this.ctx.currentTime, audioTime);
    src.start(startAt);
    return src;
  }
  scheduleConfirmChime(audioTime: number): AudioBufferSourceNode | null {
    if (this.isNativeAudioBypass) return null;
    this.initWebAudio();
    this.resumeWebAudio();
    const sr = this.ctx.sampleRate || 48000;
    const durationSec = 0.08;
    const length = Math.max(1, Math.round(sr * durationSec));
    const samples = new Float32Array(length);
    const attackSamples = Math.max(1, Math.round(sr * 0.005));
    for (let i = 0; i < length; i++) {
      const t = i / sr;
      const env =
        (i < attackSamples ? i / attackSamples : 1) *
        Math.exp(-t / 0.028) *
        (1 - i / length);
      const wave =
        Math.sin(2 * Math.PI * 880 * t) +
        0.35 * Math.sin(2 * Math.PI * 1760 * t);
      samples[i] = wave * env;
    }
    return this.scheduleCalibrationChirp(audioTime, samples, 0.35);
  }
  initAnalyser() {
    this.initWebAudio();
    if (this.analyser) return;
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.gainNode.connect(this.analyser);
  }
  suspendTimer = new Timer(() => this.ctx.suspend());
  showUI(ev?: MouseEvent) {
    this.initAnalyser();
    new FXDialog().show(ev);
  }
})();

const WIDTH = 800;
const HEIGHT = 300;

class FXDialog extends Dialog {
  title = "WebAudio";
  canvas = new View<HTMLCanvasElement>({
    tag: "canvas",
    height: HEIGHT,
    width: WIDTH,
  });
  constructor() {
    super();
    this.width = "830px";
    this.addContent(this.canvas);
    this.overlay.setFlags({ clickThrough: true });
  }
  postCreateDom() {
    super.postCreateDom();

    const ctx = this.canvas.dom.getContext("2d")!;
    const analyser = playerFX.analyser;
    const samples = new Float32Array(analyser.fftSize);

    const update = () => {
      if (!this.shown) return;
      requestAnimationFrame(update);
      analyser.getFloatTimeDomainData(samples);
      ctx.clearRect(0, 0, WIDTH, HEIGHT);
      ctx.strokeStyle = "red";
      ctx.beginPath();
      for (let i = 0; i < samples.length; i++) {
        const x = (i / (samples.length - 1)) * WIDTH;
        const y = ((1 - samples[i]) * HEIGHT) / 2;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    };

    requestAnimationFrame(update);
  }
}
