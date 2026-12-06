import { Dialog, Ref, Timer, View } from "../Infra/viewlib";
import { ui } from "../Infra/UI";
import { createMusicMarker } from "./MusicSpectrum";
import { playerCore } from "./PlayerCore";
import { routeSpeakerChannel, SpeakerChannel } from "./SpeakerChannel";

export const playerFX = new (class PlayerFX {
  ctx: AudioContext;
  source: MediaElementAudioSourceNode;
  syncDelayNode: DelayNode | null = null;
  analyser: AnalyserNode;
  gainNode: GainNode;
  private _syncDelayMs = 0;
  private dry: GainNode;
  private disconnectSpeaker: () => void;

  get speakerChannel(): SpeakerChannel {
    const value = playerCore.siPlayer.data.speakerChannel;
    return value === "left" || value === "right" ? value : "stereo";
  }
  setSpeakerChannel(value: SpeakerChannel) {
    if (this.isNativeAudioBypass || value === this.speakerChannel) return;
    this.initWebAudio();
    this.disconnectSpeaker();
    this.disconnectSpeaker = routeSpeakerChannel(this.ctx, this.gainNode, this.ctx.destination, value);
    playerCore.siPlayer.data.speakerChannel = value;
    playerCore.siPlayer.save();
    if (playerCore.isPlaying) this.resumeWebAudio();
  }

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

  init() {}
  initWebAudio(context?: AudioContext) {
    if (this.webAudioInited) return;
    console.info("[PlayerFX] switching to WebAudio");
    const ctx = context ?? new AudioContext({ latencyHint: "playback" });
    this.source = ctx.createMediaElementSource(playerCore.audio);
    this.ctx = ctx;
    this.gainNode = this.ctx.createGain();
    this.gainNode.gain.value = playerCore.volumeByGainNode ? playerCore.getEffectiveGain() : 1;
    if (typeof this.ctx.createDelay === "function") {
      this.syncDelayNode = this.ctx.createDelay(2.0);
      this.syncDelayNode.delayTime.value = this._syncDelayMs / 1000;
      this.dry = this.ctx.createGain();
      this.source.connect(this.dry);
      this.dry.connect(this.syncDelayNode);
      this.syncDelayNode.connect(this.gainNode);
    } else {
      this.source.connect(this.gainNode);
    }
    this.disconnectSpeaker = routeSpeakerChannel(ctx, this.gainNode, ctx.destination, this.speakerChannel);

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
      } else if (playerCore.state === "paused" && this.ctx.state === "running") {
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
  async prepareMusicAudio(signal: AbortSignal) {
    if (this.isNativeAudioBypass) throw new Error("native_audio_unsupported");
    this.suspendTimer.tryCancel();
    if (this.ctx) {
      if (this.ctx.state !== "running") await this.ctx.resume();
      return;
    }
    // A remote tab may be playing ordinary HTML audio but still lack WebAudio
    // activation. Do not irreversibly reroute its element into a suspended graph.
    const ctx = new AudioContext({ latencyHint: "playback" });
    const close = () => {
      if (ctx.state !== "closed") void ctx.close().catch(() => {});
    };
    signal.addEventListener("abort", close, { once: true });
    try {
      if (ctx.state !== "running") await ctx.resume();
      if (!signal.aborted) this.initWebAudio(ctx);
    } finally {
      signal.removeEventListener("abort", close);
      if (this.ctx !== ctx) close();
    }
  }

  async markMusic(slot: number, count: number, captureReference: boolean, signal: AbortSignal) {
    await this.prepareMusicAudio(signal);
    if (!this.syncDelayNode || signal.aborted) throw new Error("calibration_interrupted");
    const marker = await createMusicMarker(this.ctx, slot, count, captureReference);
    if (signal.aborted) {
      marker.dispose();
      throw new Error("calibration_interrupted");
    }
    const wet = this.ctx.createGain();
    wet.gain.value = 0;
    this.source.connect(marker.input);
    marker.output.connect(wet);
    wet.connect(this.syncDelayNode);
    // Let the short FIR fill before fading over; keep the ordinary music path
    // connected throughout, including cancellation during the transition.
    const begin = this.ctx.currentTime + 0.06;
    const fade = (param: AudioParam, target: number, at: number) => {
      param.cancelScheduledValues(this.ctx.currentTime);
      param.setValueAtTime(param.value, at);
      param.linearRampToValueAtTime(target, at + 0.025);
    };
    fade(this.dry.gain, 0, begin);
    fade(wet.gain, 1, begin);
    signal.addEventListener(
      "abort",
      () => {
        const now = this.ctx.currentTime;
        fade(this.dry.gain, 1, now);
        fade(wet.gain, 0, now);
        setTimeout(() => {
          this.source.disconnect(marker.input);
          wet.disconnect();
          marker.dispose();
        }, 80);
      },
      { once: true },
    );
    return marker;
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
      this.canvas.dom.dispatchEvent(new Event("canvas-content-changed", { bubbles: true }));
    };

    requestAnimationFrame(update);
  }
}
