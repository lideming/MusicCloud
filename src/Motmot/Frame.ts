import { clientPoint, Element, useElement, ElementConfig } from "motmot/core";
import {
  Button,
  Input,
  Textarea,
  Slider,
  InputProps,
  Switch,
  Theme,
  blurUI,
} from "motmot-ui";
import { router } from "../Infra/Router";
import { Toast } from "../Infra/viewlib";
import { api } from "../API/Api";
import { Track } from "../Track/Track";
import { playerCore as player } from "../Player/PlayerCore";
import { playerFX } from "../Player/PlayerFX";
import { getRhythmVisual, RhythmVisual, rhythmEnabled } from "../Player/Rhythm";
import { regions, setupInspector } from "./Inspector";
import { Flow } from "./Flow";
import { motion } from "./Motion";
import { setCanvasLang } from "./Locale";
import { user } from "../API/User";

export type Action = () => unknown;
export type Box = { x: number; y: number; w: number; h: number };
export type Page = (f: Frame, b: Box) => void;
export const colors = {
  bg: "#fcfaf6",
  paper: "#ffffff",
  ink: "#222320",
  muted: "#73746f",
  faint: "#969790",
  line: "#e8e6df",
  soft: "#f1efe9",
  accent: "#c94726",
  tint: "#f9e5da",
  dark: "#202623",
};
const theme: Theme = {
  accent: colors.accent,
  hover: "#ad3a1b",
  surface: colors.paper,
  text: colors.ink,
  muted: colors.muted,
  border: "#dcdad2",
  soft: colors.soft,
  font: "500 14pr Arial, sans-serif",
};
export const clock = (sec = 0) =>
  isFinite(sec)
    ? `${Math.floor(sec / 60)}:${("0" + Math.floor(sec % 60)).slice(-2)}`
    : "–:––";
export const nav = (...path: (string | number)[]) =>
  router.nav(path.map(String));
export const path = () => router.current || [];
let root: Element;
export function canvasPoint(event: MouseEvent) {
  return clientPoint(root, event);
}
let pending = false;
let revision = 0;
export function refresh() {
  if (!root || pending) return;
  pending = true;
  // Motmot schedules the animation frame. Coalesce mutations only until the
  // current paint or event handler completes, avoiding a second frame of lag.
  queueMicrotask(() => {
    pending = false;
    root.setState({ frame: ++revision });
  });
}
let message = "",
  timer = 0,
  messageAction: Action | null = null;
export function notify(text: unknown, timeout = 3600, action?: Action) {
  const raw = text instanceof Error ? text.message : String(text ?? "");
  message = raw.replace(/\s+/g, " ").trim();
  messageAction = action || null;
  clearTimeout(timer);
  timer = 0;
  if (!message) {
    refresh();
    return;
  }
  timer = window.setTimeout(
    () => {
      message = "";
      messageAction = null;
      timer = 0;
      refresh();
    },
    Math.max(1200, timeout),
  );
  refresh();
}
export function installToastBridge() {
  const makeToast = (text: unknown, timeout?: number) => {
    const listeners: Action[] = [];
    const fire: Action = () => {
      for (const fn of listeners) fn();
    };
    const ms = timeout || 3600;
    const t: any = {
      text: text ?? "",
      shown: true,
      onActive: {
        add(fn: Action) {
          listeners.push(fn);
          return fn;
        },
        remove(fn: Action) {
          const i = listeners.indexOf(fn);
          if (i >= 0) listeners.splice(i, 1);
        },
      },
      close() {
        this.shown = false;
      },
      show(duration?: number) {
        this.shown = true;
        notify(this.text, duration || ms, fire);
      },
      updateWith(v: any) {
        if (v && "text" in v) this.text = v.text;
        return this;
      },
      toggleClass() {},
    };
    notify(t.text, ms, fire);
    return t;
  };
  const proto: any = Toast.prototype;
  proto.show = function (timeout?: number) {
    this.shown = true;
    notify(this.text, timeout || 3600);
    return this;
  };
  proto.close = function () {
    this.shown = false;
  };
  proto.updateWith = function (v: any) {
    if (v && "text" in v) this.text = v.text;
    return this;
  };
  (Toast as any).show = makeToast;
}
export function act(action: Action) {
  try {
    Promise.resolve(action()).catch(notify).finally(refresh);
  } catch (e) {
    notify(e);
  }
  refresh();
}
export function toggle() {
  if (player.isPlaying) player.pause();
  else if (player.track) return player.play();
}
const images = new Map<string, HTMLImageElement>();
export function image(url: string) {
  let img = images.get(url);
  if (!img) {
    img = new Image();
    img.onload = refresh;
    img.src = api.processUrl(url);
    if (images.size >= 150) images.delete(images.keys().next().value);
  } else images.delete(url);
  images.set(url, img);
  return img.complete && img.naturalWidth ? img : null;
}
const offsets = new Map<string, number>();
export function scrollTo(key: string, offset = 0) {
  motion.cancel(key);
  offsets.set(key, offset);
  refresh();
}
type Hit = Box & { action: Action; menu?: Action; inScroll: boolean };
type Scroll = Box & { key: string; max: number; kinetic: boolean };
function inside(b: Box, x: number, y: number) {
  return x >= b.x && y >= b.y && x < b.x + b.w && y < b.y + b.h;
}
let mx = -1,
  my = -1;
let press: { x: number; y: number; route: string } | undefined;
type MusicDraw = (f: Frame, visual: RhythmVisual) => void;
export const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const emptySpectrum = new Float32Array(0);
export class Frame {
  // These decorations are drawn over the cached scene without changing hits,
  // child controls or the current scroll layout. Capture each scroll clip here.
  effects: { draw: MusicDraw; clip?: Box }[] = [];
  needWaveform = false;
  rowStrength = 0;
  lightSource?: { x: number; y: number; strength: number };
  pressed(cx: number, cy: number, radius: number) {
    return (
      press &&
      press.route === router.currentStr &&
      Math.abs(press.x - cx) < radius &&
      Math.abs(press.y - cy) < radius
    );
  }
  suspendMotion() {
    this.effects.length = 0;
    this.flow?.flight.settle(this);
  }
  effect(draw: MusicDraw) {
    this.effects.push({ draw, clip: this.clip });
  }
  hits: Hit[] = [];
  scrolls: Scroll[] = [];
  ownGestures: Box[] = [];
  keys = new Set<string>();
  clip?: Box;
  mobile: boolean;
  constructor(
    readonly ctx: CanvasRenderingContext2D,
    readonly w: number,
    readonly h: number,
    readonly flow?: Flow,
  ) {
    this.mobile = w < 760;
  }
  rect(
    x: number,
    y: number,
    w: number,
    h: number,
    r: number,
    fill: string | CanvasGradient,
  ) {
    if (w <= 0 || h <= 0) return;
    const c = this.ctx;
    c.fillStyle = fill;
    c.beginPath();
    c.roundRect(x, y, w, h, r);
    c.fill();
  }
  text(
    value: unknown,
    x: number,
    y: number,
    size = 14,
    color = colors.ink,
    weight = 400,
    max = Infinity,
    align: CanvasTextAlign = "left",
    language?: string,
  ) {
    if (max <= 0) return;
    const c = this.ctx;
    if (language) {
      c.save();
      setCanvasLang(c, language);
    }
    c.font = `${weight} ${size}px Arial, sans-serif`;
    c.textAlign = align;
    c.textBaseline = "middle";
    // On translucent surfaces, secondary text needs a darker neutral.
    if (this.flow && user.state === "logged") {
      if (color === colors.muted) color = "#5b5c59";
      else if (color === colors.faint) color = "#71736f";
    }
    c.fillStyle = color;
    let str = String(value ?? "");
    if (isFinite(max) && c.measureText(str).width > max) {
      let l = 0,
        r = str.length;
      while (l < r) {
        const i = Math.ceil((l + r) / 2);
        if (c.measureText(str.slice(0, i) + "…").width <= max) l = i;
        else r = i - 1;
      }
      str = str.slice(0, l) + "…";
    }
    c.fillText(str, x, y);
    if (language) c.restore();
  }
  icon(
    d: string,
    x: number,
    y: number,
    size = 20,
    color = colors.ink,
    fill = false,
  ) {
    const c = this.ctx;
    c.save();
    c.translate(x - size / 2, y - size / 2);
    c.scale(size / 24, size / 24);
    c.lineCap = "round";
    c.lineJoin = "round";
    c.lineWidth = 1.8;
    c.fillStyle = c.strokeStyle = color;
    const p = new Path2D(d);
    if (fill) c.fill(p);
    else c.stroke(p);
    c.restore();
  }
  cover(
    track:
      { id?: number; picurl?: string; thumburl?: string } | null | undefined,
    x: number,
    y: number,
    s: number,
    r = 8,
  ) {
    regions?.cover(this, x, y, s);
    const c = this.ctx,
      url = (s > 100 && track?.picurl) || track?.thumburl || track?.picurl;
    const img =
      (url && image(url)) ||
      (track?.thumburl && track.thumburl !== url && image(track.thumburl));
    c.save();
    c.beginPath();
    c.roundRect(x, y, s, s, r);
    c.clip();
    if (img) {
      const n = Math.min(img.naturalWidth, img.naturalHeight);
      c.drawImage(
        img,
        (img.naturalWidth - n) / 2,
        (img.naturalHeight - n) / 2,
        n,
        n,
        x,
        y,
        s,
        s,
      );
    } else {
      const hue = ((track?.id || 4) * 69) % 360,
        g = c.createLinearGradient(x, y, x + s, y + s);
      g.addColorStop(0, `hsl(${hue},40%,35%)`);
      g.addColorStop(1, `hsl(${hue + 60},72%,78%)`);
      this.rect(x, y, s, s, 0, g);
      for (let i = 0; i < 7; i++) {
        c.beginPath();
        c.arc(
          x + s * 0.88,
          y + s * 0.75,
          s * (0.19 + i * 0.085),
          0,
          Math.PI * 2,
        );
        c.strokeStyle = "#ffffff60";
        c.lineWidth = s * 0.018;
        c.stroke();
      }
    }
    c.restore();
  }
  hit(
    x: number,
    y: number,
    w: number,
    h: number,
    action: Action,
    menu?: Action,
  ) {
    if (this.clip) {
      const top = Math.max(y, this.clip.y),
        bottom = Math.min(y + h, this.clip.y + this.clip.h);
      h = bottom - top;
      y = top;
    }
    if (h <= 0) return false;
    const hit = { x, y, w, h, action, menu, inScroll: !!this.clip };
    this.hits.push(hit);
    return inside(hit, mx, my);
  }
  control<P extends object>(
    type: new (config: ElementConfig) => Element<P>,
    key: string,
    x: number,
    y: number,
    w: number,
    h: number,
    props: P,
  ) {
    if (
      w <= 0 ||
      h <= 0 ||
      (this.clip && (y + h <= this.clip.y || y >= this.clip.y + this.clip.h))
    )
      return;
    this.keys.add(key);
    const c = this.ctx;
    c.save();
    c.resetTransform();
    useElement<P>(type, { key, width: w, height: h, alpha: true })(props).paste(
      { x, y, replaceProps: true, snapToPixel: true },
    );
    c.restore();
  }
  button(
    key: string,
    label: string,
    x: number,
    y: number,
    w: number,
    click: Action,
    solid = false,
    h = 38,
    disabled = false,
  ) {
    if (disabled) {
      this.rect(x, y, w, h, 8, solid ? colors.soft : theme.border);
      if (!solid) this.rect(x + 1, y + 1, w - 2, h - 2, 7, colors.paper);
      this.text(
        label,
        x + w / 2,
        y + h / 2,
        14,
        colors.muted,
        500,
        w - 16,
        "center",
      );
      return;
    }
    this.control(Button, key, x, y, w, h, {
      text: label,
      theme,
      action: () => act(click),
      variant: solid ? "solid" : "outline",
      disabled,
    });
  }
  input(
    key: string,
    x: number,
    y: number,
    w: number,
    h: number,
    props: InputProps,
    multiline = false,
  ) {
    this.ownGestures.push({ x, y, w, h });
    this.control<InputProps>(multiline ? Textarea : Input, key, x, y, w, h, {
      theme,
      ...props,
      onChange: (v) => {
        props.onChange(v);
        refresh();
      },
      onSubmit: props.onSubmit
        ? (v) => act(() => props.onSubmit!(v))
        : undefined,
    });
  }
  slider(
    key: string,
    x: number,
    y: number,
    w: number,
    value: number,
    max: number,
    change: (v: number) => void,
    step = 0.1,
  ) {
    if (key === "np:volume" || key === "volume") {
      const trail = motion.to("feedback:" + key, value, undefined, 320);
      const strength = Math.min(1, Math.abs(trail - value) * 6);
      if (strength) {
        const cx = x + 10 + (w - 20) * value;
        const c = this.ctx;
        c.save();
        c.globalAlpha = strength * 0.2;
        this.rect(cx - 14, y + 1, 28, 28, 14, colors.accent);
        c.globalAlpha = strength * 0.7;
        this.rect(x + 10, y + 23, (w - 20) * value, 2, 1, colors.accent);
        c.restore();
      }
    }
    this.ownGestures.push({ x, y, w, h: 30 });
    this.control(Slider, key, x, y, w, 30, {
      theme,
      value,
      max,
      step,
      onChange: (v) => {
        change(v);
        refresh();
      },
    });
  }
  toggle(
    key: string,
    x: number,
    y: number,
    value: boolean,
    change: (v: boolean) => unknown,
  ) {
    this.control(Switch, key, x, y, 46, 28, {
      theme,
      value,
      onChange: (v) => act(() => change(v)),
    });
  }
  // Only for content painted directly onto the transparent scene above Flow.
  // Scrolls over cards or modal backdrops use scroll() to preserve the underlay.
  scrollOnFlow(
    key: string,
    b: Box,
    total: number,
    draw: (top: number) => void,
  ) {
    this.scroll(key, b, total, (top, offset) => {
      draw(top);
      const c = this.ctx;
      const depth = Math.min(22, b.h / 2);
      const fade = (edge: number, length: number, remaining: number) => {
        if (remaining <= 0) return;
        const mask = c.createLinearGradient(0, edge, 0, edge + length);
        mask.addColorStop(0, "black");
        mask.addColorStop(1, "transparent");
        c.globalCompositeOperation = "destination-out";
        c.globalAlpha = Math.min(1, remaining / depth);
        c.fillStyle = mask;
        c.fillRect(b.x, edge, b.w, length);
      };
      // The scroll clip and its saved paint state still apply here. The thumb
      // and floating controls are drawn after restore(), outside both masks.
      fade(b.y, depth, offset);
      fade(b.y + b.h, -depth, total - b.h - offset);
    });
  }
  scroll(
    key: string,
    b: Box,
    total: number,
    draw: (top: number, offset: number, speed: number) => void,
    kinetic = false,
  ) {
    const max = Math.max(0, total - b.h);
    const { offset, edge, speed } = motion.sample(
      key,
      max,
      Math.max(0, Math.min(max, offsets.get(key) || 0)),
    );
    offsets.set(key, offset);
    this.scrolls.push({ ...b, max, key, kinetic });
    const c = this.ctx;
    c.save();
    c.beginPath();
    c.rect(b.x, b.y, b.w, b.h);
    c.clip();
    this.clip = b;
    draw(b.y - offset + edge, offset, speed);
    this.clip = undefined;
    c.restore();
    if (max) {
      const h = Math.max(28, (b.h * b.h) / total);
      this.rect(
        b.x + b.w - 4,
        b.y + ((b.h - h) * offset) / max,
        3,
        h,
        2,
        "#62686048",
      );
    }
  }
  toast() {
    if (!message) return;
    this.suspendMotion();
    const w = Math.min(460, this.w - 24),
      x = (this.w - w) / 2;
    const click = () => {
      const action = messageAction;
      message = "";
      messageAction = null;
      clearTimeout(timer);
      timer = 0;
      if (action) act(action);
      else refresh();
    };
    const hover = messageAction && this.hit(x, 14, w, 42, click);
    regions?.add("Notification", x, 14, w, 42);
    const open = motion.opening("toast", { x, y: 14, w, h: 42 });
    const c = this.ctx;
    c.save();
    c.globalAlpha = open;
    c.translate(
      (motion.trigger.x - this.w / 2) * (1 - open) * 0.12,
      (motion.trigger.y - 35) * (1 - open) * 0.09,
    );
    this.rect(x, 14, w, 42, 12, hover ? colors.accent : colors.dark);
    this.text(message, this.w / 2, 35, 14, "white", 500, w - 24, "center");
    c.restore();
  }
}
export function mount(canvas: HTMLCanvasElement, paint: (f: Frame) => void) {
  let frame: Frame;
  const flow = new Flow(canvas);
  class Scene extends Element {
    render() {
      const scene = () => {
        void this.state.frame;
        const c = this.context;
        c.save();
        c.scale(this.PR, this.PR);
        frame = new Frame(c, this.config.width, this.config.height, flow);
        regions?.begin(frame);
        const logged = user.state === "logged";
        const track = logged ? player.track : null;
        const url = track?.thumburl || track?.picurl;
        const animate =
          logged &&
          rhythmEnabled() &&
          !reducedMotion.matches &&
          !document.hidden;
        motion.begin(router.currentStr, animate, reducedMotion.matches);
        flow.layout(
          frame,
          logged ? router.currentStr || "home" : "",
          track,
          url ? image(url) : null,
          animate,
        );
        if (!logged) frame.rect(0, 0, frame.w, frame.h, 0, colors.bg);
        paint(frame);
        frame.toast();
        if (motion.finish(frame)) refresh();
        c.restore();
        for (const key of Object.keys(this.childMap))
          if (!frame.keys.has(key)) {
            this.childMap[key].destroy();
            delete this.childMap[key];
          }
      };
      const music = () => {
        void this.state.frame;
        void this.state.music;
        const active =
          frame.effects.length &&
          player.track &&
          player.state === "playing" &&
          player.volume > 0 &&
          !player.audio.muted &&
          !player.audio.seeking &&
          !document.hidden &&
          !playerFX.isNativeAudioBypass;
        const visual = getRhythmVisual(
          active ? playerFX.gainNode : undefined,
          frame.needWaveform && !reducedMotion.matches,
        );
        const now = performance.now();
        const flowing = flow.paint(now, reducedMotion.matches ? null : visual);
        flow.propagate(now, reducedMotion.matches ? null : visual, frame);
        if (visual && reducedMotion.matches) {
          visual.pulse *= 0.3;
          visual.ambient *= 0.3;
          visual.spectrum = emptySpectrum;
          for (let i = 0; i < visual.bands.length; i++) visual.bands[i] *= 0.3;
        }
        const c = this.context;
        const layer = new Frame(c, frame.w, frame.h);
        c.save();
        c.scale(this.PR, this.PR);
        if (visual)
          for (const { draw, clip } of frame.effects) {
            c.save();
            if (clip) {
              c.beginPath();
              c.rect(clip.x, clip.y, clip.w, clip.h);
              c.clip();
            }
            draw(layer, visual);
            c.restore();
          }
        const moving = flow.flight.draw(layer, now, visual, flow.ring, refresh);
        c.restore();
        if (!visual && !flowing && !moving) return;
        // Motmot coalesces this with any UI update scheduled for the next frame.
        queueMicrotask(() => this.setState({ music: ++revision }));
      };
      return [scene, music];
    }
  }
  root = new Scene({ canvas, autoResize: true, direct: false, alpha: true });
  reducedMotion.addEventListener("change", refresh);
  root.init({});
  void setupInspector?.(root, refresh);
  const hitAt = (x: number, y: number) => {
    for (let i = frame.hits.length - 1; i >= 0; i--) {
      const item = frame.hits[i];
      if (inside(item, x, y)) return item;
    }
  };
  const hit = (ev: MouseEvent) => {
    const { x, y } = canvasPoint(ev);
    return hitAt(x, y);
  };
  const scroller = (ev: MouseEvent) => {
    const { x, y } = canvasPoint(ev);
    return frame.scrolls.find((b) => inside(b, x, y));
  };
  const move = (s: Scroll, delta: number, drag = false) => {
    const current = offsets.get(s.key) || 0;
    if (
      (drag ? !reducedMotion.matches : motion.enabled && s.kinetic) &&
      s.max > 0
    ) {
      motion.move(s.key, s.max, current, delta, drag);
      refresh();
    } else scrollTo(s.key, Math.max(0, Math.min(s.max, current + delta)));
  };
  canvas.addEventListener(
    "wheel",
    (e) => {
      const s = scroller(e);
      if (s) {
        e.preventDefault();
        move(s, e.deltaY * (e.deltaMode ? 28 : 1));
      }
    },
    { passive: false },
  );
  let drag: Scroll | undefined,
    down = 0,
    last = 0,
    moved = false,
    skipNextClick = false;
  const samples: { time: number; y: number }[] = [];
  const runHit = (item: Hit | undefined) => {
    if (item) {
      blurUI(canvas);
      act(item.action);
      return true;
    }
    return false;
  };
  // Motmot sliders listen for touchstart before the compatibility click. A
  // braking touch cannot start their drag, toggle a switch or activate a row.
  canvas.addEventListener(
    "touchstart",
    (e) => {
      if (skipNextClick) e.stopImmediatePropagation();
    },
    { capture: true, passive: true },
  );
  canvas.addEventListener(
    "mousedown",
    (e) => {
      if (skipNextClick) e.stopImmediatePropagation();
    },
    true,
  );
  canvas.addEventListener("pointerdown", (e) => {
    const view = scroller(e);
    // Fixed actions over a scroll (for example Back to now) still work.
    skipNextClick =
      e.pointerType === "touch" &&
      !!view &&
      motion.gliding(view.key) &&
      hit(e)?.inScroll !== false;
    if (skipNextClick) refresh();
    motion.cancel();
    motion.trigger = motion.pointer = canvasPoint(e);
    moved = false;
    samples.length = 0;
    const { x, y } = motion.pointer;
    if (
      (e.pointerType === "mouse" && e.button !== 0) ||
      frame.ownGestures.some((b) => inside(b, x, y))
    ) {
      drag = undefined;
      return;
    }
    drag = view;
    down = last = e.clientY;
    if (drag) samples.push({ time: e.timeStamp, y: e.clientY });
    if (skipNextClick) return;
    if (
      user.state === "logged" &&
      rhythmEnabled() &&
      !reducedMotion.matches &&
      hit(e)
    ) {
      const start = (press = { ...canvasPoint(e), route: router.currentStr });
      refresh();
      // Also show a short press for quick taps completed between two paints.
      setTimeout(() => {
        if (start !== press) return;
        press = undefined;
        refresh();
      }, 110);
    }
  });
  canvas.addEventListener("pointermove", (e) => {
    if (
      drag &&
      (e.buttons || e.pointerType !== "mouse") &&
      (moved || Math.abs(e.clientY - down) > 6)
    ) {
      if (e.cancelable) e.preventDefault();
      moved = true;
      const time = e.timeStamp;
      while (samples.length && time - samples[0].time > 100) samples.shift();
      samples.push({ time, y: e.clientY });
      move(drag, last - e.clientY, true);
      last = e.clientY;
      return;
    }
    if (e.pointerType === "mouse") {
      const { x, y } = (motion.pointer = canvasPoint(e));
      // A row and its trailing button can both be hovered. Only crossing a
      // boundary changes the scene; moving within it leaves the cache valid.
      const changed = frame.hits.some(
        (b) => inside(b, mx, my) !== inside(b, x, y),
      );
      mx = x;
      my = y;
      canvas.style.cursor = hitAt(mx, my) ? "pointer" : "";
      if (changed) refresh();
    }
  });
  canvas.addEventListener("pointerup", (e) => {
    if (drag && moved) {
      const first = samples[0],
        end = samples[samples.length - 1];
      let speed = 0;
      const pause = e.timeStamp - end.time;
      if (
        e.pointerType === "touch" &&
        pause < 85 &&
        end.time > first.time &&
        e.clientY >= 0 &&
        e.clientY <= window.innerHeight &&
        e.clientX >= 0 &&
        e.clientX <= window.innerWidth
      ) {
        const velocity = (first.y - end.y) / (end.time - first.time);
        speed =
          Math.min(5, Math.max(-5, velocity)) * Math.min(1, (85 - pause) / 55);
      }
      motion.release(drag.max, speed);
      refresh();
    }
    drag = undefined;
    if (e.pointerType === "touch" && !moved && !skipNextClick && runHit(hit(e)))
      skipNextClick = true;
  });
  for (const name of ["pointercancel", "pointerleave"])
    canvas.addEventListener(name, () => {
      if (drag && moved) {
        motion.cancel(drag.key);
        refresh();
      }
      drag = undefined;
      if (name === "pointerleave") {
        mx = my = -1;
        refresh();
      }
    });
  canvas.addEventListener(
    "click",
    (e) => {
      const skip = skipNextClick;
      skipNextClick = false;
      if (moved || skip) {
        e.stopImmediatePropagation();
        return;
      }
      runHit(hit(e));
    },
    true,
  );
  canvas.addEventListener("contextmenu", (e) => {
    if (skipNextClick) {
      e.preventDefault();
      return;
    }
    motion.cancel();
    const item = hit(e);
    if (item?.menu) {
      e.preventDefault();
      act(item.menu);
    }
  });
}
