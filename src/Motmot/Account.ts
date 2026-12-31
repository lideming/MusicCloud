import { api } from "../API/Api";
import { Api } from "../API/apidef";
import { user } from "../API/User";
import { router } from "../Infra/Router";
import { ui } from "../Infra/UI";
import { playerCore as player } from "../Player/PlayerCore";
import { settings as appSettings } from "../Settings/Settings";
import { setMotmotMode } from "../Settings/Interface";
import {
  Frame,
  Page,
  colors as C,
  image,
  nav,
  notify,
  refresh,
  scrollTo,
} from "./Frame";
import {
  tr,
  lang,
  languagePreference,
  setLanguagePreference,
  type LangPref,
} from "./Locale";
import { rhythmEnabled, setRhythmEnabled } from "../Player/Rhythm";

const SERVER_KEY = "mcloud-server";
const SUCCESS = "#3f7a55";
const DANGER = "#b3361c";
const BORDER = "#dcdad2";
const GAP = 16;

const state = {
  uid: -1,
  gen: 0,
  pass1: "",
  pass2: "",
  passBusy: false,
  passMsg: "",
  passErr: false,
  avatarBusy: false,
  logoutConfirm: false,
  logoutBusy: false,
  serverDraft: "",
  serverConfirm: false,
  serverBusy: false,
  serverMsg: "",
  serverErr: false,
  notifyBusy: false,
};

let fileInput: HTMLInputElement | null = null;
let hooked = false;

function storedServer() {
  return localStorage.getItem(SERVER_KEY) || "";
}

function currentServer() {
  return appSettings.apiBaseUrl || appSettings.defaultApiBaseUrl || "api/";
}

function canonicalBase(value: string) {
  const base = value || appSettings.defaultApiBaseUrl || "api/";
  return base.endsWith("/") ? base : base + "/";
}

function normalizeServer(raw: string): { value?: string; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { value: "" };
  if (/[\s\u0000-\u001f\u007f\\]/.test(trimmed)) {
    return {
      error: tr(
        "服务器地址不能包含空白或特殊字符",
        "Server address cannot contain spaces or control characters",
        "サーバーアドレスに空白や制御文字は使用できません",
      ),
    };
  }
  if (/[?#]/.test(trimmed)) {
    return {
      error: tr(
        "服务器地址不能包含参数或锚点",
        "Server address cannot contain query parameters or anchors",
        "サーバーアドレスにパラメータやアンカーは含められません",
      ),
    };
  }
  const value = trimmed.endsWith("/") ? trimmed : trimmed + "/";
  try {
    const url = new URL(value, window.location.href);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return {
        error: tr(
          "仅支持 http 或 https 地址",
          "Only http or https addresses are supported",
          "http または https のアドレスのみ対応しています",
        ),
      };
    }
    if (url.username || url.password) {
      return {
        error: tr(
          "地址中不能包含用户名或密码",
          "The address cannot include a username or password",
          "アドレスにユーザー名やパスワードは含められません",
        ),
      };
    }
  } catch {
    return {
      error: tr(
        "服务器地址格式无效",
        "Invalid server address format",
        "サーバーアドレスの形式が正しくありません",
      ),
    };
  }
  return { value };
}

function errorMessage(error: unknown, fallback: string) {
  const msg = error instanceof Error ? error.message : String(error ?? "");
  if (!msg) return fallback;
  if (/HTTP status 401/.test(msg))
    return tr(
      "登录状态已过期，请重新登录",
      "Your session has expired. Please sign in again.",
      "ログインの有効期限が切れました。再度ログインしてください",
    );
  if (/HTTP status 403/.test(msg))
    return tr(
      "当前账号无权执行此操作",
      "This account cannot perform this action.",
      "現在のアカウントにはこの操作の権限がありません",
    );
  if (/HTTP status \d+/.test(msg)) return fallback;
  if (/Failed to fetch|NetworkError|Load failed/i.test(msg)) return fallback;
  return msg;
}

function resetTransient() {
  state.gen++;
  state.pass1 = "";
  state.pass2 = "";
  state.passMsg = "";
  state.passErr = false;
  state.passBusy = false;
  state.avatarBusy = false;
  state.logoutConfirm = false;
  state.logoutBusy = false;
  state.serverConfirm = false;
  state.serverMsg = "";
  state.serverErr = false;
  state.serverBusy = false;
  state.serverDraft = storedServer();
  if (fileInput) fileInput.value = "";
}

function resetAll() {
  state.uid = -1;
  state.notifyBusy = false;
  resetTransient();
}

function ensureHooks() {
  if (hooked) return;
  hooked = true;
  router.onNavCompleted.add(({ path: parts }) => {
    resetTransient();
    if (parts[0] === "settings") {
      if (user.state === "logged") state.uid = user.info.id;
      scrollTo("account", 0);
    }
    refresh();
  });
  user.onSwitchedUser.add(() => {
    resetAll();
    refresh();
  });
}

export function setup() {
  ensureHooks();
}

async function doLogout() {
  if (state.logoutBusy) return;
  state.logoutBusy = true;
  state.logoutConfirm = true;
  refresh();
  try {
    await user.logout();
    if (user.state === "logged" || user.info.token) {
      state.logoutConfirm = false;
      notify(
        tr(
          "退出登录失败，请检查网络后重试",
          "Failed to sign out. Check your connection and try again.",
          "ログアウトできませんでした。ネットワークを確認して再試行してください",
        ),
      );
    } else {
      resetAll();
      notify(tr("已退出登录", "Signed out", "ログアウトしました"));
    }
  } catch (error) {
    state.logoutConfirm = false;
    notify(
      errorMessage(
        error,
        tr(
          "退出登录失败，请检查网络后重试",
          "Sign-out failed. Please try again.",
          "ログアウトできませんでした。再試行してください",
        ),
      ),
    );
  } finally {
    state.logoutBusy = false;
    refresh();
  }
}

async function clickLogout() {
  if (state.logoutBusy) return;
  if (!state.logoutConfirm) {
    state.logoutConfirm = true;
    refresh();
    return;
  }
  await doLogout();
}

function pickAvatar() {
  if (state.avatarBusy) return;
  if (!fileInput) {
    const el = document.createElement("input");
    el.type = "file";
    el.accept = "image/*";
    el.style.display = "none";
    el.addEventListener("change", () => {
      const file = el.files && el.files[0];
      el.value = "";
      if (file) void uploadAvatar(file);
    });
    document.body.appendChild(el);
    fileInput = el;
  }
  fileInput.value = "";
  fileInput.click();
}

async function uploadAvatar(file: File) {
  if (state.avatarBusy) return;
  if (file.type && !file.type.startsWith("image/")) {
    notify(
      tr(
        "请选择图片文件",
        "Please choose an image file",
        "画像ファイルを選択してください",
      ),
    );
    return;
  }
  const uid = user.info.id;
  const gen = state.gen;
  state.avatarBusy = true;
  refresh();
  try {
    const bytes = await file.arrayBuffer();
    await api.put({ path: "users/me/avatar", mode: "raw", obj: bytes });
    const me = await api.get<Api.UserInfo>("users/me");
    if (state.gen !== gen || state.uid !== uid || user.info.id !== uid) return;
    if (me.avatar) {
      user.info.avatar = me.avatar;
      user.siLogin.save();
    }
    notify(tr("头像已更新", "Avatar updated", "アバターを更新しました"));
  } catch (error) {
    if (state.gen === gen && state.uid === uid) {
      notify(
        errorMessage(
          error,
          tr(
            "头像上传失败，请检查网络或图片格式",
            "Avatar upload failed. Check your connection or image file.",
            "アバターをアップロードできませんでした。ネットワークや画像形式を確認してください",
          ),
        ),
      );
    }
  } finally {
    if (state.gen === gen && state.uid === uid) state.avatarBusy = false;
    refresh();
  }
}

async function submitPassword() {
  if (state.passBusy) return;
  const pass = state.pass1;
  if (!pass) {
    state.passMsg = tr(
      "请输入新密码",
      "Enter a new password",
      "新しいパスワードを入力してください",
    );
    state.passErr = true;
    refresh();
    return;
  }
  if (pass !== state.pass2) {
    state.passMsg = tr(
      "两次输入的新密码不一致",
      "The new passwords do not match",
      "新しいパスワードが一致しません",
    );
    state.passErr = true;
    refresh();
    return;
  }
  const uid = user.info.id;
  const username = user.info.username;
  const gen = state.gen;
  state.passBusy = true;
  state.passMsg = "";
  state.passErr = false;
  refresh();
  try {
    await api.put({
      path: "users/me",
      obj: { id: uid, username, passwd: pass },
    });
    if (state.gen !== gen || state.uid !== uid || user.info.id !== uid) return;
    state.pass1 = "";
    state.pass2 = "";
    state.passMsg = tr(
      "密码已更新，新密码不会保存在本机",
      "Password updated. It is not saved on this device.",
      "パスワードを更新しました。この端末には保存されません",
    );
    state.passErr = false;
    notify(tr("密码已更新", "Password updated", "パスワードを更新しました"));
  } catch (error) {
    if (state.gen === gen && state.uid === uid) {
      state.passMsg = errorMessage(
        error,
        tr(
          "修改密码失败，请检查网络后重试",
          "Failed to change password. Check your connection and try again.",
          "パスワードを変更できませんでした。ネットワークを確認して再試行してください",
        ),
      );
      state.passErr = true;
      notify(state.passMsg);
    }
  } finally {
    if (state.gen === gen && state.uid === uid) state.passBusy = false;
    refresh();
  }
}

function setBitrate(value: number) {
  player.siPlayer.data.preferBitrate = value;
  player.siPlayer.save();
  refresh();
}

async function setNormalization(value: boolean) {
  player.siPlayer.data.loudnessNormalization = value;
  player.siPlayer.save();
  try {
    await player.computeNormalizingGain();
  } catch (error) {
    notify(
      errorMessage(
        error,
        tr(
          "更新音量归一化失败",
          "Failed to update loudness normalization",
          "音量ノーマライズを更新できませんでした",
        ),
      ),
    );
  }
  refresh();
}

async function setNotifications(value: boolean) {
  if (state.notifyBusy) return;
  if (value && !ui.notification.browserSupport()) {
    notify(
      tr(
        "当前浏览器不支持系统通知",
        "Notifications are not supported in this browser",
        "このブラウザーは通知に対応していません",
      ),
    );
    return;
  }
  state.notifyBusy = true;
  refresh();
  try {
    await ui.notification.setEnable(value);
    if (value && !ui.notification.config.enabled) {
      const denied =
        ui.notification.browserSupport() &&
        Notification.permission === "denied";
      notify(
        denied
          ? tr(
              "通知权限已被浏览器阻止，请在站点设置中允许",
              "Notifications are blocked by the browser. Allow them in site settings.",
              "通知がブラウザーにブロックされています。サイト設定で許可してください",
            )
          : tr(
              "未能获得系统通知权限",
              "Could not get notification permission",
              "通知の許可を取得できませんでした",
            ),
      );
    }
  } catch (error) {
    notify(
      errorMessage(
        error,
        tr(
          "更新通知设置失败",
          "Failed to update notification settings",
          "通知設定を更新できませんでした",
        ),
      ),
    );
  } finally {
    state.notifyBusy = false;
    refresh();
  }
}

async function requestServer(raw: string) {
  if (state.serverBusy) return;
  const parsed = normalizeServer(raw);
  if (parsed.error) {
    state.serverMsg = parsed.error;
    state.serverErr = true;
    state.serverConfirm = false;
    refresh();
    return;
  }
  const next = parsed.value || "";
  const target = next || appSettings.defaultApiBaseUrl;
  if (canonicalBase(target) === canonicalBase(currentServer())) {
    state.serverConfirm = false;
    state.serverMsg = tr(
      "当前已是该服务器地址",
      "Already using this server address",
      "すでにこのサーバーアドレスを使用しています",
    );
    state.serverErr = false;
    refresh();
    return;
  }
  if (user.state === "logged" && !state.serverConfirm) {
    state.serverConfirm = true;
    state.serverMsg = tr(
      "确认后将退出当前账号并切换服务器",
      "Confirm to sign out and switch servers",
      "確認するとログアウトしてサーバーを切り替えます",
    );
    state.serverErr = false;
    refresh();
    return;
  }
  await switchServer(next);
}

async function switchServer(next: string) {
  if (state.serverBusy) return;
  state.serverBusy = true;
  state.serverConfirm = false;
  state.serverMsg = "";
  state.serverErr = false;
  refresh();
  let reloading = false;
  try {
    const wasLogged = user.state === "logged";
    // Cancel any in-flight auto/manual login first so its late result cannot
    // persist the old token to the new server after this switch.
    if (!wasLogged) user.cancelPendingLogin();
    if (wasLogged && api.defaultAuth) {
      player.pause();
      try {
        await Promise.race([
          user.logout({ reload: false }),
          new Promise<void>((resolve) => window.setTimeout(resolve, 1200)),
        ]);
      } catch {}
    }
    // Remove old credentials before saving the new address, even if revocation
    // failed. In-flight calls keep using the old runtime base until navigation.
    localStorage.removeItem("mcloud-login");
    if (next) localStorage.setItem(SERVER_KEY, next);
    else localStorage.removeItem(SERVER_KEY);
    api.defaultAuth = null;
    resetAll();
    state.serverBusy = true;
    notify(
      tr(
        "服务器地址已更新，正在重新加载…",
        "Server updated. Reloading…",
        "サーバーを更新しました。再読み込み中…",
      ),
    );
    reloading = true;
    const url = window.location.pathname + window.location.search;
    window.setTimeout(
      () => window.location.replace(url),
      wasLogged ? 450 : 100,
    );
    refresh();
  } catch (error) {
    state.serverMsg = errorMessage(
      error,
      tr(
        "更新服务器地址失败，请重试",
        "Failed to update server address. Please try again.",
        "サーバーアドレスを更新できませんでした。再試行してください",
      ),
    );
    state.serverErr = true;
    notify(state.serverMsg);
  } finally {
    if (!reloading) {
      state.serverBusy = false;
      refresh();
    }
  }
}

function restoreDefaultServer() {
  state.serverDraft = "";
  state.serverConfirm = false;
  state.serverMsg = "";
  state.serverErr = false;
  return requestServer("");
}

function wrapLines(
  f: Frame,
  text: string,
  maxW: number,
  size: number,
  weight: number,
) {
  const c = f.ctx;
  c.save();
  c.font = `${weight} ${size}px Arial, sans-serif`;
  const tokens =
    text.match(/[A-Za-z0-9_@:/.-]+|\s+|[^\sA-Za-z0-9_@:/.-]/g) || [];
  const lines: string[] = [];
  let line = "";
  for (const token of tokens) {
    if (/^\s+$/.test(token) && !line) continue;
    const next = line + token;
    if (line && c.measureText(next).width > maxW) {
      lines.push(line.trimEnd());
      line = /^\s+$/.test(token) ? "" : token;
    } else {
      line = next;
    }
  }
  if (line.trim()) lines.push(line.trimEnd());
  c.restore();
  return lines;
}

function drawWrapped(
  f: Frame,
  text: string,
  x: number,
  y: number,
  maxW: number,
  size: number,
  color: string,
  weight = 400,
  lineH = 16,
  maxLines = 2,
) {
  const lines = wrapLines(f, text, maxW, size, weight);
  const count = Math.min(lines.length, maxLines);
  for (let i = 0; i < count; i++) {
    const suffix = i === count - 1 && lines.length > maxLines ? "…" : "";
    f.text(lines[i] + suffix, x, y + i * lineH, size, color, weight, maxW);
  }
  return Math.max(1, count);
}

function langColumns(w: number) {
  return w >= 300 ? 4 : w >= 180 ? 2 : 1;
}

function languageBlockHeight(w: number) {
  const cols = langColumns(w);
  const rows = Math.ceil(4 / cols);
  return 24 + rows * 36 + (rows - 1) * 8;
}

function chooseLanguage(pref: LangPref) {
  if (languagePreference() === pref) return;
  setLanguagePreference(pref);
  ui.lang.curLang = lang();
  state.passMsg = state.serverMsg = "";
  state.serverConfirm = false;
  notify("");
}

function drawLanguageBlock(f: Frame, x: number, y: number, w: number) {
  f.text(
    tr("界面语言", "Interface language", "表示言語"),
    x,
    y + 10,
    12,
    C.muted,
    500,
    w,
  );
  const options: { value: LangPref; label: string }[] = [
    { value: "zh", label: "简体中文" },
    { value: "en", label: "English" },
    { value: "ja", label: "日本語" },
    { value: "system", label: tr("跟随系统", "System", "システム") },
  ];
  const cols = langColumns(w);
  const gap = 8;
  const bh = 36;
  const bw = (w - gap * (cols - 1)) / cols;
  const current = languagePreference();
  options.forEach((option, index) => {
    const row = Math.floor(index / cols);
    const col = index % cols;
    const bx = x + col * (bw + gap);
    const by = y + 24 + row * (bh + gap);
    const active = current === option.value;
    const hover = f.hit(bx, by, bw, bh, () => chooseLanguage(option.value));
    f.rect(bx, by, bw, bh, 10, active ? C.accent : hover ? C.tint : C.soft);
    f.text(
      option.label,
      bx + bw / 2,
      by + bh / 2,
      12,
      active ? "#ffffff" : C.ink,
      active ? 700 : 500,
      bw - 8,
      "center",
    );
  });
  return languageBlockHeight(w);
}

const RHYTHM_BLOCK_H = 58;

function drawRhythmBlock(
  f: Frame,
  x: number,
  y: number,
  w: number,
  prefix: string,
) {
  const enabled = rhythmEnabled();
  f.text(
    tr("节奏动效", "Rhythm effects", "リズムエフェクト"),
    x,
    y + 12,
    14,
    C.ink,
    600,
    w - 60,
  );
  drawWrapped(
    f,
    tr(
      "随低频节拍律动，需要 Web Audio",
      "Moves with low-frequency beats; requires Web Audio",
      "低周波のビートに合わせて動き、Web Audio が必要",
    ),
    x,
    y + 30,
    w - 62,
    12,
    C.muted,
    400,
    16,
    2,
  );
  toggleField(f, `${prefix}-rhythm`, x + w - 46, y + 4, enabled, (next) => {
    setRhythmEnabled(next);
    refresh();
  });
}

const SERVER_FIELD_H = 130;
const SERVER_FIELD_WITH_TITLE_H = 154;

function serverNote() {
  if (user.state === "logged")
    return tr(
      "更改将退出当前账号并清除旧凭据",
      "Signs out and clears old credentials",
      "ログアウトして古い認証情報を削除",
    );
  return tr(
    "更改将清除旧登录凭据并重新加载",
    "Clears old credentials and reloads",
    "変更で旧認証情報を削除して再読み込み",
  );
}

/** Draws the shared API base URL input, validation note, and action buttons. */
function drawServerFields(
  f: Frame,
  x: number,
  y: number,
  w: number,
  prefix: string,
  withTitle = false,
) {
  if (withTitle) {
    f.text(
      tr("服务器地址", "Server address", "接続先サーバー"),
      x,
      y + 12,
      14,
      C.ink,
      600,
      w * 0.5,
    );
    f.text(currentServer(), x + w, y + 12, 11, C.muted, 400, w * 0.45, "right");
    y += 24;
  }
  inputField(f, `${prefix}-server`, x, y, w, 42, {
    value: state.serverDraft,
    placeholder: appSettings.defaultApiBaseUrl || "api/",
    onChange: (value) => {
      state.serverDraft = value;
      state.serverConfirm = false;
      state.serverMsg = "";
      state.serverErr = false;
    },
  });
  const parsed = normalizeServer(state.serverDraft);
  let note = serverNote();
  let noteColor = C.muted;
  if (parsed.error) {
    note = parsed.error;
    noteColor = DANGER;
  } else if (state.serverMsg) {
    note = state.serverMsg;
    noteColor = state.serverErr ? DANGER : C.accent;
  } else if (user.serverOptions.msg) {
    note = tr(
      `服务器消息：${user.serverOptions.msg}`,
      `Server message: ${user.serverOptions.msg}`,
      `サーバーメッセージ：${user.serverOptions.msg}`,
    );
  }
  drawWrapped(
    f,
    note,
    x,
    y + 64,
    w,
    12,
    noteColor,
    parsed.error ? 500 : 400,
    16,
    2,
  );
  const by = y + 92;
  const busy = state.serverBusy;
  const valid = !parsed.error;
  const target = valid ? parsed.value || appSettings.defaultApiBaseUrl : "";
  const changed =
    valid && canonicalBase(target) !== canonicalBase(currentServer());
  if (user.state === "logged" && state.serverConfirm) {
    buttonField(
      f,
      `${prefix}-server-confirm`,
      busy
        ? tr("正在切换…", "Switching…", "切替中…")
        : tr("确认切换", "Confirm switch", "切替を確認"),
      x,
      by,
      124,
      () => requestServer(state.serverDraft),
      true,
      38,
      busy,
    );
    buttonField(
      f,
      `${prefix}-server-cancel`,
      tr("取消", "Cancel", "キャンセル"),
      x + 132,
      by,
      88,
      () => {
        state.serverConfirm = false;
        state.serverMsg = "";
        state.serverErr = false;
        refresh();
      },
      false,
      38,
      busy,
    );
  } else {
    buttonField(
      f,
      `${prefix}-server-apply`,
      busy
        ? tr("正在切换…", "Switching…", "切替中…")
        : tr("保存并切换", "Save & switch", "保存して切替"),
      x,
      by,
      124,
      () => requestServer(state.serverDraft),
      true,
      38,
      busy || !changed,
    );
    buttonField(
      f,
      `${prefix}-server-restore`,
      tr("恢复默认", "Restore default", "既定に戻す"),
      x + 132,
      by,
      112,
      restoreDefaultServer,
      false,
      38,
      busy ||
        canonicalBase(appSettings.defaultApiBaseUrl) ===
          canonicalBase(currentServer()),
    );
  }
  return withTitle ? SERVER_FIELD_WITH_TITLE_H : SERVER_FIELD_H;
}

function appearanceHeight(w: number) {
  const inner = w - 32;
  return 46 + languageBlockHeight(inner) + 27 + RHYTHM_BLOCK_H + MODE_H + 16;
}

const MODE_H = 60;
function drawModeSwitch(f: Frame, x: number, y: number, w: number) {
  f.rect(x, y + 5, w, 1, 0, C.line);
  f.text(
    tr("Motmot 实验模式", "Motmot (experimental)", "Motmot 実験モード"),
    x,
    y + 25,
    14,
    C.ink,
    600,
    w - 56,
  );
  f.text(
    tr(
      "关闭后刷新并返回常规界面",
      "Turn off to reload the standard UI",
      "オフにして通常画面を再読み込み",
    ),
    x,
    y + 45,
    12,
    C.muted,
    400,
    w - 56,
  );
  toggleField(f, "motmot-mode", x + w - 46, y + 18, true, () =>
    setMotmotMode(false),
  );
}

function drawAppearance(f: Frame, x: number, y: number, w: number, h: number) {
  cardBase(
    f,
    x,
    y,
    w,
    h,
    tr("界面与动效", "Language & effects", "表示言語とエフェクト"),
  );
  const inner = w - 32;
  let cy = y + 46;
  cy += drawLanguageBlock(f, x + 16, cy, inner);
  f.rect(x + 16, cy + 12, inner, 1, 0, C.line);
  drawRhythmBlock(f, x + 16, cy + 27, inner, "acc");
  drawModeSwitch(f, x + 16, cy + 27 + RHYTHM_BLOCK_H, inner);
}

/** Called when opening the login-page settings modal. */
export function prepareLoginSettings() {
  state.serverDraft = storedServer();
  state.serverConfirm = false;
  state.serverBusy = false;
  state.serverMsg = "";
  state.serverErr = false;
  scrollTo("login-prefs", 0);
}

/** Settings available before login/registration: server, language, rhythm effects. */
export function drawLoginSettings(f: Frame, close: () => void) {
  const { w, h } = f;
  f.rect(0, 0, w, h, 0, "rgba(20,22,20,0.38)");
  const cw = Math.min(520, w - 24);
  const cx = (w - cw) / 2;
  const innerW = cw - 32;
  const headerH = 60;
  const footerPad = 10;
  const langH = languageBlockHeight(innerW);
  const contentH =
    SERVER_FIELD_WITH_TITLE_H + 27 + langH + 27 + RHYTHM_BLOCK_H + MODE_H + 6;
  const topReserve = h < 500 ? 64 : 12;
  const maxCardH = Math.max(140, h - topReserve - 12);
  const cardH = Math.min(headerH + contentH + footerPad, maxCardH);
  let cy = Math.max(topReserve, (h - cardH) / 2);
  if (cy + cardH > h - 8) cy = Math.max(8, h - 8 - cardH);
  const bodyH = Math.max(60, cardH - headerH - footerPad);
  const ctx = f.ctx;
  ctx.save();
  ctx.shadowColor = "rgba(40,30,20,0.24)";
  ctx.shadowBlur = 36;
  ctx.shadowOffsetY = 12;
  f.rect(cx, cy, cw, cardH, 20, C.paper);
  ctx.restore();
  strokeBox(f, cx, cy, cw, cardH, 20, C.line);
  f.text(
    tr("设置", "Settings", "設定"),
    cx + 20,
    cy + 25,
    21,
    C.ink,
    700,
    cw - 86,
  );
  f.text(
    tr(
      "服务器、语言与动效",
      "Server, language & effects",
      "サーバー・言語・エフェクト",
    ),
    cx + 20,
    cy + 45,
    11,
    C.muted,
    400,
    cw - 86,
  );
  const closeX = cx + cw - 34;
  const closeY = cy + 30;
  const closeHover = f.hit(closeX - 20, closeY - 20, 40, 40, close);
  if (closeHover) f.rect(closeX - 18, closeY - 18, 36, 36, 18, C.soft);
  f.icon("M6 6L18 18M18 6L6 18", closeX, closeY, 18, C.ink);
  f.rect(cx + 1, cy + headerH, cw - 2, 1, 0, C.line);
  const bodyX = cx + 16;
  const bodyW = cw - 32;
  f.scroll(
    "login-prefs",
    { x: cx, y: cy + headerH, w: cw, h: bodyH },
    contentH,
    (top) => {
      let y = top;
      y += drawServerFields(f, bodyX, y, bodyW, "login", true);
      f.rect(bodyX, y + 12, bodyW, 1, 0, C.line);
      y += 27;
      y += drawLanguageBlock(f, bodyX, y, bodyW);
      f.rect(bodyX, y + 12, bodyW, 1, 0, C.line);
      y += 27;
      drawRhythmBlock(f, bodyX, y, bodyW, "login");
      drawModeSwitch(f, bodyX, y + RHYTHM_BLOCK_H, bodyW);
    },
  );
}

function clipState(f: Frame, x: number, y: number, w: number, h: number) {
  const clip = f.clip;
  if (!clip) return 2;
  if (y + h <= clip.y || y >= clip.y + clip.h) return 0;
  return y >= clip.y && y + h <= clip.y + clip.h ? 2 : 1;
}

function strokeBox(
  f: Frame,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  color: string,
) {
  const c = f.ctx;
  c.save();
  c.beginPath();
  c.roundRect(x + 0.5, y + 0.5, Math.max(0, w - 1), Math.max(0, h - 1), r);
  c.strokeStyle = color;
  c.lineWidth = 1;
  c.stroke();
  c.restore();
}

function buttonField(
  f: Frame,
  key: string,
  label: string,
  x: number,
  y: number,
  w: number,
  click: () => unknown,
  solid = false,
  h = 38,
  disabled = false,
) {
  const vis = clipState(f, x, y, w, h);
  if (!vis) return;
  if (vis === 2) {
    f.button(key, label, x, y, w, click, solid, h, disabled);
    return;
  }
  f.rect(x, y, w, h, 8, solid ? (disabled ? C.soft : C.accent) : C.paper);
  if (!solid) strokeBox(f, x, y, w, h, 8, BORDER);
  f.text(
    label,
    x + w / 2,
    y + h / 2,
    14,
    disabled ? C.muted : solid ? "#ffffff" : C.ink,
    500,
    w - 16,
    "center",
  );
  if (!disabled) f.hit(x, y, w, h, click);
}

function inputField(
  f: Frame,
  key: string,
  x: number,
  y: number,
  w: number,
  h: number,
  opts: {
    value: string;
    placeholder?: string;
    password?: boolean;
    onChange: (value: string) => void;
    onSubmit?: () => unknown;
  },
) {
  const vis = clipState(f, x, y, w, h);
  if (!vis) return;
  if (vis === 2) {
    f.input(key, x, y, w, h, {
      value: opts.value,
      placeholder: opts.placeholder,
      password: opts.password,
      onChange: opts.onChange,
      onSubmit: opts.onSubmit
        ? () => {
            opts.onSubmit!();
          }
        : undefined,
    });
    return;
  }
  f.rect(x, y, w, h, 8, C.paper);
  strokeBox(f, x, y, w, h, 8, BORDER);
  const shown = opts.password
    ? "•".repeat(Math.min(opts.value.length, 36))
    : opts.value;
  if (shown) f.text(shown, x + 13, y + h / 2, 14, C.ink, 500, w - 26);
  else
    f.text(opts.placeholder || "", x + 13, y + h / 2, 14, C.faint, 400, w - 26);
}

function toggleField(
  f: Frame,
  key: string,
  x: number,
  y: number,
  value: boolean,
  change: (next: boolean) => unknown,
) {
  const w = 46;
  const h = 28;
  const vis = clipState(f, x, y, w, h);
  if (!vis) return;
  if (vis === 2) {
    f.toggle(key, x, y, value, change);
    return;
  }
  f.rect(x, y, w, h, 14, value ? C.accent : BORDER);
  const c = f.ctx;
  c.save();
  c.beginPath();
  c.arc(value ? x + w - 14 : x + 14, y + h / 2, 11, 0, Math.PI * 2);
  c.fillStyle = C.paper;
  c.fill();
  c.restore();
  f.hit(x, y, w, h, () => change(!value));
}

function sliderField(
  f: Frame,
  key: string,
  x: number,
  y: number,
  w: number,
  value: number,
  max: number,
  change: (value: number) => void,
  step: number,
) {
  const h = 30;
  const vis = clipState(f, x, y, w, h);
  if (!vis) return;
  if (vis === 2) {
    f.slider(key, x, y, w, value, max, change, step);
    return;
  }
  const trackW = Math.max(0, w - 20);
  const cy = y + h / 2;
  const ratio = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  f.rect(x + 10, cy - 3, trackW, 6, 3, BORDER);
  if (ratio > 0) {
    f.rect(x + 10, cy - 3, trackW * ratio, 6, 3, C.accent);
  }
  const c = f.ctx;
  c.save();
  c.beginPath();
  c.arc(x + 10 + trackW * ratio, cy, 7, 0, Math.PI * 2);
  c.fillStyle = C.paper;
  c.fill();
  c.strokeStyle = C.accent;
  c.lineWidth = 2.4;
  c.stroke();
  c.restore();
}

function cardBase(
  f: Frame,
  x: number,
  y: number,
  w: number,
  h: number,
  title: string,
  right?: string,
) {
  f.rect(x, y, w, h, 18, C.paper);
  strokeBox(f, x, y, w, h, 18, C.line);
  f.rect(x + 16, y + 13, 4, 17, 2, C.accent);
  const inner = w - 32;
  if (right) {
    const noteMax = Math.min(150, Math.max(64, Math.floor(inner * 0.45)));
    f.text(title, x + 28, y + 22, 15, C.ink, 700, inner - 12 - noteMax);
    f.text(right, x + w - 16, y + 22, 11, C.muted, 400, noteMax, "right");
  } else {
    f.text(title, x + 28, y + 22, 15, C.ink, 700, inner - 12);
  }
}

function drawAvatar(f: Frame, x: number, y: number, size: number) {
  const c = f.ctx;
  const url = user.info.avatar;
  const img = url ? image(url) : null;
  c.save();
  c.beginPath();
  c.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2);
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
    c.fillStyle = C.tint;
    c.fillRect(x, y, size, size);
    c.fillStyle = C.accent;
    c.font = `700 ${Math.round(size * 0.4)}px Arial, sans-serif`;
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillText(
      (user.info.username || "?").slice(0, 1).toUpperCase(),
      x + size / 2,
      y + size / 2 + 1,
    );
  }
  c.restore();
  c.save();
  c.beginPath();
  c.arc(x + size / 2, y + size / 2, size / 2 - 0.5, 0, Math.PI * 2);
  c.strokeStyle = C.line;
  c.lineWidth = 1.5;
  c.stroke();
  c.restore();
}

function drawProfile(
  f: Frame,
  x: number,
  y: number,
  w: number,
  h: number,
  avatar: number,
) {
  cardBase(f, x, y, w, h, tr("个人资料", "Profile", "プロフィール"));
  const inner = w - 32;
  const cy = y + 42;
  drawAvatar(f, x + 16, cy, avatar);
  const tx = x + 16 + avatar + 14;
  const tw = x + w - 16 - tx;
  f.text(user.info.username || "—", tx, cy + avatar * 0.33, 19, C.ink, 700, tw);
  const role =
    user.role === "admin"
      ? tr("管理员", "Admin", "管理者")
      : tr("普通用户", "User", "一般ユーザー");
  f.text(
    tr(
      `账号 ID ${user.info.id} · ${role}`,
      `Account ID ${user.info.id} · ${role}`,
      `アカウント ID ${user.info.id} · ${role}`,
    ),
    tx,
    cy + avatar * 0.67,
    12,
    C.muted,
    400,
    tw,
  );
  const by = cy + avatar + 14;
  if (!state.logoutConfirm) {
    const bw = Math.min(120, Math.floor((inner - 8) / 2));
    buttonField(
      f,
      "acc-avatar",
      state.avatarBusy
        ? tr("上传中…", "Uploading…", "アップロード中…")
        : tr("更换头像", "Change avatar", "アバターを変更"),
      x + 16,
      by,
      bw,
      pickAvatar,
      false,
      38,
      state.avatarBusy,
    );
    buttonField(
      f,
      "acc-logout",
      state.logoutBusy
        ? tr("正在退出…", "Signing out…", "ログアウト中…")
        : tr("退出登录", "Sign out", "ログアウト"),
      x + 16 + bw + 8,
      by,
      bw,
      clickLogout,
      false,
      38,
      state.logoutBusy,
    );
  } else {
    const cw = Math.min(132, Math.floor((inner - 8) * 0.58));
    const cancelW = Math.min(88, Math.max(60, inner - cw - 8));
    buttonField(
      f,
      "acc-logout-confirm",
      state.logoutBusy
        ? tr("正在退出…", "Signing out…", "ログアウト中…")
        : tr("确认退出登录", "Confirm sign out", "ログアウトを確認"),
      x + 16,
      by,
      cw,
      clickLogout,
      true,
      38,
      state.logoutBusy,
    );
    buttonField(
      f,
      "acc-logout-cancel",
      tr("取消", "Cancel", "キャンセル"),
      x + 16 + cw + 8,
      by,
      cancelW,
      () => {
        state.logoutConfirm = false;
        refresh();
      },
      false,
      38,
      state.logoutBusy,
    );
  }
}

function drawPassword(f: Frame, x: number, y: number, w: number, h: number) {
  cardBase(
    f,
    x,
    y,
    w,
    h,
    tr("修改密码", "Change password", "パスワード変更"),
    tr("不保存到本机", "Not saved here", "端末に保存しません"),
  );
  const inner = w - 32;
  let cy = y + 42;
  f.text(
    tr("新密码", "New password", "新しいパスワード"),
    x + 16,
    cy + 8,
    12,
    C.muted,
    500,
    inner,
  );
  inputField(f, "acc-pass1", x + 16, cy + 18, inner, 40, {
    value: state.pass1,
    placeholder: tr(
      "输入新密码",
      "Enter new password",
      "新しいパスワードを入力",
    ),
    password: true,
    onChange: (value) => {
      state.pass1 = value;
      state.passMsg = "";
      state.passErr = false;
    },
  });
  cy += 18 + 40 + 10;
  f.text(
    tr("再次输入", "Confirm password", "もう一度入力"),
    x + 16,
    cy + 8,
    12,
    C.muted,
    500,
    inner,
  );
  inputField(f, "acc-pass2", x + 16, cy + 18, inner, 40, {
    value: state.pass2,
    placeholder: tr(
      "确认新密码",
      "Confirm new password",
      "新しいパスワードを確認",
    ),
    password: true,
    onChange: (value) => {
      state.pass2 = value;
      state.passMsg = "";
      state.passErr = false;
    },
    onSubmit: submitPassword,
  });
  cy += 18 + 40;
  if (state.passMsg) {
    f.text(
      state.passMsg,
      x + 16,
      cy + 12,
      12,
      state.passErr ? DANGER : SUCCESS,
      500,
      inner,
    );
  }
  const buttonW = w < 380 ? inner : Math.min(inner, 176);
  buttonField(
    f,
    "acc-pass-submit",
    state.passBusy
      ? tr("正在更新…", "Updating…", "更新中…")
      : tr("更新密码", "Update password", "パスワードを更新"),
    x + 16,
    cy + 24,
    buttonW,
    submitPassword,
    true,
    40,
    state.passBusy,
  );
}

function drawPlayback(f: Frame, x: number, y: number, w: number, h: number) {
  cardBase(f, x, y, w, h, tr("播放", "Playback", "再生"));
  const inner = w - 32;
  let cy = y + 42;
  f.text(
    tr("音质偏好", "Audio quality", "音質"),
    x + 16,
    cy + 8,
    14,
    C.ink,
    600,
    inner,
  );
  f.text(
    tr(
      "选择最接近的码率，下一首生效",
      "Closest bitrate; next track",
      "次の曲から近いビットレートを適用",
    ),
    x + 16,
    cy + 25,
    12,
    C.muted,
    400,
    inner,
  );
  const segY = cy + 36;
  const segH = 36;
  const options = [
    { value: 128, label: "128k" },
    { value: 256, label: "256k" },
    { value: 0, label: tr("原始", "Original", "オリジナル") },
  ];
  const current = player.siPlayer.data.preferBitrate ?? 0;
  f.rect(x + 16, segY, inner, segH, 12, "#f4f1ea");
  const segPad = 3;
  const segGap = 4;
  const segW =
    (inner - segPad * 2 - segGap * (options.length - 1)) / options.length;
  options.forEach((option, index) => {
    const sx = x + 16 + segPad + index * (segW + segGap);
    const sy = segY + segPad;
    const sw = segW;
    const sh = segH - segPad * 2;
    const active = current === option.value;
    const hover = f.hit(sx, sy, sw, sh, () => setBitrate(option.value));
    if (active) f.rect(sx, sy, sw, sh, 9, C.accent);
    else if (hover) f.rect(sx, sy, sw, sh, 9, "#0000000a");
    f.text(
      option.label,
      sx + sw / 2,
      sy + sh / 2,
      13,
      active ? "#ffffff" : C.ink,
      active ? 700 : 500,
      sw - 8,
      "center",
    );
  });
  cy += 36 + 36 + 14;
  f.text(
    tr("播放音量", "Volume", "音量"),
    x + 16,
    cy + 10,
    14,
    C.ink,
    600,
    inner - 80,
  );
  f.text(
    `${Math.round((player.volume || 0) * 100)}%`,
    x + w - 16,
    cy + 10,
    13,
    C.accent,
    600,
    60,
    "right",
  );
  sliderField(
    f,
    "acc-volume",
    x + 16,
    cy + 20,
    inner,
    player.volume,
    1,
    (value) => {
      player.volume = value;
    },
    0.01,
  );
  cy += 20 + 30 + 14;
  f.text(
    tr("音量归一化", "Loudness normalization", "音量ノーマライズ"),
    x + 16,
    cy + 12,
    14,
    C.ink,
    600,
    inner - 60,
  );
  f.text(
    tr(
      "自动平衡不同歌曲的响度",
      "Even out loudness across tracks",
      "曲ごとの音量差を自動で調整",
    ),
    x + 16,
    cy + 30,
    12,
    C.muted,
    400,
    inner - 60,
  );
  toggleField(
    f,
    "acc-norm",
    x + w - 16 - 46,
    cy + 6,
    player.siPlayer.data.loudnessNormalization !== false,
    setNormalization,
  );
}

function drawNotification(
  f: Frame,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  cardBase(
    f,
    x,
    y,
    w,
    h,
    tr("系统通知", "System notifications", "システム通知"),
  );
  const inner = w - 32;
  const cy = y + 42;
  const supported = ui.notification.browserSupport();
  let desc = tr(
    "切换到后台时显示当前播放歌曲",
    "Show the current track when in the background",
    "バックグラウンド時に再生中の曲を表示",
  );
  if (!supported)
    desc = tr(
      "当前浏览器不支持系统通知",
      "Notifications are not supported in this browser",
      "このブラウザーは通知に対応していません",
    );
  else if (Notification.permission === "denied")
    desc = tr(
      "通知权限已被浏览器阻止",
      "Notifications are blocked by the browser",
      "通知がブラウザーにブロックされています",
    );
  f.text(
    tr(
      "后台播放通知",
      "Background playback notification",
      "バックグラウンド再生通知",
    ),
    x + 16,
    cy + 12,
    14,
    C.ink,
    600,
    inner - 60,
  );
  f.text(desc, x + 16, cy + 30, 12, C.muted, 400, inner - 60);
  toggleField(
    f,
    "acc-notify",
    x + w - 16 - 46,
    cy + 6,
    supported && ui.notification.config.enabled,
    setNotifications,
  );
}

function drawServer(f: Frame, x: number, y: number, w: number, h: number) {
  cardBase(
    f,
    x,
    y,
    w,
    h,
    tr("服务器地址", "Server address", "接続先サーバー"),
    currentServer(),
  );
  drawServerFields(f, x + 16, y + 42, w - 32, "acc");
}

export const settings: Page = (f, b) => {
  ensureHooks();
  const { x, y, w, h } = b;
  if (user.state !== "logged") {
    f.text(
      tr("请先登录", "Please sign in first", "先にログインしてください"),
      x + 24,
      y + 40,
      18,
      C.ink,
      600,
    );
    f.text(
      tr(
        "登录后可以管理账号与播放设置。",
        "Sign in to manage your account and playback settings.",
        "ログインするとアカウントや再生設定を管理できます。",
      ),
      x + 24,
      y + 64,
      13,
      C.muted,
    );
    return;
  }
  if (state.uid !== user.info.id) {
    resetAll();
    state.uid = user.info.id;
  }
  const maxW = 820;
  const cw = Math.min(w, maxW);
  const cx = x + Math.max(0, (w - cw) / 2);
  const headerH = 52;
  const deviceLabel = tr("设备与同步", "Devices", "デバイス");
  f.ctx.font = "600 13px Arial, sans-serif";
  const labelW = Math.ceil(f.ctx.measureText(deviceLabel).width);
  const devW = labelW + 46,
    dx = cx + cw - devW,
    dy = y + 2;
  f.text(
    tr("设置", "Settings", "設定"),
    cx,
    y + 20,
    26,
    C.ink,
    700,
    cw - devW - 8,
  );
  f.text(
    tr(
      "账号、播放与服务器",
      "Account, playback & server",
      "アカウント・再生・サーバー",
    ),
    cx,
    y + 43,
    12,
    C.muted,
    400,
    cw - devW - 8,
  );
  const devHover = f.hit(dx, dy, devW, 36, () => nav("devices"));
  f.rect(dx, dy, devW, 36, 12, devHover ? C.tint : "#f4f1ea");
  f.text(deviceLabel, dx + 12, dy + 18, 13, C.accent, 600);
  f.icon("M4 12H20M13 5L20 12L13 19", dx + devW - 20, dy + 18, 16, C.accent);
  const viewY = y + headerH;
  const viewH = h - headerH;
  const vw = cw - 6;
  const two = cw >= 720;
  const colW = two ? Math.floor((vw - GAP) / 2) : vw;
  const avatar = colW < 300 ? 56 : 64;
  const hProfile = 42 + avatar + 14 + 38 + 16;
  const hPass = 248;
  const hPlay = 250;
  const hNotif = 100;
  const hServer = 184;
  const hAppearance = appearanceHeight(colW);
  const leftH = hProfile + GAP + hPass + GAP + hAppearance;
  const rightH = hPlay + GAP + hNotif + GAP + hServer;
  const total = two ? Math.max(leftH, rightH) + 4 : leftH + GAP + rightH + 4;
  f.scroll("account", { x: cx, y: viewY, w: cw, h: viewH }, total, (top) => {
    if (two) {
      let ly = top;
      drawProfile(f, cx, ly, colW, hProfile, avatar);
      ly += hProfile + GAP;
      drawPassword(f, cx, ly, colW, hPass);
      ly += hPass + GAP;
      drawAppearance(f, cx, ly, colW, hAppearance);
      let ry = top;
      const rx = cx + colW + GAP;
      drawPlayback(f, rx, ry, colW, hPlay);
      ry += hPlay + GAP;
      drawNotification(f, rx, ry, colW, hNotif);
      ry += hNotif + GAP;
      drawServer(f, rx, ry, colW, hServer);
    } else {
      let cy = top;
      drawProfile(f, cx, cy, colW, hProfile, avatar);
      cy += hProfile + GAP;
      drawPassword(f, cx, cy, colW, hPass);
      cy += hPass + GAP;
      drawAppearance(f, cx, cy, colW, hAppearance);
      cy += hAppearance + GAP;
      drawPlayback(f, cx, cy, colW, hPlay);
      cy += hPlay + GAP;
      drawNotification(f, cx, cy, colW, hNotif);
      cy += hNotif + GAP;
      drawServer(f, cx, cy, colW, hServer);
    }
  });
};
