import { playerCore as player } from '../Player/PlayerCore';
import { reducedMotion } from './Frame';

// The native timeupdate cadence is enough for labels and reduced motion.
// Only mounted progress strips (or a playing video) need sub-second samples.
const subscribers = new Set<() => void>();
let raf = 0;
function sync() {
  if (!document.hidden) for (const update of subscribers) update();
  const active =
    subscribers.size &&
    player.state === 'playing' &&
    !document.hidden &&
    !reducedMotion.matches;
  if (active && !raf)
    raf = requestAnimationFrame(() => {
      raf = 0;
      sync();
    });
  if (!active && raf) {
    cancelAnimationFrame(raf);
    raf = 0;
  }
}
export function watchClock(update: () => void) {
  subscribers.add(update);
  if (subscribers.size === 1) {
    player.onProgressChanged.add(sync);
    player.onStateChanged.add(sync);
    document.addEventListener('visibilitychange', sync);
    reducedMotion.addEventListener('change', sync);
    // created() runs before the first paint has read the component props.
    queueMicrotask(sync);
  }
  return () => {
    subscribers.delete(update);
    if (subscribers.size) return;
    player.onProgressChanged.remove(sync);
    player.onStateChanged.remove(sync);
    document.removeEventListener('visibilitychange', sync);
    reducedMotion.removeEventListener('change', sync);
    cancelAnimationFrame(raf);
    raf = 0;
  };
}

export function progressKey(pixels: number, labels = true) {
  const time = player.currentTime || 0;
  const d = player.duration || 0;
  const pixel = d > 0 ? Math.round((time / d) * pixels) : 0;
  return labels
    ? `${pixel}:${Math.floor(time)}:${Math.floor(d)}`
    : String(pixel);
}
