import { blurUI } from "motmot-ui";
import { api } from "../API/Api";
import { user } from "../API/User";
import { router } from "../Infra/Router";
import { playerCore as player } from "../Player/PlayerCore";
import { settings } from "../Settings/Settings";
import type { Track } from "../Track/Track";
import {
  Action,
  Box,
  Frame,
  act,
  canvasPoint,
  colors as C,
  nav,
  refresh,
} from "./Frame";
import { tr } from "./Locale";
import { motion } from "./Motion";
import { regions } from "./Inspector";
import { copyTrackLink, openTrackDetails } from "./Manage";

// A different instance of the same song may have a different queue binding.
export function activateTrack(t: Track, frame?: Frame, row?: string) {
  if (player.track === t && player.isPlaying) {
    if (row) frame?.flow?.flight.selectRow(row, `song:${t.id}`);
    return nav("nowplaying");
  }
  const playing = player.playTrack(t);
  if (t.type === "video") nav("nowplaying");
  return playing;
}

export function drawTrackMore(
  f: Frame,
  t: Track,
  right: number,
  y: number,
  height: number,
) {
  regions?.add("More actions", right - 44, y, 44, height, true);
  const open = () => openTrackMenu(t);
  const hover = f.hit(right - 44, y, 44, height, open, open);
  const mid = y + height / 2;
  if (hover) f.rect(right - 39, mid - 17, 34, 34, 17, "#0000000c");
  for (let i = 0; i < 3; i++)
    f.rect(right - 30 + i * 6, mid - 2, 4, 4, 2, hover ? C.accent : C.muted);
}

type Item = { label: string; icon: string; run: Action };
function commands(t: Track) {
  const items: Item[] = [
    {
      label:
        player.track === t && player.isPlaying
          ? tr("正在播放", "Now playing", "再生中の画面へ")
          : tr("播放", "Play", "再生"),
      icon: "M7 4L20 12L7 20Z",
      run: () => activateTrack(t),
    },
  ];
  if (!(t.id > 0)) return items;
  items.push(
    {
      label: tr("加到歌单", "Add to playlist", "プレイリストに追加"),
      icon: "M4 6H20M4 12H13M4 18H10M18 11V19M14 15H22",
      run: () => openTrackDetails(t, "pick"),
    },
    {
      label: tr("歌曲详情", "Track details", "曲の詳細"),
      icon: "M12 2A10 10 0 1 0 12 22A10 10 0 1 0 12 2M12 11V17M12 7V7.5",
      run: () => openTrackDetails(t),
    },
  );
  if (user.isAdmin || user.serverOptions?.trackCommentsEnabled !== false)
    items.push({
      label: tr("评论", "Comments", "コメント"),
      icon: "M3 5H21V17H10L5 21V17H3ZM7 9H17M7 13H13",
      run: () => nav("track-comments", t.id),
    });
  if (t.visibility === 1)
    items.push({
      label: tr("复制公开链接", "Copy public link", "公開リンクをコピー"),
      icon: "M9 8H20V20H9ZM4 16V4H15V7",
      run: () => copyTrackLink(t, "public"),
    });
  if (settings.showDownloadOptions && t.url)
    items.push({
      label: tr("下载", "Download", "ダウンロード"),
      icon: "M12 3V15M6 10L12 16L18 10M4 20H20",
      run: () => openTrackDetails(t, "download"),
    });
  if (t.picurl)
    items.push({
      label: tr("查看封面", "View cover", "カバーを表示"),
      icon: "M4 5H20V19H4ZM4 15L9 11L14 16L17 13L20 16M15.5 9.5A1.2 1.2 0 1 0 15.5 9.6",
      run: () => window.open(api.processUrl(t.picurl!), "_blank", "noopener"),
    });
  if (t.canEdit)
    items.push({
      label: tr("编辑歌词", "Edit lyrics", "歌詞を編集"),
      icon: "M4 20L5 15L16 4L20 8L9 15L4 20ZM14 6L18 10",
      run: () => nav("editlyrics", t.id),
    });
  return items;
}

type Menu = {
  track: Track;
  items: Item[];
  index: number;
  panel: Box;
  cells: Box[];
  columns: number;
};
let menu: Menu | undefined;
let menuRepaint: (() => void) | undefined;
export function setTrackMenuRepaint(repaint?: () => void) {
  menuRepaint = repaint;
}
let canvas: HTMLCanvasElement;
let anchor = { x: 0, y: 0 };
function close() {
  if (!menu) return;
  menu = undefined;
  canvas.style.cursor = "";
  refresh();
}

export function openTrackMenu(t: Track) {
  blurUI(canvas);
  menu = {
    track: t,
    items: commands(t),
    index: -1,
    panel: { x: 0, y: 0, w: 0, h: 0 },
    cells: [],
    columns: 1,
  };
  refresh();
}

function choose(i: number) {
  const item = menu?.items[i];
  close();
  if (item) act(item.run);
}

function hit(m: Menu, e: MouseEvent) {
  const { x, y } = canvasPoint(e);
  const inside = (b: Box) =>
    x >= b.x && y >= b.y && x < b.x + b.w && y < b.y + b.h;
  if (
    !inside(m.panel) ||
    (x >= m.panel.x + m.panel.w - 48 && y < m.panel.y + 55)
  )
    return -2;
  return m.cells.findIndex(inside);
}
function consume(e: Event) {
  e.stopImmediatePropagation();
  if (e.cancelable) e.preventDefault();
}

export function setupTrackActions(surface: HTMLCanvasElement): void {
  canvas = surface;
  router.onNavCompleted.add(close);
  user.onSwitchedUser.add(close);
  window.addEventListener("popstate", close);
  window.addEventListener("resize", close);
  window.addEventListener("blur", close);
  // Capture before Frame hits and Motmot child controls. Keep ownership of a
  // menu gesture through the compatibility click, even after its action navigates.
  let pressed: number | undefined;
  canvas.addEventListener(
    "pointerdown",
    (e) => {
      pressed = undefined;
      if (!menu) return;
      consume(e);
      pressed = hit(menu, e);
    },
    true,
  );
  canvas.addEventListener(
    "pointerup",
    (e) => {
      if (!menu && pressed === undefined) {
        anchor = canvasPoint(e);
        return;
      }
      consume(e);
      // A long press opens the menu before release, without a press on an item.
      if (!menu || pressed === undefined) return;
      const cell = hit(menu, e);
      if (cell !== pressed) return;
      if (cell === -2) close();
      else if (cell >= 0 && e.button === 0) choose(cell);
    },
    true,
  );
  for (const name of ["click", "contextmenu"] as const) {
    canvas.addEventListener(
      name,
      (e) => {
        if (menu || pressed !== undefined) consume(e);
        else anchor = canvasPoint(e);
        if (name === "click") pressed = undefined;
      },
      true,
    );
  }
  for (const name of [
    "wheel",
    "touchstart",
    "touchmove",
    "touchend",
    "mousedown",
    "mouseup",
    "mousemove",
  ] as const) {
    canvas.addEventListener(
      name,
      (e) => {
        if (
          menu ||
          (pressed !== undefined && (name === "touchend" || name === "mouseup"))
        )
          consume(e);
      },
      { capture: true, passive: false },
    );
  }
  canvas.addEventListener(
    "pointermove",
    (e) => {
      if (!menu) return;
      consume(e);
      const i = hit(menu, e);
      canvas.style.cursor = i >= 0 ? "pointer" : "";
      if (menu.index !== i) {
        menu.index = i;
        if (menuRepaint) menuRepaint();
        else refresh();
      }
    },
    true,
  );
  document.addEventListener(
    "keydown",
    (e) => {
      if (!menu || regions?.owns(e)) return;
      if (e.altKey || e.metaKey || e.ctrlKey)
        return e.stopImmediatePropagation();
      consume(e);
      const { index, columns, items } = menu;
      const n = items.length;
      switch (e.key) {
        case "Escape":
          return close();
        case "Enter":
        case " ":
          if (!e.repeat) choose(Math.max(0, index));
          return;
        case "Home":
          menu.index = 0;
          break;
        case "End":
          menu.index = n - 1;
          break;
        case "ArrowUp":
        case "ArrowDown":
        case "ArrowLeft":
        case "ArrowRight":
        case "Tab": {
          const back =
            e.key === "ArrowUp" ||
            e.key === "ArrowLeft" ||
            (e.key === "Tab" && e.shiftKey);
          const step =
            e.key === "ArrowUp" || e.key === "ArrowDown" ? columns : 1;
          menu.index =
            index < 0
              ? back
                ? n - 1
                : 0
              : (index + (back ? -step : step) + n) % n;
          break;
        }
      }
      if (menuRepaint) menuRepaint();
      else refresh();
    },
    true,
  );
}

export function trackMenuOpen(): boolean {
  return !!menu;
}
export function trackMenuSignature(): string {
  return menu
    ? `${menu.track.id}:${menu.items.length}:${menu.index}:${menu.columns}:${Math.round(menu.panel.w)}:${Math.round(menu.panel.h)}`
    : "";
}
export function drawTrackMenu(f: Frame): void {
  if (!menu) return;
  f.suspendMotion();
  // Capture listeners own the menu until close(), including wheel and touch.
  // Keep the prior hit map usable immediately after an Escape or outside tap.
  motion.cancel();
  const { track, items, index } = menu;
  const mobile = f.mobile;
  const columns = f.w >= 480 && f.h < 88 + items.length * 38 ? 2 : 1;
  menu.columns = columns;
  const rows = Math.ceil(items.length / columns);
  const step = Math.min(mobile ? 46 : 37, (f.h - 88) / rows);
  const w = mobile ? Math.min(510, f.w - 16) : columns * 254;
  const h = 72 + step * rows;
  const x = mobile
    ? (f.w - w) / 2
    : Math.max(8, Math.min(anchor.x, f.w - w - 8));
  const y = mobile ? f.h - h - 8 : Math.max(8, Math.min(anchor.y, f.h - h - 8));
  regions?.add("Track menu", x, y, w, h);
  menu.panel = { x, y, w, h };
  const cells: Box[] = [];
  menu.cells = cells;
  const c = f.ctx;
  const remaining = 1 - motion.opening("menu", menu.panel, anchor);
  c.save();
  c.globalAlpha = 1 - remaining;
  if (mobile) f.rect(0, 0, f.w, f.h, 0, "#161b1955");
  c.translate(anchor.x, anchor.y);
  const scale = 1 - remaining * (mobile ? 0.13 : 0.22);
  c.scale(scale, scale);
  c.translate(-anchor.x, -anchor.y);
  c.save();
  c.shadowColor = "#10161530";
  c.shadowBlur = 24;
  c.shadowOffsetY = 6;
  f.rect(x, y, w, h, 16, C.line);
  c.restore();
  f.rect(x + 1, y + 1, w - 2, h - 2, 15, C.paper);
  f.cover(track, x + 14, y + 12, 36, 8);
  f.text(
    track.name || tr("未命名歌曲", "Untitled track", "無題の曲"),
    x + 61,
    y + 21,
    14,
    C.ink,
    600,
    w - 110,
  );
  f.text(
    track.artist || tr("未知艺人", "Unknown artist", "不明なアーティスト"),
    x + 61,
    y + 40,
    12,
    C.muted,
    400,
    w - 110,
  );
  f.icon("M6 6L18 18M18 6L6 18", x + w - 25, y + 30, 17, C.muted);
  f.rect(x + 14, y + 59, w - 28, 1, 0, C.line);
  const width = (w - 16) / columns;
  items.forEach((item, i) => {
    const left = x + 8 + (i % columns) * width;
    const top = y + 64 + Math.floor(i / columns) * step;
    const mid = top + step / 2;
    const selected = i === index;
    regions?.add(`Menu action ${i + 1}`, left, top, width, step, true);
    cells.push({ x: left, y: top, w: width, h: step });
    if (selected) f.rect(left, top, width, step, 9, C.tint);
    f.icon(item.icon, left + 21, mid, 17, selected ? C.accent : C.muted);
    f.text(
      item.label,
      left + 42,
      mid,
      mobile ? 15 : 14,
      selected ? C.accent : C.ink,
      500,
      width - 51,
    );
  });
  c.restore();
}
