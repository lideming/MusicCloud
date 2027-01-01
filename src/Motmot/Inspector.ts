import type { Element } from "motmot/core";
import type { InspectorRegion } from "motmot/inspector";
import type { Box, Frame } from "./Frame";

// Collect geometry only while the panel is open. Each cached component paints
// into its own private canvas, so regions are recorded per owning element in
// that element's local logical coordinates.
type Region = InspectorRegion & { children?: InspectorRegion[] };

type Target = {
  owner: Element;
  box: Box;
  frame?: Frame;
  items: Region[];
};

class Regions {
  private records = new WeakMap<Element, Region[]>();
  private current?: Target;

  owns(event: KeyboardEvent) {
    return (
      event.target instanceof HTMLElement &&
      event.target.hasAttribute("data-motmot-inspector")
    );
  }

  begin(owner: Element, box: Box, frame?: Frame) {
    this.current = { owner, box, frame, items: [] };
  }

  end() {
    const target = this.current;
    this.current = undefined;
    if (!target) return;
    if (target.items.length) this.records.set(target.owner, target.items);
    else this.records.delete(target.owner);
  }

  forget(owner: Element) {
    this.records.delete(owner);
  }

  for(owner: Element) {
    return this.records.get(owner) ?? [];
  }

  add(name: string, x: number, y: number, w: number, h: number, part = false) {
    const target = this.current;
    if (!target) return;
    const clip = target.frame?.clip;
    if (clip) {
      const right = Math.min(x + w, clip.x + clip.w);
      const bottom = Math.min(y + h, clip.y + clip.h);
      x = Math.max(x, clip.x);
      y = Math.max(y, clip.y);
      w = right - x;
      h = bottom - y;
    }
    if (w <= 0 || h <= 0) return;
    // Convert absolute scene geometry into the owning element's local space.
    x -= target.box.x;
    y -= target.box.y;
    const row = target.items[target.items.length - 1];
    if (
      part &&
      row &&
      x >= row.x &&
      y >= row.y &&
      x + w <= row.x + row.width &&
      y + h <= row.y + row.height
    ) {
      (row.children ??= []).push({
        name,
        x: x - row.x,
        y: y - row.y,
        width: w,
        height: h,
      });
    } else target.items.push({ name, x, y, width: w, height: h });
  }

  cover(frame: Frame, x: number, y: number, size: number) {
    if (frame !== this.current?.frame) return;
    this.add("Cover art", x, y, size, size, true);
  }
}

export let regions: Regions | undefined;

export async function setupInspector(
  roots: Element | Element[],
  refresh: () => void,
  repaintAll?: () => void,
) {
  const { installInspector } = await import("motmot/inspector");
  installInspector(roots, {
    regions: (element) => regions?.for(element) ?? [],
    onOpenChange(open) {
      regions = open ? new Regions() : undefined;
      if (open) {
        refresh();
        repaintAll?.();
      }
    },
  });
}
