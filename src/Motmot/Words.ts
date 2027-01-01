// file: Words.ts — 歌词查看与歌词编辑（Motmot 页面）

import { Api } from "../API/apidef";
import { api } from "../API/Api";
import { user } from "../API/User";
import { router } from "../Infra/Router";
import { Line, Lyrics, parse, serialize, Span } from "../Lyrics/Lyrics";
import { playerCore as player } from "../Player/PlayerCore";
import { rhythmEnabled } from "../Player/Rhythm";
import { Track } from "../Track/Track";
import {
  Action,
  Box,
  Frame,
  Page,
  clock,
  colors as C,
  nav,
  notify,
  path,
  canvasPoint,
  reducedMotion,
  refresh,
  scrollTo,
  toggle,
} from "./Frame";
import { library } from "./Library";
import { lang, setCanvasLang, tr } from "./Locale";
import { regions } from "./Inspector";
import { lyricWave } from "./MusicMotion";
import { drawRuby, layoutRuby, RubyLayout, Sweep } from "./LyricRuby";

/* ------------------------------------------------------------------ */
/* 基础工具                                                           */
/* ------------------------------------------------------------------ */

const ICON = {
  back: "M15 5L8 12L15 19",
  note: "M9 18V5L20 3V16M9 18A3 3 0 1 1 3 18A3 3 0 1 1 9 18M20 16A3 3 0 1 1 14 16A3 3 0 1 1 20 16",
  target:
    "M12 2V5M12 19V22M2 12H5M19 12H22M12 7A5 5 0 1 0 12 17A5 5 0 1 0 12 7",
  warning: "M12 3L22 20H2L12 3ZM12 9V14M12 17V17.5",
};

type TextWeight = number;

const clamp = (v: number, min: number, max: number) =>
  Math.max(min, Math.min(max, v));

function artistName(artist: string | undefined) {
  return artist || tr("未知艺人", "Unknown artist", "不明なアーティスト");
}

function errorText(e: unknown, fallback: string): string {
  let msg = "";
  if (e instanceof Error) msg = e.message;
  else if (typeof e === "string") msg = e;
  else if (e != null) msg = String(e);
  msg = msg.trim();
  if (!msg) return fallback;
  if (msg === "track_changed")
    return tr(
      "这首歌已在其他地方被修改，请重新读取后再保存",
      "This song changed elsewhere. Reload before saving.",
      "他の場所で変更されました。再読み込みしてから保存してください",
    );
  if (msg === "track_not_found")
    return tr(
      "歌曲不存在，或没有权限访问",
      "Song not found or access denied",
      "曲が見つからないか、アクセス権がありません",
    );
  if (msg === "no_login")
    return tr(
      "登录已失效，请重新登录",
      "Session expired. Please sign in again.",
      "ログインの有効期限が切れました。再度ログインしてください",
    );
  if (/^HTTP status \d+$/.test(msg)) {
    const code = msg.slice(12).trim();
    return tr(
      `服务器返回错误（${code}）`,
      `Server error (${code})`,
      `サーバーエラー（${code}）`,
    );
  }
  return msg;
}

function inBox(b: Box | null, x: number, y: number) {
  return !!b && x >= b.x && y >= b.y && x < b.x + b.w && y < b.y + b.h;
}

/** 把纯文本歌词包装成可排版的 Lyrics 对象（解析失败或未使用 LRC 时兜底）。 */
function rawLyrics(text: string): Lyrics {
  const lines: Line[] = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((s, i) => ({
      startTime: null,
      orderTime: i,
      translation: null,
      rawLine: null,
      spans: [{ text: s, ruby: null, startTime: null, timeStamp: null }],
    }));
  return { lines, lang: "", translationLang: "", bpm: null };
}

/**
 * 中文/英文混排换行：中文逐字可断，英文单词尽量整体换行，
 * 超长单词再按码点拆开。统一用加粗字重测量，避免高亮加粗时溢出。
 */
function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  font: string,
  maxWidth: number,
  language?: string,
): string[] {
  const width = Math.max(16, maxWidth);
  ctx.save();
  if (language) setCanvasLang(ctx, language);
  ctx.font = font;
  const out: string[] = [];
  const fits = (s: string) => ctx.measureText(s).width <= width;
  for (const para of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (!para) {
      out.push("");
      continue;
    }
    const tokens = para.match(
      /[\u2e80-\u9fff\u3000-\u30ff\uff00-\uffef]|[^\s\u2e80-\u9fff\u3040-\u30ff]+|\s+/g,
    ) || [para];
    let line = "";
    for (const tok of tokens) {
      if (!line && /^\s+$/.test(tok)) continue;
      if (fits(line + tok)) {
        line += tok;
        continue;
      }
      if (line) {
        out.push(line.replace(/\s+$/, ""));
        line = "";
      }
      if (fits(tok)) {
        line = tok.replace(/^\s+/, "");
      } else {
        for (const ch of Array.from(tok)) {
          if (line && !fits(line + ch)) {
            out.push(line);
            line = "";
          }
          line += ch;
        }
      }
    }
    out.push(line);
  }
  ctx.restore();
  return out.length ? out : [""];
}

/* ------------------------------------------------------------------ */
/* 排版与绘制                                                         */
/* ------------------------------------------------------------------ */

interface Typ {
  language: string;
  translationLang: string;
  size: number;
  lineH: number;
  transSize: number;
  transLineH: number;
  rowPad: number;
  gap: number;
  tsSize: number;
  tsW: number;
}

function typography(
  width: number,
  reading: boolean,
  language: string,
  translationLang: string,
): Typ {
  // Wrap once at the largest size. Adjacent rows can recede without reflow.
  const size =
    (width >= 760 ? 22 : width >= 540 ? 20 : width >= 330 ? 18 : 17) +
    (reading ? (width >= 540 ? 5 : 3) : 0);
  const transSize = Math.max(12, Math.round(size * 0.64));
  return {
    language,
    translationLang,
    size,
    lineH: Math.round(size * 1.5),
    transSize,
    transLineH: Math.round(transSize * 1.5),
    rowPad: width >= 540 ? 9 : 7,
    gap: 3,
    tsSize: width >= 540 ? 12 : 11,
    tsW: width < 320 ? 40 : width < 540 ? 46 : 58,
  };
}

interface RowModel {
  index: number;
  time: number | null;
  timeText: string;
  text: string;
  lines: string[];
  ruby?: RubyLayout;
  segmented: boolean;
  nextTime?: number;
  trans: string[];
  height: number;
  textH: number;
  top: number;
  groupStart: number;
  groupEnd: number;
}

interface RowLayout {
  source: Lyrics;
  untimedLabel: string;
  width: number;
  typ: Typ;
  rows: RowModel[];
  timed: RowModel[];
  bodyH: number;
}

function computeLayout(
  cached: RowLayout | null,
  parsed: Lyrics,
  width: number,
  ctx: CanvasRenderingContext2D,
  untimedLabel: string,
  reading = false,
): RowLayout {
  const language = parsed.lang || lang();
  const translationLang = parsed.translationLang || language;
  if (
    cached?.source === parsed &&
    cached.width === width &&
    cached.typ.language === language &&
    cached.typ.translationLang === translationLang &&
    cached.untimedLabel === untimedLabel
  )
    return cached;
  const typ = typography(
    width,
    reading && parsed.lines.some((line) => line.startTime != null),
    language,
    translationLang,
  );
  const textW = Math.max(40, width - typ.tsW - 20);
  const boldFont = `700 ${typ.size}px Arial, sans-serif`;
  const transFont = `400 ${typ.transSize}px Arial, sans-serif`;
  const rows: RowModel[] = [];
  let cursor = 0;
  for (const line of parsed.lines) {
    if (!line.spans || !line.spans.length) continue;
    const text = line.spans.map((s) => s.text).join("");
    const segmented =
      reading &&
      line.startTime != null &&
      line.spans.some((s) => s.timeStamp && s.timeStamp.time > line.startTime!);
    const ruby =
      segmented || line.spans.some((s) => s.ruby)
        ? layoutRuby(
            ctx,
            line.spans,
            textW,
            typ.size,
            typ.lineH,
            language,
            segmented,
          )
        : undefined;
    const time =
      line.startTime != null && line.startTime >= 0 ? line.startTime : null;
    const timeText = time != null ? clock(time) : untimedLabel;
    const lines = ruby ? [] : wrapText(ctx, text, boldFont, textW, language);
    const trans = line.translation
      ? wrapText(ctx, line.translation, transFont, textW, translationLang)
      : [];
    const textH = ruby?.height ?? lines.length * typ.lineH;
    const transH = trans.length ? typ.gap + trans.length * typ.transLineH : 0;
    const height = typ.rowPad * 2 + textH + transH;
    rows.push({
      index: rows.length,
      time,
      timeText,
      text,
      lines,
      ruby,
      segmented,
      trans,
      height,
      textH,
      top: cursor,
      groupStart: -1,
      groupEnd: -1,
    });
    cursor += height;
  }
  // Stamping in the editor can change a time without reordering the draft.
  const timed = rows
    .filter((r) => r.time != null)
    .sort((a, b) => a.time! - b.time!);
  for (let i = 1; i < timed.length; i++) timed[i - 1].nextTime = timed[i].time!;
  return {
    source: parsed,
    untimedLabel,
    width,
    typ,
    rows,
    timed,
    bodyH: cursor,
  };
}

function drawRowText(
  f: Frame,
  typ: Typ,
  row: RowModel,
  x: number,
  y: number,
  width: number,
  color: string,
  weight: TextWeight,
  transColor: string,
  tsColor: string,
  tsWeight: TextWeight,
  translationAlpha = 1,
  sweep?: Sweep,
) {
  const textX = x + typ.tsW + 12;
  const textW = Math.max(40, width - typ.tsW - 20);
  if (row.timeText) {
    f.text(
      row.timeText,
      textX - 8,
      y + typ.rowPad + (row.ruby?.lines[0].center ?? typ.lineH / 2),
      typ.tsSize,
      tsColor,
      tsWeight,
      typ.tsW - 2,
      "right",
    );
  }
  if (row.ruby)
    drawRuby(
      f,
      row.ruby,
      textX,
      y + typ.rowPad,
      color,
      weight,
      Infinity,
      sweep,
    );
  for (let i = 0; i < row.lines.length; i++) {
    f.text(
      row.lines[i],
      textX,
      y + typ.rowPad + i * typ.lineH + typ.lineH / 2,
      typ.size,
      color,
      weight,
      textW,
      "left",
      typ.language,
    );
  }
  const ty0 = y + typ.rowPad + row.textH + typ.gap;
  f.ctx.globalAlpha *= translationAlpha;
  for (let j = 0; j < row.trans.length; j++) {
    f.text(
      row.trans[j],
      textX,
      ty0 + j * typ.transLineH + typ.transLineH / 2,
      typ.transSize,
      transColor,
      400,
      textW,
      "left",
      typ.translationLang,
    );
  }
}

// Both the time index and vertical offsets are sorted when the layout is built.
function firstAfter(rows: RowModel[], value: number, byTime: boolean) {
  let lo = 0,
    hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const row = rows[mid];
    if ((byTime ? row.time! : row.top + row.height) <= value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function findCurrentRow(layout: RowLayout, time: number) {
  const index = firstAfter(layout.timed, time, true);
  return layout.timed[index - 1]?.index ?? -1;
}

function drawBackButton(f: Frame, x: number, y: number, action: Action) {
  const hover = f.hit(x, y, 40, 40, action);
  if (hover) f.rect(x + 2, y + 2, 36, 36, 18, C.soft);
  f.icon(ICON.back, x + 20, y + 20, 21, C.ink);
}

interface StateButton {
  label: string;
  action: () => unknown;
  solid?: boolean;
  primary?: boolean;
  width?: number;
}

function drawCenterState(
  f: Frame,
  area: Box,
  opts: {
    icon: string;
    title: string;
    message?: string;
    buttons?: StateButton[];
    accentIcon?: boolean;
  },
) {
  const { x, y, w, h } = area;
  const pad = 18;
  const msgW = Math.max(120, w - pad * 2 - 24);
  const font = "400 13px Arial, sans-serif";
  f.ctx.save();
  f.ctx.font = font;
  const msgLines = opts.message
    ? wrapText(f.ctx, opts.message, "700 13px Arial, sans-serif", msgW)
    : [];
  f.ctx.restore();
  const msgH = msgLines.length * 20;
  const buttons = opts.buttons || [];
  const btnWDefault = 112;
  const btnGap = 10;
  const btnRowW =
    buttons.reduce((a, b) => a + (b.width || btnWDefault), 0) +
    Math.max(0, buttons.length - 1) * btnGap;
  const stackH =
    58 +
    (opts.title ? 26 + 10 : 0) +
    (msgLines.length ? msgH + 8 : 0) +
    (buttons.length ? 46 + 16 : 0);
  let cy = y + Math.max(16, (h - stackH) / 2);
  const cx = x + w / 2;
  // 图标圆
  f.rect(cx - 29, cy, 58, 58, 29, opts.accentIcon ? C.tint : C.soft);
  f.icon(opts.icon, cx, cy + 29, 25, opts.accentIcon ? C.accent : C.muted);
  cy += 58;
  if (opts.title) {
    cy += 10;
    f.text(opts.title, cx, cy + 9, 16, C.ink, 700, w - pad * 2, "center");
    cy += 26;
  }
  if (msgLines.length) {
    cy += 6;
    for (const line of msgLines) {
      f.text(line, cx, cy + 9, 13, C.muted, 400, msgW + 4, "center");
      cy += 20;
    }
  }
  if (buttons.length) {
    cy += 14;
    let bx = cx - btnRowW / 2;
    for (let i = 0; i < buttons.length; i++) {
      const b = buttons[i];
      const bw = b.width || btnWDefault;
      f.button(
        "state-btn-" + i + "-" + b.label,
        b.label,
        bx,
        cy,
        bw,
        b.action,
        !!b.solid,
        40,
      );
      bx += bw + btnGap;
    }
  }
}

/* ------------------------------------------------------------------ */
/* 歌词状态                                                           */
/* ------------------------------------------------------------------ */

interface LyricsState {
  token: number;
  trackId: number | null;
  trackRef: Track | null;
  lyricsText: string | null;
  parsed: Lyrics | null;
  fallback: Lyrics | null;
  parseError: string;
  parsedFor: string | null;
  loading: boolean;
  loadingFor: number;
  error: string;
  follow: boolean;
  motion: ReadingMotion | null;
  layout: RowLayout | null;
  scrollBox: Box | null;
}

const L: LyricsState = {
  token: 0,
  trackId: null,
  trackRef: null,
  lyricsText: null,
  parsed: null,
  fallback: null,
  parseError: "",
  parsedFor: null,
  loading: false,
  loadingFor: -1,
  error: "",
  follow: true,
  motion: null,
  layout: null,
  scrollBox: null,
};

function resetLyricsData() {
  L.token++;
  L.trackId = null;
  L.trackRef = null;
  L.lyricsText = null;
  L.parsed = null;
  L.fallback = null;
  L.parseError = "";
  L.parsedFor = null;
  L.loading = false;
  L.loadingFor = -1;
  L.error = "";
  L.follow = true;
  L.motion = null;
  L.layout = null;
  L.scrollBox = null;
}

function ensureLyricsParsed() {
  const text = L.lyricsText ?? "";
  if (L.parsedFor === text) return;
  L.parsedFor = text;
  L.layout = null;
  if (!text.trim()) {
    L.parsed = null;
    L.fallback = null;
    L.parseError = "";
    return;
  }
  try {
    L.parsed = parse(text);
    L.fallback = null;
    L.parseError = "";
  } catch (e) {
    L.parsed = null;
    L.fallback = rawLyrics(text);
    L.parseError = errorText(
      e,
      tr("歌词解析失败", "Couldn't parse lyrics", "歌詞の解析に失敗しました"),
    );
  }
}

function startLoadLyrics(t: Track, token: number) {
  if (L.loading) return;
  L.loading = true;
  L.loadingFor = token;
  L.error = "";
  let task: Promise<string>;
  try {
    task = Promise.resolve(t.getLyrics());
  } catch (e) {
    L.loading = false;
    L.error = errorText(
      e,
      tr(
        "读取歌词失败",
        "Couldn't load lyrics",
        "歌詞の読み込みに失敗しました",
      ),
    );
    return;
  }
  task.then(
    (text) => {
      if (token !== L.token || L.trackId !== t.id || user.state !== "logged")
        return;
      L.loading = false;
      L.loadingFor = -1;
      L.lyricsText = text ?? "";
      refresh();
    },
    (err) => {
      if (token !== L.token || L.trackId !== t.id || user.state !== "logged")
        return;
      L.loading = false;
      L.loadingFor = -1;
      L.error = errorText(
        err,
        tr(
          "读取歌词失败",
          "Couldn't load lyrics",
          "歌詞の読み込みに失敗しました",
        ),
      );
      refresh();
    },
  );
}

function syncLyricsTrack(t: Track | null) {
  if (!t) {
    if (
      L.trackId !== null ||
      L.lyricsText !== null ||
      L.loading ||
      L.error ||
      L.trackRef
    )
      resetLyricsData();
    return;
  }
  if (L.trackId !== t.id) {
    resetLyricsData();
    L.trackId = t.id;
    L.trackRef = t;
    if (t.lyrics != null) {
      L.lyricsText = t.lyrics;
    } else {
      startLoadLyrics(t, L.token);
    }
    return;
  }
  L.trackRef = t;
  if (t.lyrics != null) {
    if (L.lyricsText !== t.lyrics || L.loading || L.error) {
      L.token++;
      L.loading = false;
      L.loadingFor = -1;
      L.error = "";
      L.lyricsText = t.lyrics ?? "";
    }
  } else if (!L.loading && !L.error && !t.isLyricsGotten()) {
    startLoadLyrics(t, L.token);
  }
}

function retryLyrics() {
  const t = player.track;
  if (!t) return;
  if (L.trackId !== t.id) resetLyricsData();
  L.token++;
  L.trackId = t.id;
  L.trackRef = t;
  L.loading = false;
  L.error = "";
  L.lyricsText = null;
  L.layout = null;
  L.parsed = null;
  L.fallback = null;
  L.parseError = "";
  L.parsedFor = null;
  startLoadLyrics(t, L.token);
}

/* ------------------------------------------------------------------ */
/* 歌词编辑状态                                                       */
/* ------------------------------------------------------------------ */

type EditMode = "source" | "preview";

interface SpanRef {
  span: Span;
  index: number;
}

interface StampGroup {
  rowIndex: number;
  line: Line;
  start: Span;
  spans: SpanRef[];
}

interface EditState {
  token: number;
  routeKey: string;
  userKey: string;
  explicitId: number | null;
  rawId: string | undefined;
  loading: boolean;
  error: string;
  empty: boolean;
  track: Track | null;
  original: string;
  draft: string;
  dirty: boolean;
  mode: EditMode;
  parsed: Lyrics | null;
  fallback: Lyrics | null;
  parsedFor: string | null;
  parseError: string;
  groups: StampGroup[];
  groupCursor: number;
  saving: boolean;
  saveError: string;
  confirmLeave: boolean;
  previewLayout: RowLayout | null;
  scrollBox: Box | null;
  centerTarget: boolean;
}

const E: EditState = {
  token: 0,
  routeKey: "",
  userKey: "",
  explicitId: null,
  rawId: undefined,
  loading: false,
  error: "",
  empty: false,
  track: null,
  original: "",
  draft: "",
  dirty: false,
  mode: "source",
  parsed: null,
  fallback: null,
  parsedFor: null,
  parseError: "",
  groups: [],
  groupCursor: 0,
  saving: false,
  saveError: "",
  confirmLeave: false,
  previewLayout: null,
  scrollBox: null,
  centerTarget: false,
};

const EDIT_PREVIEW_KEY = "motmot-edit-preview";

function resetEdit() {
  E.token++;
  E.routeKey = "";
  E.userKey = "";
  E.explicitId = null;
  E.rawId = undefined;
  E.loading = false;
  E.error = "";
  E.empty = false;
  E.track = null;
  E.original = "";
  E.draft = "";
  E.dirty = false;
  E.mode = "source";
  E.parsed = null;
  E.fallback = null;
  E.parsedFor = null;
  E.parseError = "";
  E.groups = [];
  E.groupCursor = 0;
  E.saving = false;
  E.saveError = "";
  E.confirmLeave = false;
  E.previewLayout = null;
  E.scrollBox = null;
  E.centerTarget = false;
}

function buildGroups(parsed: Lyrics | null): StampGroup[] {
  if (!parsed) return [];
  const groups: StampGroup[] = [];
  let rowIndex = 0;
  for (const line of parsed.lines) {
    if (!line.spans || !line.spans.length) continue;
    let current: StampGroup | null = null;
    for (let i = 0; i < line.spans.length; i++) {
      const span = line.spans[i];
      if (span.timeStamp) {
        current = {
          rowIndex,
          line,
          start: span,
          spans: [{ span, index: i }],
        };
        groups.push(current);
      } else if (!current) {
        current = {
          rowIndex,
          line,
          start: span,
          spans: [{ span, index: i }],
        };
        groups.push(current);
      } else {
        current.spans.push({ span, index: i });
      }
    }
    rowIndex++;
  }
  return groups;
}

function ensureEditParsed() {
  if (E.parsedFor === E.draft) return;
  E.parsedFor = E.draft;
  if (!E.draft.trim()) {
    E.parsed = parse(E.draft);
    E.fallback = null;
    E.parseError = "";
    E.groups = [];
    E.groupCursor = 0;
    return;
  }
  try {
    E.parsed = parse(E.draft);
    E.fallback = null;
    E.parseError = "";
    E.groups = buildGroups(E.parsed);
  } catch (e) {
    E.parsed = null;
    E.fallback = rawLyrics(E.draft);
    E.parseError = errorText(
      e,
      tr("歌词解析失败", "Couldn't parse lyrics", "歌詞の解析に失敗しました"),
    );
    E.groups = [];
  }
  if (E.groupCursor > E.groups.length)
    E.groupCursor = Math.max(0, E.groups.length);
  if (E.groupCursor < 0) E.groupCursor = 0;
}

function initEditTrack(t: Track, lyrics: string) {
  E.loading = false;
  E.error = "";
  E.empty = false;
  E.track = t;
  E.original = lyrics;
  E.draft = lyrics;
  E.dirty = false;
  E.mode = t.canEdit ? "source" : "preview";
  E.parsed = null;
  E.fallback = null;
  E.parsedFor = null;
  E.parseError = "";
  E.groups = [];
  E.groupCursor = 0;
  E.saving = false;
  E.saveError = "";
  E.confirmLeave = false;
  E.previewLayout = null;
  E.scrollBox = null;
  E.centerTarget = false;
  scrollTo(EDIT_PREVIEW_KEY, 0);
}

function failEdit(e: unknown, token: number) {
  if (
    token !== E.token ||
    user.state !== "logged" ||
    currentUserKey() !== E.userKey
  )
    return;
  E.loading = false;
  E.error = errorText(
    e,
    tr("读取失败", "Couldn't load", "読み込みに失敗しました"),
  );
  refresh();
}

function loadEditLyrics(t: Track, token: number) {
  const apply = (text: string | null | undefined) => {
    if (
      token !== E.token ||
      user.state !== "logged" ||
      currentUserKey() !== E.userKey
    )
      return;
    initEditTrack(t, text ?? "");
    refresh();
  };
  if (t.lyrics != null) {
    apply(t.lyrics);
    return;
  }
  let task: Promise<string>;
  try {
    task = Promise.resolve(t.getLyrics());
  } catch (e) {
    failEdit(e, token);
    return;
  }
  task.then(
    (text) => apply(text),
    (err) => failEdit(err, token),
  );
}

async function fetchTrackForEdit(id: number, token: number) {
  try {
    const data = await api.get<Api.Track>("tracks/" + id);
    if (
      token !== E.token ||
      user.state !== "logged" ||
      currentUserKey() !== E.userKey
    )
      return;
    if (!data || typeof data.id !== "number")
      throw new Error(
        tr("歌曲数据无效", "Invalid song data", "曲データが無効です"),
      );
    const t = new Track({ infoObj: data });
    if (t.lyrics != null) {
      initEditTrack(t, t.lyrics);
      refresh();
      return;
    }
    let text: string;
    try {
      text = await t.getLyrics();
    } catch (e) {
      failEdit(e, token);
      return;
    }
    if (
      token !== E.token ||
      user.state !== "logged" ||
      currentUserKey() !== E.userKey
    )
      return;
    initEditTrack(t, text ?? "");
    refresh();
  } catch (e) {
    failEdit(e, token);
  }
}

function beginEditLoad(explicitId: number | null, rawId: string | undefined) {
  E.token++;
  const token = E.token;
  E.explicitId = explicitId;
  E.rawId = rawId;
  E.loading = true;
  E.error = "";
  E.empty = false;
  E.track = null;
  E.original = "";
  E.draft = "";
  E.dirty = false;
  E.parsed = null;
  E.fallback = null;
  E.parsedFor = null;
  E.parseError = "";
  E.groups = [];
  E.groupCursor = 0;
  E.saving = false;
  E.saveError = "";
  E.confirmLeave = false;
  E.previewLayout = null;
  E.scrollBox = null;
  E.centerTarget = false;
  if (rawId !== undefined && rawId !== "" && explicitId === null) {
    E.loading = false;
    E.error = tr("歌曲编号无效", "Invalid song ID", "曲 ID が無効です");
    return;
  }
  if (explicitId != null) {
    void fetchTrackForEdit(explicitId, token);
    return;
  }
  const t = player.track ?? library.selected ?? null;
  if (!t) {
    E.loading = false;
    E.empty = true;
    return;
  }
  loadEditLyrics(t, token);
}

function syncEditRoute(explicitId: number | null, rawId: string | undefined) {
  const uk = currentUserKey();
  const routeKey =
    uk + "|" + (rawId == null || rawId === "" ? "current" : rawId);
  if (E.routeKey !== routeKey) {
    resetEdit();
    E.routeKey = routeKey;
    E.userKey = uk;
    beginEditLoad(explicitId, rawId);
  }
}

function setDraft(next: string) {
  E.draft = next;
  E.dirty = next !== E.original;
  E.saveError = "";
  E.parsed = null;
  E.fallback = null;
  E.parsedFor = null;
  E.parseError = "";
  E.groups = [];
  E.groupCursor = 0;
}

function onSourceChange(v: string) {
  if (!E.track || !E.track.canEdit) return;
  if (v === E.draft) return;
  setDraft(v);
}

function onSourceKeyDown(ev: KeyboardEvent) {
  if (!ev.ctrlKey || (ev.key !== "r" && ev.key !== "R")) return;
  const el = ev.target;
  if (!(el instanceof HTMLTextAreaElement)) return;
  ev.preventDefault();
  if (!E.track || !E.track.canEdit) return;
  const value = el.value;
  const start = el.selectionStart ?? value.length;
  const end = el.selectionEnd ?? start;
  const selected = value.substring(start, end);
  const inserted = "[" + selected + "]{}";
  const next = value.substring(0, start) + inserted + value.substring(end);
  setDraft(next);
  const pos = start === end ? start + 1 : start + 1 + selected.length + 2;
  refresh();
  const restore = (tries: number) => {
    requestAnimationFrame(() => {
      const active = document.activeElement;
      const ta =
        active instanceof HTMLTextAreaElement
          ? active
          : el.isConnected
            ? el
            : null;
      if (!ta) return;
      try {
        ta.setSelectionRange(pos, pos);
      } catch {
        return;
      }
      if (tries > 0 && ta.value !== next) restore(tries - 1);
    });
  };
  restore(1);
}

function discardEdit() {
  if (!E.track || !E.track.canEdit) return;
  if (!E.dirty) return;
  E.draft = E.original;
  E.dirty = false;
  E.saveError = "";
  E.parsed = null;
  E.fallback = null;
  E.parsedFor = null;
  E.parseError = "";
  E.groups = [];
  E.groupCursor = 0;
  E.centerTarget = false;
  notify(
    tr(
      "已放弃修改，恢复为已保存的歌词",
      "Changes discarded. Restored saved lyrics.",
      "変更を破棄し、保存済みの歌詞に戻しました",
    ),
  );
}

async function saveEdit() {
  const t = E.track;
  if (!t || !t.canEdit || E.saving) return;
  if (!E.dirty) {
    notify(
      tr(
        "没有需要保存的修改",
        "No changes to save",
        "保存する変更はありません",
      ),
    );
    return;
  }
  const token = E.token;
  const content = E.draft;
  E.saving = true;
  E.saveError = "";
  refresh();
  try {
    await t.put({
      id: t.id,
      name: t.name,
      artist: t.artist,
      album: t.album,
      albumArtist: t.albumArtist,
      lyrics: content,
      version: t.infoObj?.version,
    });
    if (token !== E.token || E.track !== t) return;
    E.original = content;
    E.dirty = E.draft !== E.original;
    E.saving = false;
    E.saveError = "";
    notify(tr("歌词已保存", "Lyrics saved", "歌詞を保存しました"));
  } catch (e) {
    if (token !== E.token || E.track !== t) return;
    E.saving = false;
    const msg = errorText(
      e,
      tr("保存失败", "Couldn't save", "保存に失敗しました"),
    );
    E.saveError = msg;
    notify(msg);
  }
}

function stepBackEdit() {
  if (!E.track || !E.track.canEdit || E.mode !== "preview") return;
  ensureEditParsed();
  if (E.parseError || E.groups.length === 0) return;
  if (E.groupCursor <= 0) return;
  E.groupCursor--;
  E.centerTarget = true;
}

function stampNow() {
  const t = E.track;
  if (!t || !t.canEdit || E.mode !== "preview") return;
  ensureEditParsed();
  if (E.parseError) {
    notify(
      tr(
        "歌词格式无法解析，请返回编辑修改",
        "Can't parse lyrics. Go back to Edit and fix them.",
        "歌詞を解析できません。編集に戻って修正してください",
      ),
    );
    return;
  }
  if (!E.groups.length) {
    notify(
      tr(
        "没有可打点的歌词",
        "No lyric lines to stamp",
        "打点できる歌詞がありません",
      ),
    );
    return;
  }
  if (E.groupCursor >= E.groups.length) {
    notify(
      tr(
        "已到歌词末尾，按左方向键可回退",
        "End of lyrics · Left arrow to go back",
        "歌詞の末尾です。左方向キーで戻れます",
      ),
    );
    return;
  }
  if (!player.track || player.track.id !== t.id) {
    notify(
      tr(
        "请先点击试听播放这首歌",
        "Play this song first to stamp",
        "先に試聴してこの曲を再生してください",
      ),
    );
    return;
  }
  const now = player.currentTime;
  if (typeof now !== "number" || !isFinite(now)) {
    notify(
      tr(
        "当前播放进度不可用",
        "Playback position unavailable",
        "再生位置を取得できません",
      ),
    );
    return;
  }
  const g = E.groups[E.groupCursor];
  const parsed = E.parsed;
  if (!g || !parsed) return;
  const ts = g.start.timeStamp ?? { time: -1, beats: null, beatsDiv: null };
  ts.time = Math.max(0, now);
  g.start.timeStamp = ts;
  for (const ref of g.spans) ref.span.startTime = ts.time;
  if (g.spans.length && g.spans[0].index === 0) g.line.startTime = ts.time;
  for (const line of parsed.lines) {
    if (line.spans && line.spans.length && !line.spans[0].timeStamp) {
      line.spans[0].timeStamp = { time: -1, beats: null, beatsDiv: null };
    }
  }
  E.draft = serialize(parsed, true);
  E.dirty = E.draft !== E.original;
  E.saveError = "";
  const next = Math.min(E.groups.length, E.groupCursor + 1);
  E.parsedFor = E.draft;
  E.groups = buildGroups(parsed);
  E.groupCursor = Math.min(next, E.groups.length);
  E.previewLayout = null;
  E.centerTarget = true;
}

function pickPreviewRow(row: RowModel) {
  const t = E.track;
  if (!t) return;
  if (!E.parseError && t.canEdit && row.groupStart >= 0) {
    E.groupCursor = row.groupStart;
    E.centerTarget = false;
  }
  if (
    row.time != null &&
    row.time >= 0 &&
    player.track &&
    player.track.id === t.id
  ) {
    seekPlayer(row.time);
  }
}

function backEdit() {
  if (E.dirty && E.track && E.track.canEdit) {
    E.confirmLeave = true;
    return;
  }
  leaveEdit();
}

function leaveEdit() {
  const t = E.track;
  const fallback = () => {
    if (t) nav("lyrics");
    else if (player.track) nav("nowplaying");
    else nav("home");
  };
  goBack(fallback);
}

function leaveLyrics() {
  const fallback = () => {
    if (player.track) nav("nowplaying");
    else nav("home");
  };
  goBack(fallback);
}

/* ------------------------------------------------------------------ */
/* 页面路由、订阅与历史返回                                           */
/* ------------------------------------------------------------------ */

const currentUserKey = () =>
  user.state === "logged"
    ? String(user.info.id ?? user.info.username ?? "")
    : "";

let lastUserKey = "";
let activeRoute = "";
let hooksDone = false;
let lastNavPath: string[] | null = null;
let previousPath: string[] | null = null;
let lastEditPathKey = "";

const pathStr = (p: string[]) => p.join("\u0001");

function routeKind(first: string | undefined) {
  return first === "lyrics"
    ? "lyrics"
    : first === "editlyrics"
      ? "editlyrics"
      : "";
}

function resetAll() {
  resetLyricsData();
  resetEdit();
  lastEditPathKey = "";
  activeRoute = "";
}

function syncUser() {
  const uk = currentUserKey();
  if (uk !== lastUserKey) {
    resetAll();
    lastUserKey = uk;
    previousPath = null;
    lastNavPath = path().slice();
  }
}

function markRoute(r: string) {
  activeRoute = r;
}

function goBack(fallback: () => void) {
  const cur = path().join("/");
  if (
    previousPath &&
    previousPath.length > 0 &&
    previousPath.join("/") !== cur
  ) {
    window.history.back();
    return;
  }
  fallback();
}

function onGlobalKeyDown(e: KeyboardEvent) {
  if (user.state !== "logged") return;
  if (path()[0] !== "editlyrics" || regions?.owns(e)) return;
  const target = e.target as HTMLElement | null;
  const typing =
    !!target &&
    (target.tagName === "TEXTAREA" ||
      target.tagName === "INPUT" ||
      target.isContentEditable === true);
  if (typing) return;
  if (e.isComposing || e.keyCode === 229) return;
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  if (E.confirmLeave) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopImmediatePropagation();
      E.confirmLeave = false;
      refresh();
    }
    return;
  }
  if (e.key === "Escape") {
    if (path()[0] !== "editlyrics") return;
    e.preventDefault();
    e.stopImmediatePropagation();
    backEdit();
    refresh();
    return;
  }
  if (e.defaultPrevented) return;
  if (E.mode !== "preview" || !E.track || E.loading) return;
  if (!E.track.canEdit) return;
  if (e.code === "ArrowRight" || e.code === "KeyF" || e.code === "KeyD") {
    e.preventDefault();
    e.stopImmediatePropagation();
    stampNow();
    refresh();
  } else if (e.code === "ArrowLeft") {
    e.preventDefault();
    e.stopImmediatePropagation();
    stepBackEdit();
    refresh();
  }
}

function bindCanvas(canvas: HTMLCanvasElement) {
  let manualDown: number | null = null;
  const pauseFollow = () => {
    if (!L.follow) return;
    L.follow = false;
    refresh();
  };
  canvas.addEventListener(
    "wheel",
    (e) => {
      if (activeRoute !== "lyrics") return;
      const { x: px, y: py } = canvasPoint(e);
      if (inBox(L.scrollBox, px, py)) pauseFollow();
    },
    { passive: true },
  );
  canvas.addEventListener("pointerdown", (e) => {
    if (activeRoute !== "lyrics") return;
    const { x: px, y: py } = canvasPoint(e);
    manualDown = inBox(L.scrollBox, px, py) ? e.clientY : null;
  });
  canvas.addEventListener("pointermove", (e) => {
    if (manualDown == null || activeRoute !== "lyrics" || !e.buttons) return;
    if (Math.abs(e.clientY - manualDown) > 6) {
      manualDown = null;
      pauseFollow();
    }
  });
  const clearDown = () => {
    manualDown = null;
  };
  canvas.addEventListener("pointerup", clearDown);
  canvas.addEventListener("pointercancel", clearDown);
  canvas.addEventListener("pointerleave", clearDown);
}

function onNavCompleted(arg: { path: string[] }) {
  const np = arg.path.slice();
  if (lastNavPath && pathStr(np) !== pathStr(lastNavPath)) {
    previousPath = lastNavPath;
  }
  lastNavPath = np;
  const r = routeKind(np[0]);
  const pk = np.join("/");
  if (r !== "lyrics") {
    if (
      L.trackId !== null ||
      L.lyricsText !== null ||
      L.loading ||
      L.error ||
      L.trackRef
    )
      resetLyricsData();
  }
  if (r !== "editlyrics") {
    if (
      E.routeKey ||
      E.track ||
      E.loading ||
      E.error ||
      E.confirmLeave ||
      E.dirty
    )
      resetEdit();
    lastEditPathKey = "";
  } else {
    if (lastEditPathKey && lastEditPathKey !== pk) resetEdit();
    lastEditPathKey = pk;
  }
  activeRoute = r;
  refresh();
}

function ensureHooks() {
  if (hooksDone) return;
  hooksDone = true;
  // Motmot paints into a retained layer. Pointer events go to the DOM host.
  bindCanvas(document.querySelector<HTMLCanvasElement>("#music")!);
  document.addEventListener("visibilitychange", () => {
    if (activeRoute !== "lyrics") return;
    L.motion = null;
    refresh();
  });
  if (lastNavPath === null) lastNavPath = path().slice();
  user.onSwitchedUser.add(() => {
    resetAll();
    lastUserKey = currentUserKey();
    previousPath = null;
    lastNavPath = path().slice();
    activeRoute = routeKind(path()[0]);
    refresh();
  });
  player.onTrackChanged.add(() => {
    if (activeRoute === "lyrics") {
      L.follow = true;
      L.motion = null;
    }
    refresh();
  });
  player.onProgressChanged.add(() => {
    if (activeRoute === "lyrics" || activeRoute === "editlyrics") refresh();
  });
  router.onNavCompleted.add(onNavCompleted);
  document.addEventListener("keydown", onGlobalKeyDown, true);
}

/** 可选：在 App.start 内调用一次，安装全局订阅与快捷键。幂等。 */
export function setup() {
  ensureHooks();
}

/* ------------------------------------------------------------------ */
/* 歌词页面                                                           */
/* ------------------------------------------------------------------ */

function drawLyricsHeader(f: Frame, b: Box, track: Track | null) {
  const { x, y, w } = b;
  const editW = 96;
  const hasEdit = !!(track && track.canEdit);
  drawBackButton(f, x, y + 4, leaveLyrics);
  let tx = x + 50;
  if (w >= 560 && track) {
    f.cover(track, x + 48, y + 9, 38, 9);
    tx = x + 96;
  }
  const titleW = Math.max(40, x + w - tx - (hasEdit ? editW + 10 : 0));
  if (track) {
    f.text(track.name, tx, y + 21, 16, C.ink, 700, titleW);
    const status =
      player.track && player.track.id === track.id
        ? player.isPlaying
          ? tr("正在播放", "Playing", "再生中")
          : tr("已暂停", "Paused", "一時停止")
        : tr("未播放", "Not playing", "停止中");
    f.text(
      `${artistName(track.artist)} · ${status}`,
      tx,
      y + 40,
      12,
      C.muted,
      400,
      titleW,
    );
  } else {
    f.text(tr("歌词", "Lyrics", "歌詞"), tx, y + 20, 18, C.ink, 700, titleW);
    f.text(
      tr("当前播放", "Now playing", "再生中"),
      tx,
      y + 40,
      12,
      C.muted,
      400,
      titleW,
    );
  }
  if (hasEdit && track) {
    f.button(
      "lyrics-edit",
      tr("编辑歌词", "Edit lyrics", "歌詞を編集"),
      x + w - editW,
      y + 10,
      editW,
      () => nav("editlyrics", track.id),
      true,
      36,
    );
  }
}

function drawResumePill(f: Frame, sb: Box, action: Action) {
  const pw = 118;
  const ph = 34;
  const px = sb.x + sb.w - pw - 10;
  const py = sb.y + sb.h - ph - 10;
  f.hit(px, py, pw, ph, action);
  // 阴影与胶囊
  const c = f.ctx;
  c.save();
  c.shadowColor = "rgba(60,30,10,.22)";
  c.shadowBlur = 12;
  c.shadowOffsetY = 4;
  f.rect(px, py, pw, ph, 17, C.accent);
  c.restore();
  f.icon(ICON.target, px + 20, py + ph / 2, 16, "#ffffff");
  f.text(
    tr("回到当前", "Back to now", "現在へ戻る"),
    px + 34,
    py + ph / 2 + 0.5,
    12,
    "#ffffff",
    600,
    pw - 40,
  );
}

const ease = (t: number) => {
  const p = clamp(t, 0, 1);
  return p * p * (3 - 2 * p);
};

// The scroll thumb and the actual viewport use one offset. A small delayed
// displacement at each row boundary lets nearby lines catch up in sequence.
class ReadingMotion {
  offset = NaN;
  previous = -1;
  private current = -1;
  private from = 0;
  private target = NaN;
  private start = -Infinity;
  private elapsed = Infinity;
  constructor(readonly height: number) {}

  update(key: string, current: number, target: number, animate: boolean) {
    const now = performance.now();
    if (current !== this.current || (L.follow && this.target !== target)) {
      this.previous = this.current;
      this.current = current;
      this.from = this.offset;
      this.target = target;
      this.start = animate && Number.isFinite(this.from) ? now : -Infinity;
    }
    if (!animate) this.start = -Infinity;
    this.elapsed = now - this.start;
    if (!L.follow) {
      this.target = NaN;
    } else {
      const next =
        this.elapsed >= 390
          ? target
          : this.from + (target - this.from) * ease(this.elapsed / 390);
      if (!Number.isFinite(this.offset) || Math.abs(this.offset - next) > 0.01)
        scrollTo(key, next);
    }
    if (this.elapsed < 480) refresh();
  }

  lag(index: number) {
    if (!L.follow || this.elapsed >= 480) return 0;
    const delay = Math.min(84, Math.abs(index - this.current - 0.5) * 19);
    return (
      clamp(this.target - this.from, -86, 86) *
      (ease(this.elapsed / 390) - ease((this.elapsed - delay) / 390))
    );
  }

  focus(index: number, delay = 0) {
    const progress = ease((this.elapsed - delay) / 290);
    if (index === this.current) return index === this.previous ? 1 : progress;
    return index === this.previous ? 1 - progress : 0;
  }
}

function drawReadingRow(
  f: Frame,
  row: RowModel,
  typ: Typ,
  x: number,
  y: number,
  width: number,
  motion: ReadingMotion,
  current: number,
  time: number,
  hover: boolean,
  sweep: boolean,
) {
  const c = f.ctx;
  const active = row.index === current;
  const past = current >= 0 && row.index < current;
  const focus = motion.focus(row.index);
  const idle = current < 0 ? 0.9 : past ? 0.8 : 0.87;
  const scale = idle + (1 - idle) * focus;
  const cy = y + row.height / 2;
  const left = x + typ.tsW + 12;
  c.save();
  if (focus > 0 || hover) {
    // Diffuse color behind the text; the glyphs stay sharp.
    c.save();
    const radius = Math.min(width / 2, 405);
    c.translate(x + radius, cy);
    c.scale(radius, Math.min(94, row.height * 0.9));
    const light = c.createRadialGradient(0, 0, 0, 0, 0, 1);
    light.addColorStop(0, "#fff9eccc");
    light.addColorStop(0.55, "#ffd0a34a");
    light.addColorStop(1, "#ffd0a300");
    c.globalAlpha = hover ? Math.max(0.54, focus) : focus;
    c.fillStyle = light;
    c.fillRect(-1, -1, 2, 2);
    c.restore();
  }
  c.translate(left, cy);
  c.scale(scale, scale);
  c.translate(-left, -cy);
  const shade = past ? 0.68 : 0.9;
  c.globalAlpha = hover ? 1 : shade + focus * (1 - shade);
  const color =
    focus === 1
      ? C.accent
      : focus === 0
        ? C.ink
        : `rgb(${Math.round(34 + 167 * focus)},${Math.round(35 + 36 * focus)},${Math.round(32 + 6 * focus)})`;
  drawRowText(
    f,
    typ,
    row,
    x,
    y,
    width,
    color,
    active ? 700 : 500,
    active ? "#914028" : "#444541",
    active ? C.accent : "#66675f",
    active ? 700 : 500,
    0.75 + 0.25 * motion.focus(row.index, 115),
    active && sweep && row.segmented
      ? { time, next: row.nextTime, pending: "#805b50" }
      : undefined,
  );
  c.restore();
}

export const lyrics: Page = (f: Frame, b: Box) => {
  ensureHooks();
  syncUser();
  markRoute("lyrics");
  if (user.state !== "logged") return;
  const t = player.track;
  syncLyricsTrack(t);
  const { x, y, w, h } = b;
  const headH = 56;
  drawLyricsHeader(f, b, t);
  const body: Box = { x, y: y + headH, w, h: Math.max(0, h - headH) };
  if (body.h <= 10) return;

  if (!t) {
    drawCenterState(f, body, {
      icon: ICON.note,
      title: tr(
        "还没有正在播放的歌曲",
        "Nothing playing yet",
        "再生中の曲はありません",
      ),
      message: tr(
        "从音乐库选一首歌开始播放，歌词会显示在这里。",
        "Pick a song from the library to start; lyrics will show here.",
        "ライブラリから曲を選んで再生すると、ここに歌詞が表示されます。",
      ),
      buttons: [
        {
          label: tr("去音乐库", "Library", "ライブラリへ"),
          solid: true,
          action: () => nav("home"),
        },
      ],
    });
    return;
  }

  if (L.loading) {
    drawCenterState(f, body, {
      icon: ICON.note,
      title: tr("正在读取歌词…", "Loading lyrics…", "歌詞を読み込み中…"),
      message: t.artist ? `${t.name} · ${t.artist}` : t.name,
    });
    return;
  }

  if (L.error) {
    drawCenterState(f, body, {
      icon: ICON.warning,
      title: tr(
        "歌词读取失败",
        "Couldn't load lyrics",
        "歌詞を読み込めませんでした",
      ),
      message: L.error,
      accentIcon: true,
      buttons: [
        {
          label: tr("重试", "Retry", "再試行"),
          solid: true,
          action: retryLyrics,
        },
        { label: tr("返回", "Back", "戻る"), action: leaveLyrics },
      ],
    });
    return;
  }

  ensureLyricsParsed();
  const source = L.parseError ? L.fallback : L.parsed;
  if (!source) {
    if (body.h > 300)
      lyricWave(
        f,
        body.x + body.w * 0.1,
        body.y + body.h * 0.11,
        body.w * 0.8,
        Math.min(74, body.h * 0.13),
      );
    drawCenterState(f, body, {
      icon: ICON.note,
      title: tr(
        "这首歌还没有歌词",
        "No lyrics for this song yet",
        "この曲にはまだ歌詞がありません",
      ),
      message: t.canEdit
        ? tr(
            "可以进入编辑，为这首歌添加 LRC 或带时间轴的歌词。",
            "Open Edit to add LRC or timestamped lyrics.",
            "編集で LRC または時間付きの歌詞を追加できます。",
          )
        : tr(
            "暂时没有可显示的歌词。",
            "No lyrics to display yet.",
            "表示できる歌詞がまだありません。",
          ),
      buttons: t.canEdit
        ? [
            {
              label: tr("添加歌词", "Add lyrics", "歌詞を追加"),
              solid: true,
              action: () => nav("editlyrics", t.id),
            },
            { label: tr("返回", "Back", "戻る"), action: leaveLyrics },
          ]
        : [{ label: tr("返回", "Back", "戻る"), action: leaveLyrics }],
    });
    return;
  }

  const layout = computeLayout(L.layout, source, w, f.ctx, "", true);
  if (layout !== L.layout) L.motion = null;
  L.layout = layout;
  if (!layout.rows.length) {
    if (body.h > 300)
      lyricWave(
        f,
        body.x + body.w * 0.1,
        body.y + body.h * 0.11,
        body.w * 0.8,
        Math.min(74, body.h * 0.13),
      );
    drawCenterState(f, body, {
      icon: ICON.note,
      title: tr(
        "这首歌还没有歌词",
        "No lyrics for this song yet",
        "この曲にはまだ歌詞がありません",
      ),
      message: t.canEdit
        ? tr(
            "可以进入编辑添加歌词。",
            "Open Edit to add lyrics.",
            "編集で歌詞を追加できます。",
          )
        : tr(
            "暂时没有可显示的歌词。",
            "No lyrics to display yet.",
            "表示できる歌詞がまだありません。",
          ),
      buttons: t.canEdit
        ? [
            {
              label: tr("添加歌词", "Add lyrics", "歌詞を追加"),
              solid: true,
              action: () => nav("editlyrics", t.id),
            },
            { label: tr("返回", "Back", "戻る"), action: leaveLyrics },
          ]
        : [{ label: tr("返回", "Back", "戻る"), action: leaveLyrics }],
    });
    return;
  }

  const time = samePlayingTrack(t) ? currentTime() : 0;
  const curRow = findCurrentRow(layout, time);
  const timed = layout.timed.length > 0;
  const gap = Math.min(72, body.h * 0.14);
  // Keep the reading viewport fixed when an instrumental break starts or
  // ends. A changing inset also changes the follow-scroll target.
  const inset = (timed || layout.rows.length === 1) && gap > 26 ? gap : 0;
  if (L.follow && inset)
    lyricWave(
      f,
      body.x + body.w * 0.1,
      body.y + gap / 2,
      body.w * 0.8,
      gap,
      layout.rows[timed ? curRow : 0],
      timed ? layout.rows[curRow + 1] : undefined,
    );
  const sb: Box = {
    x: body.x,
    y: body.y + 6 + inset,
    w: body.w,
    h: Math.max(0, body.h - 8 - inset),
  };
  L.scrollBox = sb;
  if (sb.h <= 0) return;

  const key = "motmot-lyrics-" + t.id;
  const padT = timed ? sb.h / 2 : 36;
  const total = padT + layout.bodyH + (timed ? sb.h / 2 : 48);
  const current = layout.rows[curRow];
  const enabled = rhythmEnabled() && !reducedMotion.matches && !document.hidden;
  const animate = enabled && player.isPlaying;
  const nextTime = current ? current.nextTime : layout.timed[0]?.time;
  // Outside a transition, timeupdate suffices until the next cue is imminent.
  if (animate && nextTime != null && nextTime - time < 0.35) refresh();
  if (!L.motion || L.motion.height !== sb.h) L.motion = new ReadingMotion(sb.h);
  const motion = L.motion;
  // A very long cue starts at the top, so its first lines remain readable.
  let target = current ? current.top + Math.min(current.height, sb.h) / 2 : 0;
  if (current?.segmented && current.height > sb.h && current.ruby) {
    for (const line of current.ruby.lines) {
      const run = line.runs.find((r) => r.segment && r.advance === 0);
      if (run?.segment && run.segment.start <= time) {
        const center = clamp(
          layout.typ.rowPad + line.center,
          sb.h / 2,
          current.height - sb.h / 2,
        );
        target = current.top + center;
      }
    }
  }
  motion.update(key, curRow, target, animate);

  f.scrollOnFlow(key, sb, total, (top) => {
    motion.offset = sb.y - top;
    const base = top + padT;
    const bottom = sb.y + sb.h;
    const first = firstAfter(layout.rows, sb.y - base - 32, false);
    for (let i = first; i < layout.rows.length; i++) {
      const r = layout.rows[i];
      const start = base + r.top + motion.lag(i);
      if (start >= bottom) break;
      const end = base + r.top + r.height + motion.lag(i + 1);
      if (end <= sb.y) continue;
      const hover =
        r.time != null &&
        f.hit(x + 6, start, w - 12, end - start, () => {
          if (samePlayingTrack(t)) seekPlayer(r.time!);
          L.follow = true;
        });
      if (
        animate &&
        r === current &&
        r.segmented &&
        time < (r.nextTime ?? r.ruby?.lastStamp ?? 0)
      )
        refresh();
      drawReadingRow(
        f,
        r,
        layout.typ,
        x,
        (start + end - r.height) / 2,
        w,
        motion,
        curRow,
        time,
        hover,
        enabled,
      );
    }
  });

  if (!L.follow && timed) drawResumePill(f, sb, () => (L.follow = true));
};

function samePlayingTrack(t: Track) {
  return !!player.track && player.track.id === t.id;
}

function currentTime() {
  const v = player.currentTime;
  return typeof v === "number" && isFinite(v) && v > 0 ? v : 0;
}

function seekPlayer(time: number) {
  try {
    player.currentTime = time;
  } catch {
    try {
      Promise.resolve(player.ensureLoaded())
        .then(() => {
          try {
            player.currentTime = time;
          } catch {}
          refresh();
        })
        .catch(notify);
    } catch (e) {
      notify(e);
    }
  }
}

/* ------------------------------------------------------------------ */
/* 编辑歌词页面                                                       */
/* ------------------------------------------------------------------ */

function drawEditHeader(f: Frame, b: Box, track: Track | null) {
  const { x, y, w } = b;
  drawBackButton(f, x, y + 4, backEdit);
  let tx = x + 50;
  if (w >= 560 && track) {
    f.cover(track, x + 48, y + 8, 38, 9);
    tx = x + 96;
  }
  const showSave = !!(track && track.canEdit);
  const titleW = Math.max(40, x + w - tx - (showSave ? 88 : 0));
  if (track) {
    f.text(track.name, tx, y + 20, 16, C.ink, 700, titleW);
    const artist = artistName(track.artist);
    f.text(
      track.canEdit
        ? artist
        : tr(
            `${artist} · 只读`,
            `${artist} · Read-only`,
            `${artist} · 読み取り専用`,
          ),
      tx,
      y + 39,
      12,
      C.muted,
      400,
      titleW,
    );
  } else {
    f.text(
      tr("编辑歌词", "Edit lyrics", "歌詞を編集"),
      tx,
      y + 28,
      18,
      C.ink,
      700,
      titleW,
    );
  }
  if (showSave && track) {
    f.button(
      "edit-save",
      E.saving
        ? tr("保存中…", "Saving…", "保存中…")
        : tr("保存", "Save", "保存"),
      x + w - 78,
      y + 9,
      78,
      saveEdit,
      true,
      36,
      E.saving || !E.dirty,
    );
  }
}

function drawToolbar(f: Frame, x: number, y: number, w: number, track: Track) {
  const readOnly = !track.canEdit;
  // 分段标签：编辑 / 预览
  const tabW = 64;
  const tabH = 36;
  f.rect(x, y, tabW * 2, tabH, 10, C.soft);
  const tabs: { label: string; mode: EditMode }[] = [
    { label: tr("编辑", "Edit", "編集"), mode: "source" },
    { label: tr("预览", "Preview", "表示"), mode: "preview" },
  ];
  tabs.forEach((tab, i) => {
    const active = E.mode === tab.mode;
    const hover = f.hit(x + i * tabW, y, tabW, tabH, () => {
      if (E.mode === tab.mode) return;
      E.mode = tab.mode;
      if (tab.mode === "preview") {
        E.centerTarget = true;
      }
    });
    if (active) {
      f.rect(x + i * tabW + 2, y + 2, tabW - 4, tabH - 4, 8, C.paper);
    } else if (hover) {
      f.rect(x + i * tabW + 2, y + 2, tabW - 4, tabH - 4, 8, "#ffffff80");
    }
    f.text(
      tab.label,
      x + i * tabW + tabW / 2,
      y + tabH / 2,
      active ? 14 : 13,
      active ? C.accent : C.muted,
      active ? 700 : 500,
      tabW - 10,
      "center",
    );
  });

  // 试听
  const same = player.track && player.track.id === track.id;
  const playingThis = !!same && player.isPlaying;
  const listenW = 64;
  const listenX = x + w - listenW;
  f.button(
    "edit-listen",
    playingThis ? tr("暂停", "Pause", "停止") : tr("试听", "Listen", "試聴"),
    listenX,
    y,
    listenW,
    () => {
      if (!E.track) return;
      if (player.track && player.track.id === E.track.id) return toggle();
      return player.playTrack(E.track);
    },
    false,
    tabH,
  );

  if (!readOnly) {
    const discardW = 80;
    const discardX = listenX - 6 - discardW;
    f.button(
      "edit-discard",
      tr("放弃修改", "Discard", "変更破棄"),
      discardX,
      y,
      discardW,
      discardEdit,
      false,
      tabH,
      !E.dirty || E.saving,
    );
  }
}

function drawSourceEditor(f: Frame, box: Box, readOnly: boolean) {
  const { x, y, w, h } = box;
  if (h <= 10) return;
  f.input(
    "motmot-edit-source",
    x,
    y,
    w,
    h,
    {
      value: E.draft,
      placeholder: readOnly
        ? tr(
            "这首歌还没有歌词",
            "No lyrics for this song yet",
            "この曲にはまだ歌詞がありません",
          )
        : tr(
            "输入或粘贴歌词，例如 [00:12.50]第一句",
            "Paste lyrics, e.g. [00:12.50]First line",
            "歌詞を入力（例：[00:12.50]最初の行）",
          ),
      readOnly,
      onChange: onSourceChange,
      onKeyDown: onSourceKeyDown,
      label: tr("歌词文本", "Lyrics text", "歌詞テキスト"),
    },
    true,
  );
}

function drawEditFooter(
  f: Frame,
  x: number,
  y: number,
  w: number,
  track: Track,
) {
  const readOnly = !track.canEdit;
  const fs = w < 480 ? 11 : 12;
  const stepW = 44;
  const btnGap = 8;
  const stampW = 62;
  const btnW = stepW + btnGap + stampW;
  const btnH = 36;
  const showButtons = E.mode === "preview" && !readOnly;
  const isSource = E.mode === "source";
  let stats = "";
  let statsMax = 0;
  if (isSource) {
    const lines =
      E.draft === "" ? 0 : E.draft.replace(/\n$/, "").split("\n").length;
    stats = tr(
      `${lines} 行 · ${E.draft.length} 字`,
      `${lines} lines · ${E.draft.length} chars`,
      `${lines} 行 · ${E.draft.length} 文字`,
    );
    const c = f.ctx;
    c.save();
    c.font = `500 ${fs}px Arial, sans-serif`;
    statsMax = Math.min(
      132,
      Math.max(46, Math.ceil(c.measureText(stats).width) + 2),
    );
    c.restore();
  }
  const rightReserve = showButtons ? btnW + 10 : isSource ? statsMax + 10 : 0;
  const leftMax = Math.max(40, w - rightReserve);
  const ty = y + 22;

  if (E.saveError) {
    f.text(E.saveError, x, ty, fs, C.accent, 600, leftMax);
  } else if (isSource) {
    const hint = readOnly
      ? tr(
          "只读模式 · 你没有编辑这首歌的权限",
          "Read-only · You can't edit this song",
          "読み取り専用 · この曲は編集できません",
        )
      : w < 480
        ? tr(
            "多行输入 · Ctrl+R 插入 [歌词]{}",
            "Ctrl+R inserts [lyrics]{}",
            "Ctrl+R：[歌詞]{} を挿入",
          )
        : tr(
            "支持标准 LRC 与 MusicCloud 格式 · Ctrl+R 在选中文本上插入 [歌词]{}",
            "LRC & MusicCloud format · Ctrl+R wraps selection as [lyrics]{}",
            "LRC・MusicCloud 形式対応 · Ctrl+R で選択を [歌詞]{} に変換",
          );
    f.text(hint, x, ty, fs, C.muted, 400, leftMax);
  } else {
    ensureEditParsed();
    let status: string;
    if (E.parseError) {
      status = readOnly
        ? tr(
            "只读 · 解析失败，显示原始文本",
            "Read-only · Parse error, showing raw text",
            "読み取り専用 · 解析失敗、元テキストを表示",
          )
        : tr(
            "歌词解析失败，显示原始文本",
            "Couldn't parse lyrics; showing raw text",
            "歌詞の解析に失敗、元テキストを表示",
          );
    } else if (readOnly) {
      status = tr(
        "只读预览 · 你没有编辑这首歌的权限",
        "Read-only preview · You can't edit this song",
        "読み取り専用プレビュー · 編集権限がありません",
      );
    } else if (!E.draft.trim()) {
      status = tr("暂无歌词", "No lyrics", "歌詞なし");
    } else if (!E.groups.length) {
      status = tr(
        "没有可打点的句子",
        "No lines to stamp",
        "打点できる行がありません",
      );
    } else if (E.groupCursor >= E.groups.length) {
      status = tr(
        `已打点 ${E.groups.length}/${E.groups.length} · 左方向键回退`,
        `All ${E.groups.length} stamped · Left key back`,
        `打点済み ${E.groups.length}/${E.groups.length} · 左キーで戻る`,
      );
    } else {
      status = tr(
        `待打点第 ${E.groupCursor + 1}/${E.groups.length} 句`,
        `Stamp line ${E.groupCursor + 1}/${E.groups.length}`,
        `${E.groupCursor + 1}/${E.groups.length} 行目を打点`,
      );
      if (w >= 640)
        status += tr(
          " · F / 右方向键打点 · 左方向键回退 · 点击句子可定位",
          " · F / Right arrow stamps · Left arrow goes back · Click a line to seek",
          " · F / 右方向キー打点 · 左方向キー戻る · 行クリックで移動",
        );
    }
    f.text(status, x, ty, fs, C.muted, 400, leftMax);
  }

  if (isSource) {
    f.text(stats, x + w, ty, fs, C.muted, 500, statsMax, "right");
  }
  if (showButtons) {
    const bx = x + w - btnW;
    const by = y + 4;
    const canStep = !E.parseError && E.groupCursor > 0 && E.groups.length > 0;
    const canStamp =
      !E.parseError && E.groups.length > 0 && E.groupCursor < E.groups.length;
    drawStepBackButton(f, bx, by, stepW, btnH, !canStep);
    f.button(
      "edit-stamp",
      tr("打点", "Stamp", "打点"),
      bx + stepW + btnGap,
      by,
      stampW,
      stampNow,
      true,
      btnH,
      !canStamp,
    );
  }
}

function drawStepBackButton(
  f: Frame,
  x: number,
  y: number,
  w: number,
  h: number,
  disabled: boolean,
) {
  const hover = disabled
    ? false
    : f.hit(x - 2, y - 4, w + 4, h + 8, stepBackEdit);
  f.rect(x, y, w, h, 8, disabled ? "#f7f5f1" : C.paper);
  if (hover) f.rect(x + 1, y + 1, w - 2, h - 2, 7, C.soft);
  const c = f.ctx;
  c.save();
  c.beginPath();
  c.roundRect(x + 0.5, y + 0.5, w - 1, h - 1, 8);
  c.strokeStyle = disabled ? C.line : hover ? "#e2bfae" : "#dcdad2";
  c.lineWidth = 1;
  c.stroke();
  c.restore();
  f.icon(
    ICON.back,
    x + w / 2,
    y + h / 2,
    19,
    disabled ? C.faint : hover ? C.accent : C.ink,
  );
}

function drawConfirm(f: Frame, b: Box) {
  const { x, y, w, h } = b;
  const cardW = Math.min(400, Math.max(240, w - 24));
  const msg = tr(
    "当前对歌词的修改尚未保存，离开后这些修改将会丢失。",
    "Your lyric changes aren't saved. They'll be lost if you leave.",
    "歌詞の変更は保存されていません。離れると失われます。",
  );
  const msgW = cardW - 48;
  f.ctx.save();
  f.ctx.font = "700 13px Arial, sans-serif";
  const msgLines = wrapText(f.ctx, msg, "700 13px Arial, sans-serif", msgW);
  f.ctx.restore();
  const cardH = 64 + 24 + 10 + msgLines.length * 20 + 18 + 40 + 26;
  const cx = x + (w - cardW) / 2;
  const cy = y + Math.max(12, (h - cardH) / 2 - 8);
  const c = f.ctx;
  c.save();
  c.shadowColor = "rgba(70,40,15,.12)";
  c.shadowBlur = 24;
  c.shadowOffsetY = 8;
  f.rect(cx, cy, cardW, cardH, 18, C.paper);
  c.restore();
  // 警示图标
  f.rect(cx + cardW / 2 - 24, cy + 20, 48, 48, 24, C.tint);
  f.icon(ICON.warning, cx + cardW / 2, cy + 44, 24, C.accent);
  let ty = cy + 84;
  f.text(
    tr("放弃未保存的修改？", "Discard changes?", "変更を破棄しますか？"),
    cx + cardW / 2,
    ty,
    18,
    C.ink,
    700,
    cardW - 36,
    "center",
  );
  ty += 30;
  for (const line of msgLines) {
    f.text(line, cx + cardW / 2, ty, 13, C.muted, 400, msgW + 4, "center");
    ty += 20;
  }
  ty += 20;
  const bw1 = 108;
  const bw2 = 124;
  const gap = 10;
  const bx = cx + (cardW - bw1 - bw2 - gap) / 2;
  f.button(
    "confirm-cancel",
    tr("继续编辑", "Keep editing", "編集を続ける"),
    bx,
    ty,
    bw1,
    () => {
      E.confirmLeave = false;
    },
    false,
    40,
  );
  f.button(
    "confirm-discard",
    tr("放弃并返回", "Discard & exit", "破棄して戻る"),
    bx + bw1 + gap,
    ty,
    bw2,
    () => {
      E.confirmLeave = false;
      E.dirty = false;
      E.draft = E.original;
      leaveEdit();
    },
    true,
    40,
  );
}

function drawEditPreview(f: Frame, box: Box, track: Track, readOnly: boolean) {
  ensureEditParsed();
  const { x, y, w, h } = box;
  if (h <= 10) return;
  if (!E.parseError && !E.draft.trim()) {
    E.scrollBox = null;
    drawCenterState(f, box, {
      icon: ICON.note,
      title: tr("还没有歌词", "No lyrics yet", "歌詞がありません"),
      message: readOnly
        ? tr(
            "这首歌还没有歌词。",
            "This song has no lyrics yet.",
            "この曲にはまだ歌詞がありません。",
          )
        : tr(
            "切换到编辑，输入或粘贴歌词。",
            "Switch to Edit to type or paste lyrics.",
            "編集に切り替えて歌詞を入力・貼り付けしてください。",
          ),
      buttons: readOnly
        ? []
        : [
            {
              label: tr("开始编辑", "Start editing", "編集を開始"),
              solid: true,
              action: () => (E.mode = "source"),
            },
          ],
    });
    return;
  }
  const source = E.parseError ? (E.fallback ?? rawLyrics(E.draft)) : E.parsed;
  if (!source) return;
  const layout = computeLayout(
    E.previewLayout,
    source,
    w,
    f.ctx,
    readOnly || E.parseError ? "" : tr("未打点", "Unset", "未設定"),
  );
  E.previewLayout = layout;
  if (!layout.rows.length) {
    E.scrollBox = null;
    drawCenterState(f, box, {
      icon: ICON.note,
      title: tr(
        "没有可显示的歌词正文",
        "No lyric text to show",
        "表示できる歌詞本文がありません",
      ),
      message: tr(
        "歌词里只有标签或空行，可以返回编辑继续填写。",
        "Lyrics contain only tags or blank lines. Go back to Edit to fill them in.",
        "歌詞にはタグか空行しかありません。編集に戻って入力してください。",
      ),
      buttons: readOnly
        ? []
        : [
            {
              label: tr("返回编辑", "Back to Edit", "編集へ戻る"),
              solid: true,
              action: () => (E.mode = "source"),
            },
          ],
    });
    return;
  }
  if (!E.parseError && E.parsed === source) {
    for (const r of layout.rows) {
      r.groupStart = -1;
      r.groupEnd = -1;
    }
    for (let gi = 0; gi < E.groups.length; gi++) {
      const g = E.groups[gi];
      const row = layout.rows[g.rowIndex];
      if (!row) continue;
      if (row.groupStart < 0) row.groupStart = gi;
      row.groupEnd = gi;
    }
  }
  const sb: Box = { x, y, w, h };
  E.scrollBox = sb;
  const padT = Math.max(12, Math.round(sb.h * 0.16));
  const padB = Math.max(28, Math.round(sb.h * 0.45));
  const total = padT + layout.bodyH + padB;
  if (E.centerTarget) {
    E.centerTarget = false;
    if (!E.parseError && E.groups.length && sb.h > 0) {
      const gi = Math.min(E.groupCursor, E.groups.length - 1);
      const g = E.groups[gi];
      const row = g ? layout.rows[g.rowIndex] : undefined;
      if (row) {
        scrollTo(
          EDIT_PREVIEW_KEY,
          Math.max(0, padT + row.top + row.height / 2 - sb.h / 2),
        );
      } else {
        scrollTo(EDIT_PREVIEW_KEY, 0);
      }
    } else {
      scrollTo(EDIT_PREVIEW_KEY, 0);
    }
  }
  const samePlayer = !!player.track && player.track.id === track.id;
  const playTime = samePlayer
    ? typeof player.currentTime === "number" && isFinite(player.currentTime)
      ? player.currentTime
      : 0
    : -1;
  const currentRow = playTime >= 0 ? findCurrentRow(layout, playTime) : -1;
  const targetRow =
    !readOnly &&
    !E.parseError &&
    E.groups.length > 0 &&
    E.groupCursor < E.groups.length
      ? E.groups[E.groupCursor].rowIndex
      : -1;
  const typ = layout.typ;
  const topEdge = sb.y;
  const bottomEdge = sb.y + sb.h;

  f.scrollOnFlow(EDIT_PREVIEW_KEY, sb, total, (top) => {
    const base = top + padT;
    for (let i = 0; i < layout.rows.length; i++) {
      const r = layout.rows[i];
      const ry = base + r.top;
      if (ry + r.height < topEdge || ry > bottomEdge) continue;
      const timed = r.time != null && r.time >= 0;
      const canSelect = !readOnly && !E.parseError && r.groupStart >= 0;
      const canSeek = timed && samePlayer;
      const clickable = canSelect || canSeek;
      const hover = clickable
        ? f.hit(x + 6, ry, w - 12, r.height - 2, () => pickPreviewRow(r))
        : false;
      const isCur = i === currentRow;
      const isTarget = i === targetRow;
      if (isCur) f.rect(x + 6, ry + 1, w - 12, r.height - 2, 10, C.tint);
      else if (isTarget)
        f.rect(x + 6, ry + 1, w - 12, r.height - 2, 10, "#fbf0e7");
      else if (hover) f.rect(x + 6, ry + 1, w - 12, r.height - 2, 10, C.soft);
      if (isTarget) {
        f.rect(
          x + 9,
          ry + Math.min(10, r.height / 4),
          3,
          Math.max(8, r.height - Math.min(20, r.height / 2)),
          2,
          C.accent,
        );
      }
      const color = isCur ? C.accent : C.ink;
      const weight = isCur || isTarget ? 700 : 500;
      const tsColor = isCur || isTarget ? C.accent : C.muted;
      const tsWeight = isCur || isTarget ? 700 : 500;
      const transColor = isCur ? "#a24d31" : C.muted;
      drawRowText(
        f,
        typ,
        r,
        x,
        ry,
        w,
        color,
        weight,
        transColor,
        tsColor,
        tsWeight,
      );
    }
  });
}

export const editlyrics: Page = (f: Frame, b: Box) => {
  ensureHooks();
  syncUser();
  if (user.state !== "logged") return;
  const segs = path();
  const rawId = segs[0] === "editlyrics" ? segs[1] : undefined;
  const explicitId =
    rawId != null && rawId !== "" && /^\d+$/.test(rawId) ? Number(rawId) : null;
  syncEditRoute(explicitId, rawId);
  markRoute("editlyrics");
  const { x, y, w, h } = b;
  if (E.confirmLeave && E.track && E.track.canEdit) {
    drawConfirm(f, b);
    return;
  }
  const headH = 54;
  drawEditHeader(f, b, E.track);
  const body: Box = { x, y: y + headH, w, h: Math.max(0, h - headH) };
  if (body.h <= 10) return;

  if (E.loading) {
    drawCenterState(f, body, {
      icon: ICON.note,
      title: tr(
        "正在读取歌曲与歌词…",
        "Loading song and lyrics…",
        "曲と歌詞を読み込み中…",
      ),
      message: rawId
        ? tr(`歌曲 #${rawId}`, `Song #${rawId}`, `曲 #${rawId}`)
        : tr("正在播放的歌曲", "Current song", "再生中の曲"),
    });
    return;
  }
  if (E.error) {
    const canRetry = rawId == null || rawId === "" || /^\d+$/.test(rawId);
    drawCenterState(f, body, {
      icon: ICON.warning,
      title: tr(
        "无法编辑这首歌",
        "Can't edit this song",
        "この曲は編集できません",
      ),
      message: E.error,
      accentIcon: true,
      buttons: [
        ...(canRetry
          ? [
              {
                label: tr("重试", "Retry", "再試行"),
                solid: true,
                action: () => beginEditLoad(E.explicitId, E.rawId),
              },
            ]
          : []),
        { label: tr("返回", "Back", "戻る"), action: leaveEdit },
      ],
    });
    return;
  }
  if (E.empty || !E.track) {
    const hasCurrent = !!(player.track || library.selected);
    drawCenterState(f, body, {
      icon: ICON.note,
      title: tr("还没有选择歌曲", "No song selected", "曲が選択されていません"),
      message: tr(
        "从音乐库打开一首歌，或在播放后进入这里编辑歌词。",
        "Open a song from the library, or play one and edit its lyrics here.",
        "ライブラリから曲を開くか、再生中の曲をここで編集してください。",
      ),
      buttons: [
        ...(hasCurrent
          ? [
              {
                label: tr(
                  "编辑正在播放的歌曲",
                  "Edit current song",
                  "再生中の曲を編集",
                ),
                solid: true,
                width: 160,
                action: () => beginEditLoad(null, undefined),
              },
            ]
          : []),
        {
          label: tr("去音乐库", "Library", "ライブラリへ"),
          width: 96,
          action: () => nav("home"),
        },
      ],
    });
    return;
  }

  const track = E.track;
  const readOnly = !track.canEdit;
  drawToolbar(f, x, y + headH + 2, w, track);
  const footH = 44;
  const contentTop = y + headH + 46;
  const contentH = Math.max(0, y + h - footH - contentTop);
  const content: Box = { x, y: contentTop, w, h: contentH };
  if (content.h > 10) {
    if (E.mode === "source") drawSourceEditor(f, content, readOnly);
    else drawEditPreview(f, content, track, readOnly);
  } else {
    E.scrollBox = null;
  }
  drawEditFooter(f, x, y + h - footH, w, track);
};
