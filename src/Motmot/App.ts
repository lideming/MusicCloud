import { api } from "../API/Api";
import { user } from "../API/User";
import { ui } from "../Infra/UI";
import * as loginUI from "./Login";
import { router } from "../Infra/Router";
import { playerCore as player } from "../Player/PlayerCore";
import { Track } from "../Track/Track";
import { listIndex } from "../Track/ListIndex";
import {
  colors as C,
  Box,
  Frame,
  Page,
  mount,
  refresh,
  reducedMotion,
  nav,
  notify,
  clock,
  path,
  toggle,
  act,
  installToastBridge,
  scrollTo,
  image,
} from "./Frame";
import { library, openList, playlist, rows } from "./Library";
import { regions } from "./Inspector";
import {
  settings as accountSettings,
  setup as setupAccount,
  prepareLoginSettings,
  drawLoginSettings,
} from "./Account";
import { tr } from "./Locale";
import { search, history, setup as setupFind } from "./Find";
import { nowplaying, queue, setup as setupPlaying } from "./Playing";
import { lyrics, editlyrics, setup as setupWords } from "./Words";
import {
  uploads,
  discussion,
  notes,
  trackComments,
  setup as setupCommunity,
} from "./Community";
import { devices, setup as setupDevices } from "./Devices";
import { manage, details, setup as setupManage } from "./Manage";
import { setupTrackActions, drawTrackMenu } from "./TrackActions";
import {
  coverMotion,
  meter,
  playHalo,
  reflection,
  playGlyph,
} from "./MusicMotion";
import { motion } from "./Motion";
import { Carousel } from "./Carousel";
import { rhythmEnabled } from "../Player/Rhythm";
import { trackProgress } from "./TrackProgress";

const icons = {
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
function labels() {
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
type Icon = keyof typeof icons;
function logo(f: Frame, x: number, y: number) {
  f.rect(x, y, 36, 36, 12, C.accent);
  meter(f, x + 18, y + 18, "logo");
  f.text("MusicCloud", x + 47, y + 19, 20, C.ink, 700);
}
let username = "",
  password = "",
  register = false,
  prefsOpen = false,
  loginSubmitting = false;
function loginGradient(f: Frame) {
  const { w, h } = f;
  const gradient = f.ctx.createRadialGradient(
    w * 0.1,
    h * 0.04,
    0,
    w * 0.1,
    h * 0.04,
    w * 0.8,
  );
  gradient.addColorStop(0, "#f9ceac");
  gradient.addColorStop(1, "#fcfaf600");
  f.rect(0, 0, w, h, 0, gradient);
}
function openLoginSettings() {
  prepareLoginSettings();
  prefsOpen = true;
  refresh();
}
function loginSettingsPill(f: Frame) {
  const { w } = f;
  const bw = 98,
    bh = 36,
    bx = w - 16 - bw,
    by = 60;
  regions?.add("Sign-in settings", bx, by, bw, bh);
  const hover = f.hit(bx, by, bw, bh, openLoginSettings);
  const c = f.ctx;
  c.save();
  c.shadowColor = "rgba(60,40,20,0.14)";
  c.shadowBlur = 12;
  c.shadowOffsetY = 3;
  f.rect(bx, by, bw, bh, 18, hover ? C.tint : C.paper);
  c.restore();
  f.icon(icons.settings, bx + 20, by + 18, 17, C.accent);
  f.text(
    tr("设置", "Settings", "設定"),
    bx + 33,
    by + 18,
    13,
    C.ink,
    600,
    bw - 42,
  );
}
function login(f: Frame) {
  const { w, h } = f,
    compact = h < 420,
    size = Math.min(330, w - 32),
    x = (w - size) / 2;
  const y = compact ? Math.max(6, (h - 270) / 2) : Math.max(12, (h - 364) / 2);
  loginGradient(f);
  logo(f, x, y);
  const inputH = compact ? 42 : 46,
    titleY = compact ? y + 64 : y + 91;
  const uY = compact ? y + 96 : y + 131,
    pY = compact ? y + 146 : y + 188,
    bY = compact ? y + 196 : y + 250;
  const linkY = compact ? y + 258 : y + 328,
    linkHitY = compact ? y + 240 : y + 308;
  f.text(
    register
      ? tr("创建账号", "Create account", "アカウント作成")
      : tr("欢迎回来", "Welcome back", "おかえりなさい"),
    x,
    titleY,
    compact ? 24 : 30,
    C.ink,
    700,
  );
  const busy = loginSubmitting;
  const submit = async () => {
    if (loginSubmitting) return;
    if (!username.trim() || !password)
      return notify(
        tr(
          "请输入用户名和密码",
          "Enter your username and password",
          "ユーザー名とパスワードを入力してください",
        ),
      );
    const info = { username: username.trim(), passwd: password };
    loginSubmitting = true;
    notify("");
    try {
      if (register) await user.register(info);
      else await user.login({ info });
      password = "";
    } finally {
      loginSubmitting = false;
      refresh();
    }
  };
  f.input("username", x, uY, size, inputH, {
    value: username,
    placeholder: tr("用户名", "Username", "ユーザー名"),
    onChange: (v) => (username = v),
  });
  f.input("password", x, pY, size, inputH, {
    value: password,
    placeholder: tr("密码", "Password", "パスワード"),
    password: true,
    onChange: (v) => (password = v),
    onSubmit: submit,
  });
  f.button(
    "sign",
    busy
      ? tr("正在连接…", "Connecting…", "接続中…")
      : register
        ? tr("注册", "Sign up", "登録")
        : tr("登录", "Sign in", "ログイン"),
    x,
    bY,
    size,
    submit,
    true,
    inputH,
    busy,
  );
  f.text(
    register
      ? tr(
          "已有账号？返回登录",
          "Have an account? Sign in",
          "アカウントをお持ちですか？ログイン",
        )
      : tr("创建新账号", "Create an account", "新しいアカウントを作成"),
    x + size / 2,
    linkY,
    14,
    C.accent,
    500,
    size,
    "center",
  );
  if (!busy)
    f.hit(x, linkHitY, size, compact ? 36 : 40, () => {
      register = !register;
      notify("");
    });
  loginSettingsPill(f);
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
function sidebar(f: Frame, w: number, h: number) {
  regions?.add("Sidebar", 0, 0, w, h);
  f.rect(0, 0, w, h, 0, C.soft + "77");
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
  const current = path()[0],
    names = labels();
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
    f.icon(icons[name], 35, y + 20, 19, color);
    f.text(label, 57, y + 21, 14, color, active ? 700 : 400, w - 80);
  }
  const linksH = links.length * 43,
    contentH = linksH + 57 + library.lists.length * 42;
  f.scroll(
    "sidebar",
    { x: 0, y: 79, w, h: Math.max(1, h - 144) },
    contentH,
    (top, offset) => {
      const selected =
        current === "list"
          ? library.lists.findIndex((l) => l.id === Number(path()[1]))
          : links.indexOf(current as Icon);
      if (selected >= 0) {
        const target =
          current === "list" ? linksH + 51 + selected * 42 : selected * 43;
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
          current === "list" && Number(path()[1]) === l.id,
          () => nav("list", l.id),
        );
      }
    },
  );
  f.rect(16, h - 65, w - 32, 1, 0, C.line);
  regions?.add("Account settings", 12, h - 61, w - 24, 57);
  sidebarAvatar(f, 23, h - 48, 32);
  f.text(user.info.username, 65, h - 31, 14, C.ink, 600, w - 115);
  f.icon(icons.settings, w - 32, h - 32);
  f.hit(12, h - 61, w - 24, 57, () => nav("settings"));
}
function mobileNav(f: Frame) {
  const tabs: Icon[] = ["home", "search", "history", "devices", "settings"];
  const names = labels(),
    w = f.w / tabs.length,
    y = f.h - 59;
  const selected = tabs.indexOf(
    (path()[0] === "list" ? "home" : path()[0]) as Icon,
  );
  if (selected >= 0) {
    const cx = (motion.to("nav:mobile", selected) + 0.5) * w;
    f.rect(cx - 23, y + 3, 46, 30, 15, "#fff6e6ad");
    f.rect(cx - 10, y + 1, 20, 3, 2, C.accent);
  }
  tabs.forEach((n, i) => {
    const color =
      path()[0] === n || (n === "home" && path()[0] === "list")
        ? C.accent
        : C.muted;
    f.icon(icons[n], w * (i + 0.5), y + 18, 20, color);
    f.text(names[n], w * (i + 0.5), y + 42, 11, color, 500, w - 2, "center");
    regions?.add(`Tab: ${n}`, w * i, y, w, 59);
    f.hit(w * i, y, w, 59, () => nav(n));
  });
}
function bar(f: Frame, y: number) {
  const { w, mobile } = f,
    t = player.track,
    cy = y + (mobile ? 39 : 32),
    center = mobile ? w - 81 : w / 2;
  f.rect(0, y, w, mobile ? 77 : 94, 0, C.paper + "80");
  f.rect(0, y, w, 1, 0, C.line);
  reflection(f, { x: 0, y, w, h: mobile ? 77 : 94 }, 0);
  const artX = mobile ? 14 : 24,
    artY = y + (mobile ? 14 : 18),
    artSize = mobile ? 48 : 56;
  const tx = mobile ? 73 : 93,
    max = mobile ? Math.max(40, w - 229) : w * 0.28 - 96;
  regions?.add("Player bar: track", 0, y, tx + max, mobile ? 66 : 88);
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
  f.hit(0, y, tx + max, mobile ? 66 : 88, () => nav("nowplaying"));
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
  const d = player.duration || 0,
    time = player.currentTime || 0;
  if (mobile) {
    regions?.add("Player bar: progress", 0, y + 73, w, 3);
    f.rect(0, y + 73, w, 3, 0, C.soft);
    if (d) f.rect(0, y + 73, (w * time) / d, 3, 0, C.accent);
  } else {
    const span = Math.min(w * 0.33, 454);
    f.text(
      clock(time),
      center - span / 2 - 5,
      y + 70,
      11,
      C.muted,
      400,
      48,
      "right",
    );
    f.text(clock(d), center + span / 2 + 5, y + 70, 11, C.muted);
    trackProgress(f, "seek", center - span / 2, y + 55, span, time, d);
    if (w > 900) {
      f.icon(
        "M3 9H7L12 5V19L7 15H3ZM16 8Q20 12 16 16M19 5Q26 12 19 19",
        w - 206,
        y + 47,
      );
      f.slider(
        "volume",
        w - 191,
        y + 32,
        98,
        player.volume,
        1,
        (v) => (player.volume = v),
        0.01,
      );
    }
  }
  const qx = mobile ? center - 45 : w - 48,
    qy = mobile ? cy : y + 47;
  f.icon(icons.queue, qx, qy, 22);
  regions?.add("Player bar: queue", qx - 20, qy - 20, 40, 40);
  f.hit(qx - 20, qy - 20, 40, 40, () => nav("queue"));
}
function listArt(l: (typeof library.lists)[number]) {
  return (
    listIndex.loadedList[l.id]?.tracks[0] || { id: l.id, picurl: l.picurl }
  );
}
function home(f: Frame, b: Box) {
  const { x, y, w, h } = b;
  f.text(labels().home, x, y + 20, 29, C.ink, 700);
  f.button(
    "newList",
    tr("新建歌单", "New playlist", "新規作成"),
    x + w - 106,
    y,
    106,
    () => nav("manage"),
    true,
  );
  f.button(
    "upload",
    tr("我的上传", "Uploads", "アップロード"),
    x,
    y + 60,
    104,
    () => nav("uploads"),
  );
  f.button(
    "talk",
    tr("讨论与笔记", "Talk & notes", "議論・メモ"),
    x + 112,
    y + 60,
    110,
    () => nav("discussion"),
  );
  f.text(
    tr("我的歌单", "Playlists", "マイプレイリスト"),
    x,
    y + 135,
    17,
    C.ink,
    700,
  );
  const grid = w >= 720,
    cols = grid ? Math.max(2, Math.min(3, Math.round(w / 360))) : 1;
  const gap = 16,
    cw = grid ? (w - gap * (cols - 1)) / cols : w,
    ch = grid ? 104 : 74,
    rh = grid ? 112 : 74;
  const rowsN = Math.ceil(library.lists.length / cols),
    total = rowsN * rh + 8;
  f.scroll(
    "library",
    { x, y: y + 158, w, h: Math.max(1, h - 158) },
    total,
    (top, offset, speed) => {
      const carousel = new Carousel(f, "library", top, speed);
      if (!library.lists.length) {
        f.text(
          tr(
            "还没有歌单，新建一个吧。",
            "No playlists yet. Create one.",
            "プレイリストがありません。作成しましょう。",
          ),
          x,
          top + 30,
          14,
          C.muted,
          400,
          w,
        );
        return;
      }
      const first = Math.max(0, Math.floor((offset - 8) / rh)),
        last = Math.min(
          rowsN - 1,
          Math.ceil((offset + Math.max(1, h - 158)) / rh),
        );
      for (let r = first; r <= last; r++) {
        const ry = top + 8 + r * rh;
        if (ry > y + h || ry + ch < y + 158) continue;
        for (let c = 0; c < cols; c++) {
          const i = r * cols + c;
          if (i >= library.lists.length) break;
          const l = library.lists[i];
          const { x: cx, y: cy } = carousel.position(
            l.id,
            i,
            8 + r * rh,
            x + c * (cw + gap),
          );
          regions?.add(
            `Playlist card ${i + 1}`,
            cx,
            cy,
            cw,
            grid ? ch - 8 : 70,
          );
          const art = listArt(l);
          const playing = player.track?._bind?.list?.id === l.id;
          const depth =
            reducedMotion.matches || !rhythmEnabled()
              ? 0
              : Math.max(-3, Math.min(3, (cy + ch / 2 - y - h / 2) * 0.014));
          const coverY = cy + (grid ? 16 : 7) + depth;
          const size = grid ? 72 : 56,
            radius = grid ? 14 : 10;
          const hover = f.hit(cx, cy, cw, grid ? ch - 8 : 70, () =>
            nav("list", l.id),
          );
          const shift = carousel.panel(
            `card:${l.id}`,
            { x: cx, y: cy, w: cw, h: grid ? ch - 8 : 70 },
            hover,
            false,
            grid ? 16 : 10,
            grid,
          );
          const coverX = cx + (grid ? 14 : 6) + shift;
          if (
            !coverMotion(
              f,
              `list:${l.id}`,
              art,
              coverX,
              coverY,
              size,
              radius,
              playing ? 1 : 0,
            )
          )
            f.cover(art, coverX, coverY, size, radius);
          if (!grid) {
            f.text(l.name, cx + 78, cy + 35, 16, C.ink, 600, cw - 116);
            f.icon("M9 6L15 12L9 18", cx + cw - 20, cy + 35, 18, C.muted);
          } else {
            const tx = cx + 102,
              max = cw - 126;
            f.text(l.name, tx, cy + 36, 16, C.ink, 700, max);
            const loaded = listIndex.loadedList[l.id];
            const sub = loaded
              ? tr(
                  `${loaded.tracks.length} 首歌曲`,
                  `${loaded.tracks.length} track${loaded.tracks.length === 1 ? "" : "s"}`,
                  `${loaded.tracks.length} 曲`,
                )
              : l.ownerName
                ? tr(
                    `来自 ${l.ownerName}`,
                    `From ${l.ownerName}`,
                    `${l.ownerName} 作`,
                  )
                : tr("歌单", "Playlist", "プレイリスト");
            f.text(sub, tx, cy + 60, 12, C.muted, 400, max);
            f.icon("M9 6L15 12L9 18", cx + cw - 20, cy + 48, 18, C.muted);
          }
        }
      }
    },
    true,
  );
}
const pages: Record<string, Page> = {
  home,
  list: playlist,
  settings: accountSettings,
  search,
  history,
  nowplaying,
  queue,
  lyrics,
  editlyrics,
  uploads,
  discussion,
  notes,
  "track-comments": trackComments,
  devices,
  lt: devices,
  manage,
  details,
};
let lastRoute: string | undefined,
  enterUntil = 0;
function paintContent(
  f: Frame,
  page: Page,
  b: Box,
  side: number,
  bottom: number,
) {
  const now = performance.now();
  if (router.currentStr !== lastRoute) {
    if (lastRoute !== undefined && !reducedMotion.matches && rhythmEnabled())
      enterUntil = now + 160;
    lastRoute = router.currentStr;
  }
  page(f, b);
  if (now < enterUntil && !reducedMotion.matches) {
    // Fade only the incoming page. The navigation, controls and hit map keep
    // their final positions throughout, including on DPR and viewport changes.
    f.ctx.save();
    f.ctx.globalAlpha = 0.65 * ((enterUntil - now) / 160) ** 2;
    f.rect(side, 0, f.w - side, bottom, 0, C.bg);
    f.ctx.restore();
    refresh();
  }
}
function paint(f: Frame) {
  if (user.state !== "logged") {
    if (prefsOpen) {
      loginGradient(f);
      drawLoginSettings(f, () => {
        prefsOpen = false;
        refresh();
      });
      return;
    }
    return login(f);
  }
  const m = f.mobile,
    route = path()[0];
  if (m && route === "nowplaying" && pages[route]) {
    paintContent(f, pages[route], { x: 0, y: 0, w: f.w, h: f.h }, 0, f.h);
    return;
  }
  const hideBar = !m && route === "nowplaying" && !!pages[route];
  const side = m ? 0 : Math.min(240, Math.floor(f.w * 0.23)),
    bottom = f.h - (m ? 136 : hideBar ? 0 : 94),
    pad = m ? 17 : Math.min(44, f.w * 0.034),
    y = m ? 21 : 34;
  const b = { x: side + pad, y, w: f.w - side - 2 * pad, h: bottom - y };
  const page = pages[route] || home;
  if (bottom > y + 60) paintContent(f, page, b, side, bottom);
  if (m) mobileNav(f);
  else sidebar(f, side, bottom);
  if (!hideBar) bar(f, bottom);
}
function navigate() {
  if (user.state !== "logged") return;
  const [name, id, time] = path();
  if (!name) {
    const first = library.lists[0];
    router.nav(first ? ["list", String(first.id)] : ["home"], {
      pushState: "replace",
    });
    return;
  }
  if (name === "lyricsEdit") {
    router.nav(["editlyrics", ...(id ? [id] : [])], { pushState: "replace" });
    return;
  }
  if (name === "list") {
    const li = Number(id);
    if (!Number.isFinite(li)) {
      router.nav("home", { pushState: "replace" });
      return;
    }
    void openList(li);
  }
  if (name === "track" || name === "tracks")
    act(async () => {
      const t = await api.getTrack(Number(id));
      if (path()[1] !== id) return;
      await player.setTrack(new Track({ infoObj: t }));
      if (Number(time) > 0) {
        await player.ensureLoaded();
        player.currentTime = Number(time);
      }
      router.nav("nowplaying", { pushState: "replace" });
    });
  refresh();
}
function mountApp() {
  const overlay = document.getElementById("preload-overlay")!;
  ui.preload.jsok();
  ui.preload.progress(0.55);
  if (user.state === "logging") {
    document.getElementById("preload-infos")!.textContent = tr(
      "正在恢复登录…",
      "Restoring your session…",
      "ログインを復元中…",
    );
    const manual = document.getElementById("preload-manual")!;
    const settings = document.getElementById("preload-settings")!;
    manual.textContent = tr("手动登录", "Sign in manually", "手動でログイン");
    settings.textContent = tr("设置", "Settings", "設定");
    manual.hidden = settings.hidden = false;
    manual.onclick = settings.onclick = (event) => {
      if (user.state !== "logging") return;
      user.cancelPendingLogin();
      if (event.currentTarget === settings) openLoginSettings();
    };
  }
  let starting = true;
  const canvas = document.querySelector<HTMLCanvasElement>("#music")!;
  setupTrackActions(canvas);
  mount(canvas, (f) => {
    // Keep the original HTML splash in front of the canvas until the first
    // usable scene is painted. Never mount a login input during restoration.
    if (starting && user.state === "logging") return;
    paint(f);
    if (user.state === "logged") drawTrackMenu(f);
    else f.effects.length = 0;
    if (starting) {
      starting = false;
      ui.preload.progress(1);
      window["preload"]?.end();
      overlay.inert = true;
      requestAnimationFrame(() => {
        overlay.classList.add("ready");
        if (reducedMotion.matches) overlay.remove();
        else window.setTimeout(() => overlay.remove(), 180);
      });
    }
  });
}
export function start() {
  installToastBridge();
  setupAccount();
  setupFind();
  setupPlaying();
  setupWords();
  setupCommunity();
  setupDevices();
  setupManage();
  router.onNavCompleted.add(navigate);
  user.onStateChanged.add(refresh);
  let activeUserId = user.id;
  user.onSwitchedUser.add((info) => {
    const previousUser = activeUserId;
    activeUserId = info?.id ?? -1;
    prefsOpen = false;
    loginSubmitting = false;
    library.lists = info?.lists || [];
    library.current = null;
    library.selected = null;
    library.error = "";
    listIndex.loadedList = {};
    if (!info) {
      username = "";
      password = "";
      register = false;
      if (path()[0] !== "home") router.nav("home", { pushState: "replace" });
      else refresh();
      return;
    }
    const [name, id] = path();
    if (!name) {
      const firstId = info.playing?.listid || library.lists[0]?.id;
      router.nav(firstId ? ["list", String(firstId)] : "home", {
        pushState: "replace",
      });
      refresh();
      return;
    }
    if (
      previousUser >= 0 &&
      previousUser !== info.id &&
      name === "list" &&
      !library.lists.some((l) => l.id === Number(id))
    ) {
      const firstId = info.playing?.listid || library.lists[0]?.id;
      router.nav(firstId ? ["list", String(firstId)] : "home", {
        pushState: "replace",
      });
      refresh();
      return;
    }
    navigate();
    refresh();
  });
  api.onTrackInfoChanged.add((t) => {
    for (const list of Object.values(listIndex.loadedList))
      for (const track of list.tracks)
        if (track.id === t.id) track.updateFromApiTrack(t);
    refresh();
  });
  player.onStateChanged.add(refresh);
  player.onTrackChanged.add(refresh);
  player.onVolumeChanged.add(refresh);
  player.onProgressChanged.add(refresh);
  window.addEventListener("keydown", (e) => {
    if (
      e.defaultPrevented ||
      e.target instanceof HTMLTextAreaElement ||
      e.target instanceof HTMLInputElement
    )
      return;
    if (prefsOpen) {
      if (e.key === "Escape") {
        e.preventDefault();
        prefsOpen = false;
        refresh();
      }
      return;
    }
    if (user.state !== "logged") return;
    if (e.code === "Space") {
      e.preventDefault();
      act(toggle);
    }
    if (e.key === "Escape") nav("home");
    if (e.ctrlKey && e.key === "k") {
      e.preventDefault();
      nav("search");
    }
  });
  user.init(loginUI);
  mountApp();
}
