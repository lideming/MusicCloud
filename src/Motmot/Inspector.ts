import type { Element } from "motmot/core";
import type { InspectorRegion } from "motmot/inspector";
import type { Frame } from "./Frame";

// Collect geometry only while the panel is open. The scene is retained across
// animation frames, so the music overlay must not append its copies of covers.
type Region = InspectorRegion & { children?: InspectorRegion[] };

class Regions {
  items: Region[] = [];
  private scene: Frame;

  owns(event: KeyboardEvent) {
    return (
      event.target instanceof HTMLElement &&
      event.target.hasAttribute("data-motmot-inspector")
    );
  }

  begin(scene: Frame) {
    this.scene = scene;
    this.items = [];
  }

  add(name: string, x: number, y: number, w: number, h: number, part = false) {
    const clip = this.scene.clip;
    if (clip) {
      const right = Math.min(x + w, clip.x + clip.w);
      const bottom = Math.min(y + h, clip.y + clip.h);
      x = Math.max(x, clip.x);
      y = Math.max(y, clip.y);
      w = right - x;
      h = bottom - y;
    }
    if (w <= 0 || h <= 0) return;
    // Parts are painted immediately after their row. Standalone art (for
    // example a playlist header) has no containing row and stays at the root.
    const row = this.items[this.items.length - 1];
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
    } else this.items.push({ name, x, y, width: w, height: h });
  }

  cover(frame: Frame, x: number, y: number, size: number) {
    if (frame === this.scene) this.add("Cover art", x, y, size, size, true);
  }
}

export let regions: Regions | undefined;

export async function setupInspector(root: Element, refresh: () => void) {
  const { installInspector } = await import("motmot/inspector");
  installInspector(root, {
    regions: (element) => (element === root && regions ? regions.items : []),
    onOpenChange(open) {
      regions = open ? new Regions() : undefined;
      if (open) refresh();
    },
  });
}
