import { colors as C, type Box, type Frame } from "./Frame";
import { motion } from "./Motion";
import { reflection } from "./MusicMotion";

// All coordinates are in the viewport. Animate only changes in the content
// order, so dragging never waits for a row to catch up with the pointer.
export class Carousel {
  private seen = new Set<number>();
  private entrance: number;
  constructor(
    private f: Frame,
    private key: string,
    private top: number,
    private speed: number,
  ) {
    this.entrance = 1 - motion.to(key + ":in", 1, 0, 290);
  }
  position(id: number, index: number, y: number, x = 0) {
    const slot =
      this.key + ":item:" + id + (this.seen.has(id) ? ":" + index : "");
    this.seen.add(id);
    // Keep the label and its hit target in the same lane while the order
    // changes. Swapping full-height rows would briefly put both actions under
    // the same pointer (notably when history moves the chosen song to #1).
    const settle = (delta: number) => Math.round(9 * Math.tanh(delta / 35));
    return {
      x: x + settle(motion.to(slot + ":x", x) - x),
      y: this.top + y + settle(motion.to(slot, y) - y),
    };
  }
  selection(x: number, y: number, w: number, h: number, radius: number) {
    const selected = motion.to(this.key + ":current", y - this.top);
    this.f.rect(x, this.top + Math.round(selected), w, h, radius, C.tint);
  }
  panel(
    key: string,
    box: Box,
    hover: boolean,
    active: boolean,
    radius: number,
    card = false,
  ) {
    const { x, y, w, h } = box,
      f = this.f,
      c = f.ctx;
    const view = f.clip!;
    const position = ((y + h / 2 - view.y) / view.h) * 2 - 1;
    const focus = motion.enabled ? Math.max(0, 1 - position * position) : 0;
    const lift = motion.to(key + ":hover", hover ? 1 : 0, 0, 185);
    const entry = this.entrance * (1 + Math.max(-1, position) * 0.55);
    const inset = motion.enabled
      ? Math.round((1 - focus) * 5 + entry * 6 - lift * 3)
      : 0;
    c.save();
    if (card || lift) {
      c.globalAlpha = card ? 0.7 : lift * 0.7;
      c.shadowColor = "#68281928";
      c.shadowOffsetY = 1 + lift * 4;
      c.shadowBlur = 3 + lift * 8;
      if (!active)
        f.rect(
          x + inset,
          y + 1,
          w - 2 * inset,
          h - 2,
          radius,
          card ? "#ffffffee" : "#fffdfb",
        );
    }
    if (!active && !card && motion.enabled) {
      c.globalAlpha = 0.04 + focus * 0.23;
      f.rect(x + inset, y + 1, w - 2 * inset, h - 2, radius, "#ffffff");
    }
    c.restore();
    if (lift) {
      const px = Math.max(x, Math.min(x + w, motion.pointer.x));
      const py = Math.max(y, Math.min(y + h, motion.pointer.y));
      const light = c.createRadialGradient(
        px,
        py,
        0,
        px,
        py,
        Math.min(w, 340) * lift + 1,
      );
      light.addColorStop(0, "#fffefaed");
      light.addColorStop(0.4, "#ffe5c099");
      light.addColorStop(1, "#ffede000");
      c.save();
      c.globalAlpha = lift * 0.86;
      f.rect(x + inset, y, w - 2 * inset, h, radius, light);
      c.restore();
    }
    if (!active) reflection(f, box, radius);
    // Restrict velocity parallax to artwork. Text and trailing actions keep
    // their column alignment and the artwork registers its actual hit region.
    return Math.round(
      Math.min(6, entry * 6 + this.speed * (3 + focus * 2)) - lift * 3,
    );
  }
}
