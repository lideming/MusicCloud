import { Element } from "motmot/core";
import { Frame, reducedMotion, currentToast, colors } from "./Frame";
import { getRhythmVisual } from "../Player/Rhythm";
import { playerCore as player } from "../Player/PlayerCore";
import { playerFX } from "../Player/PlayerFX";
import { stage } from "./Stage";
import { motion } from "./Motion";
import { trackMenuOpen } from "./TrackActions";

const emptySpectrum = new Float32Array(0);
export class MotionOverlay extends Element {
  state = { tick: 0 };
  private scheduled = false;
  refreshFrame = () => {
    if (this.scheduled || this.disposed) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      if (!this.disposed) void this.setState({ tick: this.state.tick + 1 });
    });
  };
  created() {
    player.onVolumeChanged.add(this.refreshFrame);
    player.onSeeked.add(this.refreshFrame);
  }
  destroyed() {
    player.onVolumeChanged.remove(this.refreshFrame);
    player.onSeeked.remove(this.refreshFrame);
  }
  render() {
    return () => {
      void this.state.tick;
      const flow = stage.flow;
      if (!flow || document.hidden) return;
      const frames =
        currentToast() || trackMenuOpen() ? [] : stage.musicFrames();
      const reduced = reducedMotion.matches;
      const active =
        frames.length &&
        player.track &&
        player.state === "playing" &&
        player.volume > 0 &&
        !player.audio.muted &&
        !player.audio.seeking &&
        !playerFX.isNativeAudioBypass;
      const visual = getRhythmVisual(
        active ? playerFX.gainNode : undefined,
        !reduced && frames.some((f) => f.needWaveform),
      );
      const now = performance.now();
      const c = this.context;
      const layer = new Frame(c, this.config.width, this.config.height, flow);
      for (const f of frames)
        if (
          f.lightSource &&
          f.lightSource.strength > (layer.lightSource?.strength ?? 0)
        )
          layer.lightSource = f.lightSource;
      const flowing = flow.paint(now, reduced ? null : visual);
      flow.propagate(now, reduced ? null : visual, layer);
      c.save();
      c.resetTransform();
      c.scale(this.PR, this.PR);
      if (stage.fade) {
        const { box, start } = stage.fade;
        const remaining = 1 - (now - start) / 160;
        if (remaining <= 0 || !motion.enabled) stage.fade = undefined;
        else {
          c.globalAlpha = 0.65 * remaining * remaining;
          layer.rect(box.x, box.y, box.w, box.h, 0, colors.bg);
          c.globalAlpha = 1;
        }
      }
      if (visual && reduced) {
        visual.pulse *= 0.3;
        visual.ambient *= 0.3;
        visual.spectrum = emptySpectrum;
        for (let i = 0; i < visual.bands.length; i++) visual.bands[i] *= 0.3;
      }
      if (visual)
        for (const f of frames)
          for (const { draw, clip } of f.effects) {
            c.save();
            if (clip) {
              c.beginPath();
              c.rect(clip.x, clip.y, clip.w, clip.h);
              c.clip();
            }
            draw(layer, visual);
            c.restore();
          }
      const moving = flow.flight.draw(layer, now, visual, flow.ring, () =>
        stage.wakeAll(),
      );
      const closing = motion.drawExit(layer, now);
      c.restore();
      if (visual || flowing || moving || closing || stage.fade)
        this.refreshFrame();
    };
  }
}
export function mountOverlay(host: HTMLCanvasElement) {
  const canvas = document.createElement("canvas");
  canvas.id = "music-overlay";
  canvas.setAttribute("aria-hidden", "true");
  canvas.style.pointerEvents = "none";
  host.after(canvas);
  return new MotionOverlay({ canvas, autoResize: true, alpha: true });
}
