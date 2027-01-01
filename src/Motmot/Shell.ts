import { user } from "../API/User";
import { playerCore as player } from "../Player/PlayerCore";
import { library } from "./Library";
import { tr, lang } from "./Locale";
import { Frame, colors as C, clock, nav, path, toggle, image } from "./Frame";
import { regions } from "./Inspector";
import { motion } from "./Motion";
import {
  coverMotion,
  meter,
  playHalo,
  playGlyph,
  reflection,
} from "./MusicMotion";
import { trackProgress } from "./TrackProgress";
import {
  Container,
  Module,
  ProgressModule,
  placeChild,
  type ModuleProps,
} from "./Components";
import { stage } from "./Stage";

export const ICONS = {
  home: "M4 4V20M9 4V20M14 5L20 20",
  search: "M17 10A7 7 0 1 1 3 10A7 7 0 0 1 17 10M15 15L21 21",
  history: "M3 11A9 9 0 1 1 5 18M3 5V11H9M12 7V12L16 14",
  uploads: "M5 16V20H19V16M12 16V3M6 9L12 3L18 9",
  devices: "M12 16H3V4H21V8M5 20H11M15 10H21V21H15Z",
  discussion: "M3 4H21V17H10L5 21V17H3Z M8 9H16 M8 13H13",
  settings:
    "M5 21V18M5 14V3M12 21V11M12 7V3M19 21V16M19 12V3M2 16H8M9 9H15M16 14H22",
  queue: "M3 5H21M3 11H14M3 17H11M16 13L22 17L16 21Z",
  nowplaying:
    "M12 2A10 10 0 1 0 12 22A10 10 0 1 0 12 2M12 9A3 3 0 1 0 12 15A3 3 0 1 0 12 9",
  list: "M4 7H12M4 12H10M4 17H8M16 16V5L21 4M16 16A3 3 0 1 1 10 16A3 3 0 1 1 16 16",
};
type Icon = keyof typeof ICONS;
export function labels() {
  return {
    home: tr("音乐库", "Library", "ライブラリ"),
    search: tr("搜索", "Search", "検索"),
    history: tr("最近播放", "Recent", "最近再生"),
    uploads: tr("我的上传", "Uploads", "アップロード"),
    devices: tr("一起听", "Together", "一緒に聴く"),
    discussion: tr("讨论", "Talk", "トーク"),
    settings: tr("设置", "Settings", "設定"),
    queue: tr("播放队列", "Queue", "再生キュー"),
    nowplaying: tr("正在播放", "Now playing", "再生中"),
    list: tr("歌单", "Playlist", "プレイリスト"),
  };
}
export function logo(f: Frame, x: number, y: number) {
  f.rect(x, y, 36, 36, 12, C.accent);
  meter(f, x + 18, y + 18, "logo");
  f.text("MusicCloud", x + 47, y + 19, 20, C.ink, 700);
}
function sidebarAvatar(f: Frame, x: number, y: number, size: number) {
  regions?.add("Account avatar", x, y, size, size, true);
  const c = f.ctx;
  const cx = x + size / 2;
  const cy = y + size / 2;
  const url = user.info.avatar;
  const img = url ? image(url) : null;
  c.save();
  c.beginPath();
  c.arc(cx, cy, size / 2, 0, Math.PI * 2);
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
      size,
      size,
    );
  } else {
    c.fillStyle = C.dark;
    c.fillRect(x, y, size, size);
    c.fillStyle = "white";
    c.font = "600 15px Arial, sans-serif";
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillText(
      (user.info.username || "?").slice(0, 1).toUpperCase(),
      cx,
      cy + 1,
    );
  }
  c.restore();
}

export type SidebarProps = ModuleProps & {
  route: string;
  routeParam: string;
  lang: string;
  listsKey: string;
  avatarKey: string;
  userName: string;
};

export class Sidebar extends Module<SidebarProps> {
  protected paint(f: Frame, p: SidebarProps) {
    const w = p.w;
    const h = p.h;
    regions?.add("Sidebar", 0, 0, w, h);
    f.rect(p.x, p.y, w, h, 0, C.soft + "77");
    reflection(f, { x: 0, y: 0, w, h: 74 }, 0);
    logo(f, 22, 24);
    const links: Icon[] = [
      "home",
      "search",
      "nowplaying",
      "history",
      "uploads",
      "devices",
      "discussion",
    ];
    const current = p.route;
    const activeList = p.route === "list" ? Number(p.routeParam) : -1;
    const names = labels();
    function item(
      name: Icon,
      label: string,
      y: number,
      active: boolean,
      go: () => void,
    ) {
      regions?.add(`Navigation: ${name}`, 13, y, w - 26, 40, true);
      const hover = f.hit(13, y, w - 26, 40, go),
        color = active ? C.accent : C.ink;
      if (!active && hover) f.rect(13, y, w - 26, 40, 10, "#00000008");
      f.icon(ICONS[name], 35, y + 20, 19, color);
      f.text(label, 57, y + 21, 14, color, active ? 700 : 400, w - 80);
    }
    const linksH = links.length * 43,
      contentH = linksH + 57 + library.lists.length * 42;
    const selected =
      p.route === "list"
        ? library.lists.findIndex((l) => l.id === Number(p.routeParam))
        : links.indexOf(p.route as Icon);
    f.scroll(
      "sidebar",
      { x: 0, y: 79, w, h: Math.max(1, h - 144) },
      contentH,
      (top, offset) => {
        if (selected >= 0) {
          const target =
            p.route === "list" ? linksH + 51 + selected * 42 : selected * 43;
          const y = top + Math.round(motion.to("nav:sidebar", target));
          f.rect(13, y, w - 26, 40, 10, "#fffaf5");
          f.rect(13, y + 10, 3, 20, 2, C.accent);
          reflection(f, { x: 13, y, w: w - 26, h: 40 }, 10);
        }
        links.forEach((n, i) =>
          item(n, names[n], top + i * 43, n === current, () => nav(n)),
        );
        const y = top + linksH;
        f.text(
          tr("我的歌单", "Playlists", "マイプレイリスト"),
          25,
          y + 27,
          12,
          C.muted,
          600,
          w - 64,
        );
        f.icon("M5 12H19M12 5V19", w - 32, y + 27, 18);
        regions?.add("Manage playlists", w - 54, y + 5, 44, 44, true);
        f.hit(w - 54, y + 5, 44, 44, () => nav("manage"));
        const first = Math.max(0, Math.floor((offset - linksH - 51) / 42));
        const end = Math.min(
          library.lists.length,
          Math.ceil((offset + h - 144 - linksH - 51) / 42),
        );
        for (let i = first; i < end; i++) {
          const l = library.lists[i];
          item(
            "list",
            l.name,
            y + 51 + i * 42,
            p.route === "list" && activeList === l.id,
            () => nav("list", l.id),
          );
        }
      },
    );
    f.rect(16, h - 65, w - 32, 1, 0, C.line);
    regions?.add("Account settings", 12, h - 61, w - 24, 57);
    sidebarAvatar(f, 23, h - 48, 32);
    f.text(user.info.username, 65, h - 31, 14, C.ink, 600, w - 115);
    f.icon(ICONS.settings, w - 32, h - 32);
    f.hit(12, h - 61, w - 24, 57, () => nav("settings"));
  }
}

export type MobileNavProps = ModuleProps & { route: string; lang: string };
export class MobileNav extends Module<MobileNavProps> {
  protected paint(f: Frame, p: MobileNavProps) {
    const tabs: Icon[] = ["home", "search", "history", "devices", "settings"];
    const names = labels(),
      w = f.w / tabs.length,
      y = p.y;
    const route = p.route;
    const selected = tabs.indexOf((route === "list" ? "home" : route) as Icon);
    if (selected >= 0) {
      const cx = (motion.to("nav:mobile", selected) + 0.5) * w;
      f.rect(cx - 23, y + 3, 46, 30, 15, "#fff6e6ad");
      f.rect(cx - 10, y + 1, 20, 3, 2, C.accent);
    }
    tabs.forEach((n, i) => {
      const color =
        route === n || (n === "home" && route === "list") ? C.accent : C.muted;
      f.icon(ICONS[n], w * (i + 0.5), y + 18, 20, color);
      f.text(names[n], w * (i + 0.5), y + 42, 11, color, 500, w - 2, "center");
      regions?.add(`Tab: ${n}`, w * i, y, w, 59);
      f.hit(w * i, y, w, 59, () => nav(n));
    });
  }
}

export type BarProps = ModuleProps & {
  route: string;
  mobile: boolean;
  rev: number;
  imageRev: number;
  lang: string;
};

export class BarContainer extends Container<BarProps> {
  protected compose(p: BarProps) {
    const { w, y, mobile } = p;
    const grid = (v: number) => Math.round(v * this.PR) / this.PR;
    const left = grid(
      mobile
        ? Math.min(w, 73 + Math.max(40, w - 229))
        : 93 + Math.max(40, w * 0.28 - 96),
    );
    const right = mobile ? w : grid(w - (w > 900 ? 225 : 70));
    const top = mobile ? 68 : grid(54);
    const track = player.track;
    const shared = { mobile, barY: y, barW: w, trackId: track?.id ?? 0 };
    placeChild(
      this,
      BarTrack,
      "bar-track",
      { x: 0, y, w: left, h: mobile ? top : p.h },
      {
        ...shared,
        imageRev: p.imageRev,
        lang: p.lang,
        route: p.route,
        name: track?.name ?? "",
        artist: track?.artist ?? "",
      },
    );
    placeChild(
      this,
      BarControls,
      "bar-controls",
      { x: left, y, w: right - left, h: top },
      { ...shared, playing: player.isPlaying },
    );
    placeChild(
      this,
      BarProgress,
      "bar-progress",
      {
        x: mobile ? 0 : left,
        y: y + top,
        w: mobile ? w : right - left,
        h: p.h - top,
      },
      { ...shared, rev: p.rev },
    );
    if (!mobile)
      placeChild(
        this,
        BarRight,
        "bar-right",
        { x: right, y, w: w - right, h: p.h },
        { barW: w, barY: y },
      );
  }
}
type BarLayout = ModuleProps & {
  mobile: boolean;
  barY: number;
  barW: number;
  trackId: number;
};
type BarTrackProps = BarLayout & {
  imageRev: number;
  lang: string;
  route: string;
  name: string;
  artist: string;
};
export class BarTrack extends Module<BarTrackProps> {
  protected onCreate() {
    stage.watchCoverStrength(this);
  }
  protected paint(f: Frame, p: BarTrackProps) {
    const { barY, barW, mobile } = p;
    f.rect(p.x, p.y, p.w, p.h, 0, C.paper + "80");
    f.rect(p.x, barY, p.w, 1, 0, C.line);
    reflection(f, { x: 0, y: barY, w: barW, h: mobile ? 77 : 94 }, 0);
    const t = player.track;
    const cy = barY + (mobile ? 39 : 32);
    const artX = mobile ? 14 : 24,
      artY = barY + (mobile ? 14 : 18),
      artSize = mobile ? 48 : 56;
    const tx = mobile ? 73 : 93;
    const max = mobile ? Math.max(40, barW - 229) : barW * 0.28 - 96;
    regions?.add("Player bar: track", 0, barY, tx + max, mobile ? 66 : 88);
    if (
      !t ||
      !coverMotion(
        f,
        `song:${t.id}`,
        t,
        artX,
        artY,
        artSize,
        10,
        1 - f.rowStrength,
      )
    )
      f.cover(t, artX, artY, artSize, 10);
    f.text(
      t?.name || tr("选择一首歌", "Choose a song", "曲を選択"),
      tx,
      cy + (mobile ? -9 : 4),
      15,
      C.ink,
      700,
      max,
    );
    f.text(
      t?.artist || "MusicCloud",
      tx,
      cy + (mobile ? 11 : 26),
      12,
      C.muted,
      400,
      max,
    );
    f.hit(0, barY, tx + max, mobile ? 66 : 88, () => nav("nowplaying"));
  }
}

type BarControlsProps = BarLayout & { playing: boolean };
export class BarControls extends Module<BarControlsProps> {
  protected paint(f: Frame, p: BarControlsProps) {
    const { barY, barW, mobile } = p;
    f.rect(p.x, p.y, p.w, p.h, 0, C.paper + "80");
    f.rect(p.x, barY, p.w, 1, 0, C.line);
    const cy = barY + (mobile ? 39 : 32);
    const center = mobile ? barW - 81 : barW / 2;
    const t = player.track;
    function control(x: number, d: string, cb: () => unknown) {
      f.icon(d, x, cy, f.pressed(x, cy, 20) ? 18 : 21, C.ink, true);
      regions?.add(
        x < center ? "Previous track" : "Next track",
        x - 20,
        cy - 20,
        40,
        40,
      );
      f.hit(x - 20, cy - 20, 40, 40, cb);
    }
    const jump = mobile ? 43 : 60;
    if (!mobile)
      control(center - jump, "M4 4H7V20H4Z M20 4L8 12L20 20Z", () =>
        player.prev(),
      );
    else
      control(center + jump, "M17 4H20V20H17Z M4 4L16 12L4 20Z", () =>
        player.next(),
      );
    if (t) playHalo(f, center, cy);
    const r = f.pressed(center, cy, 21) ? 18 : 20;
    f.rect(center - r, cy - r, 2 * r, 2 * r, r, C.dark);
    playGlyph(f, center, cy, r, player.isPlaying, "bar");
    regions?.add("Player bar: play/pause", center - 21, cy - 21, 42, 42);
    f.hit(center - 21, cy - 21, 42, 42, () =>
      !t && library.current?.tracks.length
        ? player.playTrack(library.current.tracks[0])
        : toggle(),
    );
    if (!mobile)
      control(center + jump, "M17 4H20V20H17Z M4 4L16 12L4 20Z", () =>
        player.next(),
      );
    if (mobile) {
      const qx = center - 45;
      f.icon(ICONS.queue, qx, cy, 22);
      regions?.add("Player bar: queue", qx - 20, cy - 20, 40, 40);
      f.hit(qx - 20, cy - 20, 40, 40, () => nav("queue"));
    }
  }
}

type BarProgressProps = BarLayout & { rev: number };
export class BarProgress extends ProgressModule<BarProgressProps> {
  protected pixels(p: BarProgressProps) {
    return p.mobile ? p.w : Math.min(p.barW * 0.33, 454) - 20;
  }
  protected draw(f: Frame, p: BarProgressProps) {
    const { barY, barW, mobile } = p;
    const timeRaw = player.currentTime || 0;
    const time = isFinite(timeRaw) && timeRaw > 0 ? timeRaw : 0;
    const rawD = player.duration || 0;
    const d = isFinite(rawD) && rawD > 0 ? rawD : 0;
    f.rect(p.x, p.y, p.w, p.h, 0, C.paper + "80");
    if (mobile) {
      regions?.add("Player bar: progress", 0, barY + 73, barW, 3);
      f.rect(0, barY + 73, barW, 3, 0, C.soft);
      if (d) f.rect(0, barY + 73, (barW * time) / d, 3, 0, C.accent);
    } else {
      const center = barW / 2;
      const span = Math.min(barW * 0.33, 454);
      f.text(
        clock(time),
        center - span / 2 - 5,
        barY + 70,
        11,
        C.muted,
        400,
        48,
        "right",
      );
      f.text(clock(d), center + span / 2 + 5, barY + 70, 11, C.muted);
      trackProgress(f, "seek", center - span / 2, barY + 55, span, time, d);
    }
  }
}

type BarRightProps = ModuleProps & { barY: number; barW: number };
export class BarRight extends Module<BarRightProps> {
  protected onCreate() {
    player.onVolumeChanged.add(this.repaint);
  }
  protected onDestroy() {
    player.onVolumeChanged.remove(this.repaint);
  }
  protected paint(f: Frame, p: BarRightProps) {
    const { barY, barW } = p;
    f.rect(p.x, p.y, p.w, p.h, 0, C.paper + "80");
    f.rect(p.x, barY, p.w, 1, 0, C.line);
    if (barW > 900) {
      f.icon(
        "M3 9H7L12 5V19L7 15H3ZM16 8Q20 12 16 16M19 5Q26 12 19 19",
        barW - 206,
        barY + 47,
      );
      f.slider(
        "volume",
        barW - 191,
        barY + 32,
        98,
        player.volume,
        1,
        (v) => (player.volume = v),
        0.01,
      );
    }
    const qx = barW - 48,
      qy = barY + 47;
    f.icon(ICONS.queue, qx, qy, 22);
    regions?.add("Player bar: queue", qx - 20, qy - 20, 40, 40);
    f.hit(qx - 20, qy - 20, 40, 40, () => nav("queue"));
  }
}

export function sidebarProps(): Omit<SidebarProps, keyof ModuleProps> {
  const [route = "", param = ""] = path();
  const lists = library.lists;
  const listsKey = lists.map((l) => `${l.id}:${l.name}`).join("|");
  const url = user.info.avatar;
  return {
    route,
    routeParam: String(param ?? ""),
    lang: lang(),
    listsKey,
    avatarKey: url ? (image(url) ? "ready" : "loading") : "",
    userName: user.info.username,
  };
}
export function mobileNavProps(): Omit<MobileNavProps, keyof ModuleProps> {
  const [route = ""] = path();
  return { route, lang: lang() };
}
