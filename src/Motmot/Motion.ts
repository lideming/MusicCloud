import type { Box, Frame } from "./Frame";

// One clock for finite UI transitions. Only retain targets used by the last
// scene, so scrolling through a long library never builds per-track state.
type Tween = {
  from: number;
  to: number;
  value: number;
  start: number;
  frame: number;
};
const clamp = (x: number, min: number, max: number) =>
  Math.max(min, Math.min(max, x));

class SceneMotion {
  private frame = 0;
  private values = new Map<string, Tween>();
  private route = "";
  private now = 0;
  enabled = false;
  running = false;
  pointer = { x: 0, y: 0 };
  trigger = { x: 0, y: 0 };
  private scroll?: {
    key: string;
    pos: number;
    target: number;
    time: number;
    speed: number;
    down: boolean;
    dragTime: number;
    tau: number;
  };

  begin(route: string, enabled: boolean, reduce: boolean) {
    this.enabled = enabled;
    this.now = performance.now();
    this.frame++;
    this.running = false;
    if (reduce || document.hidden || this.route !== route)
      this.scroll = undefined;
    this.route = route;
  }
  private panel?: {
    key: string;
    box: Box;
    origin: { x: number; y: number };
    frame: number;
  };
  // Keep the anchor captured at activation even if the pointer has moved.
  // On dismissal only the shell recedes; the old actions leave immediately.
  opening(key: string, box: Box, origin = this.trigger) {
    if (!this.enabled) return 1;
    const anchor = this.panel?.key === key ? this.panel.origin : origin;
    this.panel = { key, box, origin: anchor, frame: this.frame };
    return this.to("panel:" + key, 1, 0, 185);
  }
  finish(f: Frame) {
    if (this.scroll && !f.scrolls.some((s) => s.key === this.scroll?.key))
      this.scroll = undefined;
    if (!this.enabled) this.panel = undefined;
    if (this.panel && this.panel.frame !== this.frame) {
      const { box, origin, key } = this.panel;
      const t = this.to("panel:" + key, 0, 1, 155);
      if (!t) this.panel = undefined;
      else {
        const c = f.ctx;
        c.save();
        c.globalAlpha = 0.5 * t;
        const r = 0.62 + 0.38 * t;
        const cx = box.x + box.w / 2,
          cy = box.y + box.h / 2;
        c.translate(
          cx + (origin.x - cx) * 0.13 * (1 - t),
          cy + (origin.y - cy) * 0.13 * (1 - t),
        );
        c.scale(r, r);
        f.rect(
          -box.w / 2,
          -box.h / 2,
          box.w,
          box.h,
          14,
          key === "toast" ? "#202623" : "white",
        );
        c.restore();
      }
    }
    for (const [key, item] of this.values)
      if (item.frame !== this.frame) this.values.delete(key);
    return this.running;
  }
  // Interrupted transitions continue from the last painted position.
  to(key: string, target: number, initial = target, duration = 215) {
    if (!this.enabled) return target;
    let item = this.values.get(key);
    if (!item) {
      item = {
        from: initial,
        to: target,
        value: initial,
        start: this.now,
        frame: this.frame,
      };
      this.values.set(key, item);
    } else if (item.to !== target) {
      item.from = item.value;
      item.to = target;
      item.start = this.now;
    }
    item.frame = this.frame;
    const left = Math.max(0, 1 - (this.now - item.start) / duration);
    if (left && item.from !== target) this.running = true;
    return (item.value = target + (item.from - target) * left ** 3);
  }
  cancel(key?: string) {
    if (!key || this.scroll?.key === key) this.scroll = undefined;
  }
  gliding(key: string) {
    const s = this.scroll;
    return !!s && s.key === key && !s.down && Math.abs(s.target - s.pos) > 2;
  }
  // A single interactive scroller owns the gesture. Programmatic positioning
  // (including automatic lyric following) cancels it in Frame.scrollTo.
  move(
    key: string,
    max: number,
    current: number,
    delta: number,
    drag: boolean,
  ) {
    const time = performance.now();
    if (this.scroll?.key !== key)
      this.scroll = {
        key,
        pos: current,
        target: current,
        time: time - 16,
        speed: 0,
        down: false,
        dragTime: time,
        tau: 64,
      };
    const s = this.scroll;
    if (!drag) s.tau = 64;
    const next = (drag ? s.pos : s.target) + delta;
    s.target = clamp(next, 0, max);
    const overshoot = next - s.target;
    if (drag) {
      s.speed =
        0.38 * s.speed +
        0.62 * clamp(delta / Math.max(12, time - s.dragTime), -4, 4);
      s.down = true;
      s.dragTime = time;
      s.pos = s.target + clamp(overshoot * 0.42, -32, 32);
    } else if (overshoot) {
      s.pos += clamp(overshoot * 0.19, -24, 24);
      s.pos = clamp(s.pos, -32, max + 32);
    }
  }
  release(max: number, speed: number) {
    const s = this.scroll;
    if (!s?.down) return;
    s.down = false;
    s.time = performance.now();
    // Exponential glide: distance = release velocity × decay time. Shorten
    // both near an edge so lifting a finger never causes an acceleration.
    if (Math.abs(speed) > 0.05 && s.pos >= 0 && s.pos <= max) {
      s.target = clamp(Math.round(s.pos + speed * 240), 0, max);
      s.tau = Math.max(1, Math.abs((s.target - s.pos) / speed));
    }
  }
  sample(key: string, max: number, offset: number) {
    const s = this.scroll;
    if (!s || s.key !== key) return { offset, edge: 0, speed: 0 };
    s.target = clamp(s.target, 0, max);
    if (!s.down) {
      const dt = clamp(this.now - s.time, 0.1, 64);
      const delta = s.target - s.pos;
      const step = delta * (1 - Math.exp(-dt / s.tau));
      s.pos += step;
      s.speed = step / dt;
      if (Math.abs(delta) < 0.6) {
        this.scroll = undefined;
        return { offset: s.target, edge: 0, speed: 0 };
      }
      this.running = true;
    }
    s.time = this.now;
    const pos = Math.round(s.pos),
      base = clamp(pos, 0, max);
    return { offset: base, edge: base - pos, speed: Math.tanh(s.speed * 0.52) };
  }
}
export const motion = new SceneMotion();
