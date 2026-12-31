// file: Community.ts
// Uploads, discussion, notes and per-track comments for the Motmot canvas UI.

import { Api } from "../API/apidef";
import { api } from "../API/Api";
import { msgcli } from "../API/MessageClient";
import { user } from "../API/User";
import { CancelToken, Semaphore, formatFileSize } from "../Infra/utils";
import { playerCore as player } from "../Player/PlayerCore";
import { Track } from "../Track/Track";
import { TrackList } from "../Track/TrackList";
import {
  Box,
  Frame,
  canvasPoint,
  colors as C,
  nav,
  notify,
  path,
  refresh,
} from "./Frame";
import { rows } from "./Library";
import { tr } from "./Locale";

const icons = {
  refresh: "M3 11A9 9 0 1 1 5 18M3 5V11H9",
  upload: "M5 16V20H19V16M12 16V3M6 9L12 3L18 9",
  chat: "M3 4H21V17H10L5 21V17H3Z M8 9H16 M8 13H13",
  note: "M6 3H14L19 8V21H6Z M14 3V8H19 M9 13H16 M9 17H14",
  warning: "M12 3L2 20H22Z M12 9V14 M12 17V17.5",
};

const FEED_LINE = 21;
const FEED_CONTENT_SIZE = 14;
const FEED_FONT = `400 ${FEED_CONTENT_SIZE}px Arial, sans-serif`;
const FEED_SMALL_FONT = "500 12px Arial, sans-serif";
const FEED_STATE_FONT = "500 13px Arial, sans-serif";

type FeedKind = "discussion" | "notes" | "track-comments";
type LoadStatus = "idle" | "loading" | "loaded" | "error";
type UploadState =
  "pending" | "uploading" | "processing" | "error" | "done" | "cancelled";

interface FeedState {
  key: string;
  kind: FeedKind;
  trackId?: number;
  status: LoadStatus;
  comments: Api.Comment[];
  error: string;
  actionError: string;
  busy: boolean;
  draft: string;
  editing: { id: number; text: string } | null;
  confirmId: number | null;
  again: boolean;
  requestSeq: number;
}

interface TrackInfoState {
  status: LoadStatus;
  track?: Track;
  error: string;
  requestSeq: number;
}

interface UploadItem {
  id: number;
  file?: File;
  track: Track;
  state: UploadState;
  progress?: number;
  error?: string;
  cancelToken?: CancelToken;
  run: number;
}

interface UploadsState {
  status: LoadStatus;
  loadedOnce: boolean;
  error: string;
  refreshError: string;
  requestSeq: number;
}

let initialized = false;
let epoch = 0;
const feeds = new Map<string, FeedState>();
const trackInfos = new Map<number, TrackInfoState>();
const lineCache = new Map<string, string[]>();

const uploadSemaphore = new Semaphore({ maxCount: 2 });
const uploadList = new TrackList();
uploadList.id = 0;
let queueItems: UploadItem[] = [];
let doneItems: UploadItem[] = [];
let uploadsState: UploadsState = newUploadsState();
let uploadItemSeq = 0;
let uploadsMutationSeq = 0;
let dropZone: Box | null = null;
let dragHot = false;
let fileInput: HTMLInputElement | null = null;

function newUploadsState(): UploadsState {
  return {
    status: "idle",
    loadedOnce: false,
    error: "",
    refreshError: "",
    requestSeq: 0,
  };
}

function isLogged() {
  return user.state === "logged" && user.info.id > 0;
}

const ERROR_TEXT: Record<string, [string, string, string]> = {
  no_login: ["请先登录", "Please sign in", "先にログインしてください"],
  login_failed: [
    "登录已失效，请重新登录",
    "Session expired. Please sign in again.",
    "セッションが切れました。再度ログインしてください",
  ],
  discussion_disabled: [
    "讨论功能未开启",
    "Discussion is disabled",
    "掲示板機能は無効です",
  ],
  notes_disabled: [
    "笔记功能未开启",
    "Notes are disabled",
    "メモ機能は無効です",
  ],
  track_comments_disabled: [
    "单曲评论功能未开启",
    "Comments are disabled",
    "コメント機能は無効です",
  ],
  track_not_found: [
    "歌曲不存在或不可见",
    "Track not found or private",
    "曲が見つからないか非公開です",
  ],
  user_not_found: ["用户不存在", "User not found", "ユーザーが見つかりません"],
  list_not_found: [
    "歌单不存在",
    "Playlist not found",
    "プレイリストが見つかりません",
  ],
  bad_comment: [
    "内容不存在或没有权限操作",
    "Content missing or not allowed",
    "内容がないか、操作権限がありません",
  ],
  bad_id: [
    "内容已变化，请刷新后重试",
    "Content changed; refresh and retry",
    "内容が更新されました。再試行してください",
  ],
  size_out_of_range: [
    "文件大小超出限制",
    "File too large",
    "ファイルサイズが上限を超えています",
  ],
  file_len_out_of_range: [
    "文件大小超出服务器限制",
    "File exceeds server limit",
    "サーバーの上限を超えています",
  ],
  json_len_out_of_range: [
    "上传信息无效",
    "Invalid upload info",
    "アップロード情報が無効です",
  ],
  unsupported_file_format: [
    "不支持的文件格式",
    "Unsupported format",
    "未対応の形式です",
  ],
  bad_content_type: [
    "上传请求无效",
    "Invalid upload request",
    "無効なアップロード要求です",
  ],
  direct_upload_disabled: [
    "服务器未启用直接上传",
    "Direct upload disabled",
    "直接アップロードは無効です",
  ],
  "XHR error": [
    "网络错误，请重试",
    "Network error. Try again.",
    "ネットワークエラー。再試行してください",
  ],
  "XHR abort": [
    "上传已中断",
    "Upload interrupted",
    "アップロードが中断されました",
  ],
  "operation cancelled.": ["操作已取消", "Cancelled", "キャンセルしました"],
};

function errorText(input: unknown): string {
  let raw = "";
  if (input instanceof Error) raw = input.message || String(input);
  else if (typeof input === "string") raw = input;
  else if (input && typeof input === "object" && "message" in input)
    raw = String((input as { message?: unknown }).message ?? "");
  else raw = String(input ?? "");
  raw = raw.trim();
  const known = ERROR_TEXT[raw];
  if (known) return tr(known[0], known[1], known[2]);
  const http = /^HTTP status (\d+)$/.exec(raw);
  if (http) {
    const code = Number(http[1]);
    if (code === 401)
      return tr(
        "登录已失效，请重新登录",
        "Session expired. Please sign in again.",
        "セッションが切れました。再度ログインしてください",
      );
    if (code === 403)
      return tr(
        "没有权限执行此操作",
        "Permission denied",
        "この操作を行う権限がありません",
      );
    if (code === 404)
      return tr(
        "请求的内容不存在",
        "Requested content not found",
        "要求された内容が見つかりません",
      );
    if (code === 413)
      return tr("内容过大", "Content too large", "内容が大きすぎます");
    if (code >= 500)
      return tr(
        `服务器错误（HTTP ${code}）`,
        `Server error (HTTP ${code})`,
        `サーバーエラー（HTTP ${code}）`,
      );
    return tr(
      `请求失败（HTTP ${code}）`,
      `Request failed (HTTP ${code})`,
      `リクエストに失敗しました（HTTP ${code}）`,
    );
  }
  return raw || tr("未知错误", "Unknown error", "不明なエラー");
}

function isNonRetryable(message: string) {
  const codes = [
    "no_login",
    "login_failed",
    "discussion_disabled",
    "notes_disabled",
    "track_comments_disabled",
    "track_not_found",
    "user_not_found",
    "list_not_found",
    "bad_comment",
    "bad_id",
  ];
  for (const code of codes) {
    const entry = ERROR_TEXT[code];
    if (message === tr(entry[0], entry[1], entry[2])) return true;
  }
  return (
    message ===
      tr(
        "没有权限执行此操作",
        "Permission denied",
        "この操作を行う権限がありません",
      ) ||
    message ===
      tr(
        "请求的内容不存在",
        "Requested content not found",
        "要求された内容が見つかりません",
      ) ||
    message === tr("无效的歌曲编号", "Invalid track ID", "無効な曲IDです")
  );
}

function pad2(value: number) {
  return (value < 10 ? "0" : "") + value;
}

function dateLabel(raw: string) {
  const date = new Date(raw);
  if (isNaN(date.getTime())) return raw || "";
  const now = new Date();
  const sameYear = date.getFullYear() === now.getFullYear();
  const sameDay =
    sameYear &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  const time = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  if (sameDay) return tr(`今天 ${time}`, `Today ${time}`, `今日 ${time}`);
  const day = `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  return sameYear ? `${day} ${time}` : `${date.getFullYear()}-${day} ${time}`;
}

function fileListToArray(list: FileList | null): File[] {
  const files: File[] = [];
  if (!list) return files;
  for (let i = 0; i < list.length; i++) {
    const file = list.item(i);
    if (file) files.push(file);
  }
  return files;
}

function formatBytes(size: number | undefined) {
  if (typeof size !== "number" || !isFinite(size) || size < 0) return "";
  return formatFileSize(size);
}

// --- Shared drawing helpers ---

function roundCard(
  f: Frame,
  x: number,
  y: number,
  w: number,
  h: number,
  fill: string,
  border?: string,
  radius = 14,
) {
  if (w <= 0 || h <= 0) return;
  f.rect(x, y, w, h, radius, fill);
  if (border) {
    const ctx = f.ctx;
    ctx.save();
    ctx.strokeStyle = border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(x + 0.5, y + 0.5, w - 1, h - 1, radius);
    ctx.stroke();
    ctx.restore();
  }
}

function wrapLines(
  f: Frame,
  value: string,
  maxWidth: number,
  font: string,
): string[] {
  const width = Math.max(20, Math.floor(maxWidth));
  const key = `${width}|${font}|${value}`;
  const cached = lineCache.get(key);
  if (cached) {
    lineCache.delete(key);
    lineCache.set(key, cached);
    return cached;
  }
  const ctx = f.ctx;
  ctx.save();
  ctx.font = font;
  const lines: string[] = [];
  const paragraphs = value.replace(/\r\n?/g, "\n").split("\n");
  for (const paragraph of paragraphs) {
    if (paragraph === "") {
      lines.push("");
      continue;
    }
    let line = "";
    for (const ch of Array.from(paragraph)) {
      if (!line) {
        line = ch;
        continue;
      }
      if (ctx.measureText(line + ch).width <= width) {
        line += ch;
        continue;
      }
      const space = line.lastIndexOf(" ");
      if (space > 0) {
        lines.push(line.slice(0, space).trimEnd());
        line = (line.slice(space + 1) + ch).trimStart();
        while (
          Array.from(line).length > 1 &&
          ctx.measureText(line).width > width
        ) {
          const chars = Array.from(line);
          let cut = 1;
          while (
            cut < chars.length &&
            ctx.measureText(chars.slice(0, cut + 1).join("")).width <= width
          ) {
            cut++;
          }
          lines.push(chars.slice(0, cut).join(""));
          line = chars.slice(cut).join("");
        }
      } else {
        lines.push(line);
        line = ch;
      }
    }
    lines.push(line);
  }
  ctx.restore();
  if (lineCache.size > 360) {
    const oldest = lineCache.keys().next().value;
    if (oldest !== undefined) lineCache.delete(oldest);
  }
  lineCache.set(key, lines);
  return lines;
}

function textAction(
  f: Frame,
  x: number,
  y: number,
  w: number,
  h: number,
  label: string,
  color: string,
  action: () => unknown,
  disabled = false,
) {
  if (disabled) {
    f.text(label, x + w / 2, y + h / 2, 12, C.faint, 500, w - 4, "center");
    return;
  }
  const hover = f.hit(x, y, w, h, action);
  if (hover) f.rect(x, y, w, h, 8, "#00000008");
  f.text(
    label,
    x + w / 2,
    y + h / 2,
    12,
    hover ? C.accent : color,
    500,
    w - 4,
    "center",
  );
}

function drawHeader(
  f: Frame,
  b: Box,
  title: string,
  subtitle: string,
  opts: {
    compact: boolean;
    tabs?: "discussion" | "notes";
    onRefresh?: () => unknown;
  },
): number {
  const { x, w } = b;
  const rowH = opts.compact ? 40 : 44;
  const tabW = opts.tabs ? 124 : 0;
  const refreshW = opts.onRefresh ? 40 : 0;
  const right = x + w;
  const titleSize = opts.compact ? 22 : 25;
  const titleMaxBase = Math.max(
    48,
    w - tabW - (tabW ? 8 : 0) - refreshW - (refreshW ? 8 : 0) - 4,
  );
  f.ctx.save();
  f.ctx.font = `700 ${titleSize}px Arial, sans-serif`;
  const titleWidth = f.ctx.measureText(title).width;
  f.ctx.restore();
  const wrapTabs = !!opts.tabs && titleWidth > titleMaxBase;
  const titleMax = wrapTabs
    ? Math.max(48, w - refreshW - (refreshW ? 8 : 0) - 4)
    : titleMaxBase;
  f.text(title, x, b.y + rowH / 2 + 1, titleSize, C.ink, 700, titleMax);

  if (opts.tabs) {
    const tx = right - refreshW - (refreshW ? 8 : 0) - 124;
    const ty = wrapTabs ? b.y + rowH + 4 : b.y + (rowH - 34) / 2;
    f.rect(tx, ty, 124, 34, 10, C.soft);
    const items: { key: "discussion" | "notes"; label: string }[] = [
      { key: "discussion", label: tr("讨论", "Posts", "投稿") },
      { key: "notes", label: tr("笔记", "Notes", "メモ") },
    ];
    items.forEach((item, index) => {
      const ix = tx + 3 + index * 60;
      const active = opts.tabs === item.key;
      const hover = f.hit(ix, ty, 60, 34, () => {
        if (!active) nav(item.key);
      });
      if (active) f.rect(ix, ty + 3, 56, 28, 8, C.tint);
      else if (hover) f.rect(ix, ty + 3, 56, 28, 8, "#00000008");
      f.text(
        item.label,
        ix + 30,
        ty + 17,
        12,
        active ? C.accent : hover ? C.ink : C.muted,
        active ? 700 : 500,
        52,
        "center",
      );
    });
  }

  if (opts.onRefresh) {
    const bx = right - 40;
    const by = b.y + (rowH - 40) / 2;
    const hover = f.hit(bx, by, 40, 40, opts.onRefresh);
    if (hover) f.rect(bx + 2, by + 2, 36, 36, 10, "#00000008");
    f.icon(icons.refresh, bx + 20, by + 20, 18, hover ? C.accent : C.muted);
  }

  let bottom = b.y + rowH + 4 + (wrapTabs ? 38 : 0);
  if (subtitle) {
    f.text(subtitle, x, bottom + 8, 12, C.muted, 400, w);
    bottom += 24;
  }
  return bottom;
}

function drawActionError(
  f: Frame,
  feed: FeedState,
  x: number,
  y: number,
  w: number,
): number {
  if (!feed.actionError) return 0;
  let lines = wrapLines(
    f,
    feed.actionError,
    Math.max(40, w - 24),
    FEED_SMALL_FONT,
  );
  if (lines.length > 3) {
    lines = lines.slice(0, 3);
    lines[2] = lines[2].slice(0, -1) + "…";
  }
  const lineH = 17;
  const h = Math.max(34, lines.length * lineH + 16);
  f.rect(x, y, w, h, 10, C.tint);
  const start = y + (h - lines.length * lineH) / 2;
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i]) continue;
    f.text(
      lines[i],
      x + 12,
      start + i * lineH + lineH / 2,
      12,
      C.accent,
      500,
      w - 24,
    );
  }
  return h;
}

function drawStateCard(
  f: Frame,
  box: Box,
  message: string,
  iconPath: string,
  action?: { label: string; run: () => unknown },
  keyPrefix = "state",
) {
  let lines = wrapLines(f, message, Math.max(40, box.w - 36), FEED_STATE_FONT);
  if (lines.length > 3) {
    lines = lines.slice(0, 3);
    lines[2] = lines[2].slice(0, -1) + "…";
  }
  const lineH = 17;
  const extra = Math.max(0, lines.length - 1) * lineH;
  const base = (action ? 150 : 122) + extra;
  const maxH = Math.min(Math.max(122, box.h), 176 + extra);
  const h = Math.min(Math.max(base, maxH), 176 + extra);
  roundCard(f, box.x, box.y, box.w, h, C.paper, C.line, 16);
  const cx = box.x + box.w / 2;
  const cy = box.y + h / 2;
  f.rect(cx - 18, cy - 44, 36, 36, 18, C.tint);
  f.icon(iconPath, cx, cy - 26, 18, C.accent);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    f.text(
      line,
      cx,
      cy + 4 + i * lineH,
      13,
      action ? C.ink : C.muted,
      500,
      box.w - 32,
      "center",
    );
  }
  if (action) {
    f.button(
      `${keyPrefix}:action`,
      action.label,
      cx - 50,
      cy + 24 + extra,
      100,
      action.run,
      false,
      34,
    );
  }
}

function drawLoadingCard(f: Frame, box: Box, label: string) {
  const h = Math.min(Math.max(90, box.h), 136);
  roundCard(f, box.x, box.y, box.w, h, C.paper, C.line, 16);
  f.text(
    label,
    box.x + box.w / 2,
    box.y + h / 2,
    13,
    C.muted,
    500,
    box.w - 28,
    "center",
  );
}

// --- Feed state ---

function feedKey(kind: FeedKind, trackId?: number) {
  return trackId !== undefined ? `${kind}:${trackId}` : kind;
}

function getFeed(kind: FeedKind, trackId?: number): FeedState {
  const key = feedKey(kind, trackId);
  let state = feeds.get(key);
  if (!state) {
    state = {
      key,
      kind,
      trackId,
      status: "idle",
      comments: [],
      error: "",
      actionError: "",
      busy: false,
      draft: "",
      editing: null,
      confirmId: null,
      again: false,
      requestSeq: 0,
    };
    feeds.set(key, state);
  }
  return state;
}

function feedEndpoint(feed: FeedState) {
  if (feed.kind === "discussion") return "discussion";
  if (feed.kind === "notes") return "my/notes";
  return `tracks/${feed.trackId}/comments`;
}

function canUseFeature(kind: FeedKind) {
  if (user.isAdmin) return true;
  const options = user.serverOptions || {};
  if (kind === "discussion") return options.discussionEnabled !== false;
  if (kind === "notes") return options.notesEnabled !== false;
  return options.trackCommentsEnabled !== false;
}

function ensureFeed(feed: FeedState) {
  if (feed.status === "idle" && isLogged()) void loadFeed(feed, false, false);
}

async function loadFeed(feed: FeedState, force: boolean, silent: boolean) {
  if (!isLogged()) return;
  if (feed.busy) {
    feed.again = true;
    return;
  }
  if (feed.status === "loading") {
    if (force || silent) feed.again = true;
    return;
  }
  if (!force && feed.status === "loaded") return;

  const seq = ++feed.requestSeq;
  const session = epoch;
  const prevStatus = feed.status;
  feed.status = "loading";
  if (!feed.comments.length) feed.error = "";
  if (!silent) refresh();

  try {
    const list = await api.get<Api.CommentList>(
      feedEndpoint(feed) + "?reverse=1",
    );
    if (session !== epoch || seq !== feed.requestSeq || !isLogged()) return;
    const comments = Array.isArray(list?.comments) ? list.comments.slice() : [];
    feed.comments = comments;
    feed.status = "loaded";
    feed.error = "";
    if (feed.editing && !comments.some((c) => c.id === feed.editing!.id))
      feed.editing = null;
    if (
      feed.confirmId !== null &&
      !comments.some((c) => c.id === feed.confirmId)
    ) {
      feed.confirmId = null;
    }
  } catch (err) {
    if (session !== epoch || seq !== feed.requestSeq || !isLogged()) return;
    const message = errorText(err);
    if (silent && prevStatus === "loaded") {
      feed.status = "loaded";
    } else if (prevStatus === "loaded" || feed.comments.length > 0) {
      feed.status = "loaded";
      feed.actionError = `${tr("刷新失败：", "Refresh failed: ", "更新に失敗しました：")}${message}`;
    } else {
      feed.status = "error";
      feed.error = message;
    }
  } finally {
    if (session === epoch && seq === feed.requestSeq) {
      const again = feed.again;
      feed.again = false;
      if (again && feed.status === "loaded") void loadFeed(feed, true, true);
      refresh();
    }
  }
}

function canEditComment(feed: FeedState, comment: Api.Comment) {
  return isLogged() && comment.uid === user.info.id && canUseFeature(feed.kind);
}

function canDeleteComment(feed: FeedState, comment: Api.Comment) {
  return (
    isLogged() &&
    (comment.uid === user.info.id ||
      (feed.kind === "discussion" && !!user.isAdmin))
  );
}

async function submitNew(feed: FeedState) {
  if (feed.busy) return;
  if (!isLogged()) {
    feed.actionError = tr(
      "请先登录",
      "Please sign in",
      "先にログインしてください",
    );
    refresh();
    return;
  }
  if (feed.status !== "loaded") {
    feed.actionError = tr(
      "正在加载，请稍候再试",
      "Still loading. Try again in a moment.",
      "読み込み中です。少し待ってからお試しください",
    );
    refresh();
    return;
  }
  if (!canUseFeature(feed.kind)) {
    feed.actionError =
      feed.kind === "notes"
        ? tr(
            "笔记功能未开启，暂时无法发布新笔记",
            "Notes are disabled; new notes cannot be posted.",
            "メモ機能が無効なため、新しいメモを投稿できません。",
          )
        : tr(
            "当前功能未开启",
            "This feature is disabled",
            "この機能は無効です",
          );
    refresh();
    return;
  }
  const content = feed.draft.trim();
  if (!content) {
    feed.actionError = tr(
      "内容不能为空",
      "Content cannot be empty",
      "内容を入力してください",
    );
    refresh();
    return;
  }
  feed.busy = true;
  feed.actionError = "";
  const session = epoch;
  refresh();
  try {
    const created = (await api.post({
      path: feedEndpoint(feed) + "/new",
      obj: { content },
    })) as Api.Comment;
    if (session !== epoch || !isLogged()) return;
    if (!created || typeof created.id !== "number") {
      throw new Error(
        tr(
          "服务器返回了无效数据",
          "Invalid response from server",
          "サーバーから無効な応答が返されました",
        ),
      );
    }
    const existing = feed.comments.findIndex((c) => c.id === created.id);
    if (existing >= 0) feed.comments[existing] = created;
    else feed.comments.unshift(created);
    feed.draft = "";
    feed.actionError = "";
  } catch (err) {
    if (session !== epoch) return;
    feed.actionError = `${tr("发布失败：", "Post failed: ", "投稿に失敗しました：")}${errorText(err)}`;
    notify(feed.actionError);
  } finally {
    settleFeedAction(feed, session);
  }
}

async function saveEdit(feed: FeedState) {
  if (feed.busy) return;
  const editing = feed.editing;
  if (!editing) return;
  if (!isLogged()) {
    feed.actionError = tr(
      "请先登录",
      "Please sign in",
      "先にログインしてください",
    );
    refresh();
    return;
  }
  if (!canUseFeature(feed.kind)) {
    feed.actionError = tr(
      "当前功能未开启，无法编辑",
      "This feature is disabled; editing is unavailable.",
      "この機能は無効なため編集できません。",
    );
    refresh();
    return;
  }
  const content = editing.text.trim();
  if (!content) {
    feed.actionError = tr(
      "内容不能为空；如需移除内容请取消编辑后删除",
      "Content cannot be empty. Cancel editing and delete it instead.",
      "内容は空にできません。削除する場合は編集を中止してください。",
    );
    refresh();
    return;
  }
  const original = feed.comments.find((c) => c.id === editing.id);
  if (!original) {
    feed.editing = null;
    feed.actionError = tr(
      "内容已不存在",
      "This content no longer exists",
      "この内容はもう存在しません",
    );
    refresh();
    return;
  }
  if (content === original.content) {
    feed.editing = null;
    feed.actionError = "";
    refresh();
    return;
  }
  feed.busy = true;
  feed.actionError = "";
  const session = epoch;
  refresh();
  try {
    const updated = (await api.put({
      path: feedEndpoint(feed) + "/" + editing.id,
      obj: { id: editing.id, content },
    })) as Partial<Api.Comment> | null;
    if (session !== epoch || !isLogged()) return;
    const index = feed.comments.findIndex((c) => c.id === editing.id);
    const next: Api.Comment =
      updated && typeof updated.id === "number" && updated.id === editing.id
        ? (updated as Api.Comment)
        : { ...original, content };
    if (index >= 0) feed.comments[index] = next;
    feed.editing = null;
    feed.actionError = "";
  } catch (err) {
    if (session !== epoch) return;
    feed.actionError = `${tr("保存失败：", "Save failed: ", "保存に失敗しました：")}${errorText(err)}`;
    notify(feed.actionError);
  } finally {
    settleFeedAction(feed, session);
  }
}

async function removeComment(feed: FeedState, id: number) {
  if (feed.busy) return;
  if (!isLogged()) {
    feed.actionError = tr(
      "请先登录",
      "Please sign in",
      "先にログインしてください",
    );
    refresh();
    return;
  }
  const comment = feed.comments.find((c) => c.id === id);
  if (!comment) {
    feed.confirmId = null;
    refresh();
    return;
  }
  if (!canDeleteComment(feed, comment)) {
    feed.actionError = tr(
      "没有权限删除这条内容",
      "You do not have permission to delete this.",
      "この内容を削除する権限がありません",
    );
    refresh();
    return;
  }
  feed.busy = true;
  feed.actionError = "";
  feed.confirmId = null;
  const session = epoch;
  refresh();
  try {
    await api.delete({ path: feedEndpoint(feed) + "/" + id });
    if (session !== epoch || !isLogged()) return;
    const index = feed.comments.findIndex((c) => c.id === id);
    if (index >= 0) feed.comments.splice(index, 1);
    if (feed.editing && feed.editing.id === id) feed.editing = null;
    feed.actionError = "";
  } catch (err) {
    if (session !== epoch) return;
    feed.actionError = `${tr("删除失败：", "Delete failed: ", "削除に失敗しました：")}${errorText(err)}`;
    notify(feed.actionError);
  } finally {
    settleFeedAction(feed, session);
  }
}

function settleFeedAction(feed: FeedState, session: number) {
  if (session !== epoch) return;
  feed.busy = false;
  if (feed.again) {
    feed.again = false;
    void loadFeed(feed, true, true);
  }
  refresh();
}

// --- Feed drawing ---

function drawComposer(
  f: Frame,
  x: number,
  y: number,
  w: number,
  feed: FeedState,
  compact: boolean,
  placeholder: string,
  submitLabel: string,
): number {
  const pad = compact ? 12 : 14;
  const inputH = compact ? 52 : 64;
  const stack = w < 332;
  const btnW = 86;
  const btnH = 36;
  const cardH = stack ? pad * 2 + inputH + 8 + btnH : pad * 2 + inputH;
  roundCard(f, x, y, w, cardH, C.paper, C.line, 14);

  const inputW = stack ? w - pad * 2 : w - pad * 2 - btnW - 10;
  const busy = feed.busy;
  const canSubmit = !busy && feed.status === "loaded" && !!feed.draft.trim();
  f.input(
    "compose:" + feed.key,
    x + pad,
    y + pad,
    inputW,
    inputH,
    {
      value: feed.draft,
      placeholder,
      disabled: busy,
      readOnly: busy,
      onChange: (value) => {
        feed.draft = value;
        if (feed.actionError) feed.actionError = "";
      },
      onKeyDown: (event) => {
        if (
          event.key === "Enter" &&
          (event.ctrlKey || event.metaKey) &&
          !busy
        ) {
          event.preventDefault();
          void submitNew(feed);
        }
      },
    },
    true,
  );
  const bx = x + w - pad - btnW;
  const by = stack ? y + pad + inputH + 8 : y + pad + inputH - btnH;
  f.button(
    "submit:" + feed.key,
    busy ? tr("提交中…", "Posting…", "送信中…") : submitLabel,
    bx,
    by,
    btnW,
    () => submitNew(feed),
    true,
    btnH,
    !canSubmit,
  );
  return y + cardH;
}

function drawFeatureInfo(
  f: Frame,
  x: number,
  y: number,
  w: number,
  message: string,
): number {
  let lines = wrapLines(f, message, Math.max(40, w - 24), FEED_SMALL_FONT);
  if (lines.length > 2) {
    lines = lines.slice(0, 2);
    lines[1] = lines[1].slice(0, -1) + "…";
  }
  const lineH = 17;
  const h = Math.max(40, lines.length * lineH + 18);
  roundCard(f, x, y, w, h, C.soft, undefined, 12);
  const start = y + (h - lines.length * lineH) / 2;
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i]) continue;
    f.text(
      lines[i],
      x + 12,
      start + i * lineH + lineH / 2,
      12,
      C.muted,
      500,
      w - 24,
    );
  }
  return y + h;
}

interface CommentLayout {
  comment: Api.Comment;
  lines: string[];
  contentH: number;
  editing: boolean;
  confirming: boolean;
  height: number;
}

function drawCommentList(
  f: Frame,
  b: Box,
  feed: FeedState,
  x: number,
  y: number,
  w: number,
  h: number,
  compact: boolean,
) {
  if (h <= 10) return;
  const box: Box = { x, y, w, h };
  if (feed.status === "error") {
    drawStateCard(
      f,
      box,
      feed.error || tr("加载失败", "Failed to load", "読み込みに失敗しました"),
      icons.warning,
      isNonRetryable(feed.error)
        ? undefined
        : {
            label: tr("重试", "Retry", "再試行"),
            run: () => loadFeed(feed, true, false),
          },
      `feed:${feed.key}:error`,
    );
    return;
  }
  if (
    (feed.status === "idle" || feed.status === "loading") &&
    feed.comments.length === 0
  ) {
    drawLoadingCard(
      f,
      box,
      feed.kind === "notes"
        ? tr("正在读取笔记…", "Loading notes…", "メモを読み込み中…")
        : tr("正在加载…", "Loading…", "読み込み中…"),
    );
    return;
  }
  if (!feed.comments.length) {
    drawEmptyFeed(f, box, feed.kind);
    return;
  }

  const pad = 14;
  const gap = 10;
  const contentWidth = Math.max(40, w - pad * 2);
  const editH = compact ? 64 : 78;
  const layouts: CommentLayout[] = [];

  for (const comment of feed.comments) {
    const editing = !!feed.editing && feed.editing.id === comment.id;
    const confirming = feed.confirmId === comment.id;
    const lines = editing
      ? []
      : wrapLines(f, comment.content || "", contentWidth, FEED_FONT);
    const contentH = editing ? 0 : lines.length * FEED_LINE;
    let height: number;
    if (editing) height = 54 + editH + 8 + 34 + 12;
    else if (confirming) height = 54 + contentH + 6 + 34 + 12;
    else height = 54 + contentH + 12;
    layouts.push({ comment, lines, contentH, editing, confirming, height });
  }

  let total = 4;
  for (const item of layouts) total += item.height + gap;
  total -= gap;

  f.scroll("feedscroll:" + feed.key, box, total, (top) => {
    let cy = top + 4;
    for (const layout of layouts) {
      if (cy + layout.height >= box.y - 24 && cy <= box.y + box.h + 24) {
        drawCommentCard(f, feed, layout, x, cy, w, pad, editH, compact);
      }
      cy += layout.height + gap;
    }
  });
}

function drawCommentCard(
  f: Frame,
  feed: FeedState,
  layout: CommentLayout,
  x: number,
  y: number,
  w: number,
  pad: number,
  editH: number,
  compact: boolean,
) {
  const { comment, lines, contentH, editing, confirming } = layout;
  roundCard(f, x, y, w, layout.height, C.paper, C.line, 14);

  const editable = canEditComment(feed, comment);
  const deletable = canDeleteComment(feed, comment);
  const showActions = !editing && !confirming && (editable || deletable);
  const actionW = 44;
  const actionsWidth =
    (editable ? actionW : 0) +
    (deletable ? actionW : 0) +
    (editable && deletable ? 2 : 0);

  const avatarX = x + pad;
  const avatarY = y + 11;
  const palette = ["#f7e3d8", "#f4ecd6", "#e9e5d5", "#f3dfe0", "#efe6da"];
  const avatarBg = palette[(comment.uid + comment.id) % palette.length];
  f.rect(avatarX, avatarY, 30, 30, 15, avatarBg);
  const username = comment.username || tr("访客", "Guest", "ゲスト");
  f.text(
    (username[0] || tr("访", "G", "ゲ")).toUpperCase(),
    avatarX + 15,
    avatarY + 16,
    13,
    C.accent,
    700,
    22,
    "center",
  );

  const textX = avatarX + 40;
  const nameMax = Math.max(
    24,
    w - pad * 2 - 40 - (showActions ? actionsWidth + 8 : 0),
  );
  f.text(username, textX, y + 22, 13, C.ink, 600, nameMax);
  const date = dateLabel(comment.date);
  if (date) f.text(date, textX, y + 40, 11, C.muted, 400, nameMax);

  if (showActions) {
    const right = x + w - 8;
    const ay = y + 6;
    if (deletable) {
      textAction(
        f,
        right - actionW,
        ay,
        actionW,
        36,
        tr("删除", "Delete", "削除"),
        C.muted,
        () => {
          feed.confirmId = comment.id;
          feed.editing = null;
          feed.actionError = "";
        },
        feed.busy,
      );
    }
    if (editable) {
      const ex = right - actionW - (deletable ? actionW + 2 : 0);
      textAction(
        f,
        ex,
        ay,
        actionW,
        36,
        tr("编辑", "Edit", "編集"),
        C.muted,
        () => {
          feed.editing = { id: comment.id, text: comment.content };
          feed.confirmId = null;
          feed.actionError = "";
        },
        feed.busy,
      );
    }
  }

  if (editing && feed.editing) {
    const ey = y + 54;
    const ew = w - pad * 2;
    f.input(
      `edit:${feed.key}:${comment.id}`,
      x + pad,
      ey,
      ew,
      editH,
      {
        value: feed.editing.text,
        placeholder: tr("编辑内容…", "Edit content…", "内容を編集…"),
        disabled: feed.busy,
        readOnly: feed.busy,
        onChange: (value) => {
          if (feed.editing && feed.editing.id === comment.id) {
            feed.editing.text = value;
            if (feed.actionError) feed.actionError = "";
          }
        },
        onKeyDown: (event) => {
          if (
            event.key === "Enter" &&
            (event.ctrlKey || event.metaKey) &&
            !feed.busy
          ) {
            event.preventDefault();
            void saveEdit(feed);
          }
        },
      },
      true,
    );
    const by = ey + editH + 8;
    const bw = 76;
    const bh = 34;
    const saveX = x + w - pad - bw;
    const cancelX = saveX - 6 - bw;
    f.button(
      `edit-save:${feed.key}:${comment.id}`,
      feed.busy
        ? tr("保存中…", "Saving…", "保存中…")
        : tr("保存", "Save", "保存"),
      saveX,
      by,
      bw,
      () => saveEdit(feed),
      true,
      bh,
      feed.busy || !feed.editing.text.trim(),
    );
    f.button(
      `edit-cancel:${feed.key}:${comment.id}`,
      tr("取消", "Cancel", "中止"),
      cancelX,
      by,
      bw,
      () => {
        if (feed.busy) return;
        feed.editing = null;
        feed.actionError = "";
      },
      false,
      bh,
      feed.busy,
    );
    return;
  }

  const contentY = y + 54;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    f.text(
      line,
      x + pad,
      contentY + i * FEED_LINE + FEED_LINE / 2,
      14,
      C.ink,
      400,
      w - pad * 2,
    );
  }

  if (confirming) {
    const stripY = contentY + contentH + 6;
    f.text(
      tr("确认删除？", "Delete this?", "削除しますか？"),
      x + pad,
      stripY + 17,
      12,
      C.muted,
      500,
      w - pad * 2 - 170,
    );
    const bw = 82;
    const bh = 34;
    const delX = x + w - pad - bw;
    const cancelX = delX - 6 - bw;
    f.button(
      `del-cancel:${feed.key}:${comment.id}`,
      tr("取消", "Cancel", "中止"),
      cancelX,
      stripY,
      bw,
      () => {
        if (feed.busy) return;
        feed.confirmId = null;
      },
      false,
      bh,
      feed.busy,
    );
    f.button(
      `del-ok:${feed.key}:${comment.id}`,
      feed.busy
        ? tr("删除中…", "Deleting…", "削除中…")
        : tr("删除", "Delete", "削除"),
      delX,
      stripY,
      bw,
      () => removeComment(feed, comment.id),
      true,
      bh,
      feed.busy,
    );
  }
}

function drawEmptyFeed(f: Frame, box: Box, kind: FeedKind) {
  const h = Math.min(Math.max(96, box.h), 158);
  roundCard(f, box.x, box.y, box.w, h, C.soft, undefined, 16);
  const cx = box.x + box.w / 2;
  const cy = box.y + h / 2;
  const compact = h < 124;
  f.rect(cx - 18, cy - (compact ? 34 : 42), 36, 36, 18, C.tint);
  f.icon(
    kind === "notes" ? icons.note : icons.chat,
    cx,
    cy - (compact ? 16 : 24),
    18,
    C.accent,
  );
  const title =
    kind === "notes"
      ? tr("还没有笔记", "No notes yet", "メモはまだありません")
      : kind === "discussion"
        ? tr("还没有讨论", "No posts yet", "投稿はまだありません")
        : tr("这首歌还没有评论", "No comments yet", "まだコメントはありません");
  const hint =
    kind === "notes"
      ? tr(
          "写下第一条只属于自己的记录",
          "Write your first private note",
          "最初の自分用メモを書いてみましょう",
        )
      : kind === "discussion"
        ? tr(
            "来说第一句话吧",
            "Start the conversation",
            "最初の一言を書いてみましょう",
          )
        : tr(
            "来写下第一条评论吧",
            "Be the first to comment",
            "最初のコメントを書いてみましょう",
          );
  f.text(
    title,
    cx,
    cy + (compact ? 12 : 10),
    14,
    C.ink,
    600,
    box.w - 32,
    "center",
  );
  if (!compact)
    f.text(hint, cx, cy + 31, 12, C.muted, 400, box.w - 32, "center");
}

function drawFeedBody(
  f: Frame,
  b: Box,
  feed: FeedState,
  compact: boolean,
  placeholder: string,
  submitLabel: string,
) {
  let y = b.y;
  if (feed.status === "error" && feed.comments.length === 0) {
    drawStateCard(
      f,
      { x: b.x, y: y + 12, w: b.w, h: Math.max(122, b.h - 12) },
      feed.error || tr("加载失败", "Failed to load", "読み込みに失敗しました"),
      icons.warning,
      isNonRetryable(feed.error)
        ? undefined
        : {
            label: tr("重试", "Retry", "再試行"),
            run: () => loadFeed(feed, true, false),
          },
      `feed:${feed.key}:pageerror`,
    );
    return;
  }

  const gap = compact ? 10 : 14;
  const writable = canUseFeature(feed.kind);
  if (!writable) {
    const note = feed.kind === "notes";
    y = drawFeatureInfo(
      f,
      b.x,
      y,
      b.w,
      note
        ? tr(
            "笔记功能未开启，仍可查看和删除已有笔记。",
            "Notes are disabled. Existing notes can still be viewed or deleted.",
            "メモ機能は無効です。既存のメモは閲覧・削除できます。",
          )
        : tr(
            "当前功能未开启。",
            "This feature is disabled.",
            "この機能は無効です。",
          ),
    );
  } else {
    y = drawComposer(f, b.x, y, b.w, feed, compact, placeholder, submitLabel);
  }

  if (feed.actionError) {
    y += 8;
    y += drawActionError(f, feed, b.x, y, b.w);
  }
  y += gap;
  drawCommentList(f, b, feed, b.x, y, b.w, Math.max(0, b.y + b.h - y), compact);
}

// --- Discussion / Notes pages ---

function renderFeedPage(
  f: Frame,
  b: Box,
  kind: "discussion" | "notes",
  title: string,
  compact: boolean,
) {
  if (!isLogged()) return;
  const feed = getFeed(kind);
  const featureOff = kind === "discussion" && !canUseFeature(kind);
  const compactTag = b.h < 360 || f.h < 510;
  const isCompact = compactTag;

  let subtitle = "";
  if (!isCompact) {
    if (featureOff)
      subtitle = tr(
        "当前服务器未开放讨论功能",
        "Discussion is not enabled on this server",
        "このサーバーでは掲示板が無効です",
      );
    else if (feed.status === "loaded")
      subtitle =
        kind === "discussion"
          ? `${feed.comments.length}` +
            tr(
              " 条讨论 · 最新在前",
              feed.comments.length === 1
                ? " discussion · newest first"
                : " discussions · newest first",
              "件の議論 · 新しい順",
            )
          : `${feed.comments.length}` +
            tr(
              " 条笔记 · 仅自己可见",
              feed.comments.length === 1
                ? " note · only you can see"
                : " notes · only you can see",
              "件のメモ · 自分のみ表示",
            );
    else if (feed.status === "loading" || feed.status === "idle")
      subtitle =
        kind === "notes"
          ? tr(
              "仅自己可见的随手笔记",
              "Private notes only you can see",
              "自分だけが見られるメモ",
            )
          : tr(
              "听众之间的公开讨论",
              "Public discussion for listeners",
              "リスナー同士の公開掲示板",
            );
    else subtitle = tr("加载失败", "Failed to load", "読み込みに失敗しました");
  }

  let y = drawHeader(f, b, title, subtitle, {
    compact: isCompact,
    tabs: kind,
    onRefresh: featureOff ? undefined : () => loadFeed(feed, true, false),
  });

  if (featureOff) {
    drawStateCard(
      f,
      { x: b.x, y: y + 8, w: b.w, h: Math.max(122, b.y + b.h - y - 8) },
      tr("讨论功能未开启", "Discussion is disabled", "掲示板機能は無効です"),
      icons.chat,
      undefined,
      "discussion:off",
    );
    return;
  }

  ensureFeed(feed);
  const body = { x: b.x, y: y + (isCompact ? 10 : 14), w: b.w, h: 0 };
  body.h = Math.max(0, b.y + b.h - body.y);
  drawFeedBody(
    f,
    body,
    feed,
    isCompact,
    kind === "notes"
      ? tr(
          "写一条只属于自己的笔记…",
          "Write a private note…",
          "自分だけのメモを書く…",
        )
      : tr("写下你的想法…", "Write your thoughts…", "考えを書いてみましょう…"),
    kind === "notes"
      ? tr("记下", "Save", "メモ")
      : tr("发布", "Publish", "投稿"),
  );
}

export function discussion(f: Frame, b: Box) {
  renderFeedPage(f, b, "discussion", tr("讨论", "Discussion", "掲示板"), false);
}

export function notes(f: Frame, b: Box) {
  renderFeedPage(f, b, "notes", tr("笔记", "Notes", "メモ"), false);
}

// --- Track comments page ---

function getTrackInfo(id: number): TrackInfoState {
  let state = trackInfos.get(id);
  if (!state) {
    state = { status: "idle", error: "", requestSeq: 0 };
    trackInfos.set(id, state);
  }
  return state;
}

function ensureTrackInfo(id: number) {
  const state = getTrackInfo(id);
  if (state.status === "idle" && isLogged()) void loadTrackInfo(id, false);
}

async function loadTrackInfo(id: number, force: boolean) {
  if (!isLogged()) return;
  const state = getTrackInfo(id);
  if (state.status === "loading") return;
  if (!force && state.status === "loaded") return;
  const seq = ++state.requestSeq;
  const session = epoch;
  const hadTrack = !!state.track;
  state.status = "loading";
  if (!hadTrack) {
    state.error = "";
    refresh();
  }
  try {
    const info = await api.getTrack(id);
    if (session !== epoch || seq !== state.requestSeq || !isLogged()) return;
    if (!info || typeof info.id !== "number")
      throw new Error("track_not_found");
    state.track = new Track({ infoObj: info });
    state.status = "loaded";
    state.error = "";
  } catch (err) {
    if (session !== epoch || seq !== state.requestSeq || !isLogged()) return;
    const message = errorText(err);
    if (hadTrack) {
      state.status = "loaded";
      state.error = message;
      notify(
        `${tr("刷新歌曲信息失败：", "Failed to refresh track info: ", "曲情報の更新に失敗しました：")}${message}`,
      );
    } else {
      state.status = "error";
      state.error = message;
    }
  } finally {
    if (session === epoch && seq === state.requestSeq) refresh();
  }
}

export function trackComments(f: Frame, b: Box) {
  if (!isLogged()) return;
  const compact = b.h < 360 || f.h < 510;
  const id = Number(path()[1]);
  if (!Number.isInteger(id) || id <= 0) {
    const y = drawHeader(f, b, tr("单曲评论", "Comments", "コメント"), "", {
      compact,
    });
    drawStateCard(
      f,
      { x: b.x, y: y + 10, w: b.w, h: Math.max(122, b.y + b.h - y - 10) },
      tr("无效的歌曲编号", "Invalid track ID", "無効な曲IDです"),
      icons.warning,
      {
        label: tr("返回音乐库", "Library", "ライブラリ"),
        run: () => nav("home"),
      },
      "trackcomments:invalid",
    );
    return;
  }

  const featureOff = !canUseFeature("track-comments");
  if (featureOff) {
    const y = drawHeader(
      f,
      b,
      tr("单曲评论", "Comments", "コメント"),
      compact
        ? ""
        : tr(
            "当前服务器未开放单曲评论",
            "Comments are not enabled on this server",
            "このサーバーではコメントが無効です",
          ),
      {
        compact,
      },
    );
    drawStateCard(
      f,
      { x: b.x, y: y + 10, w: b.w, h: Math.max(122, b.y + b.h - y - 10) },
      tr(
        "单曲评论功能未开启",
        "Comments are disabled",
        "コメント機能は無効です",
      ),
      icons.chat,
      undefined,
      `trackcomments:off:${id}`,
    );
    return;
  }

  const feed = getFeed("track-comments", id);
  ensureFeed(feed);
  const info = getTrackInfo(id);
  ensureTrackInfo(id);

  let subtitle = "";
  if (compact) {
    if (info.status === "loaded" && info.track) {
      subtitle = `${info.track.name} · ${info.track.artist || tr("未知艺人", "Unknown artist", "不明なアーティスト")}`;
    } else if (info.status === "error") {
      subtitle = `${tr("歌曲信息不可用：", "Track info error: ", "曲情報エラー：")}${info.error || errorText("track_not_found")}`;
    } else {
      subtitle = tr(
        "正在读取歌曲信息…",
        "Loading track info…",
        "曲情報を読み込み中…",
      );
    }
  } else if (feed.status === "loaded") {
    subtitle =
      `${feed.comments.length}` +
      tr(
        " 条评论 · 最新在前",
        feed.comments.length === 1
          ? " comment · newest first"
          : " comments · newest first",
        "件のコメント · 新しい順",
      );
  } else if (feed.status === "error") {
    subtitle = tr("加载失败", "Failed to load", "読み込みに失敗しました");
  } else {
    subtitle = tr(
      "围绕这首歌的讨论与留言",
      "Talk about this track",
      "この曲についてのコメント",
    );
  }

  let y = drawHeader(f, b, tr("单曲评论", "Comments", "コメント"), subtitle, {
    compact,
    onRefresh: () => {
      void loadFeed(feed, true, false);
      void loadTrackInfo(id, true);
    },
  });
  const gap = compact ? 10 : 12;
  y += gap;

  if (!compact) {
    if (info.status === "loaded" && info.track) {
      roundCard(f, b.x, y, b.w, 74, C.paper, C.line, 14);
      rows(f, { x: b.x, y, w: b.w, h: 74 }, [info.track], `trackcard:${id}`);
      y += 74 + gap;
    } else if (info.status === "loading" || info.status === "idle") {
      roundCard(f, b.x, y, b.w, 56, C.paper, C.line, 14);
      f.text(
        tr("正在读取歌曲信息…", "Loading track info…", "曲情報を読み込み中…"),
        b.x + 14,
        y + 28,
        12,
        C.muted,
        400,
        b.w - 28,
      );
      y += 56 + gap;
    } else {
      const message =
        tr("歌曲信息不可用：", "Track info error: ", "曲情報エラー：") +
        (info.error || errorText("track_not_found"));
      let lines = wrapLines(
        f,
        message,
        Math.max(40, b.w - 28),
        FEED_SMALL_FONT,
      );
      if (lines.length > 2) {
        lines = lines.slice(0, 2);
        lines[1] = lines[1].slice(0, -1) + "…";
      }
      const lineH = 17;
      const cardH = Math.max(56, lines.length * lineH + 26);
      roundCard(f, b.x, y, b.w, cardH, C.paper, C.line, 14);
      const start = y + (cardH - lines.length * lineH) / 2;
      for (let i = 0; i < lines.length; i++) {
        if (!lines[i]) continue;
        f.text(
          lines[i],
          b.x + 14,
          start + i * lineH + lineH / 2,
          12,
          C.accent,
          500,
          b.w - 28,
        );
      }
      y += cardH + gap;
    }
  }

  const body = { x: b.x, y, w: b.w, h: Math.max(0, b.y + b.h - y) };
  drawFeedBody(
    f,
    body,
    feed,
    compact,
    tr(
      "写下对这首歌的评论…",
      "Write a comment on this track…",
      "この曲へのコメントを書く…",
    ),
    tr("发表", "Post", "投稿"),
  );
}

// --- Uploads ---

function uploadSizeLabel() {
  let total = 0;
  for (const item of doneItems) {
    const files = item.track.files;
    if (files && files.length) {
      let original = 0;
      let found = false;
      for (const file of files) {
        if (!file.profile) {
          original += file.size || 0;
          found = true;
        }
      }
      total += found ? original : item.track.size || 0;
    } else {
      total += item.track.size || 0;
    }
  }
  return formatBytes(total);
}

function ensureUploads() {
  if (!isLogged()) return;
  if (uploadsState.status === "idle") void loadUploads(false);
}

async function loadUploads(_manual: boolean) {
  if (!isLogged()) return;
  const state = uploadsState;
  if (state.status === "loading") return;
  const seq = ++state.requestSeq;
  const session = epoch;
  const mutationAtStart = uploadsMutationSeq;
  state.status = "loading";
  state.error = "";
  state.refreshError = "";
  refresh();
  try {
    const response = await api.get<{ tracks: Api.Track[] }>("my/uploads");
    if (
      session !== epoch ||
      state !== uploadsState ||
      seq !== state.requestSeq ||
      !isLogged()
    ) {
      return;
    }
    const remote = Array.isArray(response?.tracks) ? response.tracks : [];
    mergeRemoteUploads(remote, uploadsMutationSeq !== mutationAtStart);
    state.status = "loaded";
    state.loadedOnce = true;
    state.error = "";
    state.refreshError = "";
  } catch (err) {
    if (
      session !== epoch ||
      state !== uploadsState ||
      seq !== state.requestSeq ||
      !isLogged()
    ) {
      return;
    }
    const message = errorText(err);
    if (state.loadedOnce) {
      state.status = "loaded";
      state.refreshError = `${tr("刷新失败：", "Refresh failed: ", "更新に失敗しました：")}${message}`;
    } else {
      state.status = "error";
      state.error = message;
    }
  } finally {
    if (
      session === epoch &&
      state === uploadsState &&
      seq === state.requestSeq
    ) {
      refresh();
    }
  }
}

function mergeRemoteUploads(remote: Api.Track[], preserveMissing = false) {
  const existing = new Map<number, UploadItem>();
  for (const item of doneItems) {
    if (item.track.id) existing.set(item.track.id, item);
  }
  const sorted = remote
    .filter((track) => track && typeof track.id === "number")
    .slice()
    .sort((a, b) => b.id - a.id);
  const next: UploadItem[] = [];
  const seen = new Set<number>();
  for (const trackInfo of sorted) {
    let item = existing.get(trackInfo.id);
    if (!item) {
      const track = new Track({
        infoObj: trackInfo,
        _bind: { list: uploadList },
      });
      item = { id: ++uploadItemSeq, track, state: "done", run: 0 };
    } else {
      item.track.infoObj = trackInfo;
      item.track._bind = { list: uploadList };
      item.state = "done";
    }
    seen.add(trackInfo.id);
    next.push(item);
  }
  if (preserveMissing) {
    for (const item of doneItems) {
      if (!seen.has(item.track.id)) {
        item.track._bind = { list: uploadList };
        next.push(item);
      }
    }
    next.sort((a, b) => b.track.id - a.track.id);
  }
  doneItems = next;
  uploadList.tracks = doneItems.map((item) => item.track);
  uploadList.tracksSuffled = null;
}

function blockLength(length: number) {
  let str = "";
  for (let i = 0; i < 8; i++)
    str = "0123456789abcdef"[(length >> (i * 4)) & 0x0f] + str;
  return str + "\r\n";
}

function encodeBlock(blob: Blob) {
  return new Blob([blockLength(blob.size), blob]);
}

function uploadXhrError(xhr: XMLHttpRequest, fallback: unknown) {
  let message = "";
  try {
    if (xhr.responseText) {
      const data = JSON.parse(xhr.responseText);
      if (data && typeof data.error === "string") message = data.error;
    }
  } catch (_) {
    // not a JSON error body
  }
  if (!message) {
    if (xhr.status && (xhr.status < 200 || xhr.status >= 300)) {
      message = `HTTP status ${xhr.status}`;
    } else {
      message = errorText(fallback);
    }
  }
  return new Error(message);
}

function pickFiles() {
  if (!isLogged()) return;
  if (!fileInput) {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.accept = "audio/*,video/mp4";
    input.style.cssText =
      "position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;pointer-events:none";
    input.addEventListener("change", () => {
      const files = fileListToArray(input.files);
      input.value = "";
      if (files.length) startFiles(files);
    });
    document.body.appendChild(input);
    fileInput = input;
  }
  fileInput.value = "";
  fileInput.click();
}

function startFiles(files: File[]) {
  if (!isLogged()) {
    notify(tr("请先登录", "Please sign in", "先にログインしてください"));
    return;
  }
  if (!files.length) return;
  for (const file of files) {
    const track = new Track({
      infoObj: { id: 0, url: "", artist: "Unknown", name: file.name },
    });
    const item: UploadItem = {
      id: ++uploadItemSeq,
      file,
      track,
      state: "pending",
      progress: undefined,
      error: "",
      cancelToken: undefined,
      run: 0,
    };
    queueItems.push(item);
    void beginUpload(item);
  }
  refresh();
}

async function uploadCore(
  item: UploadItem,
  file: File,
  token: CancelToken,
  session: number,
  runId: number,
): Promise<Api.Track> {
  const placeholder: Api.Track = {
    id: 0,
    url: "",
    artist: "Unknown",
    name: file.name,
  };
  const request = (await api.post({
    path: "tracks/uploadrequest",
    obj: { filename: file.name, size: file.size } as Api.UploadRequest,
  })) as Api.UploadParameters;
  if (session !== epoch || item.run !== runId)
    throw new Error("operation cancelled.");
  token.throwIfCancelled();

  const onProgress = (event: ProgressEvent) => {
    if (session !== epoch || item.run !== runId) return;
    if (event.lengthComputable && event.total > 0) {
      item.progress = Math.max(0, Math.min(1, event.loaded / event.total));
      refresh();
    }
  };

  if (request.mode === "direct") {
    const jsonBlob = new Blob([JSON.stringify(placeholder)]);
    const body = new Blob([encodeBlock(jsonBlob), encodeBlock(file)]);
    const uploader = api.upload({
      method: "POST",
      url: "tracks/newfile",
      body,
      auth: api.defaultAuth!,
      contentType: "application/x-mcloud-upload",
      cancelToken: token,
      onprogerss: onProgress,
    });
    try {
      await uploader.complete;
    } catch (err) {
      throw uploadXhrError(uploader.xhr, err);
    }
    if (session !== epoch || item.run !== runId)
      throw new Error("operation cancelled.");
    token.throwIfCancelled();
    const text = uploader.xhr.responseText;
    let data: any;
    try {
      data = JSON.parse(text);
    } catch (_) {
      throw new Error(
        tr(
          "服务器返回了无效数据",
          "Invalid response from server",
          "サーバーから無効な応答が返されました",
        ),
      );
    }
    if (!data || typeof data.id !== "number" || !(data.id > 0)) {
      if (data && typeof data.error === "string") throw new Error(data.error);
      throw new Error(
        tr(
          "服务器返回了无效数据",
          "Invalid response from server",
          "サーバーから無効な応答が返されました",
        ),
      );
    }
    return data as Api.Track;
  }

  if (request.mode === "put-url") {
    const uploader = api.upload({
      method: request.method,
      url: request.url,
      body: file,
      cancelToken: token,
      onprogerss: onProgress,
    });
    try {
      await uploader.complete;
    } catch (err) {
      throw uploadXhrError(uploader.xhr, err);
    }
    if (session !== epoch || item.run !== runId)
      throw new Error("operation cancelled.");
    token.throwIfCancelled();
    item.state = "processing";
    item.progress = 1;
    refresh();
    const result = (await api.post({
      path: "tracks/uploadresult",
      obj: {
        url: request.url,
        filename: file.name,
        tag: request.tag,
      } as Api.UploadResult,
    })) as Api.Track;
    if (session !== epoch || item.run !== runId)
      throw new Error("operation cancelled.");
    token.throwIfCancelled();
    if (!result || typeof result.id !== "number" || !(result.id > 0)) {
      throw new Error(
        tr(
          "服务器返回了无效数据",
          "Invalid response from server",
          "サーバーから無効な応答が返されました",
        ),
      );
    }
    return result;
  }

  throw new Error(
    tr(
      "不支持的服务器上传模式",
      "Unsupported server upload mode",
      "サポートされていないアップロード方式です",
    ),
  );
}

function finishUpload(item: UploadItem, info: Api.Track) {
  const index = queueItems.indexOf(item);
  if (index >= 0) queueItems.splice(index, 1);
  item.file = undefined;
  item.cancelToken = undefined;
  item.error = "";
  item.progress = undefined;
  item.state = "done";
  item.track.infoObj = info;
  item.track._bind = { list: uploadList };
  const duplicate = doneItems.findIndex((done) => done.track.id === info.id);
  if (duplicate >= 0) doneItems.splice(duplicate, 1);
  doneItems.unshift(item);
  uploadsMutationSeq++;
  uploadList.tracks = doneItems.map((done) => done.track);
  uploadList.tracksSuffled = null;
  refresh();
}

async function beginUpload(item: UploadItem) {
  if (!item.file) return;
  if (item.state === "uploading" || item.state === "processing") return;
  if (item.state === "pending" && item.run > 0) return;
  if (!isLogged()) return;

  const session = epoch;
  const runId = ++item.run;
  const token = new CancelToken();
  item.cancelToken = token;
  item.state = "pending";
  item.error = "";
  item.progress = undefined;
  refresh();

  await uploadSemaphore.enter();
  try {
    if (session !== epoch || item.run !== runId || !isLogged()) return;
    if (token.cancelled) {
      item.state = "cancelled";
      return;
    }
    if (!item.file)
      throw new Error(
        tr("文件不可用", "File unavailable", "ファイルを読み込めません"),
      );
    item.state = "uploading";
    item.progress = 0;
    refresh();
    const info = await uploadCore(item, item.file, token, session, runId);
    if (session !== epoch || item.run !== runId || !isLogged()) return;
    if (token.cancelled || (item.state as UploadState) === "cancelled") {
      item.state = "cancelled";
      item.cancelToken = undefined;
      return;
    }
    finishUpload(item, info);
  } catch (err) {
    if (session !== epoch || item.run !== runId) return;
    if (token.cancelled || item.state === "cancelled") {
      item.state = "cancelled";
      item.progress = undefined;
      item.cancelToken = undefined;
      refresh();
      return;
    }
    const message = errorText(err);
    item.state = "error";
    item.error = message;
    item.progress = undefined;
    item.cancelToken = undefined;
    item.track.infoObj = {
      id: 0,
      url: "",
      artist: "Unknown",
      name: item.file?.name || item.track.name,
    };
    const name = item.file?.name || item.track.name;
    notify(
      `${tr("上传失败：", "Upload failed: ", "アップロード失敗：")}${name}${tr("（", " (", "（")}${message}${tr("）", ")", "）")}`,
    );
    refresh();
  } finally {
    uploadSemaphore.exit();
  }
}

function cancelUpload(item: UploadItem) {
  if (
    item.state !== "pending" &&
    item.state !== "uploading" &&
    item.state !== "processing"
  ) {
    return;
  }
  item.state = "cancelled";
  item.progress = undefined;
  item.cancelToken?.cancel();
  refresh();
}

function retryUpload(item: UploadItem) {
  if (item.state !== "error" && item.state !== "cancelled") return;
  void beginUpload(item);
}

function removeQueueItem(item: UploadItem) {
  if (item.state !== "error" && item.state !== "cancelled") return;
  item.cancelToken?.cancel();
  const index = queueItems.indexOf(item);
  if (index >= 0) queueItems.splice(index, 1);
  refresh();
}

function queueItemHeight(item: UploadItem) {
  return item.state === "error" || item.state === "cancelled" ? 82 : 64;
}

function drawQueueItem(
  f: Frame,
  item: UploadItem,
  x: number,
  y: number,
  w: number,
) {
  const failed = item.state === "error" || item.state === "cancelled";
  const rowH = queueItemHeight(item);
  roundCard(f, x, y, w, rowH, C.paper, C.line, 12);
  f.cover(item.track, x + 10, y + 14, 36, 8);
  const tx = x + 56;
  const right = x + w - 10;
  const actionsWidth = failed ? 130 : 64;
  f.text(
    item.file?.name || item.track.name,
    tx,
    y + 21,
    14,
    C.ink,
    600,
    Math.max(36, right - tx - actionsWidth - 6),
  );

  if (failed) {
    f.button(
      `upload-retry:${item.id}`,
      tr("重试", "Retry", "再試行"),
      right - 130,
      y + 10,
      62,
      () => retryUpload(item),
      true,
      32,
    );
    f.button(
      `upload-remove:${item.id}`,
      tr("移除", "Delete", "削除"),
      right - 62,
      y + 10,
      62,
      () => removeQueueItem(item),
      false,
      32,
    );
  } else {
    f.button(
      `upload-cancel:${item.id}`,
      tr("取消", "Cancel", "中止"),
      right - 64,
      y + 10,
      64,
      () => cancelUpload(item),
      false,
      32,
    );
  }

  let status = "";
  let statusColor = C.muted;
  if (item.state === "pending") status = tr("等待上传…", "Waiting…", "待機中…");
  else if (item.state === "uploading") {
    status = `${tr("上传中 ", "Uploading ", "アップロード中 ")}${Math.round((item.progress ?? 0) * 100)}%`;
  } else if (item.state === "processing")
    status = tr("服务器处理中…", "Processing on server…", "サーバーで処理中…");
  else if (item.state === "error") {
    status = `${tr("上传失败：", "Upload failed: ", "アップロード失敗：")}${item.error || tr("未知错误", "Unknown error", "不明なエラー")}`;
    statusColor = C.accent;
  } else if (item.state === "cancelled")
    status = tr("已取消", "Cancelled", "キャンセル済み");
  const statusMax = right - tx - (failed ? 0 : actionsWidth + 6);
  f.text(
    status,
    tx,
    failed ? y + 56 : y + 39,
    12,
    statusColor,
    item.state === "error" ? 500 : 400,
    Math.max(40, statusMax),
  );

  const barW = right - tx;
  if (!failed && barW > 0) {
    f.rect(tx, y + 51, barW, 4, 2, C.soft);
    const progress =
      item.state === "uploading"
        ? Math.max(0, Math.min(1, item.progress ?? 0))
        : item.state === "processing"
          ? 1
          : 0;
    if (progress > 0)
      f.rect(tx, y + 51, Math.max(4, barW * progress), 4, 2, C.accent);
  }
}

function drawQueue(f: Frame, box: Box, contentH: number) {
  f.scroll("uploads:queue", box, contentH + 8, (top) => {
    let y = top;
    for (const item of queueItems) {
      const rowH = queueItemHeight(item);
      if (y + rowH >= box.y - 16 && y <= box.y + box.h + 16) {
        drawQueueItem(f, item, box.x, y, box.w);
      }
      y += rowH + 8;
    }
  });
}

function drawDropZone(f: Frame, x: number, y: number, w: number, h: number) {
  const hover = f.hit(x, y, w, h, () => pickFiles());
  const active = dragHot;
  f.rect(x, y, w, h, 16, active ? C.tint : hover ? "#fff7ef" : C.paper);
  const ctx = f.ctx;
  ctx.save();
  ctx.setLineDash([6, 5]);
  ctx.lineWidth = active || hover ? 1.6 : 1;
  ctx.strokeStyle = active || hover ? C.accent : C.line;
  ctx.beginPath();
  ctx.roundRect(x + 0.5, y + 0.5, w - 1, h - 1, 16);
  ctx.stroke();
  ctx.restore();

  const title = active
    ? tr("松开即可上传", "Drop to upload", "ドロップしてアップロード")
    : tr("点击选择音频文件", "Choose audio files", "音声ファイルを選択");
  const sub = active
    ? tr(
        "将依次加入上传队列",
        "Added to the upload queue in order",
        "順番にアップロード待ちへ追加",
      )
    : tr(
        "或拖入文件 · 支持常见音频格式",
        "or drop files here · common audio formats",
        "またはここにドロップ · 主な音声形式に対応",
      );

  if (w >= 340) {
    const cx = x + 40;
    const cy = y + h / 2;
    f.rect(cx - 19, cy - 19, 38, 38, 19, active ? "#ad3a1b" : C.accent);
    f.icon(icons.upload, cx, cy, 20, "white");
    const tx = x + 76;
    f.text(title, tx, cy - 11, 15, C.ink, 600, w - 92);
    f.text(sub, tx, cy + 11, 12, C.muted, 400, w - 92);
  } else {
    const cx = x + w / 2;
    const iconY = y + h * 0.28;
    f.rect(cx - 16, iconY - 16, 32, 32, 16, active ? "#ad3a1b" : C.accent);
    f.icon(icons.upload, cx, iconY, 17, "white");
    f.text(title, cx, y + h * 0.59, 14, C.ink, 600, w - 24, "center");
    f.text(sub, cx, y + h * 0.81, 11, C.muted, 400, w - 20, "center");
  }
}

function drawEmptyUploads(f: Frame, box: Box, uploading: boolean) {
  const h = Math.min(Math.max(96, box.h), 150);
  roundCard(f, box.x, box.y, box.w, h, C.soft, undefined, 16);
  const cx = box.x + box.w / 2;
  const cy = box.y + h / 2;
  const compact = h < 118;
  f.rect(cx - 18, cy - (compact ? 34 : 42), 36, 36, 18, C.tint);
  f.icon(icons.upload, cx, cy - (compact ? 16 : 24), 18, C.accent);
  f.text(
    uploading
      ? tr(
          "上传完成后会显示在这里",
          "Finished uploads appear here",
          "完了した曲はここに表示されます",
        )
      : tr(
          "还没有上传的歌曲",
          "No uploaded tracks yet",
          "アップロード済みの曲はありません",
        ),
    cx,
    cy + (compact ? 12 : 10),
    14,
    C.ink,
    600,
    box.w - 32,
    "center",
  );
  if (!compact) {
    f.text(
      uploading
        ? tr(
            "可以继续添加文件",
            "You can add more files while waiting",
            "待機中もファイルを追加できます",
          )
        : tr(
            "点击上方区域选择文件，或直接拖入音频",
            "Choose files above or drop audio here",
            "上から選択するか音声をドロップ",
          ),
      cx,
      cy + 31,
      12,
      C.muted,
      400,
      box.w - 32,
      "center",
    );
  }
}

export function uploads(f: Frame, b: Box) {
  if (!isLogged()) return;
  const compact = b.h < 360 || f.h < 510;
  ensureUploads();
  const state = uploadsState;
  const activeCount = queueItems.filter(
    (item) =>
      item.state === "pending" ||
      item.state === "uploading" ||
      item.state === "processing",
  ).length;

  let subtitle = "";
  if (!compact) {
    if (state.loadedOnce) {
      const size = uploadSizeLabel();
      subtitle =
        `${doneItems.length}` +
        tr(" 首歌曲", doneItems.length === 1 ? " track" : " tracks", "曲") +
        (size ? ` · ${size}` : "") +
        (activeCount
          ? ` · ${activeCount}` +
            tr(
              " 个上传中",
              activeCount === 1
                ? " upload in progress"
                : " uploads in progress",
              "件アップロード中",
            )
          : "");
    } else if (state.status === "loading")
      subtitle = tr(
        "正在读取上传记录…",
        "Loading uploads…",
        "アップロード履歴を読み込み中…",
      );
    else if (state.status === "error")
      subtitle = tr(
        "读取上传记录失败",
        "Failed to load uploads",
        "アップロード履歴の読み込みに失敗しました",
      );
    else
      subtitle = tr(
        "上传音乐并管理自己的歌曲",
        "Upload music and manage your tracks",
        "音楽をアップロードして自分の曲を管理",
      );
  }

  let y = drawHeader(
    f,
    b,
    tr("我的上传", "My Uploads", "マイアップロード"),
    subtitle,
    {
      compact,
      onRefresh: () => loadUploads(true),
    },
  );
  const gap = compact ? 10 : 12;
  y = y + gap;

  const zoneH = compact ? 82 : b.w < 340 ? 92 : 106;
  const zone = { x: b.x, y, w: b.w, h: zoneH };
  dropZone = zone;
  drawDropZone(f, zone.x, zone.y, zone.w, zone.h);
  y += zoneH + gap;

  if (queueItems.length) {
    const contentH = queueItems.reduce(
      (sum, item, index) => sum + queueItemHeight(item) + (index ? 8 : 0),
      0,
    );
    const remaining = b.y + b.h - y;
    const maxQueue = Math.max(
      56,
      Math.min(compact ? 104 : 136, remaining - 70),
    );
    const boxH = Math.min(contentH, maxQueue);
    drawQueue(f, { x: b.x, y, w: b.w, h: boxH }, contentH);
    y += boxH + gap;
  }

  if (state.refreshError) {
    const h = 32;
    f.rect(b.x, y, b.w, h, 10, C.tint);
    f.text(
      state.refreshError,
      b.x + 12,
      y + h / 2,
      12,
      C.accent,
      500,
      b.w - 24,
    );
    y += h + 8;
  }

  const remaining = b.y + b.h - y;
  if (remaining <= 16) return;

  if (doneItems.length || state.loadedOnce || state.status === "loading") {
    const heading = tr("已上传", "Uploaded", "アップロード済み");
    f.text(heading, b.x, y + 13, 14, C.ink, 700);
    if (doneItems.length) {
      f.ctx.save();
      f.ctx.font = "700 14px Arial, sans-serif";
      const headingW = f.ctx.measureText(heading).width;
      f.ctx.restore();
      f.text(
        String(doneItems.length),
        b.x + headingW + 8,
        y + 13,
        12,
        C.muted,
        500,
        60,
      );
    }
    if (state.status === "loading" && state.loadedOnce) {
      f.text(
        tr("刷新中…", "Refreshing…", "更新中…"),
        b.x + b.w,
        y + 13,
        11,
        C.muted,
        400,
        90,
        "right",
      );
    }
    y += 26;
  }

  const listY = y;
  const listH = b.y + b.h - listY;
  if (listH <= 10) return;
  const listBox = { x: b.x, y: listY, w: b.w, h: listH };

  if (state.status === "loading" && !state.loadedOnce) {
    drawLoadingCard(
      f,
      listBox,
      tr(
        "正在读取我的上传…",
        "Loading your uploads…",
        "あなたのアップロードを読み込み中…",
      ),
    );
  } else if (state.status === "error" && !state.loadedOnce) {
    drawStateCard(
      f,
      listBox,
      state.error ||
        tr(
          "读取上传记录失败",
          "Failed to load uploads",
          "アップロード履歴の読み込みに失敗しました",
        ),
      icons.warning,
      isNonRetryable(state.error)
        ? undefined
        : {
            label: tr("重试", "Retry", "再試行"),
            run: () => loadUploads(true),
          },
      "uploads:error",
    );
  } else if (!doneItems.length) {
    drawEmptyUploads(f, listBox, activeCount > 0);
  } else {
    const tracks = doneItems.map((item) => item.track);
    uploadList.tracks = tracks;
    rows(f, listBox, tracks, "uploads:list");
  }
}

// --- Global subscriptions ---

function resetAll() {
  epoch++;
  for (const item of queueItems) {
    if (item.cancelToken) item.cancelToken.cancel();
  }
  queueItems = [];
  doneItems = [];
  uploadList.tracks = [];
  uploadList.tracksSuffled = null;
  uploadsState = newUploadsState();
  feeds.clear();
  trackInfos.clear();
  lineCache.clear();
  dragHot = false;
  dropZone = null;
}

function onFeedEvent(kind: "discussion" | "notes") {
  if (!isLogged()) return;
  const feed = feeds.get(feedKey(kind));
  if (feed && feed.status === "loaded") void loadFeed(feed, true, true);
}

function hasFiles(event: DragEvent) {
  return !!event.dataTransfer && event.dataTransfer.types.indexOf("Files") >= 0;
}

function insideDropZone(event: DragEvent) {
  if (!dropZone || !isLogged() || path()[0] !== "uploads") return false;
  const { x, y } = canvasPoint(event);
  return (
    x >= dropZone.x &&
    y >= dropZone.y &&
    x < dropZone.x + dropZone.w &&
    y < dropZone.y + dropZone.h
  );
}

function onDragOver(event: DragEvent) {
  if (!hasFiles(event)) return;
  const inside = insideDropZone(event);
  if (inside) {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    if (!dragHot) {
      dragHot = true;
      refresh();
    }
  } else if (dragHot) {
    dragHot = false;
    refresh();
  }
}

function onDragLeave(event: DragEvent) {
  if (!dragHot) return;
  if (!event.relatedTarget || !insideDropZone(event)) {
    dragHot = false;
    refresh();
  }
}

function onDrop(event: DragEvent) {
  const inside = insideDropZone(event);
  const wasHot = dragHot;
  dragHot = false;
  if (!hasFiles(event) || !inside) {
    if (wasHot) refresh();
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  const files = fileListToArray(event.dataTransfer?.files ?? null);
  if (files.length) startFiles(files);
  refresh();
}

export function setup() {
  if (initialized) return;
  initialized = true;

  user.onSwitchedUser.add(() => {
    resetAll();
    refresh();
  });

  msgcli.listenEvent("diss-changed", () => onFeedEvent("discussion"), true);
  msgcli.listenEvent("note-changed", () => onFeedEvent("notes"), true);

  api.onTrackInfoChanged.add((info) => {
    let changed = false;
    for (const item of doneItems) {
      if (item.track.id === info.id) {
        item.track.infoObj = info;
        changed = true;
      }
    }
    for (const state of trackInfos.values()) {
      if (state.track && state.track.id === info.id) {
        state.track.infoObj = info;
        changed = true;
      }
    }
    if (changed) refresh();
  });

  api.onTrackDeleted.add((info) => {
    let changed = false;
    for (let i = doneItems.length - 1; i >= 0; i--) {
      if (doneItems[i].track.id === info.id) {
        doneItems.splice(i, 1);
        changed = true;
      }
    }
    for (const [id, state] of Array.from(trackInfos.entries())) {
      if (state.track && state.track.id === info.id) {
        trackInfos.delete(id);
        changed = true;
      }
    }
    if (changed) {
      uploadList.tracks = doneItems.map((item) => item.track);
      uploadList.tracksSuffled = null;
      refresh();
    }
  });

  window.addEventListener("dragover", onDragOver);
  window.addEventListener("dragleave", onDragLeave);
  window.addEventListener("drop", onDrop);
}
