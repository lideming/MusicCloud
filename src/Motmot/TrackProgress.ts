import { playerCore as player } from '../Player/PlayerCore';
import type { Track } from '../Track/Track';
import { colors, Frame, refresh } from './Frame';

// Track shares the request with normalization and preloading. Keep only its
// display envelope here; null covers both pending and unavailable maps.
const envelopes = new WeakMap<Track, Float32Array | null>();
function envelope(track: Track) {
  if (!envelopes.has(track)) {
    envelopes.set(track, null);
    track
      .getLoudnessMap()
      .then((data) => {
        if (!data || data.length <= 20) return;
        const levels = new Float32Array(Math.min(240, data.length));
        for (let i = 0; i < levels.length; i++) {
          const start = Math.floor((i * data.length) / levels.length);
          const end = Math.floor(((i + 1) * data.length) / levels.length);
          let sum = 0;
          for (let j = start; j < end; j++) sum += data[j];
          levels[i] = Math.log1p(sum / (end - start));
        }
        const sorted = levels.slice().sort();
        const low = sorted[Math.floor(levels.length * 0.02)],
          high = sorted[Math.floor(levels.length * 0.99)];
        if (high <= low) return;
        for (let i = 0; i < levels.length; i++)
          levels[i] = Math.min(
            1,
            Math.max(0, (levels[i] - low) / (high - low)),
          );
        envelopes.set(track, levels);
        if (player.track === track) refresh();
      })
      .catch(() => {});
  }
  return envelopes.get(track);
}

export function trackProgress(
  f: Frame,
  key: string,
  x: number,
  y: number,
  w: number,
  time: number,
  duration: number,
) {
  const levels = player.track && duration > 0 && envelope(player.track);
  if (levels) {
    // Match the existing Slider's 10 px end caps, centreline and thumb.
    const left = x + 10,
      span = w - 20;
    const n = Math.min(levels.length, Math.floor(span / 3.25));
    const c = f.ctx;
    const gradient = c.createLinearGradient(left, 0, left + span, 0);
    const ratio = Math.min(1, Math.max(0, time / duration));
    gradient.addColorStop(ratio, colors.accent);
    gradient.addColorStop(ratio, '#bd948477');
    c.fillStyle = gradient;
    c.beginPath();
    for (let i = 0; i < n; i++) {
      const v = levels[Math.floor(((i + 0.5) * levels.length) / n)];
      const height = 7 + v * 18;
      c.roundRect(
        left + (i * span) / n + 0.5,
        y + 15 - height / 2,
        span / n - 1,
        height,
        1.5,
      );
    }
    c.fill();
  }
  f.slider(key, x, y, w, time, duration || 1, (v) => {
    if (duration > 0) player.currentTime = v;
  });
}
