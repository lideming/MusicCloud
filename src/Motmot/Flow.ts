import type { RhythmVisual } from "../Player/Rhythm";
import type { Frame } from "./Frame";

// Walk one half of the rounded cover by arc length, from the bottom centre
// to the top centre. Mirror the normals so the same band always meets itself.
function spectrumRim(
  c: CanvasRenderingContext2D,
  spectrum: Float32Array,
  size: number,
  radius: number,
  space: number,
  visibility: number,
  color: string,
) {
  const side = size / 2 - radius,
    corner = (radius * Math.PI) / 2;
  const half = 4 * side + 2 * corner;
  const n = spectrum.length;
  const value = (i: number) => spectrum[Math.max(0, Math.min(n - 1, i))];
  // Midpoint splines give both ends of every segment the same tangent,
  // including the seams on the top and bottom edges. Follow the same curve
  // for the diffuse halo, translucent ribbon and fine lit edge.
  let lastX = 0,
    lastY = 0,
    peak = 0;
  c.beginPath();
  for (let k = 0; k < 2 * n + 2; k++) {
    const j = k % (2 * n),
      i = j < n ? j : 2 * n - 1 - j;
    const level =
      (value(i - 2) +
        4 * value(i - 1) +
        6 * spectrum[i] +
        4 * value(i + 1) +
        value(i + 2)) /
      16;
    peak = Math.max(peak, level);
    const d = ((i + 0.5) * half) / n;
    let x: number, y: number, nx: number, ny: number;
    if (d < side) {
      x = d;
      y = size / 2;
      nx = 0;
      ny = 1;
    } else if (d < side + corner) {
      const a = (d - side) / radius;
      nx = Math.sin(a);
      ny = Math.cos(a);
      x = side + radius * nx;
      y = side + radius * ny;
    } else if (d < 3 * side + corner) {
      nx = 1;
      ny = 0;
      x = size / 2;
      y = 2 * side + corner - d;
    } else if (d < 3 * side + 2 * corner) {
      const a = (d - 3 * side - corner) / radius;
      nx = Math.cos(a);
      ny = -Math.sin(a);
      x = side + radius * nx;
      y = -side + radius * ny;
    } else {
      x = half - d;
      y = -size / 2;
      nx = 0;
      ny = -1;
    }
    const shift = 1.15 + space * Math.sqrt(level) * 0.94;
    const px = (x + nx * shift) * (j < n ? 1 : -1),
      py = y + ny * shift;
    const mx = (px + lastX) / 2,
      my = (py + lastY) / 2;
    if (k === 1) c.moveTo(mx, my);
    if (k > 1) c.quadraticCurveTo(lastX, lastY, mx, my);
    lastX = px;
    lastY = py;
  }
  c.closePath();
  const light = visibility * (1 - Math.exp(-peak * 3));
  c.strokeStyle = color;
  c.globalAlpha = light * 0.19;
  c.lineWidth = 8;
  c.stroke();
  c.globalAlpha = light * 0.78;
  c.lineWidth = 3.5;
  c.stroke();
  c.strokeStyle = "#fff9ed";
  c.globalAlpha = light * 0.86;
  c.lineWidth = 1.25;
  c.stroke();
}

// Stagger two outward fronts so a quiet beat never reverses a wave or resets
// the radius. Opacity follows the music and falls to zero at both endpoints.
function waves(
  f: Frame,
  m: RhythmVisual,
  x: number,
  y: number,
  size: number,
  radius: number,
  reach: number,
  clearance: number,
  strength: number,
  color: string,
) {
  const c = f.ctx;
  const intensity = Math.min(
    1,
    m.ambient * 0.52 + m.pulse * 0.72 + m.pulse ** 2 * 0.25,
  );
  c.strokeStyle = color;
  for (const offset of [0, 0.5]) {
    const p = (m.phase + offset) % 1;
    const dist = 1 + clearance + (reach - clearance) * p;
    const alpha = intensity * Math.sin(Math.PI * p) ** 2;
    c.beginPath();
    c.roundRect(
      x - dist,
      y - dist,
      size + dist * 2,
      size + dist * 2,
      radius + dist,
    );
    c.globalAlpha = alpha * 0.42 * strength;
    c.lineWidth = Math.min(11, reach);
    c.stroke();
    const detail = m.bands[3] * 0.24 + m.bands[4] * 0.48;
    c.globalAlpha =
      strength * Math.min(1, alpha + detail * Math.sin(Math.PI * p) ** 2);
    c.lineWidth = 1.25 + intensity * 2;
    c.stroke();
  }
}

export type Cover = {
  art: Parameters<Frame["cover"]>[0];
  x: number;
  y: number;
  size: number;
  radius: number;
  reach: number;
  zoom: number;
  strength: number;
};

// The travelling and settled versions share a single geometry and phase. The
// static scene already owns the base art except while a flight is in progress.
export function paintCover(
  f: Frame,
  cover: Cover,
  m: RhythmVisual | null,
  color: string,
  flying: boolean,
) {
  const { art, x, y, size, radius, reach, zoom, strength } = cover;
  const pulse = m ? m.pulse * strength : 0;
  const scale = 1 + (pulse + pulse ** 2 * 0.5) * zoom;
  if (flying || scale > 1) {
    const c = f.ctx;
    c.save();
    c.translate(x + size / 2, y + size / 2);
    c.scale(scale, scale);
    c.translate(-x - size / 2, -y - size / 2);
    f.cover(art, x, y, size, radius);
    c.restore();
  }
  if (!strength || !m) return;
  // Fade the contour away as the artwork shrinks to a mini player. Keep
  // the two fronts outside it without changing their one-way phase.
  const visibility = m.spectrum.length
    ? Math.min(1, Math.max(0, (size - 72) / 150))
    : 0;
  const clearance = reach * 0.62 * visibility;
  if (visibility) {
    const c = f.ctx;
    c.save();
    c.translate(x + size / 2, y + size / 2);
    c.scale(scale, scale);
    spectrumRim(
      c,
      m.spectrum,
      size,
      radius,
      Math.max(0, clearance - ((scale - 1) * size) / 2 - 1),
      visibility * strength,
      color,
    );
    c.restore();
  }
  waves(f, m, x, y, size, radius, reach, clearance, strength, color);
}

type Art = Cover["art"];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const flightMs = 380;

// Use the very same pixels the cover renderer already loaded. Keep just the
// palette for each live image, including a negative result for a tainted image.
const colors = new WeakMap<HTMLImageElement, number | null>();
function sample(image: HTMLImageElement) {
  if (colors.has(image)) return colors.get(image);
  let hue: number | null = null;
  try {
    const chip = document.createElement("canvas");
    chip.width = chip.height = 14;
    const c = chip.getContext("2d", { willReadFrequently: true })!;
    c.drawImage(image, 0, 0, 14, 14);
    const pixels = c.getImageData(0, 0, 14, 14).data;
    let x = 0,
      y = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      const [r, g, b, a] = pixels.subarray(i, i + 4);
      const weight = a * (Math.max(r, g, b) - Math.min(r, g, b));
      x += (2 * r - g - b) * weight;
      y += Math.sqrt(3) * (g - b) * weight;
    }
    if (Math.hypot(x, y) > 2e6)
      hue = Math.round((Math.atan2(y, x) * 180) / Math.PI);
  } catch {
    // A remote album can still be shown even if its pixels cannot be read.
  }
  colors.set(image, hue);
  return hue;
}

// The scene gives the two endpoints their real, scroll-adjusted coordinates.
// Only the cover travels. The destination keeps its ordinary hit area throughout.
export class CoverFlight {
  private anchors = new Map<string, Cover>();
  private previous?: Map<string, Cover>;
  private route = "";
  private width = 0;
  private height = 0;
  private flight?: { key: string; from: Cover; start: number };
  private row?: { route: string; key: string; song: string };

  // A clicked row and the persistent bar are two different sources for one
  // song. Link only this direct route pair, never a later visit to the list.
  selectRow(key: string, song: string) {
    if (this.anchors.has(key)) this.row = { route: this.route, key, song };
  }

  begin(route: string, w: number, h: number, animate: boolean) {
    const now = performance.now();
    if (!animate || w !== this.width || h !== this.height) {
      this.previous = this.flight = this.row = undefined;
    } else if (route !== this.route) {
      if (this.flight) {
        const current = this.position(now);
        if (current) this.anchors.set(this.flight.key, current);
        this.flight = undefined;
      }
      this.previous = this.anchors;
      if (this.row) {
        const { route: origin, key, song } = this.row;
        if (
          route === "nowplaying" &&
          this.route === origin &&
          this.previous.has(key)
        ) {
          this.previous.set(song, this.previous.get(key)!);
        } else {
          // Content lays out before the bar: only a matching, visible row
          // claims the return flight. Otherwise the bar is the fallback.
          const hero = this.previous.get(song);
          if (this.route === "nowplaying" && route === origin && hero)
            this.previous.set(key, hero);
          this.row = undefined;
        }
      }
    } else this.previous = undefined;
    this.route = route;
    this.width = w;
    this.height = h;
    this.anchors = new Map();
  }

  place(key: string, dest: Cover) {
    this.anchors.set(key, dest);
    const source = this.previous?.get(key);
    // The mini player is present on several routes; only transfer it to/from
    // a hero. Never move an unchanged bar while navigating the library.
    if (source && source.size !== dest.size) {
      this.flight = { key, from: source, start: performance.now() };
      this.previous = undefined;
    }
    return this.flight?.key === key;
  }

  origin(song: string) {
    return this.anchors.get(song);
  }

  position(now: number) {
    const flight = this.flight;
    if (!flight) return;
    const to = this.anchors.get(flight.key);
    if (!to) return;
    const from = flight.from;
    const t = Math.min(1, (now - flight.start) / flightMs);
    const u = 1 - (1 - t) ** 3 * (1 + 2 * t);
    const lift =
      Math.sin(Math.PI * u) *
      Math.min(34, Math.hypot(from.x - to.x, from.y - to.y) * 0.09);
    return {
      art: u < 0.5 ? from.art : to.art,
      x: mix(from.x, to.x, u) + lift,
      y: mix(from.y, to.y, u) - lift,
      size: mix(from.size, to.size, u),
      radius: mix(from.radius, to.radius, u),
      reach: mix(from.reach, to.reach, u),
      zoom: mix(from.zoom, to.zoom, u),
      strength: mix(from.strength, to.strength, u),
    };
  }

  draw(
    f: Frame,
    now: number,
    visual: RhythmVisual | null,
    ring: string,
    refresh: () => void,
  ) {
    if (!this.flight) return false;
    const pos = this.position(now);
    const done = now - this.flight.start >= flightMs;
    if (!pos || done) this.flight = undefined;
    if (!pos) return false;
    // Keep painting the last pose until the static layer takes ownership again.
    paintCover(f, pos, visual, ring, true);
    if (done) refresh();
    return !done;
  }

  settle(f: Frame) {
    const to = this.flight && this.anchors.get(this.flight.key);
    if (to) f.cover(to.art, to.x, to.y, to.size, to.radius);
    this.flight = this.previous = undefined;
  }
}

// A single small wallpaper sits beneath Motmot's transparent scene. It never
// receives input and advances on the same paint clock as the audio controls.
export class Flow {
  private surface = document.createElement("canvas");
  private ctx = this.surface.getContext("2d")!;
  private outgoing = document.createElement("canvas");
  private updated = 0;
  private change = 0;
  private time = 0;
  private song = "";
  private hue = 24;
  private origin?: { x: number; y: number };
  private dirty = true;
  private playing = false;
  readonly flight = new CoverFlight();
  // A short time-indexed history lets a real accent reach the next visible
  // surface later. It runs on the audio paint clock, independently of FPS.
  private times = new Float64Array(80);
  private light = new Float32Array(80);
  private head = 0;
  private count = 0;
  private source?: { x: number; y: number };
  propagate(now: number, m: RhythmVisual | null, f: Frame) {
    const travel = this.flight.position(now);
    this.source = travel?.strength
      ? { x: travel.x + travel.size / 2, y: travel.y + travel.size / 2 }
      : f.lightSource;
    if (!m || !this.source) {
      this.count = 0;
      return;
    }
    this.head = (this.head + 1) % this.light.length;
    this.count = Math.min(this.count + 1, this.light.length);
    this.times[this.head] = now;
    this.light[this.head] =
      m.pulse ** 2 * 0.84 + m.bands[2] * 0.12 + m.bands[4] * 0.04;
  }
  reflectedAt(x: number, y: number) {
    if (!this.source || !this.count) return 0;
    const d = Math.hypot(x - this.source.x, y - this.source.y);
    const time = this.times[this.head] - Math.min(440, d * 0.48);
    for (let n = 0; n < this.count; n++) {
      const i = (this.head + this.light.length - n) % this.light.length;
      if (this.times[i] <= time) return this.light[i] / (1 + d * 0.0013);
    }
    return 0;
  }

  constructor(private host: HTMLCanvasElement) {
    this.surface.id = "music-flow";
    this.surface.setAttribute("aria-hidden", "true");
    Object.assign(this.surface.style, {
      position: "fixed",
      pointerEvents: "none",
    });
    this.host.before(this.surface);
  }

  get ring() {
    return `hsl(${this.hue},80%,50%)`;
  }

  layout(
    f: Frame,
    route: string,
    track: Art,
    img: HTMLImageElement | null,
    animate: boolean,
  ) {
    this.flight.begin(route, f.w, f.h, animate);
    const canvas = this.surface;
    if (!route) {
      canvas.hidden = true;
      this.song = "";
      this.time = this.change = 0;
      return;
    }
    const rect = this.host.getBoundingClientRect();
    canvas.hidden = false;
    const { left, top, width, height } = rect;
    Object.assign(canvas.style, {
      left: `${left}px`,
      top: `${top}px`,
      width: `${width}px`,
      height: `${height}px`,
    });
    const scale = 320 / Math.max(1, width, height);
    const w = Math.max(1, Math.round(width * scale)),
      h = Math.max(1, Math.round(height * scale));
    if (w !== canvas.width || h !== canvas.height) {
      canvas.width = w;
      canvas.height = h;
      this.dirty = true;
    }
    // A generated placeholder is the same hue as the fallback art in Frame.
    const hue =
      (img && sample(img)) ?? (track ? ((track.id || 4) * 69 + 18) % 360 : 24);
    const song = track ? `song:${track.id}` : "";
    if (this.dirty || !animate || !song) {
      this.dirty ||= !!this.change;
      this.change = 0;
    } else if (song !== this.song || hue !== this.hue) {
      // Snapshot the visible blend, so even a second skip starts from what
      // was actually on the screen instead of flashing a previous color.
      this.outgoing.width = w;
      this.outgoing.height = h;
      this.outgoing.getContext("2d")!.drawImage(canvas, 0, 0);
      this.change = performance.now();
      this.origin = undefined;
    }
    this.dirty ||= this.song !== song || this.hue !== hue;
    this.hue = hue;
    this.song = song;
  }

  paint(now: number, visual: RhythmVisual | null) {
    if (this.surface.hidden) return false;
    const active = !!visual;
    const elapsed = now - this.updated;
    if (
      !this.dirty &&
      active === this.playing &&
      ((!this.change && !active) || elapsed < 31)
    )
      return !!this.change;
    this.dirty = false;
    this.playing = active;
    this.updated = now;
    const c = this.ctx,
      { width: w, height: h } = this.surface;
    const amp = visual?.ambient ?? 0;
    const warmth = visual?.bands[1] ?? 0;
    const mid = visual?.bands[2] ?? 0;
    if (active)
      this.time +=
        Math.min(64, elapsed) * (0.00047 + amp * 0.00042 + mid * 0.00086);
    const t = this.time;
    const intensity = this.song ? 0.91 : 0.42;
    const ink = this.hue;
    c.fillStyle = "#fcfaf6";
    c.fillRect(0, 0, w, h);
    const wash = (
      x: number,
      y: number,
      r: number,
      hue: number,
      opacity: number,
    ) => {
      const radius = r * Math.hypot(w, h);
      const g = c.createRadialGradient(x * w, y * h, 0, x * w, y * h, radius);
      const dye = (a: number) =>
        `hsla(${hue},88%,68%,${a * opacity * intensity})`;
      g.addColorStop(0, dye(1));
      g.addColorStop(0.46, dye(0.63));
      g.addColorStop(1, dye(0));
      c.fillStyle = g;
      c.fillRect(0, 0, w, h);
    };
    wash(
      0.13 + 0.25 * Math.sin(t),
      0.13 + 0.19 * Math.sin(1.41 * t),
      0.39 + warmth * 0.14 + amp * 0.055,
      ink,
      0.42 + amp * 0.12,
    );
    wash(
      0.79 + 0.18 * Math.cos(1.21 * t) - 0.15 * mid,
      0.69 + 0.27 * Math.sin(t + 0.5),
      0.42 + amp * 0.1,
      ink - 38,
      0.37 + amp * 0.11,
    );
    wash(
      0.62 + 0.23 * Math.sin(0.9 * t + 0.4),
      0.2 + 0.24 * Math.cos(0.87 * t),
      0.34 + mid * 0.15,
      ink + 46 + 16 * warmth,
      0.28 + mid * 0.14,
    );
    wash(
      0.22 + 0.19 * Math.cos(0.85 * t),
      0.92 + 0.15 * Math.sin(0.92 * t),
      0.33 + amp * 0.1,
      ink + 14,
      0.38,
    );
    if (visual) {
      // A more local, outward wash responds on the faster envelope. Start
      // and end transparent so wrapping the one-way phase cannot flash.
      const { pulse, phase } = visual;
      wash(
        0.38 + 0.18 * Math.sin(t),
        0.48 + 0.17 * Math.cos(t),
        0.08 + phase * 0.44,
        ink,
        0.28 * pulse * pulse * Math.sin(phase * Math.PI) ** 2,
      );
    }
    if (this.change) {
      const progress = Math.min(1, (now - this.change) / 930);
      if (!this.origin) {
        const cover = this.flight.origin(this.song);
        this.origin = cover
          ? {
              x:
                ((cover.x + cover.size / 2) * w) /
                Math.max(1, this.host.clientWidth),
              y:
                ((cover.y + cover.size / 2) * h) /
                Math.max(1, this.host.clientHeight),
            }
          : { x: w / 2, y: h / 2 };
      }
      const radius = Math.hypot(w, h);
      const { x, y } = this.origin;
      const edge = radius * (1.44 * progress - 0.44);
      const g = c.createRadialGradient(
        x,
        y,
        Math.max(0, edge),
        x,
        y,
        Math.max(0.01, edge + radius * 0.44),
      );
      g.addColorStop(0, `rgba(0,0,0,${Math.min(1, progress * 3.3)})`);
      g.addColorStop(1, "#0000");
      c.globalCompositeOperation = "destination-in";
      c.fillStyle = g;
      c.fillRect(0, 0, w, h);
      c.globalCompositeOperation = "destination-over";
      c.drawImage(this.outgoing, 0, 0);
      c.globalCompositeOperation = "source-over";
      if (progress >= 1) this.change = 0;
    }
    return !!this.change;
  }
}
