import { Element } from "motmot/core";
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
  attachInput,
  setRoot,
  imageRevision,
  currentToast,
  clickToast,
  refresh,
  reducedMotion,
  nav,
  notify,
  path,
  toggle,
  act,
  installToastBridge,
  image,
} from "./Frame";
import { library, openList, playlist } from "./Library";
import { regions } from "./Inspector";
import {
  settings as accountSettings,
  setup as setupAccount,
  prepareLoginSettings,
  drawLoginSettings,
} from "./Account";
import { tr, lang } from "./Locale";
import { search, history, setup as setupFind } from "./Find";
import { queue, setup as setupPlaying } from "./Playing";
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
import {
  setupTrackActions,
  drawTrackMenu,
  trackMenuOpen,
  trackMenuSignature,
  setTrackMenuRepaint,
} from "./TrackActions";
import { coverMotion } from "./MusicMotion";
import { motion } from "./Motion";
import { Carousel } from "./Carousel";
import { rhythmEnabled } from "../Player/Rhythm";
import { stage } from "./Stage";
import {
  Module,
  placeChild,
  cleanupChildren,
  type ModuleProps,
} from "./Components";
import {
  Sidebar,
  MobileNav,
  BarContainer,
  sidebarProps,
  mobileNavProps,
  labels,
  logo,
  ICONS as icons,
} from "./Shell";
import { NowPlayingPage } from "./NowPlaying";
import { mountOverlay } from "./MotionOverlay";
import { Flow } from "./Flow";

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
class LoginScreen extends Module<
  ModuleProps & { rev: number; prefsOpen: boolean }
> {
  protected paint(
    f: Frame,
    p: ModuleProps & { rev: number; prefsOpen: boolean },
  ) {
    if (p.prefsOpen) {
      loginGradient(f);
      drawLoginSettings(f, () => {
        prefsOpen = false;
        refresh();
      });
      return;
    }
    login(f);
  }
}

type ClassicProps = ModuleProps & {
  rev: number;
  pageName: string;
  bx: number;
  by: number;
  bw: number;
  bh: number;
};
class ClassicPage extends Module<ClassicProps> {
  private second = -1;
  private updateTime = () => {
    if (
      !document.hidden &&
      player.track?.id === Number(path()[1]) &&
      Math.floor(player.currentTime || 0) !== this.second
    )
      this.repaint();
  };
  protected onCreate() {
    if (this.props.pageName === "details")
      player.onProgressChanged.add(this.updateTime);
    if (this.props.pageName === "settings")
      player.onVolumeChanged.add(this.repaint);
  }
  protected onDestroy() {
    player.onProgressChanged.remove(this.updateTime);
    player.onVolumeChanged.remove(this.repaint);
  }
  protected paint(f: Frame, p: ClassicProps) {
    this.second = Math.floor(player.currentTime || 0);
    (pages[p.pageName] || home)(f, { x: p.bx, y: p.by, w: p.bw, h: p.bh });
  }
}
type ToastProps = ModuleProps & {
  serial: number;
  message: string;
  hasAction: boolean;
};
class ToastLeaf extends Module<ToastProps> {
  protected paint(f: Frame, p: ToastProps) {
    f.suspendMotion();
    regions?.add("Notification", p.x, p.y, p.w, p.h);
    const hover = p.hasAction && f.hit(p.x, p.y, p.w, p.h, clickToast);
    const open = motion.opening("toast", f.box);
    const c = f.ctx;
    c.save();
    c.globalAlpha = open;
    c.translate(
      (motion.trigger.x - f.w / 2) * (1 - open) * 0.12,
      (motion.trigger.y - 35) * (1 - open) * 0.09,
    );
    f.rect(p.x, p.y, p.w, 42, 12, hover ? C.accent : C.dark);
    f.text(p.message, f.w / 2, p.y + 21, 14, "white", 500, p.w - 24, "center");
    c.restore();
  }
}
class MenuLeaf extends Module<ModuleProps & { signature: string }> {
  protected paint(f: Frame) {
    drawTrackMenu(f);
  }
  protected onCreate() {
    setTrackMenuRepaint(this.repaint);
  }
  protected onDestroy() {
    setTrackMenuRepaint(undefined);
  }
}
class ShellRoot extends Element {
  state = { frame: 0 };
  boxData = { x: 0, y: 0, w: 1, h: 1 };
  onFirstPaint?: () => void;
  private first = true;
  private pageRoute?: string;
  render() {
    return () => {
      const { width: w, height: h } = this.config;
      if (!w || !h) return;
      this.boxData = { x: 0, y: 0, w, h };
      const frame = this.state.frame;
      const routeStr = router.currentStr || "";
      const route = path()[0];
      const mobile = w < 760;
      const reduced = reducedMotion.matches;
      const logged = user.state === "logged";
      const track = logged ? player.track : null;
      const animate = logged && rhythmEnabled() && !reduced && !document.hidden;
      motion.begin(routeStr, animate, reduced);
      stage.flow?.layout(
        this.boxData,
        logged ? routeStr : "",
        track,
        track?.picurl ? image(track.picurl) : null,
        animate,
      );
      if (user.state === "logging" && this.first) return;
      if (!logged) {
        placeChild(this, LoginScreen, "login", this.boxData, {
          rev: frame,
          prefsOpen,
        });
      } else {
        const playing = route === "nowplaying",
          full = mobile && playing;
        const side = mobile ? 0 : Math.min(240, Math.floor(w * 0.23));
        const bottom = h - (playing ? 0 : mobile ? 136 : 94);
        const pad = full ? 0 : mobile ? 17 : Math.min(44, w * 0.034);
        const y = full ? 0 : mobile ? 21 : 34;
        const b = { x: side + pad, y, w: w - side - 2 * pad, h: bottom - y };
        const pageBox = { x: side, y: 0, w: w - side, h: bottom };
        if (bottom > y + 60) {
          if (playing) {
            const wide = !full && b.w >= 690 && b.h >= 600;
            const landscape = b.w >= 500 && b.h < 600 && b.w > b.h * 1.35;
            const mode = wide ? "wide" : landscape ? "landscape" : "single";
            placeChild(this, NowPlayingPage, `nowplaying-${mode}`, pageBox, {
              rev: frame,
              lang: lang(),
              imageRev: imageRevision,
              mode,
              full,
              lx: b.x,
              ly: b.y,
              lw: b.w,
              lh: b.h,
              trackId: track?.id ?? 0,
              hasTrack: !!track,
              restoring: !!user.restoringQueue,
            });
          } else {
            const pageName = route && pages[route] ? route : "home";
            placeChild(this, ClassicPage, `classic-${pageName}`, pageBox, {
              rev: frame,
              pageName,
              bx: b.x,
              by: b.y,
              bw: b.w,
              bh: b.h,
            });
          }
        }
        if (
          this.pageRoute !== undefined &&
          this.pageRoute !== routeStr &&
          animate
        )
          stage.fade = { box: pageBox, start: performance.now() };
        this.pageRoute = routeStr;
        if (!mobile)
          placeChild(
            this,
            Sidebar,
            "sidebar",
            { x: 0, y: 0, w: side, h: bottom },
            sidebarProps(),
          );
        else if (!full)
          placeChild(
            this,
            MobileNav,
            "mobile-nav",
            { x: 0, y: h - 59, w, h: 59 },
            mobileNavProps(),
          );
        if (!playing)
          placeChild(
            this,
            BarContainer,
            "bar",
            { x: 0, y: bottom, w, h: mobile ? 77 : 94 },
            {
              rev: frame,
              imageRev: imageRevision,
              mobile,
              lang: lang(),
              route: routeStr,
            },
          );
      }
      const toast = currentToast();
      if (toast) {
        const tw = Math.min(460, w - 24),
          tx = Math.round(((w - tw) * this.PR) / 2) / this.PR;
        placeChild(
          this,
          ToastLeaf,
          "toast",
          { x: tx, y: 14, w: tw, h: 42 },
          {
            serial: toast.serial,
            message: toast.message,
            hasAction: !!toast.action,
          },
        );
      }
      if (logged && trackMenuOpen())
        placeChild(this, MenuLeaf, "menu", this.boxData, {
          signature: trackMenuSignature(),
        });
      cleanupChildren(this);
      if (this.first) {
        this.first = false;
        this.onFirstPaint?.();
      }
    };
  }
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
  const flow = new Flow(canvas);
  stage.flow = flow;
  const root = new ShellRoot({
    canvas,
    autoResize: true,
    direct: true,
    alpha: true,
  });
  setRoot(root);
  stage.refreshHook = () => {
    if (!root.disposed) root.setState({ frame: root.state.frame + 1 });
  };
  root.onFirstPaint = () => {
    if (!starting) return;
    // Keep the original HTML splash in front of the canvas until the first
    // usable scene is painted. Never mount a login input during restoration.
    if (user.state === "logging") return;
    starting = false;
    ui.preload.progress(1);
    window["preload"]?.end();
    overlay.inert = true;
    requestAnimationFrame(() => {
      overlay.classList.add("ready");
      if (reducedMotion.matches) overlay.remove();
      else window.setTimeout(() => overlay.remove(), 180);
    });
  };
  const overlayRoot = mountOverlay(canvas);
  stage.overlay = overlayRoot;
  root.init({});
  overlayRoot.init({});
  attachInput(canvas, [root, overlayRoot]);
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
