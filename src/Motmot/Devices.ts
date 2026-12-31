import { msgcli, ClientInfo, LtMemberInfo } from "../API/MessageClient";
import { user } from "../API/User";
import { router } from "../Infra/Router";
import { crossDevice, estimatePosition } from "../Player/CrossDevice";
import {
  listenTogether,
  parseRoomId,
  CalibrationStatus,
} from "../Player/ListenTogether";
import { playerCore as player } from "../Player/PlayerCore";
import { playerFX } from "../Player/PlayerFX";
import { SpeakerChannel } from "../Player/SpeakerChannel";
import { Track } from "../Track/Track";
import { tr } from "./Locale";
import {
  Box,
  Frame,
  Page,
  colors as C,
  clock,
  refresh,
  notify,
  nav,
  path,
  scrollTo,
} from "./Frame";

type Action = () => unknown;
type Tone = "error" | "info";

const OK_FG = "#4a7a52";
const OK_BG = "#edf4ea";
const ERROR_FG = "#9c341c";
const ERROR_BG = "#fbeae2";
const INFO_FG = "#8c3a22";
const INFO_BG = "#f9e8dd";

const ICONS = {
  prev: "M4 4H7V20H4Z M20 4L8 12L20 20Z",
  next: "M17 4H20V20H17Z M4 4L16 12L4 20Z",
  play: "M6 3L21 12L6 21Z",
  pause: "M5 4H10V20H5Z M14 4H19V20H14Z",
  volume: "M4 9H8L13 5V19L8 15H4Z M17 9Q21 12 17 15",
};

// ---------- transient UI state (reset on route leave, logout and user switch) ----------
let inited = false;
let pageEpoch = 0;
let editingName = false;
let nameDraft = "";
let renameBusy = false;
let joinInput = "";
let createError = "";
let joinError = "";
let roomHeaderError = "";
let roomMembersError = "";
let calibError = "";
let localError = "";
const remoteErrors = new Map<string, string>();
const memberErrors = new Map<string, string>();
const pendingClients = new Set<string>();
const transportBusy = new Set<string>();
let busyCreate = false;
let busyJoin = false;
let busyControl = false;
let busyLeave = false;
let busyResetCalib = false;
interface Draft {
  value: number;
  timer: number;
}
const seekDrafts = new Map<string, Draft>();
const volumeDrafts = new Map<string, Draft>();
let tickTimer: number | null = null;
let ltCheckTimer: number | null = null;
let ltCheckSeq = 0;
let lastRouteKey = "";
let clientsReady = false;
let clientsSession = 0;
let refreshClientsPromise: {
  epoch: number;
  session: number;
  promise: Promise<unknown>;
} | null = null;

// ---------- small helpers ----------
function errText(err: unknown): string {
  const unknown = tr("未知错误", "Unknown error", "不明なエラー");
  if (err instanceof Error) return err.message || unknown;
  return String(err ?? "").trim() || unknown;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function textW(f: Frame, text: string, size: number, weight = 400): number {
  f.ctx.font = `${weight} ${size}px Arial, sans-serif`;
  return f.ctx.measureText(String(text ?? "")).width;
}

function buttonWidth(f: Frame, label: string, minWidth = 0): number {
  f.ctx.font = "500 13px system-ui, sans-serif";
  return Math.max(
    minWidth,
    Math.ceil(f.ctx.measureText(String(label ?? "")).width) + 28,
  );
}

function fitTextSize(
  f: Frame,
  text: string,
  start: number,
  min: number,
  maxW: number,
  weight = 700,
): number {
  if (maxW <= 0) return min;
  let size = start;
  while (size > min && textW(f, text, size, weight) > maxW) size -= 1;
  return size;
}

function wrapLines(
  f: Frame,
  text: string,
  size: number,
  weight: number,
  maxW: number,
): string[] {
  const width = Math.max(24, maxW);
  f.ctx.font = `${weight} ${size}px Arial, sans-serif`;
  const measure = (value: string) => f.ctx.measureText(value).width;
  const lines: string[] = [];
  const wordChar = /[A-Za-z0-9_@#$%&*=+\-–—'’"“”.,!?/:;()[\]{}<>]/;
  for (const para of String(text ?? "").split("\n")) {
    if (!para) {
      lines.push("");
      continue;
    }
    const paraStart = lines.length;
    const tokens: string[] = [];
    let word = "";
    const flush = () => {
      if (word) {
        tokens.push(word);
        word = "";
      }
    };
    for (const ch of para) {
      if (wordChar.test(ch)) {
        word += ch;
      } else {
        flush();
        if (/\s/.test(ch)) {
          if (tokens.length && tokens[tokens.length - 1] !== " ")
            tokens.push(" ");
        } else {
          tokens.push(ch);
        }
      }
    }
    flush();
    let line = "";
    const pushLine = () => {
      lines.push(line.trimEnd());
      line = "";
    };
    for (const token of tokens) {
      if (token === " ") {
        if (!line) continue;
        if (measure(line + " ") > width) pushLine();
        else line += " ";
        continue;
      }
      if (line && measure(line + token) <= width) {
        line += token;
        continue;
      }
      if (line.trimEnd()) pushLine();
      if (measure(token) <= width) {
        line = token;
        continue;
      }
      let chunk = "";
      for (const ch of token) {
        if (chunk && measure(chunk + ch) > width) {
          lines.push(chunk);
          chunk = ch;
        } else {
          chunk += ch;
        }
      }
      line = chunk;
    }
    lines.push(line.trimEnd());
    // Avoid leaving a one- or two-character orphan at the end of CJK text.
    if (
      lines.length - paraStart > 1 &&
      /[\u4e00-\u9fff\u3040-\u30ff]/.test(para)
    ) {
      const threshold = Math.min(40, width * 0.22);
      while (lines.length - paraStart > 1) {
        const last = lines[lines.length - 1];
        const prev = lines[lines.length - 2];
        if (!last || measure(last) >= threshold || prev.length <= 2) break;
        lines[lines.length - 1] = prev.slice(-1) + last;
        lines[lines.length - 2] = prev.slice(0, -1).trimEnd();
      }
    }
  }
  return lines.length ? lines : [""];
}

function scrollFade(f: Frame, box: Box, offset: number, max: number) {
  if (offset <= 0 && max <= offset) return;
  const c = f.ctx;
  const fade = Math.min(22, box.h / 2);
  c.save();
  if (offset > 0) {
    const g = c.createLinearGradient(0, box.y, 0, box.y + fade);
    g.addColorStop(0, C.bg);
    g.addColorStop(1, C.bg + "00");
    c.fillStyle = g;
    c.fillRect(box.x, box.y, box.w, fade);
  }
  if (max > offset) {
    const bottom = box.y + box.h;
    const g = c.createLinearGradient(0, bottom - fade, 0, bottom);
    g.addColorStop(0, C.bg + "00");
    g.addColorStop(1, C.bg);
    c.fillStyle = g;
    c.fillRect(box.x, bottom - fade, box.w, fade);
  }
  c.restore();
}

function cardPad(w: number): number {
  return w < 350 ? 12 : 16;
}

function card(f: Frame, x: number, y: number, w: number, h: number) {
  f.rect(x, y, w, h, 16, C.line);
  f.rect(x + 1, y + 1, w - 2, h - 2, 15, C.paper);
}

function badgeWidth(f: Frame, label: string, size = 11, weight = 600): number {
  return Math.ceil(textW(f, label, size, weight)) + 14;
}

function badge(
  f: Frame,
  rightX: number,
  cy: number,
  label: string,
  fg: string,
  bg: string,
  size = 11,
  weight = 600,
): number {
  const w = badgeWidth(f, label, size, weight);
  const x = rightX - w;
  f.rect(x, cy - 9, w, 18, 9, bg);
  f.text(label, x + w / 2, cy + 0.5, size, fg, weight, w - 8, "center");
  return w;
}

function pillWidth(f: Frame, label: string, size = 11, weight = 600): number {
  return Math.ceil(textW(f, label, size, weight)) + 14;
}

function pill(
  f: Frame,
  x: number,
  cy: number,
  label: string,
  fg: string,
  bg: string,
  size = 11,
  weight = 600,
): number {
  const w = pillWidth(f, label, size, weight);
  f.rect(x, cy - 10, w, 20, 10, bg);
  f.text(label, x + w / 2, cy + 0.5, size, fg, weight, w - 8, "center");
  return w;
}

function noticeHeight(f: Frame, text: string, w: number, size = 12): number {
  const lines = wrapLines(f, text, size, 500, w - 24);
  return lines.length * 17 + 16;
}

function notice(
  f: Frame,
  x: number,
  y: number,
  w: number,
  text: string,
  tone: Tone,
): number {
  const lines = wrapLines(f, text, 12, 500, w - 24);
  const h = lines.length * 17 + 16;
  const bg = tone === "error" ? ERROR_BG : INFO_BG;
  const fg = tone === "error" ? ERROR_FG : INFO_FG;
  f.rect(x, y, w, h, 10, bg);
  lines.forEach((line, i) =>
    f.text(line, x + 12, y + 8 + i * 17 + 8.5, 12, fg, 500, w - 24),
  );
  return h;
}

function drawLines(
  f: Frame,
  x: number,
  y: number,
  lines: string[],
  size: number,
  color: string,
  weight: number,
  lineH: number,
) {
  lines.forEach((line, i) =>
    f.text(line, x, y + i * lineH + lineH / 2, size, color, weight),
  );
}

function visibleOtherClients(): ClientInfo[] {
  if (
    user.state !== "logged" ||
    !msgcli.connected ||
    msgcli.loginState !== "done" ||
    !clientsReady
  ) {
    return [];
  }
  return crossDevice.otherClients;
}

function refreshClientsNow(): Promise<void> {
  const epoch = pageEpoch;
  const session = clientsSession;
  if (
    refreshClientsPromise &&
    refreshClientsPromise.epoch === epoch &&
    refreshClientsPromise.session === session
  ) {
    return refreshClientsPromise.promise.then(() => {});
  }
  let request!: { epoch: number; session: number; promise: Promise<unknown> };
  const promise = crossDevice
    .refreshClients()
    .catch(() => [])
    .then((list) => {
      if (
        epoch === pageEpoch &&
        session === clientsSession &&
        user.state === "logged" &&
        msgcli.connected &&
        msgcli.loginState === "done"
      ) {
        clientsReady = true;
      }
      return list;
    })
    .finally(() => {
      if (refreshClientsPromise === request) refreshClientsPromise = null;
      refresh();
      syncTick();
    });
  request = { epoch, session, promise };
  refreshClientsPromise = request;
  return promise.then(() => {});
}

function getPosition(client: ClientInfo): number {
  const draft = seekDrafts.get(client.id);
  if (draft) return draft.value;
  return estimatePosition(client.playing, msgcli.getServerNow());
}

function getVolume(client: ClientInfo): number {
  const draft = volumeDrafts.get(client.id);
  if (draft) return draft.value;
  const raw = client.playing?.volume;
  return typeof raw === "number" && Number.isFinite(raw) ? clamp(raw, 0, 1) : 1;
}

function clientMeta(client: ClientInfo): string {
  const p = client.playing;
  if (!p || !p.trackid) return tr("空闲", "Idle", "待機中");
  const title = p.trackName || `#${p.trackid}`;
  return p.paused
    ? `${title} · ${tr("已暂停", "Paused", "一時停止")}`
    : `${title} · ${tr("播放中", "Playing", "再生中")}`;
}

function deviceStatus(client: ClientInfo): {
  label: string;
  fg: string;
  bg: string;
} {
  const p = client.playing;
  if (!p || !p.trackid) {
    return {
      label: tr("空闲", "Idle", "待機中"),
      fg: C.muted,
      bg: C.soft,
    };
  }
  if (p.paused) {
    return {
      label: tr("已暂停", "Paused", "一時停止"),
      fg: C.muted,
      bg: C.soft,
    };
  }
  return {
    label: tr("播放中", "Playing", "再生中"),
    fg: C.accent,
    bg: C.tint,
  };
}

// ---------- error text mapping (always Chinese) ----------
function sameAccountError(error?: string, targetName?: string): string {
  switch (error) {
    case "unknownCmd":
      return tr(
        "服务端版本较旧，暂不支持直接添加同账号设备。",
        "The server is too old to add same-account devices directly.",
        "サーバーが古く、同じアカウントの端末を直接追加できません。",
      );
    case "client_unsupported":
      return targetName
        ? tr(
            `请先刷新「${targetName}」上的 MusicCloud 页面后再加入一起听。`,
            `Refresh MusicCloud on “${targetName}” before joining Listen Together.`,
            `「${targetName}」で MusicCloud を再読み込みしてから一緒に聴いてください。`,
          )
        : tr(
            "请先刷新目标设备上的 MusicCloud 页面后再加入一起听。",
            "Refresh MusicCloud on the target device before joining Listen Together.",
            "対象端末で MusicCloud を再読み込みしてから一緒に聴いてください。",
          );
    case "client_not_found":
      return tr(
        "设备已离线。",
        "The device is offline.",
        "端末がオフラインです。",
      );
    case "already_in_room":
      return tr(
        "该设备已在另一个房间中。",
        "That device is already in another room.",
        "その端末は別のルームに参加中です。",
      );
    case "not_connected":
      return tr(
        "未连接到服务器。",
        "Not connected to the server.",
        "サーバーに接続されていません。",
      );
    case "not_in_room":
      return tr(
        "房间不存在或你已不在房间中。",
        "The room doesn't exist or you've left it.",
        "ルームが見つからないか、退出済みです。",
      );
    case "not_allowed":
      return tr(
        "不能移除该成员。",
        "This member can't be removed.",
        "このメンバーは削除できません。",
      );
    case "no_login":
      return tr(
        "登录已失效，请重新登录。",
        "Login expired. Please sign in again.",
        "ログインの有効期限が切れました。再ログインしてください。",
      );
    default:
      return tr(
        "更新房间设备失败，请稍后重试。",
        "Couldn't update room devices. Try again later.",
        "ルーム端末を更新できません。あとで再試行してください。",
      );
  }
}

function roomError(code?: string): string {
  switch (code) {
    case "not_connected":
      return tr(
        "未连接到服务器，请检查网络后重试。",
        "Not connected to the server. Check your network and try again.",
        "サーバーに接続できません。ネットワークを確認して再試行してください。",
      );
    case "room_not_found":
    case "not_found":
      return tr(
        "房间不存在或已关闭，请核对房间码。",
        "Room not found or closed. Check the room code.",
        "ルームが見つからないか終了しました。コードを確認してください。",
      );
    case "invalid_room_id":
    case "bad_arg":
      return tr(
        "请输入有效的房间码或邀请链接。",
        "Enter a valid room code or invite link.",
        "有効なルームコードか招待リンクを入力してください。",
      );
    case "no_login":
      return tr(
        "登录已失效，请重新登录。",
        "Login expired. Please sign in again.",
        "ログインの有効期限が切れました。再ログインしてください。",
      );
    default:
      return tr(
        "加入房间失败，请稍后重试。",
        "Couldn't join the room. Try again later.",
        "ルームに参加できません。あとで再試行してください。",
      );
  }
}

function createRoomError(code?: string): string {
  if (code === "not_connected")
    return tr(
      "未连接到服务器，请检查网络后重试。",
      "Not connected to the server. Check your network and try again.",
      "サーバーに接続できません。ネットワークを確認して再試行してください。",
    );
  if (code === "no_login")
    return tr(
      "登录已失效，请重新登录。",
      "Login expired. Please sign in again.",
      "ログインの有効期限が切れました。再ログインしてください。",
    );
  return tr(
    "创建房间失败，请稍后重试。",
    "Couldn't create the room. Try again later.",
    "ルームを作成できません。あとで再試行してください。",
  );
}

function commandError(code?: string): string {
  switch (code) {
    case "autoplay_blocked":
      return tr(
        "对方浏览器阻止了自动播放，请在那台设备上点按播放。",
        "Autoplay was blocked on that browser. Tap play on that device.",
        "相手のブラウザーで自動再生がブロックされました。その端末で再生をタップしてください。",
      );
    case "client_not_found":
    case "client_disconnected":
      return tr(
        "设备已离线。",
        "The device is offline.",
        "端末がオフラインです。",
      );
    case "disconnected":
    case "logged_out":
    case "not_connected":
      return tr(
        "连接已断开，请稍后重试。",
        "Connection lost. Try again.",
        "接続が切れました。再試行してください。",
      );
    case "client_unsupported":
      return tr(
        "目标设备暂不支持远程控制。",
        "That device doesn't support remote control.",
        "この端末は遠隔操作に対応していません。",
      );
    case "timeout":
      return tr(
        "设备没有响应，请重试。",
        "The device didn't respond. Try again.",
        "端末から応答がありません。再試行してください。",
      );
    case "no_track":
      return tr(
        "对方设备未加载歌曲。",
        "That device has no track loaded.",
        "相手の端末に曲が読み込まれていません。",
      );
    case "no_next_track":
    case "no_prev_track":
      return tr(
        "对方列表中没有更多歌曲。",
        "No more tracks in that device's list.",
        "相手のリストにもう曲がありません。",
      );
    case "bad_arg":
      return tr(
        "控制参数无效。",
        "Invalid control parameters.",
        "操作パラメーターが無効です。",
      );
    default:
      return tr(
        "远程控制失败，请稍后重试。",
        "Remote control failed. Try again later.",
        "遠隔操作に失敗しました。あとで再試行してください。",
      );
  }
}

function calibrationStatusText(
  status: CalibrationStatus,
  automatic: boolean,
): { text: string; isError: boolean } {
  const waitingSteady = () =>
    tr(
      "正在等待 2–4 台设备稳定播放。",
      "Waiting for 2–4 devices to play steadily.",
      "2～4 台の端末が安定して再生するのを待っています。",
    );
  switch (status.phase) {
    case "preparing":
      return {
        text: tr("正在准备麦克风…", "Preparing microphone…", "マイクを準備中…"),
        isError: false,
      };
    case "recording":
      return {
        text: tr(
          "正在用本机麦克风测量音乐…",
          "Measuring music with this device's microphone…",
          "この端末のマイクで音楽を測定中…",
        ),
        isError: false,
      };
    case "verifying":
      return {
        text: tr(
          "正在检查修正后的音乐延迟…",
          "Checking the adjusted delay…",
          "補正後の遅延を確認中…",
        ),
        isError: false,
      };
    case "listening":
      return {
        text: tr(
          "正在与房间一起校准…",
          "Calibrating with the room…",
          "ルームと一緒に計測中…",
        ),
        isError: false,
      };
    case "analyzing":
      return {
        text: tr("正在分析延迟…", "Analyzing delay…", "遅延を解析中…"),
        isError: false,
      };
    case "done": {
      const d = status.detectedCount ?? 0;
      const t = status.totalCount ?? 0;
      return {
        text:
          t > 0
            ? tr(
                `已校准（${d}/${t} 台设备）`,
                `Calibrated (${d}/${t} devices)`,
                `調整済み（${d}/${t} 台）`,
              )
            : tr(
                "校准完成。",
                "Calibration complete.",
                "キャリブレーションが完了しました。",
              ),
        isError: false,
      };
    }
    case "error": {
      const code = status.error ?? "";
      if (automatic) {
        if (
          [
            "insufficient_detections",
            "verification_failed",
            "delay_out_of_range",
            "calibration_timeout",
          ].includes(code)
        ) {
          return {
            text: tr(
              "等待下一段音乐后再次测量。",
              "Waiting for the next track to measure again.",
              "次の曲でもう一度測定します。",
            ),
            isError: false,
          };
        }
        if (
          [
            "calibration_interrupted",
            "calibration_busy",
            "playback_changed",
          ].includes(code)
        ) {
          return { text: waitingSteady(), isError: false };
        }
      }
      switch (code) {
        case "mic_reauthorize":
          return {
            text: tr(
              "需要重新授权麦克风。请在播放时重新打开自动校准开关。",
              "Microphone permission is needed again. Turn auto calibration back on while playing.",
              "マイクの許可が再度必要です。再生中に自動調整を入れ直してください。",
            ),
            isError: true,
          };
        case "mic_denied":
          return {
            text: tr(
              "麦克风权限被拒绝。",
              "Microphone access was denied.",
              "マイクの使用が拒否されました。",
            ),
            isError: true,
          };
        case "mic_unsupported":
          return {
            text: tr(
              "当前浏览器不支持麦克风。",
              "This browser doesn't support microphone input.",
              "このブラウザーはマイク入力に対応していません。",
            ),
            isError: true,
          };
        case "native_audio_unsupported":
          return {
            text: tr(
              "当前音频输出不支持声学校准。",
              "This audio output doesn't support acoustic calibration.",
              "この音声出力は音響キャリブレーションに対応していません。",
            ),
            isError: true,
          };
        case "need_two_devices":
          return {
            text: tr(
              "至少需要 2 台设备才能校准。",
              "At least 2 devices are needed to calibrate.",
              "キャリブレーションには 2 台以上の端末が必要です。",
            ),
            isError: true,
          };
        case "unknownCmd":
          return {
            text: tr(
              "应用与服务端校准版本不一致，请刷新所有播放器后重试。",
              "Calibration version mismatch between app and server. Refresh all players and retry.",
              "アプリとサーバーの調整版が一致しません。すべて再読み込みして再試行してください。",
            ),
            isError: true,
          };
        case "calibration_timeout":
          return {
            text: tr(
              "校准超时。请确认所有设备都在播放后重试。",
              "Calibration timed out. Make sure all devices are playing and retry.",
              "時間切れです。すべての端末で再生中か確認して再試行してください。",
            ),
            isError: true,
          };
        case "verification_failed":
          return {
            text: tr(
              "第二次测量仍不同步，未保存修正结果。",
              "The second measurement still didn't match. Nothing was saved.",
              "2 回目の測定が一致しません。補正は保存されませんでした。",
            ),
            isError: true,
          };
        case "insufficient_detections":
          return {
            text: tr(
              "未能分辨每台设备的声音。请换一段明亮的音乐并确认所有设备都听得见。",
              "Couldn't separate each device's sound. Try brighter music and make sure every device can hear it.",
              "各端末の音を識別できません。明るい曲に変え、すべての端末で聴こえるか確認してください。",
            ),
            isError: true,
          };
        default:
          return {
            text: tr(
              "校准失败，请稍后重试。",
              "Calibration failed. Try again later.",
              "キャリブレーションに失敗しました。あとで再試行してください。",
            ),
            isError: true,
          };
      }
    }
    default:
      return { text: automatic ? waitingSteady() : "", isError: false };
  }
}

// ---------- speaker channel row ----------

function speakerRowOperable(): boolean {
  return !playerFX.isNativeAudioBypass;
}

const SPEAKER_ROW_H = 18 + 4 + 34;

function drawSpeakerRow(
  f: Frame,
  x: number,
  y: number,
  w: number,
  draw: boolean,
  onError: (message: string) => void,
): number {
  if (!speakerRowOperable()) return 0;
  if (!draw) return SPEAKER_ROW_H;
  const current = playerFX.speakerChannel;
  f.text(
    tr("本机声道", "Speaker channel", "出力チャンネル"),
    x,
    y + 9,
    12,
    C.muted,
    600,
  );
  const sy = y + 18 + 4;
  f.rect(x, sy, w, 34, 10, C.soft);
  const gap = 4;
  const itemW = (w - 6 - gap * 2) / 3;
  const choices: { value: SpeakerChannel; label: string }[] = [
    { value: "stereo", label: tr("立体声", "Stereo", "ステレオ") },
    { value: "left", label: tr("左声道", "Left", "左") },
    { value: "right", label: tr("右声道", "Right", "右") },
  ];
  choices.forEach((choice, i) => {
    const ix = x + 3 + i * (itemW + gap);
    const iy = sy + 3;
    const ih = 28;
    const active = current === choice.value;
    if (active) {
      f.rect(ix, iy, itemW, ih, 8, C.line);
      f.rect(ix + 1, iy + 1, itemW - 2, ih - 2, 7, C.paper);
    }
    f.text(
      choice.label,
      ix + itemW / 2,
      sy + 17.5,
      12,
      active ? C.accent : C.muted,
      active ? 700 : 500,
      itemW - 8,
      "center",
    );
    f.hit(ix, iy, itemW, ih, () => {
      try {
        playerFX.setSpeakerChannel(choice.value);
      } catch (err) {
        onError(
          tr(
            "切换声道失败：",
            "Failed to switch channel: ",
            "出力チャンネルの切り替えに失敗しました：",
          ) + errText(err),
        );
      }
    });
  });
  return SPEAKER_ROW_H;
}

// ---------- local device card ----------
function localCard(
  f: Frame,
  x: number,
  y: number,
  w: number,
  draw: boolean,
  pad: number,
): number {
  const p = pad;
  const innerW = w - p * 2;
  const nameH = editingName ? 40 + 8 + 36 : 30;
  const nameErrLines = localError ? noticeHeight(f, localError, innerW) : 0;
  let h = p + 18 + 8 + nameH + 10 + 38;
  if (speakerRowOperable()) h += 10 + SPEAKER_ROW_H;
  if (localError) h += 10 + nameErrLines;
  h += p;
  if (!draw) return h;
  card(f, x, y, w, h);
  let top = y + p;
  const connected = msgcli.connected && msgcli.loginState === "done";
  const stateText = connected
    ? tr("在线", "Online", "オンライン")
    : msgcli.connected
      ? tr("连接中", "Connecting", "接続中")
      : tr("离线", "Offline", "オフライン");
  f.text(
    tr("本机", "This device", "この端末"),
    x + p,
    top + 9,
    12,
    C.muted,
    700,
  );
  badge(
    f,
    x + w - p,
    top + 9,
    stateText,
    connected ? OK_FG : msgcli.connected ? C.accent : C.muted,
    connected ? OK_BG : msgcli.connected ? C.tint : C.soft,
  );
  top += 18 + 8;
  if (editingName) {
    f.input("devices:nameInput", x + p, top, innerW, 40, {
      value: nameDraft,
      placeholder: tr("设备名称", "Device name", "端末名"),
      maxLength: 64,
      onChange: (value) => {
        nameDraft = value;
      },
      onSubmit: (value) => {
        nameDraft = value;
        return saveName();
      },
      onKeyDown: (event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          cancelRename();
        }
      },
    });
    top += 40 + 8;
    const saveLabel = renameBusy
      ? tr("保存中…", "Saving…", "保存中…")
      : tr("保存", "Save", "保存");
    const cancelLabel = tr("取消", "Cancel", "キャンセル");
    const saveW = Math.min(innerW, buttonWidth(f, saveLabel, 86));
    const cancelW = Math.min(
      Math.max(0, innerW - saveW - 8),
      buttonWidth(f, cancelLabel, 70),
    );
    f.button(
      "devices:saveName",
      saveLabel,
      x + p,
      top,
      saveW,
      saveName,
      true,
      36,
      renameBusy,
    );
    f.button(
      "devices:cancelName",
      cancelLabel,
      x + p + saveW + 8,
      top,
      cancelW,
      cancelRename,
      false,
      36,
      renameBusy,
    );
    top += 36;
  } else {
    const renameLabel = tr("改名", "Rename", "名前を変更");
    const renameW = Math.min(innerW, buttonWidth(f, renameLabel, 58));
    f.text(
      crossDevice.deviceName,
      x + p,
      top + 15,
      16,
      C.ink,
      700,
      Math.max(0, innerW - renameW - 8),
    );
    f.button(
      "devices:renameBtn",
      renameLabel,
      x + w - p - renameW,
      top,
      renameW,
      () => {
        startRename();
      },
      false,
      30,
    );
    top += 30;
  }
  top += 10;
  // current playback summary
  const track = player.track;
  if (track) {
    f.cover(track, x + p, top, 38, 8);
    const playing = player.isPlaying;
    const status = playing
      ? tr("播放中", "Playing", "再生中")
      : tr("已暂停", "Paused", "一時停止");
    const bw = badgeWidth(f, status, 11, 600);
    const cy = top + 12;
    const tx = x + p + 38 + 9;
    const maxW = Math.max(0, innerW - 38 - 9 - bw - 8);
    f.text(
      track.name || tr("未命名歌曲", "Untitled track", "無題の曲"),
      tx,
      cy,
      13,
      C.ink,
      600,
      maxW,
    );
    f.text(
      track.artist || tr("未知艺人", "Unknown artist", "不明なアーティスト"),
      tx,
      top + 29,
      12,
      C.muted,
      400,
      Math.max(0, innerW - 38 - 9),
    );
    badge(
      f,
      x + w - p,
      cy,
      status,
      playing ? C.accent : C.muted,
      playing ? C.tint : C.soft,
    );
  } else {
    f.text(
      tr("未在播放", "Nothing playing", "再生していません"),
      x + p,
      top + 19,
      13,
      C.muted,
      400,
      innerW,
    );
  }
  top += 38;
  if (speakerRowOperable()) {
    top += 10;
    drawSpeakerRow(f, x + p, top, innerW, true, (message) => {
      localError = message;
    });
    top += SPEAKER_ROW_H;
  }
  if (localError) {
    top += 10;
    notice(f, x + p, top, innerW, localError, "error");
  }
  return h;
}

// ---------- remote device card ----------
const TRANSPORT_W = 36 * 3 + 4 * 2;
const TRANSPORT_H = 36;
const HANDOFF_H = 38;

function iconButton(
  f: Frame,
  x: number,
  y: number,
  size: number,
  iconPath: string,
  action: Action,
  opts: {
    filled?: boolean;
    color?: string;
    bg?: string;
    hoverBg?: string;
    disabled?: boolean;
  } = {},
): number {
  const { filled = true, color = C.ink, bg, hoverBg, disabled = false } = opts;
  const hover = disabled
    ? false
    : f.hit(x, y, size, size, () => {
        action();
      });
  const cx = x + size / 2;
  const cy = y + size / 2;
  if (bg) {
    f.rect(x, y, size, size, size / 2, hover && hoverBg ? hoverBg : bg);
  } else if (hover && hoverBg) {
    f.rect(x, y, size, size, size / 2, hoverBg);
  }
  f.icon(
    iconPath,
    cx,
    cy,
    Math.round(size * 0.52),
    disabled ? C.faint : color,
    filled,
  );
  return size;
}

interface HandoffLayout {
  mode: "row" | "two" | "stack";
  widths: number[];
  height: number;
}

function handoffLayout(
  f: Frame,
  innerW: number,
  labels: [string, string, string],
): HandoffLayout {
  const gap = 8;
  const natural = labels.map((label) => buttonWidth(f, label, 64));
  const sum = natural[0] + natural[1] + natural[2] + gap * 2;
  if (innerW >= 300 && sum <= innerW) {
    const extra = innerW - sum;
    const base = natural[0] + natural[1] + natural[2];
    return {
      mode: "row",
      widths: natural.map((w) => w + (extra * w) / base),
      height: HANDOFF_H,
    };
  }
  const two = natural[0] + natural[1] + gap;
  if (two <= innerW) {
    const extra = innerW - two;
    const base = natural[0] + natural[1];
    return {
      mode: "two",
      widths: [
        natural[0] + (extra * natural[0]) / base,
        natural[1] + (extra * natural[1]) / base,
        innerW,
      ],
      height: HANDOFF_H + gap + HANDOFF_H,
    };
  }
  return {
    mode: "stack",
    widths: [innerW, innerW, innerW],
    height: HANDOFF_H * 3 + gap * 2,
  };
}

function remoteCard(
  f: Frame,
  x: number,
  y: number,
  w: number,
  draw: boolean,
  client: ClientInfo,
  pad: number,
): number {
  const p = pad;
  const innerW = w - p * 2;
  const playing = client.playing;
  const hasTrack = Boolean(playing && playing.trackid);
  const wide = innerW >= 340;
  const error = remoteErrors.get(client.id) || "";
  const errorH = error ? noticeHeight(f, error, innerW) : 0;
  const pullLabel = tr("在本机播放", "Play here", "この端末で再生");
  const pushLabel = tr("发送到该设备", "Send here", "あちらへ送信");
  const togetherLabel = pendingClients.has(client.id)
    ? tr("连接中…", "Connecting…", "接続中…")
    : listenTogether.isInSameRoom(client.id)
      ? tr("已在房间", "In room", "ルーム内")
      : tr("一起听", "Listen together", "一緒に聴く");
  const handoff = handoffLayout(f, innerW, [
    pullLabel,
    pushLabel,
    togetherLabel,
  ]);
  let bodyH = 24;
  if (hasTrack) {
    bodyH += 8 + 40 + 6 + 32 + 10 + TRANSPORT_H + (wide ? 0 : 8 + 34);
  }
  bodyH += 12 + handoff.height;
  if (error) bodyH += 10 + errorH;
  const h = p + bodyH + p;
  if (!draw) return h;
  card(f, x, y, w, h);
  let top = y + p;
  const status = deviceStatus(client);
  const bw = badgeWidth(f, status.label, 11, 600);
  f.text(
    client.name || tr("未命名设备", "Unnamed device", "名前のない端末"),
    x + p,
    top + 12,
    15,
    C.ink,
    700,
    Math.max(0, innerW - bw - 8),
  );
  badge(f, x + w - p, top + 12, status.label, status.fg, status.bg);
  top += 24;
  const transportPending = transportBusy.has(client.id);
  if (hasTrack && playing) {
    top += 8;
    f.cover(
      { id: playing.trackid, thumburl: playing.thumburl } as Track,
      x + p,
      top,
      40,
      9,
    );
    const tx = x + p + 40 + 10;
    f.text(
      playing.trackName || `#${playing.trackid}`,
      tx,
      top + 12,
      13,
      C.ink,
      600,
      Math.max(0, innerW - 40 - 10),
    );
    f.text(
      playing.trackArtist ||
        tr("未知艺人", "Unknown artist", "不明なアーティスト"),
      tx,
      top + 29,
      12,
      C.muted,
      400,
      Math.max(0, innerW - 40 - 10),
    );
    top += 40 + 6;
    // progress / seek
    const length = Number.isFinite(playing.length)
      ? Math.max(0, playing.length)
      : 0;
    const pos = length > 0 ? clamp(getPosition(client), 0, length) : 0;
    f.text(clock(pos), x + p, top + 16, 11, C.muted, 400, 36);
    f.text(
      length > 0 ? clock(length) : "–:––",
      x + w - p,
      top + 16,
      11,
      C.muted,
      400,
      36,
      "right",
    );
    f.slider(
      `dev:${client.id}:seek`,
      x + p + 40,
      top + 1,
      Math.max(20, innerW - 80),
      pos,
      Math.max(1, length),
      (value) => queueSeek(client.id, value),
      1,
    );
    top += 32 + 10;
    // transport + volume
    const tX = wide ? x + p : x + p + (innerW - TRANSPORT_W) / 2;
    iconButton(
      f,
      tX,
      top,
      36,
      ICONS.prev,
      () => {
        void transport(client.id, "prev");
      },
      { hoverBg: C.soft, disabled: transportPending },
    );
    iconButton(
      f,
      tX + 40,
      top,
      36,
      playing.paused ? ICONS.play : ICONS.pause,
      () => {
        const live = crossDevice.getClient(client.id);
        if (!live?.playing?.trackid) return;
        void transport(client.id, live.playing.paused ? "play" : "pause");
      },
      {
        bg: C.accent,
        hoverBg: "#ad3a1b",
        color: "#ffffff",
        disabled: transportPending,
      },
    );
    iconButton(
      f,
      tX + 80,
      top,
      36,
      ICONS.next,
      () => {
        void transport(client.id, "next");
      },
      { hoverBg: C.soft, disabled: transportPending },
    );
    const volW = wide ? innerW - TRANSPORT_W - 12 : innerW;
    const volX = wide ? x + p + TRANSPORT_W + 12 : x + p;
    const volY = wide ? top : top + TRANSPORT_H + 8;
    const vol = getVolume(client);
    const pct = `${Math.round(vol * 100)}%`;
    f.icon(ICONS.volume, volX + 10, volY + 17, 17, C.muted);
    f.slider(
      `dev:${client.id}:volume`,
      volX + 22,
      volY + 2,
      Math.max(20, volW - 22 - 44),
      vol,
      1,
      (value) => queueVolume(client.id, value),
      0.01,
    );
    f.text(pct, volX + volW, volY + 17, 11, C.muted, 400, 40, "right");
    top += TRANSPORT_H + (wide ? 0 : 8 + 34);
  }
  // handoff buttons (pull / push / together)
  top += 12;
  const hasLocalTrack = Boolean(player.track?.id);
  const togetherDisabled =
    pendingClients.has(client.id) || listenTogether.isInSameRoom(client.id);
  const gap = 8;
  const drawButton = (
    key: string,
    label: string,
    bx: number,
    bw: number,
    by: number,
    click: Action,
    disabled: boolean,
  ) => {
    f.button(
      `dev:${client.id}:${key}`,
      label,
      bx,
      by,
      bw,
      click,
      false,
      HANDOFF_H,
      disabled,
    );
  };
  if (handoff.mode === "row") {
    const [pullW, pushW, togetherW] = handoff.widths;
    const bx1 = x + p;
    const bx2 = bx1 + pullW + gap;
    const bx3 = bx2 + pushW + gap;
    drawButton(
      "pull",
      pullLabel,
      bx1,
      pullW,
      top,
      () => pullFromDevice(client.id),
      !hasTrack || transportPending,
    );
    drawButton(
      "push",
      pushLabel,
      bx2,
      pushW,
      top,
      () => pushToDevice(client.id),
      !hasLocalTrack,
    );
    drawButton(
      "together",
      togetherLabel,
      bx3,
      togetherW,
      top,
      () => addSameAccount(client.id, client.name, "device"),
      togetherDisabled,
    );
  } else if (handoff.mode === "two") {
    const [pullW, pushW, togetherW] = handoff.widths;
    const bx1 = x + p;
    const bx2 = bx1 + pullW + gap;
    drawButton(
      "pull",
      pullLabel,
      bx1,
      pullW,
      top,
      () => pullFromDevice(client.id),
      !hasTrack || transportPending,
    );
    drawButton(
      "push",
      pushLabel,
      bx2,
      pushW,
      top,
      () => pushToDevice(client.id),
      !hasLocalTrack,
    );
    drawButton(
      "together",
      togetherLabel,
      x + p,
      togetherW,
      top + HANDOFF_H + gap,
      () => addSameAccount(client.id, client.name, "device"),
      togetherDisabled,
    );
  } else {
    let rowTop = top;
    for (const [key, label, click, disabled] of [
      [
        "pull",
        pullLabel,
        () => pullFromDevice(client.id),
        !hasTrack || transportPending,
      ],
      ["push", pushLabel, () => pushToDevice(client.id), !hasLocalTrack],
      [
        "together",
        togetherLabel,
        () => addSameAccount(client.id, client.name, "device"),
        togetherDisabled,
      ],
    ] as [string, string, Action, boolean][]) {
      drawButton(key, label, x + p, innerW, rowTop, click, disabled);
      rowTop += HANDOFF_H + gap;
    }
  }
  top += handoff.height;
  if (error) {
    top += 10;
    notice(f, x + p, top, innerW, error, "error");
  }
  return h;
}

function emptyDevicesCard(
  f: Frame,
  x: number,
  y: number,
  w: number,
  draw: boolean,
  pad: number,
): number {
  const p = pad;
  const innerW = w - p * 2;
  const hint = tr(
    "在同一账号下打开另一台设备上的 MusicCloud，即可在这里远程控制它，或直接一起听。",
    "Open MusicCloud on another device with the same account to control it here or listen together.",
    "同じアカウントで別の端末の MusicCloud を開くと、ここから操作したり一緒に聴いたりできます。",
  );
  const hintLines = wrapLines(f, hint, 12, 400, innerW);
  const h = p + 20 + 6 + hintLines.length * 18 + p;
  if (!draw) return h;
  card(f, x, y, w, h);
  f.text(
    tr(
      "暂无其他在线设备",
      "No other devices online",
      "ほかのオンライン端末なし",
    ),
    x + p,
    y + p + 10,
    14,
    C.ink,
    600,
    innerW,
  );
  drawLines(f, x + p, y + p + 20 + 6, hintLines, 12, C.muted, 400, 18);
  return h;
}

function drawDevices(
  f: Frame,
  x: number,
  y: number,
  w: number,
  draw: boolean,
): number {
  const pad = cardPad(w);
  let top = y;
  top += localCard(f, x, top, w, draw, pad) + 14;
  const others = visibleOtherClients();
  if (draw) {
    const countLabel = tr(
      `${others.length} 台在线`,
      `${others.length} online`,
      `${others.length} 台オンライン`,
    );
    const countW = others.length ? badgeWidth(f, countLabel, 11, 600) : 0;
    f.text(
      tr("其他设备", "Other devices", "ほかの端末"),
      x,
      top + 14,
      15,
      C.ink,
      700,
      Math.max(0, w - countW - (countW ? 10 : 0)),
    );
    if (others.length) {
      badge(f, x + w, top + 14, countLabel, C.muted, C.soft, 11, 600);
    }
  }
  top += 32;
  if (!others.length) {
    top += emptyDevicesCard(f, x, top, w, draw, pad);
    return top - y;
  }
  others.forEach((client, index) => {
    top += remoteCard(f, x, top, w, draw, client, pad);
    if (index < others.length - 1) top += 12;
  });
  return top - y;
}

// ---------- lobby cards ----------
function lobbyCreateCard(
  f: Frame,
  x: number,
  y: number,
  w: number,
  draw: boolean,
  pad: number,
): number {
  const p = pad;
  const innerW = w - p * 2;
  const hint = tr(
    "创建一个同步房间，把房间码或邀请链接发给好友，就能一起听同一首歌。创建后默认由你控制播放。",
    "Create a sync room, then share the room code or invite link with friends to listen to the same track. You control playback by default.",
    "同期ルームを作り、ルームコードか招待リンクを友達に送ると、同じ曲を一緒に聴けます。作成直後はあなたが再生を操作します。",
  );
  const hintLines = wrapLines(f, hint, 12, 400, innerW);
  const errH = createError ? 8 + noticeHeight(f, createError, innerW) : 0;
  const h = p + 18 + 6 + hintLines.length * 18 + 12 + 42 + errH + p;
  if (!draw) return h;
  card(f, x, y, w, h);
  let top = y + p;
  f.text(
    tr("一起听", "Listen Together", "一緒に聴く"),
    x + p,
    top + 9,
    15,
    C.ink,
    700,
    innerW,
  );
  top += 18 + 6;
  drawLines(f, x + p, top, hintLines, 12, C.muted, 400, 18);
  top += hintLines.length * 18 + 12;
  f.button(
    "devices:createRoom",
    busyCreate
      ? tr("正在创建…", "Creating…", "作成中…")
      : tr("创建房间", "Create room", "ルームを作成"),
    x + p,
    top,
    innerW,
    createRoom,
    true,
    42,
    busyCreate,
  );
  top += 42;
  if (createError) {
    top += 8;
    notice(f, x + p, top, innerW, createError, "error");
  }
  return h;
}

function lobbyJoinCard(
  f: Frame,
  x: number,
  y: number,
  w: number,
  draw: boolean,
  pad: number,
): number {
  const p = pad;
  const innerW = w - p * 2;
  const errH = joinError ? 8 + noticeHeight(f, joinError, innerW) : 0;
  const h = p + 18 + 8 + 40 + errH + p;
  if (!draw) return h;
  card(f, x, y, w, h);
  let top = y + p;
  f.text(
    tr("加入房间", "Join a room", "ルームに参加"),
    x + p,
    top + 9,
    15,
    C.ink,
    700,
    innerW,
  );
  top += 18 + 8;
  const joinLabel = busyJoin
    ? tr("加入中…", "Joining…", "参加中…")
    : tr("加入", "Join", "参加");
  const joinW = Math.min(innerW, buttonWidth(f, joinLabel, 74));
  const inputW = Math.max(40, innerW - joinW - 8);
  f.input("devices:joinInput", x + p, top, inputW, 40, {
    value: joinInput,
    placeholder: tr(
      "房间码或邀请链接",
      "Code or invite link",
      "コードか招待リンク",
    ),
    maxLength: 256,
    onChange: (value) => {
      joinInput = value;
    },
    onSubmit: (value) => {
      joinInput = value;
      return joinByInput();
    },
  });
  f.button(
    "devices:joinBtn",
    joinLabel,
    x + w - p - joinW,
    top,
    joinW,
    joinByInput,
    false,
    40,
    busyJoin,
  );
  top += 40;
  if (joinError) {
    top += 8;
    notice(f, x + p, top, innerW, joinError, "error");
  }
  return h;
}

function addRowHeight(f: Frame, client: ClientInfo, innerW: number): number {
  const err = remoteErrors.get(client.id) || "";
  return 50 + (err ? 6 + noticeHeight(f, err, innerW) : 0);
}

function drawDeviceChoiceRow(
  f: Frame,
  x: number,
  y: number,
  innerW: number,
  client: ClientInfo,
  key: string,
  label: string,
  disabled: boolean,
  onClick: Action,
) {
  const meta = clientMeta(client);
  const btnW = Math.min(innerW, buttonWidth(f, label, 84));
  f.text(
    client.name || tr("未命名设备", "Unnamed device", "名前のない端末"),
    x,
    y + 15,
    14,
    C.ink,
    600,
    Math.max(0, innerW - btnW - 10),
  );
  f.text(meta, x, y + 33, 12, C.muted, 400, Math.max(0, innerW - btnW - 10));
  f.button(
    key,
    label,
    x + innerW - btnW,
    y + 10,
    btnW,
    onClick,
    false,
    32,
    disabled,
  );
  const err = remoteErrors.get(client.id) || "";
  if (err) notice(f, x, y + 50, innerW, err, "error");
}

function lobbyDevicesCard(
  f: Frame,
  x: number,
  y: number,
  w: number,
  draw: boolean,
  pad: number,
): number {
  const others = visibleOtherClients();
  if (!others.length) return 0;
  const p = pad;
  const innerW = w - p * 2;
  let rowsH = 0;
  for (const client of others) rowsH += addRowHeight(f, client, innerW);
  const h = p + 18 + rowsH + p;
  if (!draw) return h;
  card(f, x, y, w, h);
  let top = y + p;
  f.text(
    tr("我的在线设备", "My online devices", "自分のオンライン端末"),
    x + p,
    top + 9,
    14,
    C.ink,
    600,
    innerW,
  );
  top += 18;
  for (const client of others) {
    const pending = pendingClients.has(client.id);
    drawDeviceChoiceRow(
      f,
      x + p,
      top,
      innerW,
      client,
      `lobbyDev:${client.id}:together`,
      pending
        ? tr("连接中…", "Connecting…", "接続中…")
        : tr("一起听", "Listen", "一緒に聴く"),
      pending,
      () => addSameAccount(client.id, client.name, "lobby"),
    );
    top += addRowHeight(f, client, innerW);
  }
  return h;
}

// ---------- room cards ----------
function roomHeaderCard(
  f: Frame,
  x: number,
  y: number,
  w: number,
  draw: boolean,
  pad: number,
): number {
  const room = listenTogether.room!;
  const p = pad;
  const innerW = w - p * 2;
  const isHost = listenTogether.isHost;
  const errH = roomHeaderError
    ? 10 + noticeHeight(f, roomHeaderError, innerW)
    : 0;
  const gap = 8;
  const copyLabel = tr(
    "复制邀请链接",
    "Copy invite link",
    "招待リンクをコピー",
  );
  const leaveLabel = busyLeave
    ? tr("退出中…", "Leaving…", "退出中…")
    : tr("退出房间", "Leave room", "ルームを退出");
  const copyNat = buttonWidth(f, copyLabel, 78);
  const leaveNat = buttonWidth(f, leaveLabel, 78);
  const pairStacked = copyNat + leaveNat + gap > innerW;
  const pairH = pairStacked ? 40 + gap + 40 : 40;
  const modeDesc = isHost
    ? ""
    : room.controlMode === "all"
      ? tr(
          "房主已允许所有人控制播放",
          "The host allows everyone to control playback.",
          "ホストが全員の再生操作を許可しています。",
        )
      : tr(
          "播放由房主控制",
          "Playback is controlled by the host.",
          "再生はホストが操作します。",
        );
  const modeDescLines = modeDesc ? wrapLines(f, modeDesc, 12, 400, innerW) : [];
  const controlH = 22 + (isHost ? 34 : modeDescLines.length * 16);
  const h = p + 18 + 42 + 10 + pairH + errH + 12 + 1 + 10 + controlH + p;
  if (!draw) return h;
  card(f, x, y, w, h);
  let top = y + p;
  f.text(
    tr("房间码", "Room code", "ルームコード"),
    x + p,
    top + 9,
    12,
    C.muted,
    700,
  );
  top += 18;
  f.rect(x + p, top, innerW, 42, 12, C.soft);
  const role = isHost
    ? tr("房主", "Host", "ホスト")
    : tr("成员", "Member", "メンバー");
  const rw = badgeWidth(f, role, 11, 600);
  f.text(
    room.roomId,
    x + p + 14,
    top + 21,
    22,
    C.ink,
    700,
    Math.max(0, innerW - 28 - rw - 10),
  );
  badge(
    f,
    x + p + innerW - 10,
    top + 21,
    role,
    isHost ? C.accent : C.muted,
    isHost ? C.tint : C.paper,
  );
  top += 42 + 10;
  const totalNat = copyNat + leaveNat;
  if (pairStacked) {
    f.button(
      "devices:copyInvite",
      copyLabel,
      x + p,
      top,
      innerW,
      copyInviteLink,
      false,
      40,
    );
    f.button(
      "devices:leave",
      leaveLabel,
      x + p,
      top + 40 + gap,
      innerW,
      leaveRoom,
      false,
      40,
      busyLeave,
    );
  } else {
    const extra = innerW - totalNat - gap;
    const copyW = copyNat + (extra * copyNat) / totalNat;
    const leaveW = leaveNat + (extra * leaveNat) / totalNat;
    f.button(
      "devices:copyInvite",
      copyLabel,
      x + p,
      top,
      copyW,
      copyInviteLink,
      false,
      40,
    );
    f.button(
      "devices:leave",
      leaveLabel,
      x + w - p - leaveW,
      top,
      leaveW,
      leaveRoom,
      false,
      40,
      busyLeave,
    );
  }
  top += pairH;
  if (roomHeaderError) {
    top += 10;
    notice(f, x + p, top, innerW, roomHeaderError, "error");
    top += errH - 10;
  }
  top += 12;
  f.rect(x + p, top, innerW, 1, 0, C.line);
  top += 1 + 10;
  const modeText =
    room.controlMode === "all"
      ? tr("所有人可控制", "Anyone can control", "全員が操作可")
      : tr("仅房主可控制", "Host only", "ホストのみ");
  const modeW = badgeWidth(f, modeText, 11, 600);
  f.text(
    tr("播放控制", "Playback control", "再生コントロール"),
    x + p,
    top + 9,
    12,
    C.muted,
    700,
    Math.max(0, innerW - modeW - 8),
  );
  badge(
    f,
    x + w - p,
    top + 9,
    modeText,
    room.controlMode === "all" ? C.accent : C.muted,
    room.controlMode === "all" ? C.tint : C.soft,
    11,
    600,
  );
  top += 22;
  if (isHost) {
    const nextLabel =
      room.controlMode === "all"
        ? tr("改为仅房主控制", "Host only", "ホストのみ")
        : tr("允许所有人控制", "Allow everyone", "全員に許可");
    const controlLabel = busyControl
      ? tr("切换中…", "Switching…", "切替中…")
      : nextLabel;
    const controlW = Math.min(
      innerW,
      Math.max(168, buttonWidth(f, controlLabel, 168)),
    );
    f.button(
      "devices:controlMode",
      controlLabel,
      x + p,
      top,
      controlW,
      toggleControlMode,
      false,
      34,
      busyControl,
    );
  } else if (modeDescLines.length) {
    drawLines(f, x + p, top, modeDescLines, 12, C.muted, 400, 16);
  }
  return h;
}

function roomTrackCard(
  f: Frame,
  x: number,
  y: number,
  w: number,
  draw: boolean,
  pad: number,
): number {
  const room = listenTogether.room!;
  const p = pad;
  const innerW = w - p * 2;
  const inaccessible = listenTogether.inaccessibleTrackName;
  if (inaccessible) {
    const text = tr(
      `无法播放“${inaccessible}”（私密歌曲）`,
      `Can't play “${inaccessible}” (private track)`,
      `「${inaccessible}」は再生できません（非公開曲）`,
    );
    const nh = noticeHeight(f, text, innerW);
    const h = p + nh + p;
    if (!draw) return h;
    card(f, x, y, w, h);
    notice(f, x + p, y + p, innerW, text, "error");
    return h;
  }
  const state = room.state;
  if (!state || !state.trackid) {
    const h = p + 22 + p;
    if (!draw) return h;
    card(f, x, y, w, h);
    f.text(
      tr(
        "还没有正在播放的歌曲",
        "Nothing is playing yet",
        "再生中の曲はまだありません",
      ),
      x + p,
      y + p + 11,
      14,
      C.ink,
      600,
      innerW,
    );
    return h;
  }
  const h = p + 44 + p;
  if (!draw) return h;
  card(f, x, y, w, h);
  f.cover(
    { id: state.trackid, thumburl: state.thumburl } as Track,
    x + p,
    y + p,
    44,
    10,
  );
  const tx = x + p + 44 + 11;
  const status = state.paused
    ? tr("已暂停", "Paused", "一時停止")
    : tr("播放中", "Playing", "再生中");
  const bw = badgeWidth(f, status, 11, 600);
  const titleY = y + p + 15;
  f.text(
    state.trackName || `#${state.trackid}`,
    tx,
    titleY,
    15,
    C.ink,
    700,
    Math.max(0, innerW - 44 - 11 - bw - 8),
  );
  f.text(
    state.trackArtist || tr("未知艺人", "Unknown artist", "不明なアーティスト"),
    tx,
    y + p + 33,
    12,
    C.muted,
    400,
    Math.max(0, innerW - 44 - 11),
  );
  badge(
    f,
    x + w - p,
    titleY,
    status,
    state.paused ? C.muted : C.accent,
    state.paused ? C.soft : C.tint,
  );
  return h;
}

interface MemberPill {
  label: string;
  host: boolean;
}

interface MemberRowInfo {
  isSelf: boolean;
  ownOther: boolean;
  showUser: string;
  pillLabels: MemberPill[];
  delayText: string;
  hasTransfer: boolean;
  hasRemove: boolean;
  pending: boolean;
  error: string;
  transferW: number;
  removeW: number;
  actionsW: number;
  actionsStacked: boolean;
  hasMeta: boolean;
  hasActions: boolean;
  baseH: number;
  rowH: number;
}

function memberRowInfo(
  f: Frame,
  member: LtMemberInfo,
  innerW: number,
): MemberRowInfo {
  const selfId = msgcli.clientId;
  const selfUserId = user.info.id;
  const selfUsername = user.info.username;
  const isSelf = member.clientId === selfId;
  const ownOther = !isSelf && selfUserId > 0 && member.userId === selfUserId;
  const showUser =
    member.username && member.username !== selfUsername ? member.username : "";
  const calib = listenTogether.isCalibrated;
  const delayText = calib
    ? member.acousticOffsetMs != null
      ? `${Math.round(member.syncDelayMs)} ms`
      : "--"
    : "";
  const isHost = listenTogether.isHost;
  const hasTransfer = isHost && !isSelf;
  const hasRemove = ownOther;
  const pillLabels: MemberPill[] = [];
  if (isSelf)
    pillLabels.push({ label: tr("你", "You", "あなた"), host: false });
  if (member.isHost)
    pillLabels.push({ label: tr("房主", "Host", "ホスト"), host: true });
  const pending = pendingClients.has(member.clientId);
  const error = memberErrors.get(member.clientId) || "";
  const transferLabel = pending
    ? tr("移交中…", "Making host…", "移譲中…")
    : tr("设为房主", "Make host", "ホストにする");
  const removeLabel = pending
    ? tr("移除中…", "Removing…", "削除中…")
    : tr("移除", "Remove", "削除");
  const transferW = hasTransfer ? buttonWidth(f, transferLabel, 78) : 0;
  const removeW = hasRemove ? buttonWidth(f, removeLabel, 78) : 0;
  const actionsW = transferW + (hasTransfer && hasRemove ? 6 : 0) + removeW;
  const hasMeta = Boolean(showUser || pillLabels.length);
  const hasActions = hasTransfer || hasRemove;
  const pillsW = pillLabels.reduce(
    (sum, item, i) => sum + pillWidth(f, item.label, 11, 600) + (i ? 5 : 0),
    0,
  );
  const leftNat =
    (showUser ? textW(f, showUser, 12, 500) + (pillsW ? 6 : 0) : 0) + pillsW;
  const actionsStacked =
    hasActions && hasMeta && leftNat + 10 + actionsW > innerW;
  const inline = hasMeta && hasActions && !actionsStacked;
  let baseH = 10 + 20;
  if (inline) baseH += 4 + 30;
  else {
    if (hasMeta) baseH += 4 + 30;
    if (hasActions) baseH += 4 + 30;
  }
  baseH += 10;
  return {
    isSelf,
    ownOther,
    showUser,
    pillLabels,
    delayText,
    hasTransfer,
    hasRemove,
    pending,
    error,
    transferW,
    removeW,
    actionsW,
    actionsStacked,
    hasMeta,
    hasActions,
    baseH,
    rowH: baseH,
  };
}

function memberRowHeight(
  f: Frame,
  member: LtMemberInfo,
  innerW: number,
): MemberRowInfo {
  const info = memberRowInfo(f, member, innerW);
  const errH = info.error ? noticeHeight(f, info.error, innerW) : 0;
  return {
    ...info,
    rowH: info.baseH + (info.error ? 6 + errH : 0),
  };
}

function drawMemberRow(
  f: Frame,
  x: number,
  y: number,
  w: number,
  innerW: number,
  member: LtMemberInfo,
  info: MemberRowInfo,
  pad: number,
) {
  const name =
    member.clientName ||
    member.username ||
    tr("未命名设备", "Unnamed device", "名前のない端末");
  const delayBw = info.delayText ? badgeWidth(f, info.delayText, 11, 600) : 0;
  const line1Y = y + 10 + 10;
  f.text(
    name,
    x + pad,
    line1Y,
    14,
    C.ink,
    600,
    Math.max(0, innerW - delayBw - (delayBw ? 8 : 0)),
  );
  if (info.delayText) {
    const hasOffset = member.acousticOffsetMs != null;
    badge(
      f,
      x + w - pad,
      line1Y,
      info.delayText,
      hasOffset ? C.accent : C.muted,
      hasOffset ? C.tint : C.soft,
      11,
      600,
    );
  }
  const metaY = y + 10 + 20 + 4;
  const metaCy = metaY + 15;
  const actionsY = info.actionsStacked
    ? metaY + (info.hasMeta ? 4 + 30 : 0)
    : metaY;
  if (info.hasMeta) {
    const leftAvail = Math.max(
      0,
      info.hasActions && !info.actionsStacked
        ? innerW - info.actionsW - 10
        : innerW,
    );
    const pillsW = info.pillLabels.reduce(
      (sum, item, i) => sum + pillWidth(f, item.label, 11, 600) + (i ? 5 : 0),
      0,
    );
    let lx = x + pad;
    if (info.showUser) {
      const maxUserW = Math.max(0, leftAvail - (pillsW ? pillsW + 6 : 0));
      const actual = Math.min(textW(f, info.showUser, 12, 500), maxUserW);
      f.text(info.showUser, lx, metaCy, 12, C.muted, 500, maxUserW);
      lx += actual + (pillsW ? 6 : 0);
    }
    info.pillLabels.forEach((item) => {
      const pw = pill(
        f,
        lx,
        metaCy,
        item.label,
        item.host ? C.accent : C.ink,
        item.host ? C.tint : C.soft,
        11,
        600,
      );
      lx += pw + 5;
    });
  }
  if (info.hasActions) {
    const gap = 6;
    let bx = x + w - pad - info.actionsW;
    if (info.hasTransfer) {
      f.button(
        `member:${member.clientId}:transfer`,
        info.pending
          ? tr("移交中…", "Making host…", "移譲中…")
          : tr("设为房主", "Make host", "ホストにする"),
        bx,
        actionsY,
        info.transferW,
        () => transferHostTo(member),
        false,
        30,
        info.pending,
      );
      bx += info.transferW + (info.hasRemove ? gap : 0);
    }
    if (info.hasRemove) {
      f.button(
        `member:${member.clientId}:remove`,
        info.pending
          ? tr("移除中…", "Removing…", "削除中…")
          : tr("移除", "Remove", "削除"),
        bx,
        actionsY,
        info.removeW,
        () => removeMember(member),
        false,
        30,
        info.pending,
      );
    }
  }
  if (info.error) {
    notice(f, x + pad, y + info.baseH, innerW, info.error, "error");
  }
}

function roomMembersCard(
  f: Frame,
  x: number,
  y: number,
  w: number,
  draw: boolean,
  pad: number,
): number {
  const room = listenTogether.room!;
  const p = pad;
  const innerW = w - p * 2;
  const memberInfos = room.members.map((m) => memberRowHeight(f, m, innerW));
  const available = visibleOtherClients().filter(
    (c) => !room.members.some((m) => m.clientId === c.id),
  );
  const addRowsH = available.reduce(
    (sum, c) => sum + addRowHeight(f, c, innerW),
    0,
  );
  const errH = roomMembersError
    ? 8 + noticeHeight(f, roomMembersError, innerW)
    : 0;
  let membersH = 0;
  memberInfos.forEach((info) => {
    membersH += info.rowH;
  });
  const addSectionH = available.length ? 8 + 1 + 10 + 18 + addRowsH : 0;
  const h = p + 18 + errH + membersH + addSectionH + p;
  if (!draw) return h;
  card(f, x, y, w, h);
  let top = y + p;
  f.text(
    tr(
      `成员（${room.members.length}）`,
      `Members (${room.members.length})`,
      `メンバー（${room.members.length}）`,
    ),
    x + p,
    top + 9,
    12,
    C.muted,
    700,
    innerW,
  );
  top += 18;
  if (roomMembersError) {
    top += 8;
    notice(f, x + p, top, innerW, roomMembersError, "error");
    top += errH - 8;
  }
  room.members.forEach((member, index) => {
    const info = memberInfos[index];
    drawMemberRow(f, x, top, w, innerW, member, info, p);
    top += info.rowH;
  });
  if (available.length) {
    top += 8;
    f.rect(x + p, top, innerW, 1, 0, C.line);
    top += 1 + 10;
    f.text(
      tr("添加其他设备", "Add another device", "ほかの端末を追加"),
      x + p,
      top + 9,
      12,
      C.muted,
      700,
      innerW,
    );
    top += 18;
    for (const client of available) {
      const pending = pendingClients.has(client.id);
      drawDeviceChoiceRow(
        f,
        x + p,
        top,
        innerW,
        client,
        `roomAdd:${client.id}:add`,
        pending
          ? tr("添加中…", "Adding…", "追加中…")
          : tr("添加", "Add", "追加"),
        pending,
        () => addSameAccount(client.id, client.name, "room"),
      );
      top += addRowHeight(f, client, innerW);
    }
  }
  return h;
}

function roomCalibrationCard(
  f: Frame,
  x: number,
  y: number,
  w: number,
  draw: boolean,
  pad: number,
  ltOnly: boolean,
): number {
  const p = pad;
  const innerW = w - p * 2;
  const hint = tr(
    "先校准设备间的物理延迟。开启后，本机会在音乐播放时用麦克风测量；需要 2–4 台设备同时播放同一首歌。不会自动开启麦克风，请手动打开开关并授权。",
    "Calibrate the physical delay between devices. When enabled, this device measures music with its microphone while playing; 2–4 devices must play the same track together. The mic is never enabled automatically—turn the switch on and grant access.",
    "端末間の物理的な遅延を調整します。オンにすると再生中にこの端末のマイクで音楽を測ります。2～4 台で同じ曲を再生してください。マイクは自動ではオンにならないため、スイッチを入れて許可してください。",
  );
  const hintLines = wrapLines(f, hint, 12, 400, innerW);
  const hintH = hintLines.length * 18;
  const speakerAvailable = ltOnly && speakerRowOperable();
  const statusInfo = calibrationStatusText(
    listenTogether.calibrationStatus,
    listenTogether.automaticCalibration,
  );
  const statusLines = statusInfo.text
    ? wrapLines(f, statusInfo.text, 12, 500, innerW - 24)
    : [];
  const statusH = statusLines.length ? statusLines.length * 17 + 16 : 0;
  const auto = listenTogether.automaticCalibration;
  const autoLabel = tr(
    "自动校准",
    "Auto-calibration",
    "自動キャリブレーション",
  );
  const autoHint = tr(
    "开启时请求麦克风权限，仅在本机测量",
    "Asks for mic access when on; measured locally only",
    "オン時にマイク許可を求め、この端末内でのみ測定",
  );
  const autoLabelW = Math.max(60, innerW - 46 - 12);
  const autoHintLines = wrapLines(f, autoHint, 11, 400, autoLabelW);
  const autoRowH = Math.max(46, 44 + (autoHintLines.length - 1) * 14);
  const calibrated = listenTogether.isCalibrated;
  const showReset = calibrated;
  const resetH = showReset ? 10 + 34 : 0;
  const showTrim = calibrated && !listenTogether.isCalibrating;
  const trimH = showTrim ? 10 + 34 : 0;
  const calibErrH = calibError ? 10 + noticeHeight(f, calibError, innerW) : 0;
  let h = p + 18 + 6 + hintH + 12;
  if (speakerAvailable) h += SPEAKER_ROW_H + 12;
  if (statusLines.length) h += statusH + 10;
  h += autoRowH + resetH + trimH + calibErrH + p;
  if (!draw) return h;
  card(f, x, y, w, h);
  let top = y + p;
  const calBadgeW = calibrated
    ? badgeWidth(f, tr("已校准", "Calibrated", "調整済み"), 11, 600)
    : 0;
  f.text(
    tr("声道与同步", "Speaker & sync", "出力と同期"),
    x + p,
    top + 9,
    15,
    C.ink,
    700,
    Math.max(0, innerW - calBadgeW - (calBadgeW ? 8 : 0)),
  );
  if (calibrated) {
    badge(
      f,
      x + w - p,
      top + 9,
      tr("已校准", "Calibrated", "調整済み"),
      C.accent,
      C.tint,
      11,
      600,
    );
  }
  top += 18 + 6;
  drawLines(f, x + p, top, hintLines, 12, C.muted, 400, 18);
  top += hintH + 12;
  if (speakerAvailable) {
    drawSpeakerRow(f, x + p, top, innerW, true, (message) => {
      calibError = message;
    });
    top += SPEAKER_ROW_H + 12;
  }
  if (statusLines.length) {
    const bg = statusInfo.isError ? ERROR_BG : C.soft;
    const fg = statusInfo.isError ? ERROR_FG : C.ink;
    f.rect(x + p, top, innerW, statusH, 10, bg);
    statusLines.forEach((line, i) =>
      f.text(
        line,
        x + p + 12,
        top + 8 + i * 17 + 8.5,
        12,
        fg,
        500,
        innerW - 24,
      ),
    );
    top += statusH + 10;
  }
  // automatic calibration switch
  f.text(autoLabel, x + p, top + 13, 14, C.ink, 600, autoLabelW);
  drawLines(f, x + p, top + 25, autoHintLines, 11, C.muted, 400, 14);
  f.hit(x + p, top, Math.max(0, innerW - 54), autoRowH, () =>
    toggleAutoCalibration(!listenTogether.automaticCalibration),
  );
  f.toggle(
    "devices:autoCalib",
    x + w - p - 46,
    top + Math.round((autoRowH - 28) / 2),
    auto,
    (next) => toggleAutoCalibration(next),
  );
  top += autoRowH;
  if (showReset) {
    top += 10;
    const resetLabel = busyResetCalib
      ? tr("重置中…", "Resetting…", "リセット中…")
      : tr("重置校准", "Reset calibration", "キャリブレーションをリセット");
    const resetW = Math.min(
      innerW,
      Math.max(140, buttonWidth(f, resetLabel, 140)),
    );
    f.button(
      "devices:resetCalib",
      resetLabel,
      x + p,
      top,
      resetW,
      resetCalibration,
      false,
      34,
      busyResetCalib || listenTogether.isCalibrating,
    );
    top += 34;
  }
  if (showTrim) {
    top += 10;
    const trim = listenTogether.manualTrimMs;
    const valueW = 56;
    const trimLabel = tr("微调", "Trim", "微調整");
    const labelW2 = Math.max(34, Math.ceil(textW(f, trimLabel, 12, 500)) + 8);
    const cy = top + 17;
    f.text(trimLabel, x + p, cy, 12, C.muted, 500, labelW2);
    f.slider(
      "devices:trim",
      x + p + labelW2,
      top + 2,
      Math.max(20, innerW - labelW2 - valueW - 8),
      trim + 100,
      200,
      (value) => listenTogether.setManualTrimMs(value - 100),
      1,
    );
    f.text(
      `${trim > 0 ? "+" : ""}${trim} ms`,
      x + w - p,
      cy,
      12,
      C.muted,
      500,
      valueW,
      "right",
    );
    top += 34;
  }
  if (calibError) {
    top += 10;
    notice(f, x + p, top, innerW, calibError, "error");
  }
  return h;
}

function drawTogether(
  f: Frame,
  x: number,
  y: number,
  w: number,
  draw: boolean,
  ltOnly: boolean,
): number {
  const room = listenTogether.room;
  const pad = cardPad(w);
  const gap = 12;
  let top = y;
  if (room) {
    top += roomHeaderCard(f, x, top, w, draw, pad) + gap;
    top += roomTrackCard(f, x, top, w, draw, pad) + gap;
    top += roomMembersCard(f, x, top, w, draw, pad) + gap;
    top += roomCalibrationCard(f, x, top, w, draw, pad, ltOnly);
    return top - y;
  }
  if (ltOnly) {
    const p = path();
    const code = p[0] === "lt" ? parseRoomId(p[1] || "") : "";
    if (code) {
      const connected = msgcli.connected && msgcli.loginState === "done";
      const waiting =
        listenTogether.pendingJoinRoomId === code ||
        ltCheckTimer !== null ||
        !connected;
      if (waiting) {
        const info = connected
          ? tr(
              `正在加入房间 ${code}…`,
              `Joining room ${code}…`,
              `ルーム ${code} に参加中…`,
            )
          : tr(
              `连接服务器后将自动加入房间 ${code}…`,
              `Will join room ${code} automatically once connected…`,
              `接続後にルーム ${code} へ自動参加します…`,
            );
        const nh = noticeHeight(f, info, w);
        if (draw) notice(f, x, top, w, info, "info");
        top += nh + 10;
      }
    }
  }
  top += lobbyCreateCard(f, x, top, w, draw, pad) + gap;
  top += lobbyJoinCard(f, x, top, w, draw, pad);
  if (ltOnly) {
    const h = lobbyDevicesCard(f, x, top, w, draw, pad);
    if (h) top += gap + h;
  }
  return top - y;
}

// ---------- actions ----------
function startRename() {
  editingName = true;
  nameDraft = crossDevice.deviceName;
  localError = "";
}

function cancelRename() {
  editingName = false;
  nameDraft = "";
}

async function saveName() {
  if (renameBusy) return;
  const epoch = pageEpoch;
  const value = nameDraft;
  renameBusy = true;
  localError = "";
  try {
    await crossDevice.setDeviceName(value);
    if (epoch !== pageEpoch) return;
    editingName = false;
    nameDraft = "";
  } catch (err) {
    if (epoch === pageEpoch)
      localError =
        tr(
          "修改设备名称失败：",
          "Failed to rename device: ",
          "端末名の変更に失敗しました：",
        ) + errText(err);
  } finally {
    if (epoch === pageEpoch) {
      renameBusy = false;
      refresh();
    }
  }
}

async function createRoom() {
  if (busyCreate) return;
  const epoch = pageEpoch;
  busyCreate = true;
  createError = "";
  try {
    const res = await listenTogether.createRoom("host");
    if (epoch !== pageEpoch) return;
    if (!res.ok) createError = createRoomError(res.error);
  } catch (err) {
    if (epoch === pageEpoch)
      createError =
        tr(
          "创建房间失败：",
          "Failed to create room: ",
          "ルーム作成に失敗しました：",
        ) + errText(err);
  } finally {
    if (epoch === pageEpoch) {
      busyCreate = false;
      refresh();
    }
  }
}

async function joinByInput() {
  if (busyJoin) return;
  if (!joinInput.trim()) {
    joinError = tr(
      "请输入房间码或邀请链接。",
      "Enter a room code or invite link.",
      "ルームコードか招待リンクを入力してください。",
    );
    refresh();
    return;
  }
  const epoch = pageEpoch;
  const raw = joinInput;
  busyJoin = true;
  joinError = "";
  if (ltCheckTimer != null) {
    clearTimeout(ltCheckTimer);
    ltCheckTimer = null;
    ++ltCheckSeq;
  }
  try {
    const res = await listenTogether.joinRoom(raw);
    if (epoch !== pageEpoch) return;
    if (!res.ok) joinError = roomError(res.error);
    else joinInput = "";
  } catch (err) {
    if (epoch === pageEpoch)
      joinError =
        tr(
          "加入房间失败：",
          "Failed to join room: ",
          "ルーム参加に失敗しました：",
        ) + errText(err);
  } finally {
    if (epoch === pageEpoch) {
      busyJoin = false;
      refresh();
    }
  }
}

async function leaveRoom() {
  if (busyLeave) return;
  const epoch = pageEpoch;
  busyLeave = true;
  roomHeaderError = "";
  try {
    await listenTogether.leaveRoom();
  } catch (err) {
    if (epoch === pageEpoch)
      roomHeaderError =
        tr(
          "退出房间失败：",
          "Failed to leave room: ",
          "ルーム退出に失敗しました：",
        ) + errText(err);
  } finally {
    if (epoch === pageEpoch) {
      busyLeave = false;
      if (path()[0] === "lt") router.nav(["lt"], { pushState: "replace" });
      scrollTo("togetherScroll", 0);
      scrollTo("devicesPageScroll", 0);
      scrollTo("ltScroll", 0);
      refresh();
    }
  }
}

async function toggleControlMode() {
  if (busyControl || !listenTogether.isHost || !listenTogether.room) return;
  const epoch = pageEpoch;
  const next = listenTogether.room.controlMode === "host" ? "all" : "host";
  busyControl = true;
  roomHeaderError = "";
  try {
    const ok = await listenTogether.setControlMode(next);
    if (epoch === pageEpoch && !ok) {
      roomHeaderError = tr(
        "切换控制方式失败，请稍后重试。",
        "Couldn't change control mode. Try again later.",
        "操作権限の切替に失敗しました。あとで再試行してください。",
      );
    }
  } catch (err) {
    if (epoch === pageEpoch) {
      roomHeaderError =
        tr(
          "切换控制方式失败：",
          "Failed to change control mode: ",
          "操作権限の切替に失敗しました：",
        ) + errText(err);
    }
  } finally {
    if (epoch === pageEpoch) {
      busyControl = false;
      refresh();
    }
  }
}

async function writeClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

async function copyInviteLink() {
  const url = listenTogether.getInviteUrl();
  if (!url) {
    roomHeaderError = tr(
      "当前没有可复制的邀请链接。",
      "No invite link available to copy.",
      "コピーできる招待リンクがありません。",
    );
    refresh();
    return;
  }
  const epoch = pageEpoch;
  roomHeaderError = "";
  const ok = await writeClipboard(url);
  if (epoch !== pageEpoch) return;
  if (ok)
    notify(
      tr("邀请链接已复制", "Invite link copied", "招待リンクをコピーしました"),
      2200,
    );
  else
    roomHeaderError = tr(
      "复制失败，请手动复制房间码。",
      "Copy failed. Copy the room code manually.",
      "コピーに失敗しました。ルームコードを手動でコピーしてください。",
    );
  refresh();
}

async function addSameAccount(
  clientId: string,
  targetName: string,
  slot: "device" | "lobby" | "room",
) {
  if (pendingClients.has(clientId)) return;
  const epoch = pageEpoch;
  pendingClients.add(clientId);
  remoteErrors.delete(clientId);
  refresh();
  try {
    const res = await listenTogether.addSameAccountDevice(clientId);
    if (epoch !== pageEpoch) return;
    if (!res.ok) {
      const msg = sameAccountError(res.error, targetName);
      if (crossDevice.getClient(clientId)) remoteErrors.set(clientId, msg);
      else if (slot === "lobby") joinError = msg;
      else if (slot === "room") roomMembersError = msg;
      else remoteErrors.set(clientId, msg);
    } else {
      scrollTo("togetherScroll", 0);
      scrollTo("devicesPageScroll", 0);
      scrollTo("ltScroll", 0);
    }
  } catch (err) {
    if (epoch === pageEpoch) {
      const msg =
        tr(
          "加入一起听失败：",
          "Failed to add to Listen Together: ",
          "一緒に聴くへの追加に失敗しました：",
        ) + errText(err);
      if (crossDevice.getClient(clientId)) remoteErrors.set(clientId, msg);
      else if (slot === "lobby") joinError = msg;
      else if (slot === "room") roomMembersError = msg;
      else remoteErrors.set(clientId, msg);
    }
  } finally {
    if (epoch === pageEpoch) {
      pendingClients.delete(clientId);
      refresh();
    }
  }
}

async function removeMember(member: LtMemberInfo) {
  const id = member.clientId;
  if (pendingClients.has(id)) return;
  const epoch = pageEpoch;
  pendingClients.add(id);
  memberErrors.delete(id);
  refresh();
  try {
    const res = await listenTogether.removeSameAccountDevice(id);
    if (epoch !== pageEpoch) return;
    if (!res.ok) {
      memberErrors.set(
        id,
        sameAccountError(res.error, member.clientName || member.username),
      );
    }
  } catch (err) {
    if (epoch === pageEpoch) {
      memberErrors.set(
        id,
        tr(
          "移除设备失败：",
          "Failed to remove device: ",
          "端末の削除に失敗しました：",
        ) + errText(err),
      );
    }
  } finally {
    if (epoch === pageEpoch) {
      pendingClients.delete(id);
      refresh();
    }
  }
}

async function transferHostTo(member: LtMemberInfo) {
  const id = member.clientId;
  if (pendingClients.has(id)) return;
  const epoch = pageEpoch;
  pendingClients.add(id);
  memberErrors.delete(id);
  refresh();
  try {
    const ok = await listenTogether.transferHost(id);
    if (epoch === pageEpoch && !ok) {
      memberErrors.set(
        id,
        tr(
          "移交房主失败，请稍后重试。",
          "Couldn't transfer host. Try again later.",
          "ホストの移譲に失敗しました。あとで再試行してください。",
        ),
      );
    }
  } catch (err) {
    if (epoch === pageEpoch) {
      memberErrors.set(
        id,
        tr(
          "移交房主失败：",
          "Failed to transfer host: ",
          "ホストの移譲に失敗しました：",
        ) + errText(err),
      );
    }
  } finally {
    if (epoch === pageEpoch) {
      pendingClients.delete(id);
      refresh();
    }
  }
}

async function resetCalibration() {
  if (busyResetCalib) return;
  const epoch = pageEpoch;
  busyResetCalib = true;
  calibError = "";
  try {
    const ok = await listenTogether.resetAcousticCalibration();
    if (epoch !== pageEpoch) return;
    if (!ok)
      calibError = tr(
        "重置校准失败，请稍后重试。",
        "Couldn't reset calibration. Try again later.",
        "キャリブレーションのリセットに失敗しました。あとで再試行してください。",
      );
  } catch (err) {
    if (epoch === pageEpoch)
      calibError =
        tr(
          "重置校准失败：",
          "Failed to reset calibration: ",
          "キャリブレーションのリセットに失敗しました：",
        ) + errText(err);
  } finally {
    if (epoch === pageEpoch) {
      busyResetCalib = false;
      refresh();
    }
  }
}

async function toggleAutoCalibration(next: boolean) {
  const epoch = pageEpoch;
  if (next) {
    if (!msgcli.connected || msgcli.loginState !== "done") {
      calibError = tr(
        "未连接到服务器，无法开启自动校准。",
        "Not connected to the server; can't enable auto calibration.",
        "サーバー未接続のため自動キャリブレーションを有効にできません。",
      );
      refresh();
      return;
    }
    if (document.hidden) {
      calibError = tr(
        "页面处于后台时无法开启自动校准。",
        "Auto calibration can't be enabled while the page is in the background.",
        "バックグラウンドでは自動キャリブレーションを有効にできません。",
      );
      refresh();
      return;
    }
  }
  calibError = "";
  try {
    await listenTogether.setAutomaticCalibration(next);
  } catch (err) {
    if (epoch === pageEpoch)
      calibError =
        tr(
          "切换自动校准失败：",
          "Failed to toggle auto calibration: ",
          "自動キャリブレーションの切替に失敗しました：",
        ) + errText(err);
  }
  if (epoch === pageEpoch) refresh();
}

function clearPreviewDrafts() {
  for (const draft of seekDrafts.values()) clearTimeout(draft.timer);
  seekDrafts.clear();
  for (const draft of volumeDrafts.values()) clearTimeout(draft.timer);
  volumeDrafts.clear();
}

function flushSeek(clientId: string, draft: Draft) {
  draft.timer = 0;
  const epoch = pageEpoch;
  const live = crossDevice.getClient(clientId);
  if (!live || !live.playing?.trackid) {
    if (seekDrafts.get(clientId) === draft) seekDrafts.delete(clientId);
    if (live && epoch === pageEpoch) {
      remoteErrors.set(
        clientId,
        tr(
          "对方设备已不再播放歌曲。",
          "That device is no longer playing a track.",
          "相手の端末は再生を終了しました。",
        ),
      );
      refresh();
    }
    return;
  }
  if (
    !msgcli.connected ||
    msgcli.loginState !== "done" ||
    user.state !== "logged"
  ) {
    if (seekDrafts.get(clientId) === draft) seekDrafts.delete(clientId);
    if (epoch === pageEpoch) {
      remoteErrors.set(
        clientId,
        tr(
          "未连接到服务器，无法同步进度。",
          "Not connected to the server; can't sync progress.",
          "サーバー未接続のため再生位置を同期できません。",
        ),
      );
      refresh();
    }
    return;
  }
  const length = Number.isFinite(live.playing.length)
    ? Math.max(0, live.playing.length)
    : 0;
  const positionSec = length > 0 ? clamp(draft.value, 0, length) : draft.value;
  crossDevice
    .sendCommand(clientId, { action: "seek", positionSec }, { silent: true })
    .then((res) => {
      if (epoch !== pageEpoch) return;
      if (res.ok) {
        remoteErrors.delete(clientId);
        if (seekDrafts.get(clientId) === draft && draft.value === positionSec) {
          draft.timer = window.setTimeout(() => {
            if (seekDrafts.get(clientId) === draft) {
              seekDrafts.delete(clientId);
              refresh();
            }
          }, 400);
        }
      } else if (seekDrafts.get(clientId) === draft) {
        seekDrafts.delete(clientId);
        remoteErrors.set(clientId, commandError(res.error));
      } else {
        remoteErrors.set(clientId, commandError(res.error));
      }
      refresh();
    })
    .catch((err) => {
      if (epoch !== pageEpoch) return;
      if (seekDrafts.get(clientId) === draft) seekDrafts.delete(clientId);
      remoteErrors.set(
        clientId,
        tr(
          "调整对方进度失败：",
          "Failed to seek on that device: ",
          "相手の再生位置を変更できませんでした：",
        ) + errText(err),
      );
      refresh();
    });
}

function queueSeek(clientId: string, value: number) {
  const client = crossDevice.getClient(clientId);
  const length = client?.playing?.length;
  if (!client || !client.playing?.trackid || !length || length <= 0) return;
  const pos = clamp(value, 0, length);
  remoteErrors.delete(clientId);
  let draft = seekDrafts.get(clientId);
  if (!draft) {
    draft = { value: pos, timer: 0 };
    seekDrafts.set(clientId, draft);
  } else {
    clearTimeout(draft.timer);
    draft.value = pos;
  }
  draft.timer = window.setTimeout(() => flushSeek(clientId, draft!), 200);
}

function flushVolume(clientId: string, draft: Draft) {
  draft.timer = 0;
  const epoch = pageEpoch;
  const live = crossDevice.getClient(clientId);
  if (!live) {
    if (volumeDrafts.get(clientId) === draft) volumeDrafts.delete(clientId);
    return;
  }
  if (
    !msgcli.connected ||
    msgcli.loginState !== "done" ||
    user.state !== "logged"
  ) {
    if (volumeDrafts.get(clientId) === draft) volumeDrafts.delete(clientId);
    if (epoch === pageEpoch) {
      remoteErrors.set(
        clientId,
        tr(
          "未连接到服务器，无法同步音量。",
          "Not connected to the server; can't sync volume.",
          "サーバー未接続のため音量を同期できません。",
        ),
      );
      refresh();
    }
    return;
  }
  const volume = Math.round(clamp(draft.value, 0, 1) * 100) / 100;
  crossDevice
    .sendCommand(clientId, { action: "setVolume", volume }, { silent: true })
    .then((res) => {
      if (epoch !== pageEpoch) return;
      if (res.ok) {
        remoteErrors.delete(clientId);
        if (volumeDrafts.get(clientId) === draft && draft.value === volume) {
          draft.timer = window.setTimeout(() => {
            if (volumeDrafts.get(clientId) === draft) {
              volumeDrafts.delete(clientId);
              refresh();
            }
          }, 400);
        }
      } else if (volumeDrafts.get(clientId) === draft) {
        volumeDrafts.delete(clientId);
        remoteErrors.set(clientId, commandError(res.error));
      } else {
        remoteErrors.set(clientId, commandError(res.error));
      }
      refresh();
    })
    .catch((err) => {
      if (epoch !== pageEpoch) return;
      if (volumeDrafts.get(clientId) === draft) volumeDrafts.delete(clientId);
      remoteErrors.set(
        clientId,
        tr(
          "调整对方音量失败：",
          "Failed to change volume on that device: ",
          "相手の音量を変更できませんでした：",
        ) + errText(err),
      );
      refresh();
    });
}

function queueVolume(clientId: string, value: number) {
  const client = crossDevice.getClient(clientId);
  if (!client || !client.playing?.trackid) return;
  const vol = clamp(value, 0, 1);
  remoteErrors.delete(clientId);
  let draft = volumeDrafts.get(clientId);
  if (!draft) {
    draft = { value: vol, timer: 0 };
    volumeDrafts.set(clientId, draft);
  } else {
    clearTimeout(draft.timer);
    draft.value = vol;
  }
  draft.timer = window.setTimeout(() => flushVolume(clientId, draft!), 160);
}

async function transport(
  clientId: string,
  action: "prev" | "next" | "play" | "pause",
) {
  if (transportBusy.has(clientId)) return;
  const epoch = pageEpoch;
  transportBusy.add(clientId);
  remoteErrors.delete(clientId);
  refresh();
  try {
    const res = await crossDevice.sendCommand(
      clientId,
      { action },
      { silent: true },
    );
    if (epoch !== pageEpoch) return;
    if (!res.ok) remoteErrors.set(clientId, commandError(res.error));
  } catch (err) {
    if (epoch === pageEpoch) {
      remoteErrors.set(
        clientId,
        tr(
          "远程控制失败：",
          "Remote control failed: ",
          "遠隔操作に失敗しました：",
        ) + errText(err),
      );
    }
  } finally {
    if (epoch === pageEpoch) {
      transportBusy.delete(clientId);
      refresh();
    }
  }
}

async function pullFromDevice(clientId: string) {
  if (transportBusy.has(clientId)) return;
  const client = crossDevice.getClient(clientId);
  if (!client) {
    remoteErrors.set(
      clientId,
      tr("设备已离线。", "The device is offline.", "端末がオフラインです。"),
    );
    refresh();
    return;
  }
  const epoch = pageEpoch;
  transportBusy.add(clientId);
  remoteErrors.delete(clientId);
  refresh();
  try {
    const ok = await crossDevice.pullFrom(client);
    if (epoch !== pageEpoch) return;
    if (!ok)
      remoteErrors.set(
        clientId,
        tr(
          "无法在本机播放该设备上的歌曲。",
          "Couldn't play that device's track here.",
          "その端末の曲をこちらで再生できませんでした。",
        ),
      );
  } catch (err) {
    if (epoch === pageEpoch) {
      remoteErrors.set(
        clientId,
        tr(
          "在本机播放失败：",
          "Failed to play here: ",
          "こちらでの再生に失敗しました：",
        ) + errText(err),
      );
    }
  } finally {
    if (epoch === pageEpoch) {
      transportBusy.delete(clientId);
      refresh();
    }
  }
}

async function pushToDevice(clientId: string) {
  if (transportBusy.has(clientId)) return;
  const client = crossDevice.getClient(clientId);
  if (!client) {
    remoteErrors.set(
      clientId,
      tr("设备已离线。", "The device is offline.", "端末がオフラインです。"),
    );
    refresh();
    return;
  }
  if (!player.track?.id) {
    remoteErrors.set(
      clientId,
      tr(
        "本机还没有正在播放的歌曲。",
        "Nothing is playing on this device yet.",
        "この端末ではまだ再生していません。",
      ),
    );
    refresh();
    return;
  }
  const epoch = pageEpoch;
  transportBusy.add(clientId);
  remoteErrors.delete(clientId);
  refresh();
  try {
    const ok = await crossDevice.pushTo(client);
    if (epoch !== pageEpoch) return;
    if (!ok)
      remoteErrors.set(
        clientId,
        tr(
          "发送到该设备失败。",
          "Couldn't send to that device.",
          "あの端末へ送信できませんでした。",
        ),
      );
  } catch (err) {
    if (epoch === pageEpoch) {
      remoteErrors.set(
        clientId,
        tr(
          "发送到该设备失败：",
          "Failed to send to that device: ",
          "あの端末への送信に失敗しました：",
        ) + errText(err),
      );
    }
  } finally {
    if (epoch === pageEpoch) {
      transportBusy.delete(clientId);
      refresh();
    }
  }
}

// ---------- lifecycle ----------
function currentRouteKey(): string {
  const p = path();
  if (p[0] === "devices") return "devices";
  if (p[0] === "lt") return "lt/" + parseRoomId(p[1] || "");
  return "";
}

function resetTransient() {
  pageEpoch++;
  editingName = false;
  nameDraft = "";
  renameBusy = false;
  joinInput = "";
  createError = "";
  joinError = "";
  roomHeaderError = "";
  roomMembersError = "";
  calibError = "";
  localError = "";
  remoteErrors.clear();
  memberErrors.clear();
  pendingClients.clear();
  transportBusy.clear();
  busyCreate = false;
  busyJoin = false;
  busyControl = false;
  busyLeave = false;
  busyResetCalib = false;
  clearPreviewDrafts();
  if (ltCheckTimer != null) {
    clearTimeout(ltCheckTimer);
    ltCheckTimer = null;
  }
  ltCheckSeq++;
}

function syncTick() {
  const active =
    currentRouteKey() === "devices" &&
    user.state === "logged" &&
    visibleOtherClients().some(
      (client) => client.playing?.trackid && !client.playing.paused,
    );
  if (active) {
    if (tickTimer == null) {
      tickTimer = window.setInterval(() => {
        if (user.state === "logged") refresh();
      }, 1000);
    }
  } else if (tickTimer != null) {
    clearInterval(tickTimer);
    tickTimer = null;
  }
}

function scheduleLtRouteCheck() {
  if (ltCheckTimer != null) {
    clearTimeout(ltCheckTimer);
    ltCheckTimer = null;
  }
  const p = path();
  if (p[0] !== "lt") return;
  const code = parseRoomId(p[1] || "");
  if (!code) return;
  const epoch = pageEpoch;
  const seq = ++ltCheckSeq;
  ltCheckTimer = window.setTimeout(async () => {
    ltCheckTimer = null;
    if (epoch !== pageEpoch || seq !== ltCheckSeq) return;
    const cur = path();
    if (cur[0] !== "lt" || parseRoomId(cur[1] || "") !== code) return;
    if (user.state !== "logged") return;
    if (listenTogether.inRoom) {
      refresh();
      return;
    }
    if (!msgcli.connected || msgcli.loginState !== "done") {
      refresh();
      return;
    }
    try {
      const res = await listenTogether.joinRoom(code);
      if (epoch !== pageEpoch) return;
      if (seq !== ltCheckSeq) return;
      if (path()[0] !== "lt" || parseRoomId(path()[1] || "") !== code) return;
      if (!listenTogether.inRoom) {
        if (!res.ok) joinError = roomError(res.error);
      } else {
        joinError = "";
      }
    } catch (err) {
      if (epoch === pageEpoch && seq === ltCheckSeq && path()[0] === "lt") {
        joinError =
          tr(
            "加入房间失败：",
            "Failed to join room: ",
            "ルーム参加に失敗しました：",
          ) + errText(err);
      }
    }
    if (epoch === pageEpoch) refresh();
  }, 600);
}

function handleClientsChanged() {
  const onlineIds = new Set(visibleOtherClients().map((c) => c.id));
  for (const id of [...remoteErrors.keys()]) {
    if (!onlineIds.has(id)) remoteErrors.delete(id);
  }
  for (const [id, draft] of [...seekDrafts.entries()]) {
    if (!onlineIds.has(id)) {
      clearTimeout(draft.timer);
      seekDrafts.delete(id);
    }
  }
  for (const [id, draft] of [...volumeDrafts.entries()]) {
    if (!onlineIds.has(id)) {
      clearTimeout(draft.timer);
      volumeDrafts.delete(id);
    }
  }
  refresh();
  syncTick();
}

function handleRoomChanged() {
  const room = listenTogether.room;
  if (room) {
    createError = "";
    joinError = "";
    joinInput = "";
    const ids = new Set(room.members.map((m) => m.clientId));
    for (const id of [...memberErrors.keys()]) {
      if (!ids.has(id)) memberErrors.delete(id);
    }
  } else {
    roomHeaderError = "";
    roomMembersError = "";
    calibError = "";
    createError = "";
    joinError = "";
    memberErrors.clear();
  }
  refresh();
  syncTick();
}

function handleLogin() {
  clientsReady = false;
  clientsSession++;
  refreshClientsPromise = null;
  void refreshClientsNow();
  refresh();
  if (currentRouteKey().startsWith("lt/")) scheduleLtRouteCheck();
  syncTick();
}

function handleDisconnected() {
  clientsReady = false;
  clientsSession++;
  refreshClientsPromise = null;
  clearPreviewDrafts();
  refresh();
  syncTick();
}

function handleUserSwitched() {
  resetTransient();
  clientsReady = false;
  clientsSession++;
  refreshClientsPromise = null;
  if (ltCheckTimer != null) {
    clearTimeout(ltCheckTimer);
    ltCheckTimer = null;
  }
  scrollTo("togetherScroll", 0);
  scrollTo("devicesScroll", 0);
  scrollTo("devicesPageScroll", 0);
  scrollTo("ltScroll", 0);
  if (user.state === "logged" && currentRouteKey().startsWith("lt/")) {
    scheduleLtRouteCheck();
  }
  refresh();
  syncTick();
}

function handleNav() {
  const key = currentRouteKey();
  if (key === lastRouteKey) return;
  lastRouteKey = key;
  resetTransient();
  scrollTo("togetherScroll", 0);
  scrollTo("devicesScroll", 0);
  scrollTo("devicesPageScroll", 0);
  scrollTo("ltScroll", 0);
  if (!key) {
    refresh();
    syncTick();
    return;
  }
  if (key.startsWith("lt/")) {
    const code = key.slice(3);
    if (code) {
      joinInput = code;
      scheduleLtRouteCheck();
    }
  }
  if (
    user.state === "logged" &&
    msgcli.connected &&
    msgcli.loginState === "done"
  ) {
    void refreshClientsNow();
  }
  refresh();
  syncTick();
}

export function setup() {
  if (inited) return;
  inited = true;
  crossDevice.registerDialogOpener(() => {
    const p = path()[0];
    if (p !== "devices" && p !== "lt") nav("devices");
  });
  listenTogether.registerDialogOpener(() => {
    const p = path()[0];
    if (p === "lt" || p === "devices") return;
    nav("devices");
  });
  crossDevice.onClientsChanged.add(handleClientsChanged);
  crossDevice.onDeviceNameChanged.add(refresh);
  listenTogether.onRoomChanged.add(handleRoomChanged);
  listenTogether.onCalibrationChanged.add(refresh);
  msgcli.onLogin.add(handleLogin);
  msgcli.onDisconnected.add(handleDisconnected);
  user.onSwitchedUser.add(handleUserSwitched);
  player.onTrackChanged.add(refresh);
  player.onStateChanged.add(refresh);
  router.onNavCompleted.add(handleNav);
}

// ---------- page ----------
export const devices: Page = (f, b: Box) => {
  if (user.state !== "logged") return;
  const key = currentRouteKey();
  if (!key) return;
  const ltOnly = path()[0] === "lt";
  const small = b.w < 620;
  const headerH = small ? 48 : 66;
  const cy = b.y + 18;
  const connected = msgcli.connected && msgcli.loginState === "done";
  const stateText = connected
    ? tr("已连接", "Connected", "接続済み")
    : msgcli.connected
      ? tr("连接中…", "Connecting…", "接続中…")
      : tr("离线", "Offline", "オフライン");
  const sw = badgeWidth(f, stateText, 11, 600);
  const title = ltOnly
    ? tr("一起听", "Listen Together", "一緒に聴く")
    : tr("跨设备与一起听", "Devices & Listen Together", "デバイスと一緒に聴く");
  const titleMaxW = Math.max(0, b.w - sw - 10);
  const titleSize = small
    ? fitTextSize(f, title, 22, 16, titleMaxW)
    : fitTextSize(f, title, 27, 20, titleMaxW);
  f.text(title, b.x, cy, titleSize, C.ink, 700, titleMaxW);
  badge(
    f,
    b.x + b.w,
    cy,
    stateText,
    connected ? OK_FG : msgcli.connected ? C.accent : C.muted,
    connected ? OK_BG : msgcli.connected ? C.tint : C.soft,
    11,
    600,
  );
  if (!small) {
    f.text(
      ltOnly
        ? tr(
            "打开邀请链接或输入房间码，与好友同步播放同一首歌。",
            "Open an invite link or enter a room code to listen in sync with friends.",
            "招待リンクを開くかルームコードを入力して、友達と同期再生できます。",
          )
        : tr(
            "远程控制同一账号下的设备，或创建房间与好友同步听歌。",
            "Control devices on the same account, or create a room and listen together.",
            "同じアカウントの端末を遠隔操作し、ルームで一緒に聴けます。",
          ),
      b.x,
      b.y + 50,
      12,
      C.muted,
      400,
      b.w,
    );
  }
  const bodyY = b.y + headerH;
  const bodyH = b.h - headerH;
  if (bodyH <= 24) return;
  if (ltOnly) {
    const w = Math.min(b.w, 640);
    const x = b.x + Math.max(0, (b.w - w) / 2);
    const total = drawTogether(f, x, 0, w, false, true) + 4;
    const box = { x, y: bodyY, w, h: bodyH };
    let offset = 0;
    f.scroll("ltScroll", box, total, (top, off) => {
      offset = off;
      drawTogether(f, x, top, w, true, true);
    });
    scrollFade(f, box, offset, Math.max(0, total - bodyH));
    return;
  }
  if (b.w >= 860) {
    const gap = 22;
    const leftW = Math.min(440, Math.max(340, Math.round(b.w * 0.43)));
    const rightW = b.w - leftW - gap;
    const rx = b.x + leftW + gap;
    const ltTotal = drawTogether(f, b.x, 0, leftW, false, false) + 4;
    const dvTotal = drawDevices(f, rx, 0, rightW, false) + 4;
    const ltBox = { x: b.x, y: bodyY, w: leftW, h: bodyH };
    const dvBox = { x: rx, y: bodyY, w: rightW, h: bodyH };
    let ltOffset = 0;
    let dvOffset = 0;
    f.scroll("togetherScroll", ltBox, ltTotal, (top, off) => {
      ltOffset = off;
      drawTogether(f, b.x, top, leftW, true, false);
    });
    f.scroll("devicesScroll", dvBox, dvTotal, (top, off) => {
      dvOffset = off;
      drawDevices(f, rx, top, rightW, true);
    });
    scrollFade(f, ltBox, ltOffset, Math.max(0, ltTotal - bodyH));
    scrollFade(f, dvBox, dvOffset, Math.max(0, dvTotal - bodyH));
    return;
  }
  const gap = 18;
  const ltH = drawTogether(f, b.x, 0, b.w, false, false);
  const dvH = drawDevices(f, b.x, 0, b.w, false);
  const total = ltH + gap + dvH + 4;
  const pageBox = { x: b.x, y: bodyY, w: b.w, h: bodyH };
  let pageOffset = 0;
  f.scroll("devicesPageScroll", pageBox, total, (top, off) => {
    pageOffset = off;
    drawTogether(f, b.x, top, b.w, true, false);
    drawDevices(f, b.x, top + ltH + gap, b.w, true);
  });
  scrollFade(f, pageBox, pageOffset, Math.max(0, total - bodyH));
};
