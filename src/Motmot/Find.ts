import { api } from "../API/Api";
import { Api } from "../API/apidef";
import { user } from "../API/User";
import { router } from "../Infra/Router";
import { playerCore as player } from "../Player/PlayerCore";
import { Track } from "../Track/Track";
import { TrackList } from "../Track/TrackList";
import {
  Box,
  colors as C,
  Frame,
  Page,
  nav,
  path,
  refresh,
  scrollTo,
} from "./Frame";
import { rows } from "./Library";
import { tr } from "./Locale";

const ICONS = {
  search: "M17 10A7 7 0 1 1 3 10A7 7 0 0 1 17 10M15 15L21 21",
  history: "M3 11A9 9 0 1 1 5 18M3 5V11H9M12 7V12L16 14",
  alert: "M12 3L22 20H2ZM12 9V14M12 17.2V17.4",
};

const SEARCH_ROWS = "find:search:rows";
const HISTORY_ROWS = "find:history:rows";
const SEARCH_INPUT = "find:search:input";
const SEARCH_CLEAR = "find:search:clear";
const SEARCH_GO = "find:search:go";
const HISTORY_REFRESH = "find:history:refresh";
const SEARCH_RETRY = "find:search:retry";
const HISTORY_RETRY = "find:history:retry";

function countText(n: number, prefix = false) {
  return tr(
    prefix ? `共 ${n} 首` : `${n} 首`,
    `${n} track${n === 1 ? "" : "s"}`,
    prefix ? `全 ${n} 曲` : `${n} 曲`,
  );
}

type SearchState = {
  input: string;
  query: string;
  tracks: Track[];
  list: TrackList | null;
  loading: boolean;
  loaded: boolean;
  error: string;
};

type HistoryState = {
  tracks: Track[];
  list: TrackList;
  loading: boolean;
  loaded: boolean;
  error: string;
};

const searchState: SearchState = {
  input: "",
  query: "",
  tracks: [],
  list: null,
  loading: false,
  loaded: false,
  error: "",
};

const historyState: HistoryState = {
  tracks: [],
  list: new TrackList(),
  loading: false,
  loaded: false,
  error: "",
};

let generation = 0;
let searchSeq = 0;
let historySeq = 0;
let playedSince: Api.Track[] = [];
let installed = false;

function errorText(err: unknown) {
  return err instanceof Error ? err.message : String(err);
}

function isLogged() {
  return user.state === "logged";
}

function bindList(list: TrackList, tracks: Track[]) {
  list.tracks = tracks;
  list.tracksSuffled = null;
  tracks.forEach((track, index) => {
    track._bind = { list, position: index };
  });
}

function makeQueue(infos: Api.Track[]) {
  const tracks = infos.map((info) => new Track({ infoObj: info }));
  const list = new TrackList();
  bindList(list, tracks);
  return { tracks, list };
}

function mergeHistory(serverTracks: Api.Track[]) {
  const serverById = new Map<number, Api.Track>();
  for (const track of serverTracks) serverById.set(track.id, track);
  const seen = new Set<number>();
  const infos: Api.Track[] = [];
  for (const info of playedSince) {
    if (seen.has(info.id)) continue;
    seen.add(info.id);
    infos.push(serverById.get(info.id) || info);
  }
  for (const info of serverTracks) {
    if (seen.has(info.id)) continue;
    seen.add(info.id);
    infos.push(info);
  }
  if (infos.length > 100) infos.length = 100;
  const { tracks, list } = makeQueue(infos);
  historyState.tracks = tracks;
  historyState.list = list;
}

function prependHistory(track: Track) {
  const list = historyState.list;
  const rest = historyState.tracks
    .filter((t) => t.id !== track.id)
    .slice(0, 99);
  // Keep the selected history row's identity without rebinding another queue.
  const first =
    track._bind?.list === list ? track : new Track({ infoObj: track.infoObj });
  const tracks = [first, ...rest];
  bindList(list, tracks);
  historyState.tracks = tracks;
}

function onTrackChanged() {
  if (!isLogged()) return;
  const track = player.track;
  if (!track || player.trackChangedReason === "restore") return;
  const info = track.infoObj;
  if (!info) return;
  playedSince = [info, ...playedSince.filter((t) => t.id !== info.id)].slice(
    0,
    30,
  );
  if (historyState.loaded) {
    prependHistory(track);
    if (path()[0] === "history") refresh();
  }
}

function onTrackInfoChanged(info: Api.Track) {
  let touched = false;
  for (const track of searchState.tracks) {
    if (track.id === info.id) {
      track.updateFromApiTrack(info);
      touched = true;
    }
  }
  for (const track of historyState.tracks) {
    if (track.id === info.id) {
      track.updateFromApiTrack(info);
      touched = true;
    }
  }
  if (touched) refresh();
}

function runSearch(raw: string) {
  const query = raw.trim();
  if (!query) {
    clearSearch();
    return;
  }
  if (searchState.loading && searchState.query === query) return;
  const seq = ++searchSeq;
  const gen = generation;
  searchState.input = query;
  searchState.query = query;
  searchState.tracks = [];
  searchState.list = null;
  searchState.loading = true;
  searchState.loaded = false;
  searchState.error = "";
  scrollTo(SEARCH_ROWS, 0);
  refresh();
  void (async () => {
    try {
      const res = await api.get<{ tracks: Api.Track[]; limit?: number }>(
        "tracks?query=" + encodeURIComponent(query),
      );
      if (seq !== searchSeq || gen !== generation || !isLogged()) return;
      if (!res || !Array.isArray(res.tracks)) {
        throw new Error(
          (res as any)?.error ||
            tr("返回数据格式无效", "Invalid response", "応答エラー"),
        );
      }
      const { tracks, list } = makeQueue(res.tracks);
      searchState.tracks = tracks;
      searchState.list = list;
      searchState.loading = false;
      searchState.loaded = true;
      searchState.error = "";
      scrollTo(SEARCH_ROWS, 0);
    } catch (err) {
      if (seq !== searchSeq || gen !== generation || !isLogged()) return;
      searchState.loading = false;
      searchState.loaded = false;
      searchState.error =
        errorText(err) ||
        tr("请求未完成", "Request failed", "通信に失敗しました");
      refresh();
    }
  })();
}

function loadHistory(force = false) {
  if (!isLogged()) return;
  if (historyState.loading) return;
  if (historyState.loaded && !force) return;
  const seq = ++historySeq;
  const gen = generation;
  historyState.loading = true;
  historyState.error = "";
  refresh();
  void (async () => {
    try {
      const res = await api.get<{ tracks: Api.Track[] }>("my/recentplays");
      if (seq !== historySeq || gen !== generation || !isLogged()) return;
      if (!res || !Array.isArray(res.tracks)) {
        throw new Error(
          (res as any)?.error ||
            tr("返回数据格式无效", "Invalid response", "応答エラー"),
        );
      }
      mergeHistory(res.tracks);
      historyState.loading = false;
      historyState.loaded = true;
      historyState.error = "";
      scrollTo(HISTORY_ROWS, 0);
    } catch (err) {
      if (seq !== historySeq || gen !== generation || !isLogged()) return;
      historyState.loading = false;
      historyState.error =
        errorText(err) ||
        tr("请求未完成", "Request failed", "通信に失敗しました");
      refresh();
    }
  })();
}

function clearSearch() {
  searchSeq++;
  searchState.input = "";
  searchState.query = "";
  searchState.tracks = [];
  searchState.list = null;
  searchState.loading = false;
  searchState.loaded = false;
  searchState.error = "";
  scrollTo(SEARCH_ROWS, 0);
  if (path()[0] === "search" && path()[1]) {
    router.nav("search", { pushState: "replace" });
  }
  refresh();
}

function submitSearch(raw?: string) {
  const query = (raw != null ? raw : searchState.input).trim();
  if (!query) {
    if (
      searchState.query ||
      searchState.tracks.length ||
      searchState.error ||
      searchState.loading
    ) {
      clearSearch();
    } else if (searchState.input) {
      searchState.input = "";
      refresh();
    }
    return;
  }
  const current = path();
  const sameRoute =
    current[0] === "search" && String(current[1] ?? "").trim() === query;
  runSearch(query);
  if (!sameRoute) nav("search", query);
}

function syncRoute() {
  if (!isLogged()) return;
  const current = path();
  if (current[0] === "search") {
    const query = String(current[1] ?? "").trim();
    if (query) {
      if (searchState.query !== query) runSearch(query);
      else if (searchState.input !== query) {
        searchState.input = query;
        refresh();
      }
    }
  } else if (current[0] === "history") {
    if (!historyState.loaded && !historyState.loading) loadHistory(false);
  }
}

function resetState() {
  generation++;
  searchSeq++;
  historySeq++;
  searchState.input = "";
  searchState.query = "";
  searchState.tracks = [];
  searchState.list = null;
  searchState.loading = false;
  searchState.loaded = false;
  searchState.error = "";
  historyState.tracks = [];
  historyState.list = new TrackList();
  historyState.loading = false;
  historyState.loaded = false;
  historyState.error = "";
  playedSince = [];
  scrollTo(SEARCH_ROWS, 0);
  scrollTo(HISTORY_ROWS, 0);
  refresh();
}

export function setup() {
  if (installed) return;
  installed = true;
  router.onNavCompleted.add(() => syncRoute());
  user.onSwitchedUser.add(() => {
    resetState();
    if (isLogged()) syncRoute();
  });
  player.onTrackChanged.add(onTrackChanged);
  api.onTrackInfoChanged.add(onTrackInfoChanged);
  syncRoute();
}

function ensureSetup() {
  if (!installed) setup();
}

type MessageAction = { key: string; label: string; run: () => void };

function drawMessage(
  f: Frame,
  box: Box,
  icon: string,
  title: string,
  hints: string[],
  action?: MessageAction,
) {
  const { x, y, w, h } = box;
  const cx = x + w / 2;
  const maxTextW = Math.max(40, w - 24);
  let shownHints = hints.slice();
  let lines = shownHints.length;
  let iconD = 40;
  let iconGap = 10;
  let titleH = 20;
  let hintGap = 7;
  let lineH = 18;
  let btnGap = 9;
  let btnH = 34;
  const calc = (withIcon: boolean) =>
    (withIcon ? iconD + iconGap : 0) +
    titleH +
    (lines ? hintGap + lines * lineH : 0) +
    (action ? btnGap + btnH : 0);
  let useIcon = h - 8 >= calc(true);
  if (!useIcon && calc(false) > h - 4) {
    titleH = 18;
    lineH = 16;
    hintGap = 4;
    btnGap = 6;
    btnH = action ? 30 : 0;
    if (lines > 1 && calc(false) > h - 4) {
      shownHints = shownHints.slice(0, 1);
      lines = shownHints.length;
    }
    if (calc(false) > h - 4) {
      titleH = 16;
      lineH = 13;
      hintGap = 2;
      btnGap = 4;
      btnH = action ? 27 : 0;
    }
    if (lines && calc(false) > h - 4) {
      shownHints = [];
      lines = 0;
    }
    useIcon = false;
  }
  const usedH = calc(useIcon);
  let cy = y + Math.max(3, (h - usedH) / 2);
  if (useIcon) {
    f.rect(cx - iconD / 2, cy, iconD, iconD, iconD / 2, C.tint);
    f.icon(icon, cx, cy + iconD / 2, Math.round(iconD * 0.5), C.accent);
    cy += iconD + iconGap;
  }
  f.text(
    title,
    cx,
    cy + titleH / 2,
    useIcon ? 16 : 15,
    C.ink,
    600,
    maxTextW,
    "center",
  );
  cy += titleH;
  if (lines) {
    cy += hintGap;
    shownHints.forEach((line, index) => {
      f.text(
        line,
        cx,
        cy + lineH / 2 + index * lineH,
        useIcon ? 13 : 12,
        C.muted,
        400,
        maxTextW,
        "center",
      );
    });
    cy += lineH * lines;
  }
  if (action) {
    cy += btnGap;
    const bw = Math.min(104, Math.max(84, w - 48));
    f.button(
      action.key,
      action.label,
      cx - bw / 2,
      cy,
      bw,
      action.run,
      true,
      btnH,
    );
  }
}

function drawSkeleton(f: Frame, box: Box) {
  const { x, y, w, h } = box;
  const rowH = 62;
  const count = Math.max(1, Math.min(5, Math.floor((h - 8) / rowH)));
  for (let index = 0; index < count; index++) {
    const ry = y + 10 + index * rowH;
    if (ry + 52 > y + h) break;
    f.rect(x + 14, ry + 8, 42, 42, 8, C.soft);
    f.rect(
      x + 68,
      ry + 16,
      Math.max(36, Math.min(190, w - 150)),
      10,
      5,
      C.soft,
    );
    f.rect(x + 68, ry + 36, Math.max(28, Math.min(120, w - 220)), 8, 4, C.soft);
    if (w >= 580) f.rect(x + w - 74, ry + 22, 34, 8, 4, C.soft);
  }
}

function drawTable(f: Frame, box: Box, tracks: Track[], rowsKey: string) {
  const wide = box.w >= 580 && box.h >= 104;
  let top = box.y;
  if (wide) {
    const hy = top + 15;
    f.text("#", box.x + 25, hy, 12, C.muted, 400, 42, "center");
    f.text(
      tr("歌曲 / 艺人", "Track / Artist", "曲 / アーティスト"),
      box.x + 108,
      hy,
      12,
      C.muted,
      400,
      Math.max(30, box.w * 0.51 - 114),
    );
    f.text(
      tr("专辑", "Album", "アルバム"),
      box.x + box.w * 0.54,
      hy,
      12,
      C.muted,
      400,
      Math.max(0, box.w * 0.46 - 129),
    );
    f.text(
      tr("时长", "Time", "長さ"),
      box.x + box.w - 48,
      hy,
      12,
      C.muted,
      400,
      48,
      "right",
    );
    f.rect(box.x, top + 31, box.w, 1, 0, C.line);
    top += 32;
  }
  rows(
    f,
    { x: box.x, y: top, w: box.w, h: Math.max(24, box.y + box.h - top) },
    tracks,
    rowsKey,
  );
}

function drawPanel(
  f: Frame,
  box: Box,
  option: {
    title: string;
    right: string;
    mode: "rows" | "loading" | "error" | "empty" | "idle";
    tracks: Track[];
    rowsKey: string;
    icon?: string;
    messageTitle?: string;
    hints?: string[];
    action?: MessageAction;
  },
) {
  const { x, y, w, h } = box;
  f.rect(x, y, w, h, 16, C.line);
  f.rect(x + 1, y + 1, w - 2, h - 2, 15, C.paper);
  const headH = h >= 110 ? 45 : 38;
  const lineY = Math.min(y + headH, y + h);
  f.text(
    option.title,
    x + 18,
    y + headH / 2 + 1,
    13,
    C.ink,
    600,
    Math.max(36, w - 150),
  );
  if (option.right) {
    f.text(
      option.right,
      x + w - 18,
      y + headH / 2 + 1,
      12,
      C.muted,
      400,
      132,
      "right",
    );
  }
  if (lineY < y + h - 2) f.rect(x + 14, lineY, w - 28, 1, 0, C.line);
  const body: Box = {
    x: x + 8,
    y: lineY + 2,
    w: w - 16,
    h: Math.max(16, y + h - lineY - 4),
  };
  if (option.mode === "rows") {
    drawTable(f, body, option.tracks, option.rowsKey);
  } else if (option.mode === "loading") {
    drawSkeleton(f, body);
  } else {
    drawMessage(
      f,
      body,
      option.icon || ICONS.search,
      option.messageTitle || option.title,
      option.hints || [],
      option.action,
    );
  }
}

export const search: Page = (f, b) => {
  ensureSetup();
  const { x, y, w, h } = b;
  const dense = h < 300;
  const compact = dense || h < 430;
  let barY: number;
  let barH: number;
  if (dense) {
    f.text(tr("搜索", "Search", "検索"), x, y + 16, 21, C.ink, 700);
    barY = y + 33;
    barH = 40;
  } else if (compact) {
    const titleY = y + 13;
    f.text("SEARCH", x, titleY, 10, C.accent, 700);
    f.text(tr("搜索", "Search", "検索"), x, titleY + 20, 24, C.ink, 700);
    barY = titleY + 44;
    barH = 42;
  } else {
    const titleY = y + 13;
    f.text("SEARCH", x, titleY, 10, C.accent, 700);
    f.text(tr("搜索", "Search", "検索"), x, titleY + 21, 27, C.ink, 700);
    f.text(
      tr(
        "在音乐库中查找歌曲、艺人或专辑",
        "Search songs, artists, or albums",
        "曲・アーティスト・アルバムを検索",
      ),
      x,
      titleY + 50,
      13,
      C.muted,
      400,
      w,
    );
    barY = titleY + 67;
    barH = 46;
  }
  const narrowBar = w < 360;
  const btnW = narrowBar ? 72 : 78;
  const clearW = narrowBar ? 58 : 62;
  const gap = narrowBar ? 6 : 8;
  const inputW = Math.max(80, w - clearW - btnW - gap * 2);
  const clearX = x + inputW + gap;
  const goX = clearX + clearW + gap;
  const canClear = Boolean(
    searchState.input ||
    searchState.query ||
    searchState.tracks.length ||
    searchState.error ||
    searchState.loading,
  );
  f.input(SEARCH_INPUT, x, barY, inputW, barH, {
    value: searchState.input,
    placeholder: tr("搜索歌曲、艺人", "Search music", "曲・アーティスト"),
    onChange: (value) => {
      searchState.input = value;
    },
    onSubmit: (value) => {
      submitSearch(value);
    },
  });
  f.button(
    SEARCH_CLEAR,
    tr("清空", "Clear", "消去"),
    clearX,
    barY,
    clearW,
    () => clearSearch(),
    false,
    barH,
    !canClear,
  );
  f.button(
    SEARCH_GO,
    tr("搜索", "Search", "検索"),
    goX,
    barY,
    btnW,
    () => submitSearch(),
    true,
    barH,
    !searchState.input.trim() ||
      (searchState.loading && searchState.input.trim() === searchState.query),
  );
  const cardY = barY + barH + (dense ? 10 : compact ? 12 : 16);
  const cardH = Math.max(72, y + h - cardY);
  const cardBox: Box = { x, y: cardY, w, h: cardH };
  const query = searchState.query;
  const tracks = searchState.tracks;
  if (searchState.loading) {
    drawPanel(f, cardBox, {
      title: tr("正在搜索…", "Searching…", "検索中…"),
      right: query ? `“${query}”` : "",
      mode: "loading",
      tracks: [],
      rowsKey: SEARCH_ROWS,
    });
  } else if (searchState.error) {
    drawPanel(f, cardBox, {
      title: tr("搜索结果", "Results", "検索結果"),
      right: "",
      mode: "error",
      tracks: [],
      rowsKey: SEARCH_ROWS,
      icon: ICONS.alert,
      messageTitle: tr("搜索失败", "Search failed", "検索に失敗しました"),
      hints: [
        searchState.error,
        tr(
          "请检查网络后重试",
          "Check your connection and retry",
          "接続を確認して再試行してください",
        ),
      ],
      action: {
        key: SEARCH_RETRY,
        label: tr("重试", "Retry", "再試行"),
        run: () => {
          runSearch(searchState.query);
        },
      },
    });
  } else if (!query) {
    drawPanel(f, cardBox, {
      title: tr("开始搜索", "Start searching", "検索を開始"),
      right: "",
      mode: "idle",
      tracks: [],
      rowsKey: SEARCH_ROWS,
      icon: ICONS.search,
      messageTitle: tr(
        "搜点什么吧",
        "Search for something",
        "検索してみましょう",
      ),
      hints: [
        tr(
          "输入歌曲、艺人或专辑",
          "Enter a song, artist, or album",
          "曲・アーティスト・アルバムを入力",
        ),
        tr(
          "按 Enter 或点击“搜索”开始",
          "Press Enter or tap Search to start",
          "Enter または「検索」で開始",
        ),
      ],
    });
  } else if (!searchState.loaded) {
    drawPanel(f, cardBox, {
      title: tr("正在搜索…", "Searching…", "検索中…"),
      right: "",
      mode: "loading",
      tracks: [],
      rowsKey: SEARCH_ROWS,
    });
  } else if (!tracks.length) {
    drawPanel(f, cardBox, {
      title: tr("搜索结果", "Results", "検索結果"),
      right: countText(0),
      mode: "empty",
      tracks: [],
      rowsKey: SEARCH_ROWS,
      icon: ICONS.search,
      messageTitle: tr(
        "没有找到相关内容",
        "No results found",
        "該当する曲がありません",
      ),
      hints: [
        tr(
          `没有匹配“${query}”的歌曲`,
          `No songs match “${query}”`,
          `「${query}」に一致する曲がありません`,
        ),
        tr(
          "换个更短的关键词试试",
          "Try a shorter keyword",
          "短いキーワードでお試しください",
        ),
      ],
    });
  } else {
    drawPanel(f, cardBox, {
      title: tr("搜索结果", "Results", "検索結果"),
      right: countText(tracks.length, true),
      mode: "rows",
      tracks,
      rowsKey: SEARCH_ROWS,
    });
  }
};

export const history: Page = (f, b) => {
  ensureSetup();
  const { x, y, w, h } = b;
  const dense = h < 300;
  const compact = dense || h < 430;
  const narrowBar = w < 360;
  const btnW = narrowBar ? 70 : 78;
  let titleCenter: number;
  let btnH: number;
  let cardY: number;
  if (dense) {
    titleCenter = y + 16;
    btnH = 32;
    f.text(
      tr("最近播放", "Recently played", "最近再生した曲"),
      x,
      titleCenter,
      21,
      C.ink,
      700,
    );
    cardY = y + 38;
  } else if (compact) {
    const titleY = y + 13;
    titleCenter = titleY + 20;
    btnH = 34;
    f.text("HISTORY", x, titleY, 10, C.accent, 700);
    f.text(
      tr("最近播放", "Recently played", "最近再生した曲"),
      x,
      titleCenter,
      24,
      C.ink,
      700,
    );
    cardY = titleY + 50;
  } else {
    const titleY = y + 13;
    titleCenter = titleY + 21;
    btnH = 36;
    f.text("HISTORY", x, titleY, 10, C.accent, 700);
    f.text(
      tr("最近播放", "Recently played", "最近再生した曲"),
      x,
      titleCenter,
      27,
      C.ink,
      700,
    );
    f.text(
      tr("按最近播放时间排列", "Most recent first", "新しい順に表示"),
      x,
      titleY + 50,
      13,
      C.muted,
      400,
      Math.max(40, w - btnW - 24),
    );
    cardY = titleY + 66;
  }
  const btnX = x + w - btnW;
  const btnY = titleCenter - btnH / 2;
  f.button(
    HISTORY_REFRESH,
    tr("刷新", "Refresh", "更新"),
    btnX,
    btnY,
    btnW,
    () => loadHistory(true),
    false,
    btnH,
    historyState.loading,
  );
  const cardH = Math.max(72, y + h - cardY);
  const cardBox: Box = { x, y: cardY, w, h: cardH };
  const tracks = historyState.tracks;
  if (historyState.error) {
    drawPanel(f, cardBox, {
      title: tr("播放记录", "Play history", "再生履歴"),
      right: "",
      mode: "error",
      tracks: [],
      rowsKey: HISTORY_ROWS,
      icon: ICONS.alert,
      messageTitle: tr("加载失败", "Failed to load", "読み込みに失敗しました"),
      hints: [
        historyState.error,
        tr(
          "请稍后重试",
          "Please try again later",
          "後でもう一度お試しください",
        ),
      ],
      action: {
        key: HISTORY_RETRY,
        label: tr("重试", "Retry", "再試行"),
        run: () => {
          loadHistory(true);
        },
      },
    });
  } else if (historyState.loading && !tracks.length) {
    drawPanel(f, cardBox, {
      title: tr("正在加载…", "Loading…", "読み込み中…"),
      right: "",
      mode: "loading",
      tracks: [],
      rowsKey: HISTORY_ROWS,
    });
  } else if (!tracks.length) {
    if (!historyState.loaded) {
      drawPanel(f, cardBox, {
        title: tr("正在加载…", "Loading…", "読み込み中…"),
        right: "",
        mode: "loading",
        tracks: [],
        rowsKey: HISTORY_ROWS,
      });
    } else {
      drawPanel(f, cardBox, {
        title: tr("播放记录", "Play history", "再生履歴"),
        right: countText(0),
        mode: "empty",
        tracks: [],
        rowsKey: HISTORY_ROWS,
        icon: ICONS.history,
        messageTitle: tr(
          "还没有播放记录",
          "No listening history yet",
          "再生履歴はまだありません",
        ),
        hints: [
          tr("播放任意一首歌曲后", "Play a song and it will", "曲を再生すると"),
          tr("它会出现在这里", "show up here", "ここに表示されます"),
        ],
      });
    }
  } else {
    drawPanel(f, cardBox, {
      title: tr("播放记录", "Play history", "再生履歴"),
      right: historyState.loading
        ? tr("刷新中…", "Refreshing…", "更新中…")
        : countText(tracks.length, true),
      mode: "rows",
      tracks,
      rowsKey: HISTORY_ROWS,
    });
  }
};
