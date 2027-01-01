import type { Element } from "motmot/core";
import type { Frame } from "./Frame";
import type { Flow } from "./Flow";
import { motion } from "./Motion";

export type Box = { x: number; y: number; w: number; h: number };
export type Action = () => unknown;
export type Hit = Box & { action: Action; menu?: Action; inScroll: boolean };
export type Scroll = Box & { key: string; max: number; kinetic: boolean };
export type Owner = Element & { repaint(): void };
export function inside(b: Box, x: number, y: number) {
  return x >= b.x && y >= b.y && x < b.x + b.w && y < b.y + b.h;
}

// Local paints replace just their geometry. Keep placement order independent
// from paint order: e.g. hovering a list must never lift it above its menu.
class Stage {
  flow?: Flow;
  fade?: { box: Box; start: number };
  overlay?: { refreshFrame(): void };
  refreshHook?: () => void;
  private pendingRefresh = false;
  private frames = new Map<Owner, Frame>();
  private order = new WeakMap<Element, number>();
  private sequence = 0;
  private coverWatchers = new Set<Owner>();
  place(owner: Element) {
    this.order.set(owner, ++this.sequence);
  }
  watchCoverStrength(owner: Owner) {
    this.coverWatchers.add(owner);
  }
  commit(owner: Owner, frame?: Frame) {
    const previous = this.frames.get(owner);
    if (frame) this.frames.set(owner, frame);
    else {
      this.frames.delete(owner);
      this.coverWatchers.delete(owner);
    }
    if (previous?.scrolls.length || frame?.blocksScroll) {
      motion.retainScroll((key) => !!this.scrollOwner(key));
    }
    if ((previous?.addedRowStrength || 0) !== (frame?.addedRowStrength || 0))
      for (const watcher of this.coverWatchers) this.wake(watcher);
    if (
      previous?.effects.length ||
      frame?.effects.length ||
      previous?.blocksScroll ||
      frame?.blocksScroll
    )
      this.overlay?.refreshFrame();
  }
  private topAt<T extends Box>(items: (f: Frame) => T[], x: number, y: number) {
    let found: T | undefined,
      layer = -1;
    const blocking = this.blocking();
    for (const [owner, f] of this.frames) {
      if (blocking && f !== blocking) continue;
      const order = this.order.get(owner) ?? 0;
      if (order < layer) continue;
      const list = items(f);
      for (let i = list.length - 1; i >= 0; i--)
        if (inside(list[i], x, y)) {
          found = list[i];
          layer = order;
          break;
        }
    }
    return found;
  }
  private blocking() {
    let top: Frame | undefined,
      layer = -1;
    for (const [owner, f] of this.frames)
      if (f.blocksScroll && (this.order.get(owner) ?? 0) > layer) {
        top = f;
        layer = this.order.get(owner) ?? 0;
      }
    return top;
  }
  hitAt(x: number, y: number) {
    return this.topAt((f) => f.hits, x, y);
  }
  scrollAt(x: number, y: number) {
    return this.topAt((f) => f.scrolls, x, y);
  }
  ownsGesture(x: number, y: number) {
    return !!this.topAt((f) => f.ownGestures, x, y);
  }
  private scrollOwner(key: string) {
    const blocking = this.blocking();
    for (const [owner, f] of this.frames)
      if ((!blocking || f === blocking) && f.scrolls.some((s) => s.key === key))
        return owner;
  }
  scrollChanged(key: string) {
    const owner = this.scrollOwner(key);
    if (owner) this.wake(owner);
    return !!owner;
  }
  musicFrames() {
    if (this.blocking()) return [];
    return Array.from(this.frames.values())
      .filter((f) => f.effects.length)
      .sort(
        (a, b) =>
          (this.order.get(a.owner!) ?? 0) - (this.order.get(b.owner!) ?? 0),
      );
  }
  rowStrength(except?: Owner) {
    let strength = 0;
    for (const [owner, f] of this.frames)
      if (owner !== except) strength += f.addedRowStrength;
    return Math.min(1, strength);
  }
  wake(owner: Owner) {
    // Motmot merges setState calls within a frame. Defer writes made inside a
    // painter until its dependency tracking has completed.
    queueMicrotask(() => {
      if (!owner.disposed) owner.repaint();
    });
  }
  wakeAll() {
    for (const owner of this.frames.keys()) this.wake(owner);
  }
  wakeOwnersAt(x: number, y: number) {
    for (const [owner, f] of this.frames)
      if (f.hits.some((h) => inside(h, x, y))) this.wake(owner);
  }
  hoverChanged(x: number, y: number, old: { x: number; y: number }) {
    for (const [owner, f] of this.frames)
      if (f.hits.some((h) => inside(h, old.x, old.y) !== inside(h, x, y)))
        this.wake(owner);
  }
  refresh() {
    if (this.pendingRefresh) return;
    this.pendingRefresh = true;
    queueMicrotask(() => {
      this.pendingRefresh = false;
      this.refreshHook?.();
      this.overlay?.refreshFrame();
    });
  }
}
export const stage = new Stage();
