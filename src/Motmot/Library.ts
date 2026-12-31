import { api } from "../API/Api";
import { regions } from "./Inspector";
import { Api } from "../API/apidef";
import { playerCore as player } from "../Player/PlayerCore";
import { listIndex } from "../Track/ListIndex";
import { Track } from "../Track/Track";
import { TrackList } from "../Track/TrackList";
import {
  Box,
  Frame,
  colors as C,
  refresh,
  clock,
  nav,
  notify,
  path,
} from "./Frame";
import { activateTrack, drawTrackMore, openTrackMenu } from "./TrackActions";
import { tr } from "./Locale";
import { Carousel } from "./Carousel";
import { coverMotion, meter, rowGlow, rowCover } from "./MusicMotion";

export const library = {
  lists: [] as Api.TrackListInfo[],
  current: null as TrackList | null,
  selected: null as Track | null,
  error: "",
  loading: false,
};
let openSeq = 0;
export async function reloadLists() {
  library.lists = (await api.get<Api.UserInfo>("users/me")).lists || [];
  refresh();
}
function errorText(err: unknown) {
  const raw = err instanceof Error ? err.message : String(err ?? "");
  if (/^HTTP status \d+/.test(raw))
    return tr(
      "请稍后重试",
      "Please try again later",
      "後でもう一度お試しください",
    );
  return raw || tr("加载失败", "Load failed", "読み込みに失敗しました");
}
function fitTextSize(
  f: Frame,
  text: string,
  maxW: number,
  preferred: number,
  min: number,
) {
  const c = f.ctx;
  c.save();
  let size = Math.floor(preferred);
  for (; size > min; size--) {
    c.font = `700 ${size}px Arial, sans-serif`;
    if (c.measureText(text).width <= maxW) break;
  }
  c.restore();
  return Math.max(min, size);
}

export async function openList(id: number, force = false) {
  const token = ++openSeq;
  const list = (library.current = listIndex.getList(id));
  library.error = "";
  library.loading = true;
  refresh();
  list.onLoaded = () => {
    if (library.current !== list) return;
    const info = library.lists.find((l) => l.id === id);
    if (info) Object.assign(info, list.info);
    library.loading = false;
    refresh();
  };
  try {
    await list.fetch(force);
    if (token === openSeq) library.loading = false;
  } catch (e) {
    if (library.current === list) {
      library.error = errorText(e);
      library.loading = false;
    }
  }
  refresh();
}
function trackCount(n: number) {
  return tr(`${n} 首歌曲`, `${n} track${n === 1 ? "" : "s"}`, `${n} 曲`);
}
export function rows(f: Frame, b: Box, tracks: Track[], key: string) {
  const small = b.w < 580,
    height = small ? 63 : 64;
  if (!tracks.length) {
    f.text(
      tr("暂无歌曲", "No songs yet", "曲はまだありません"),
      b.x + 12,
      b.y + 36,
      15,
      C.muted,
    );
    return;
  }
  f.scroll(
    key,
    b,
    tracks.length * height + 10,
    (top, offset, speed) => {
      const carousel = new Carousel(f, key, top, speed);
      const first = Math.floor(offset / height),
        last = Math.min(tracks.length, Math.ceil((offset + b.h) / height));
      for (let i = first; i < last; i++)
        if (tracks[i] === player.track) {
          carousel.selection(b.x, top + height * i, b.w, height - 2, 12);
          break;
        }
      for (let i = first; i < last; i++) {
        const t = tracks[i],
          on = player.track === t,
          x = b.x,
          y = carousel.position(t.id, i, height * i).y,
          right = x + b.w;
        const rowKey = `row:${key}:${i}:${t.id}`;
        regions?.add(`Track row ${i + 1}`, x, y, b.w, height);
        const hover = f.hit(
          x,
          y,
          b.w - 44,
          height,
          () => activateTrack(t, f, rowKey),
          () => openTrackMenu(t),
        );
        const shift = carousel.panel(
          rowKey,
          { x, y, w: b.w, h: height - 2 },
          hover,
          on,
          12,
        );
        if (on) rowGlow(f, x, y, b.w, height - 2);
        if (!small) {
          if (on && player.isPlaying) meter(f, x + 25, y + 31, "row");
          else
            f.text(
              String(i + 1).padStart(2, "0"),
              x + 25,
              y + 32,
              12,
              C.muted,
              400,
              42,
              "center",
            );
        }
        const left = x + (small ? 6 : 53),
          art = left + shift,
          tx = left + 55;
        rowCover(f, rowKey, t, art, y + 10, 42, 7);
        if (small && on && player.isPlaying)
          meter(f, art + 35, y + 45, "badge");
        const limit = small
          ? right - tx - 86
          : Math.max(60, b.w * 0.51 - (tx - x));
        f.text(t.name, tx, y + 22, 15, on ? C.accent : C.ink, 600, limit);
        f.text(
          t.artist || tr("未知艺人", "Unknown artist", "不明なアーティスト"),
          tx,
          y + 42,
          12,
          C.muted,
          400,
          limit,
        );
        if (!small)
          f.text(
            t.album || "—",
            x + b.w * 0.54,
            y + 31,
            13,
            C.muted,
            400,
            Math.max(30, b.w * 0.46 - 129),
          );
        f.text(
          clock(t.length),
          right - 48,
          y + 32,
          12,
          C.muted,
          400,
          48,
          "right",
        );
        drawTrackMore(f, t, right, y, height);
      }
    },
    true,
  );
}
export function playlist(f: Frame, b: Box) {
  const list = library.current,
    { x, y, w, h } = b;
  if (library.error) {
    f.text(
      tr("歌单加载失败", "Couldn't load playlist", "読み込みに失敗しました"),
      x,
      y + 38,
      20,
      C.ink,
      700,
    );
    f.text(library.error, x, y + 68, 14, C.muted, 400, w);
    f.button(
      "retry",
      tr("重新加载", "Reload", "再読み込み"),
      x,
      y + 96,
      110,
      () => openList(Number(path()[1]), true),
    );
    return;
  }
  if (!list) {
    f.text(
      tr("正在读取歌单…", "Loading playlist…", "読み込み中…"),
      x,
      y + 35,
      15,
      C.muted,
    );
    return;
  }
  const small = w < 580,
    compact = h < 230;
  const size = Math.max(78, Math.min(small ? 106 : 164, h * 0.27)),
    tx = x + size + (small ? 18 : 30);
  if (!compact) {
    // On a slow first open keep the same art and destination as the card
    // while the track list loads. A request completing mid-flight can update it.
    const art =
      list.tracks[0] || library.lists.find((item) => item.id === list.id);
    if (!coverMotion(f, `list:${list.id}`, art, x, y, size, 16, 0))
      f.cover(art, x, y, size, 16);
  }
  if (library.loading && !list.tracks.length) {
    f.text(
      tr("正在加载歌单…", "Loading playlist…", "読み込み中…"),
      compact ? x : tx,
      y + Math.max(28, h * 0.1),
      15,
      C.muted,
    );
    return;
  }
  if (compact) {
    f.text("PLAYLIST", x, y + 4, 10, C.accent, 700);
    const title = list.name || tr("我的歌单", "My playlist", "マイリスト");
    f.text(
      title,
      x,
      y + 22,
      fitTextSize(f, title, w - 90, 20, 14),
      C.ink,
      700,
      w - 90,
    );
    f.text(
      trackCount(list.tracks.length),
      x + w,
      y + 22,
      12,
      C.muted,
      400,
      80,
      "right",
    );
    const by = y + 42,
      gap = 8,
      bw = Math.max(60, (w - gap * 2) / 3);
    const empty = !list.tracks.length;
    f.button(
      "playAll",
      tr("播放全部", "Play all", "全曲再生"),
      x,
      by,
      bw,
      () => player.playTrack(list.tracks[0], true),
      true,
      34,
      empty,
    );
    f.button(
      "manage",
      tr("管理歌单", "Manage", "管理"),
      x + bw + gap,
      by,
      bw,
      () => nav("manage", list.id!),
    );
    f.button(
      "random",
      tr("随机播放", "Shuffle", "ランダム"),
      x + 2 * (bw + gap),
      by,
      Math.min(bw, x + w - x - 2 * (bw + gap)),
      () => {
        player.loopMode = "list-shuffle";
        return player.playTrack(
          list.tracks[Math.floor(Math.random() * list.tracks.length)],
        );
      },
      false,
      34,
      empty,
    );
    const top = by + 40;
    f.rect(x, top, w, 1, 0, C.line);
    rows(
      f,
      { x, y: top + 4, w, h: h - (top - y) - 4 },
      list.tracks,
      `list:${list.id}`,
    );
    return;
  }
  f.text("PLAYLIST", tx, y + 10, 11, C.accent, 700);
  const title = list.name || tr("我的歌单", "My playlist", "マイリスト");
  const titleMax = x + w - tx;
  f.text(
    title,
    tx,
    y + size * 0.38,
    fitTextSize(
      f,
      title,
      titleMax,
      small ? 23 : Math.min(38, size * 0.26),
      small ? 14 : 20,
    ),
    C.ink,
    700,
    titleMax,
  );
  const countY = y + size * 0.61;
  f.text(trackCount(list.tracks.length), tx, countY, 13, C.muted);
  const byBase = y + size - (small ? 0 : 40) + (small ? 15 : 0),
    by = small ? byBase : Math.max(byBase, countY + 18),
    bx = small ? x : tx;
  if (small) {
    const gap = 8,
      bw = Math.max(60, (w - gap * 2) / 3),
      empty = !list.tracks.length;
    f.button(
      "playAll",
      tr("播放全部", "Play all", "全曲再生"),
      bx,
      by,
      bw,
      () => player.playTrack(list.tracks[0], true),
      true,
      39,
      empty,
    );
    f.button(
      "manage",
      tr("管理歌单", "Manage", "管理"),
      bx + bw + gap,
      by,
      bw,
      () => nav("manage", list.id!),
    );
    f.button(
      "random",
      tr("随机播放", "Shuffle", "ランダム"),
      bx + 2 * (bw + gap),
      by,
      Math.min(bw, x + w - bx - 2 * (bw + gap)),
      () => {
        player.loopMode = "list-shuffle";
        return player.playTrack(
          list.tracks[Math.floor(Math.random() * list.tracks.length)],
        );
      },
      false,
      38,
      empty,
    );
  } else {
    f.button(
      "playAll",
      tr("播放全部", "Play all", "全曲再生"),
      bx,
      by,
      112,
      () => player.playTrack(list.tracks[0], true),
      true,
      39,
      !list.tracks.length,
    );
    f.button(
      "manage",
      tr("管理歌单", "Manage", "管理"),
      bx + 120,
      by,
      99,
      () => nav("manage", list.id!),
      false,
      38,
    );
    f.button(
      "random",
      tr("随机播放", "Shuffle", "ランダム"),
      bx + 227,
      by,
      Math.min(100, Math.max(60, x + w - bx - 227)),
      () => {
        player.loopMode = "list-shuffle";
        return player.playTrack(
          list.tracks[Math.floor(Math.random() * list.tracks.length)],
        );
      },
      false,
      38,
      !list.tracks.length,
    );
  }
  const sy = by + 58;
  if (!small) {
    f.text("#", x + 25, sy + 17, 12, C.muted, 400, 42, "center");
    f.text(
      tr("歌曲 / 艺人", "Track / Artist", "曲 / アーティスト"),
      x + 108,
      sy + 17,
      12,
      C.muted,
      400,
      Math.max(30, w * 0.51 - 114),
    );
    f.text(
      tr("专辑", "Album", "アルバム"),
      x + w * 0.54,
      sy + 17,
      12,
      C.muted,
      400,
      Math.max(30, w * 0.46 - 129),
    );
    f.text(
      tr("时长", "Time", "長さ"),
      x + w - 48,
      sy + 17,
      12,
      C.muted,
      400,
      48,
      "right",
    );
  }
  const top = sy + (small ? 0 : 34);
  f.rect(x, top, w, 1, 0, C.line);
  rows(
    f,
    { x, y: top + 4, w, h: h - (top - y) - 4 },
    list.tracks,
    `list:${list.id}`,
  );
}
