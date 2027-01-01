import { Element, useElement, type ElementConfig } from "motmot/core";
import type { Box } from "./Stage";
import { stage } from "./Stage";
import { Frame } from "./Frame";
import { regions } from "./Inspector";
import { motion } from "./Motion";
import { watchClock, progressKey } from "./PlaybackClock";

export type ModuleProps = Box;

const usedKeys = new WeakMap<Element, Set<string>>();

export function alignBox(
  x: number,
  y: number,
  w: number,
  h: number,
  pr: number = 1,
): Box {
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(w) ||
    !Number.isFinite(h)
  )
    return { x, y, w, h };
  const left = Math.floor(x * pr + 1e-6);
  const top = Math.floor(y * pr + 1e-6);
  const right = Math.ceil((x + w) * pr - 1e-6);
  const bottom = Math.ceil((y + h) * pr - 1e-6);
  return {
    x: left / pr,
    y: top / pr,
    w: Math.max(0, (right - left) / pr),
    h: Math.max(0, (bottom - top) / pr),
  };
}

export function placeChild<P extends ModuleProps>(
  owner: Element & { boxData: Box },
  type: new (config: ElementConfig) => Element<P>,
  key: string,
  rawBox: Box,
  props: Omit<P, keyof ModuleProps>,
): Box {
  const pr = owner.PR;
  const box = alignBox(rawBox.x, rawBox.y, rawBox.w, rawBox.h, pr);
  let set = usedKeys.get(owner);
  if (!set) usedKeys.set(owner, (set = new Set()));
  set.add(key);
  const origin = owner.boxData;
  const child = useElement(type, {
    key,
    width: box.w,
    height: box.h,
    alpha: true,
  });
  const wrapped = child({
    ...props,
    x: box.x,
    y: box.y,
    w: box.w,
    h: box.h,
  } as P);
  stage.place(wrapped.element);
  const localX = (Math.round(box.x * pr) - Math.round(origin.x * pr)) / pr;
  const localY = (Math.round(box.y * pr) - Math.round(origin.y * pr)) / pr;
  wrapped.paste({
    x: localX,
    y: localY,
    replaceProps: true,
  });
  return box;
}

export function cleanupChildren(owner: Element) {
  const set = usedKeys.get(owner);
  if (!set) return;
  usedKeys.delete(owner);
  for (const key of Object.keys(owner.childMap)) {
    const child = owner.childMap[key];
    if (set.has(key) || child.disposed) continue;
    child.destroy();
    delete owner.childMap[key];
  }
}

export abstract class Module<
  P extends ModuleProps = ModuleProps,
> extends Element<P> {
  state = { tick: 0 };
  protected abstract paint(f: Frame, p: P): void;
  protected onCreate?(): void;
  protected onDestroy?(): void;
  created() {
    this.onCreate?.();
  }
  repaint = () => {
    if (!this.disposed) void this.setState({ tick: this.state.tick + 1 });
  };
  destroyed() {
    motion.releaseOwner(this);
    stage.commit(this);
    regions?.forget(this);
    this.onDestroy?.();
  }

  render() {
    return () => {
      void this.state.tick;
      const p = this.props;
      // Track every declared prop as an input of this cached element. Parents
      // pass only relevant values, so unchanged modules keep their bitmap.
      for (const key in p) void p[key as keyof P];
      let root: Element = this;
      while (root.view.parent) root = root.view.parent;
      const rootW = root.config.width;
      const rootH = root.config.height;
      const box = {
        x: p.x,
        y: p.y,
        w: this.config.width,
        h: this.config.height,
      };
      const ctx = this.context;
      ctx.save();
      try {
        ctx.resetTransform();
        ctx.scale(this.PR, this.PR);
        ctx.translate(-box.x, -box.y);
        const f = new Frame(ctx, rootW, rootH, stage.flow, this, box);
        motion.beginPaint(this);
        regions?.begin(this, box, f);
        try {
          this.paint(f, p);
        } finally {
          stage.commit(this, f);
          if (motion.finish()) stage.wake(this);
          regions?.end();
        }
        for (const key of Object.keys(this.childMap)) {
          if (f.keys.has(key)) continue;
          const child = this.childMap[key];
          if (!child.disposed) child.destroy();
          delete this.childMap[key];
        }
      } finally {
        ctx.restore();
      }
    };
  }
}

export abstract class ProgressModule<P extends ModuleProps> extends Module<P> {
  private unwatch?: () => void;
  private last = "";
  protected abstract pixels(p: P): number;
  protected abstract draw(f: Frame, p: P): void;
  protected onCreate() {
    this.unwatch = watchClock(() => {
      if (this.last !== progressKey(this.pixels(this.props) * this.PR))
        this.repaint();
    });
  }
  protected onDestroy() {
    this.unwatch?.();
  }
  protected paint(f: Frame, p: P) {
    this.last = progressKey(this.pixels(p) * this.PR);
    this.draw(f, p);
  }
}

export abstract class Container<
  P extends ModuleProps = ModuleProps,
> extends Element<P> {
  boxData: Box;
  protected abstract compose(p: P): void;
  render() {
    return () => {
      const p = this.props;
      for (const key in p) void p[key as keyof P];
      this.boxData = {
        x: p.x,
        y: p.y,
        w: this.config.width,
        h: this.config.height,
      };
      usedKeys.set(this, new Set());
      try {
        this.compose(p);
      } finally {
        cleanupChildren(this);
      }
    };
  }
}
