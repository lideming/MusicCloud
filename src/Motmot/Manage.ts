import { Api } from "../API/apidef";
import { api } from "../API/Api";
import { user } from "../API/User";
import { router } from "../Infra/Router";
import { Track } from "../Track/Track";
import { TrackList } from "../Track/TrackList";
import { listIndex } from "../Track/ListIndex";
import { playerCore as player } from "../Player/PlayerCore";
import { library, reloadLists } from "./Library";
import { tr } from "./Locale";
import { regions } from "./Inspector";
import { rowCover } from "./MusicMotion";
import { motion } from './Motion';
import { activateTrack, drawTrackMore, openTrackMenu } from "./TrackActions";
import {
  Box,
  Frame,
  Page,
  colors as C,
  clock,
  nav,
  notify,
  path,
  refresh,
  scrollTo,
} from "./Frame";

/* -------------------------------------------------------------------------- */
/* Icons                                                                      */
/* -------------------------------------------------------------------------- */

const I = {
  back: "M15 5L8 12L15 19",
  up: "M12 19V5M6 11L12 5L18 11",
  down: "M12 5V19M6 13L12 19L18 13",
  trash: "M4 7H20M9 7V4H15V7M7 7L8 20H16L17 7M10 11V16M14 11V16",
  edit: "M4 20L5 15L16 4L20 8L9 15L4 20ZM14 6L18 10",
  image:
    "M4 5H20V19H4ZM4 15L9 11L14 16L17 13L20 16M15.5 9.5A1.2 1.2 0 1 0 15.5 9.6",
  download: "M12 3V15M6 10L12 16L18 10M4 20H20",
  vocals: "M4 7H20M4 11H14M4 15H17M4 19H11",
  comment: "M3 5H21V17H10L5 21V17H3ZM7 9H17M7 13H13",
  copy: "M9 8H20V20H9ZM4 16V4H15V7",
  link: "M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2",
  play: "M7 4L20 12L7 20Z",
  pause: "M7 4H10V20H7ZM14 4H17V20H14Z",
  plus: "M5 12H19M12 5V19",
  listAdd: "M4 6H20M4 12H13M4 18H10M18 11V19M14 15H22",
  list: "M4 7H12M4 12H10M4 17H8M16 16V5L21 4M16 16A3 3 0 1 1 10 16A3 3 0 1 1 16 16",
  music:
    "M9 18V5L20 3V16M9 18A3 3 0 1 1 3 18A3 3 0 1 1 9 18ZM20 16A3 3 0 1 1 14 16A3 3 0 1 1 20 16Z",
  check: "M5 12L10 17L20 7",
  close: "M6 6L18 18M18 6L6 18",
  convert: "M4 7H15M12 4L15 7L12 10M20 17H9M12 14L9 17L12 20",
  clock: "M12 3A9 9 0 1 0 12 21A9 9 0 1 0 12 3M12 7V12L15 14",
};

/* -------------------------------------------------------------------------- */
/* State                                                                      */
/* -------------------------------------------------------------------------- */

type Modal =
  | { type: "tags" }
  | { type: "pick" }
  | { type: "download" }
  | { type: "deleteList"; listId: number; name: string };

type EditState = {
  trackId: number;
  name: string;
  artist: string;
  album: string;
  albumArtist: string;
  dirty: boolean;
};

type DetailState = {
  key: string;
  id: number;
  timeRaw: string;
  track: Track | null;
  status: "idle" | "loading" | "ready" | "error";
  error: string;
  gen: number;
  timeApplied: string;
  memberSearched: string;
};

type ManageState = {
  listId: number;
  list: TrackList | null;
  status: "idle" | "loading" | "ready" | "error";
  error: string;
  loadGen: number;
  draft: { listId: number; name: string; dirty: boolean };
};

const state = {
  epoch: 0,
  lastRouteKey: "",
  busy: new Set<string>(),
  modal: null as Modal | null,
  edit: null as EditState | null,
  detail: {
    key: "",
    id: 0,
    timeRaw: "",
    track: null,
    status: "idle",
    error: "",
    gen: 0,
    timeApplied: "",
    memberSearched: "",
  } as DetailState,
  manage: {
    listId: 0,
    list: null,
    status: "idle",
    error: "",
    loadGen: 0,
    draft: { listId: 0, name: "", dirty: false },
  } as ManageState,
};

function resetDetail() {
  state.detail = {
    key: "",
    id: 0,
    timeRaw: "",
    track: null,
    status: "idle",
    error: "",
    gen: state.detail.gen + 1,
    timeApplied: "",
    memberSearched: "",
  };
  state.edit = null;
}

function resetManage() {
  state.manage = {
    listId: 0,
    list: null,
    status: "idle",
    error: "",
    loadGen: state.manage.loadGen + 1,
    draft: { listId: 0, name: "", dirty: false },
  };
}

function resetAll() {
  state.epoch++;
  state.busy.clear();
  state.modal = null;
  state.edit = null;
  state.lastRouteKey = "";
  resetDetail();
  resetManage();
}

/* -------------------------------------------------------------------------- */
/* Setup, subscriptions and routing state cleanup                             */
/* -------------------------------------------------------------------------- */

let setupDone = false;

export function setup() {
  if (setupDone) return;
  setupDone = true;

  user.onSwitchedUser.add(() => {
    resetAll();
    refresh();
  });

  api.onTrackInfoChanged.add((t) => {
    const d = state.detail;
    if (d.track && d.track.id === t.id) {
      try {
        if (d.track.infoObj !== t) d.track.updateFromApiTrack(t);
      } catch {
        /* ignore duplicate / stale instance */
      }
    }
    if (
      state.modal &&
      state.modal.type === "tags" &&
      state.edit &&
      !state.edit.dirty &&
      state.edit.trackId === t.id
    ) {
      fillEditFromApi(t);
    }
    refresh();
  });

  api.onTrackDeleted.add((t) => {
    if (state.detail.track && state.detail.track.id === t.id) {
      state.detail.track = null;
      state.detail.status = "error";
      state.detail.error = tr(
        "歌曲已被删除",
        "Track deleted",
        "曲が削除されました",
      );
      if (state.modal) state.modal = null;
      refresh();
    }
  });

  router.onNavCompleted.add((arg) => {
    routeChanged(arg.path);
  });

  // Let the focused Motmot control handle editing before blocking app shortcuts.
  window.addEventListener("keydown", (e) => {
    if (!state.modal) return;
    e.stopImmediatePropagation();
    if (e.key === "Escape" && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      state.modal = null;
      refresh();
    }
  });
}

function manageIdFromPath(p: string[]): number {
  if (p[0] !== "manage" || !p[1]) return 0;
  const n = Number(p[1]);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

function routeChanged(p: string[]): void {
  const key = p.join("/");
  if (key === state.lastRouteKey) return;
  state.lastRouteKey = key;
  state.modal = null;

  if (p[0] !== "details") {
    if (
      state.detail.key ||
      state.detail.track ||
      state.detail.status !== "idle"
    ) {
      resetDetail();
    }
  }
  if (p[0] !== "manage") {
    if (
      state.manage.listId ||
      state.manage.list ||
      state.manage.status !== "idle"
    ) {
      resetManage();
    }
  } else if (manageIdFromPath(p) !== state.manage.listId) {
    resetManage();
  }
}

/* -------------------------------------------------------------------------- */
/* Generic helpers                                                            */
/* -------------------------------------------------------------------------- */

function errorText(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e ?? "");
  const msg = raw || "unknown";
  switch (msg) {
    case "no_login":
    case "check_failed":
      return tr(
        "登录状态已失效，请重新登录",
        "Please sign in again",
        "再度ログインしてください",
      );
    case "list_not_found":
      return tr(
        "歌单不存在或无权访问",
        "Playlist unavailable",
        "プレイリストを利用できません",
      );
    case "list_changed":
      return tr(
        "歌单已被其他设备修改，请重试",
        "Playlist changed elsewhere. Try again.",
        "別の端末で変更されました。再試行してください",
      );
    case "track_not_found":
      return tr(
        "歌曲不存在或无权访问",
        "Track unavailable",
        "曲を利用できません",
      );
    case "track_changed":
      return tr(
        "歌曲信息已被其他设备修改，请重试",
        "Track changed elsewhere. Try again.",
        "別の端末で変更されました。再試行してください",
      );
    case "permission_denied":
      return tr("没有权限执行此操作", "Permission denied", "権限がありません");
    case "bad_request":
      return tr("请求参数不正确", "Invalid request", "リクエストが不正です");
    case "no_profile":
    case "profile_not_found":
      return tr(
        "没有可用的转换配置",
        "No conversion profile available",
        "変換プロファイルがありません",
      );
    case "copy_failed":
      return tr(
        "复制失败，请手动复制",
        "Copy failed. Copy manually.",
        "コピーに失敗しました。手動でコピーしてください",
      );
    case "list_not_ready":
      return tr(
        "歌单数据尚未加载完成",
        "Playlist not ready",
        "プレイリストの準備中です",
      );
    case "bad_response":
      return tr(
        "服务器返回异常",
        "Unexpected server response",
        "サーバーの応答が不正です",
      );
  }
  if (msg.indexOf("HTTP status ") === 0) {
    return tr(
      `请求失败（${msg.slice(12)}）`,
      `Request failed (${msg.slice(12)})`,
      `リクエストに失敗しました（${msg.slice(12)}）`,
    );
  }
  return tr(
    `操作失败：${msg}`,
    `Action failed: ${msg}`,
    `操作に失敗しました：${msg}`,
  );
}

function guarded(key: string, fn: () => Promise<void>) {
  if (state.busy.has(key)) return;
  const ep = state.epoch;
  state.busy.add(key);
  refresh();
  void (async () => {
    try {
      await fn();
    } catch (e) {
      if (ep === state.epoch) notify(errorText(e));
    } finally {
      if (ep === state.epoch) {
        state.busy.delete(key);
        refresh();
      }
    }
  })();
}

function formatSize(bytes?: number | null): string {
  if (bytes === undefined || bytes === null) return "";
  if (!isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index++;
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
}

function cleanName(value: string | undefined): string {
  const s = String(value || "")
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_")
    .replace(/\s+/g, " ")
    .trim();
  return s || tr("未命名", "Untitled", "無題");
}

function triggerDownload(url: string, filename: string) {
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.style.cssText =
    "position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;";
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    try {
      a.remove();
    } catch {
      /* ignore */
    }
  }, 100);
}

async function copyText(text: string) {
  let ok = false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      ok = true;
    }
  } catch {
    ok = false;
  }
  if (!ok) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0;";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    ta.remove();
  }
  if (!ok) throw new Error("copy_failed");
}

/* -------------------------------------------------------------------------- */
/* List model helpers                                                         */
/* -------------------------------------------------------------------------- */

function canManageList(list: TrackList | null | undefined): boolean {
  return !!(
    list &&
    list.info &&
    user.state === "logged" &&
    list.info.owner === user.info.id
  );
}

function listLock(listId: number): string {
  return `list:${listId}`;
}

function listBusy(listId: number): boolean {
  return state.busy.has(listLock(listId));
}

function syncLibraryFromList(list: TrackList) {
  if (!list.info) return;
  const item = library.lists.find((l) => l.id === list.info!.id);
  if (item) {
    item.name = list.info.name || item.name;
    item.visibility = list.info.visibility ?? item.visibility;
  }
}

function updateLibraryEntry(id: number, patch: Partial<Api.TrackListInfo>) {
  const item = library.lists.find((l) => l.id === id);
  if (item) Object.assign(item, patch);
}

async function reloadListsSafe(ep: number) {
  try {
    await reloadLists();
  } catch (e) {
    console.warn("[Manage] reloadLists failed", e);
    return false;
  }
  return ep === state.epoch;
}

async function putListChanges(
  list: TrackList,
  changes: { name?: string; visibility?: number; trackids?: number[] },
) {
  const info = list.info;
  if (!info || typeof info.version !== "number") {
    throw new Error("list_not_ready");
  }
  const obj: Api.TrackListPut = {
    id: info.id,
    owner: info.owner,
    name: changes.name !== undefined ? changes.name : info.name || "",
    visibility:
      changes.visibility !== undefined ? changes.visibility : info.visibility,
    version: info.version,
    trackids:
      changes.trackids !== undefined
        ? changes.trackids
        : list.tracks.map((t) => t.id),
  };
  await api.put({ path: `lists/${info.id}`, obj });
  return {
    name: obj.name,
    visibility: obj.visibility ?? info.visibility,
    version: info.version + 1,
  };
}

function applyListMeta(
  list: TrackList,
  meta: { name: string; visibility: number; version: number },
) {
  if (!list.info) return;
  list.info.name = meta.name;
  list.info.visibility = meta.visibility;
  list.info.version = meta.version;
}

function applyTrackOrder(list: TrackList, ids: number[]) {
  const byId = new Map<number, Track>();
  for (const t of list.tracks) byId.set(t.id, t);
  const next: Track[] = [];
  const used = new Set<number>();
  for (const id of ids) {
    const t = byId.get(id);
    if (t && !used.has(id)) {
      next.push(t);
      used.add(id);
    }
  }
  for (const t of list.tracks) {
    if (!used.has(t.id)) next.push(t);
  }
  list.tracks.splice(0, list.tracks.length, ...next);
  list.tracksSuffled = null;
  list.tracks.forEach((t, i) => {
    if (t._bind && t._bind.list === list) {
      t._bind.position = i;
    } else if (!t._bind) {
      t._bind = { list, position: i };
    }
  });
}

function applyRemoveTrack(list: TrackList, trackId: number) {
  const idx = list.tracks.findIndex((t) => t.id === trackId);
  if (idx < 0) return;
  const removed = list.tracks.splice(idx, 1)[0];
  if (removed && removed._bind && removed._bind.list === list) {
    removed._bind = undefined;
  }
  if (list.tracksSuffled && removed) {
    const si = list.tracksSuffled.indexOf(removed);
    if (si >= 0) list.tracksSuffled.splice(si, 1);
  }
  list.tracks.forEach((t, i) => {
    if (t._bind && t._bind.list === list) {
      t._bind.position = i;
    } else if (!t._bind) {
      t._bind = { list, position: i };
    }
  });
}

function appendTrackToList(list: TrackList, apiTrack: Api.Track) {
  if (list.tracks.some((t) => t.id === apiTrack.id)) return;
  const cloned: Api.Track = { ...apiTrack };
  const t = new Track({
    infoObj: cloned,
    _bind: { list, position: list.tracks.length },
  });
  list.tracks.push(t);
  if (list.tracksSuffled) list.tracksSuffled.push(t);
}

async function handleListError(list: TrackList | null, e: unknown, ep: number) {
  if (ep !== state.epoch) return;
  const msg = e instanceof Error ? e.message : String(e);
  if (msg === "list_changed") {
    if (list) {
      try {
        await list.fetch(true);
      } catch {
        /* ignore */
      }
      if (ep !== state.epoch) return;
      syncLibraryFromList(list);
    }
    notify(
      tr(
        "歌单已在其他设备修改，已重新载入，请重试",
        "Playlist changed elsewhere. Reloaded; try again.",
        "別の端末で変更されたため再読み込みしました。再試行してください",
      ),
    );
  } else if (msg === "list_not_found") {
    notify(
      tr(
        "歌单不存在或已被移除",
        "Playlist no longer exists",
        "プレイリストは削除されました",
      ),
    );
    try {
      await reloadLists();
    } catch {
      /* ignore */
    }
  } else {
    notify(errorText(e));
  }
}

/* -------------------------------------------------------------------------- */
/* Manage actions                                                             */
/* -------------------------------------------------------------------------- */

function ensureManageList(id: number) {
  const m = state.manage;
  if (m.listId === id && m.list) return;
  const ep = state.epoch;
  const gen = ++m.loadGen;
  m.listId = id;
  m.status = "loading";
  m.error = "";
  m.draft = { listId: id, name: "", dirty: false };
  let list: TrackList;
  try {
    list = listIndex.getList(id);
  } catch (e) {
    m.status = "error";
    m.error = errorText(e);
    m.list = null;
    return;
  }
  m.list = list;
  scrollTo(`manage:tracks:${id}`, 0);
  list.fetch().then(
    () => {
      if (
        ep !== state.epoch ||
        state.manage.loadGen !== gen ||
        state.manage.listId !== id
      ) {
        return;
      }
      state.manage.status = "ready";
      syncManageDraft(list);
      refresh();
    },
    (e) => {
      if (
        ep !== state.epoch ||
        state.manage.loadGen !== gen ||
        state.manage.listId !== id
      ) {
        return;
      }
      state.manage.status = "error";
      state.manage.error = errorText(e);
      refresh();
    },
  );
}

function retryManage(id: number) {
  const m = state.manage;
  const list = m.list;
  if (state.busy.has("manage-retry") || !list) return;
  guarded("manage-retry", async () => {
    const ep = state.epoch;
    const gen = m.loadGen;
    m.status = "loading";
    m.error = "";
    try {
      await list.fetch(true);
    } catch (e) {
      if (ep !== state.epoch || m.loadGen !== gen) return;
      m.status = "error";
      m.error = errorText(e);
      return;
    }
    if (ep !== state.epoch || m.loadGen !== gen || m.listId !== id) return;
    m.status = "ready";
    syncManageDraft(list);
  });
}

function syncManageDraft(list: TrackList) {
  if (!list.info) return;
  const name = list.info.name || "";
  const d = state.manage.draft;
  if (d.listId !== list.info.id || !d.dirty) {
    state.manage.draft = { listId: list.info.id, name, dirty: false };
  }
}

function saveManageName(list: TrackList) {
  if (!list.info) return;
  if (listBusy(list.info.id)) return;
  if (!canManageList(list)) {
    notify(
      tr(
        "仅歌单所有者可修改名称",
        "Only the owner can rename this playlist",
        "オーナーのみ名前を変更できます",
      ),
    );
    return;
  }
  const d = state.manage.draft;
  const name = d.name.trim();
  if (!name) {
    notify(
      tr(
        "歌单名称不能为空",
        "Playlist name cannot be empty",
        "プレイリスト名を入力してください",
      ),
    );
    return;
  }
  if (name === (list.info.name || "")) {
    d.name = list.info.name || "";
    d.dirty = false;
    refresh();
    return;
  }
  const id = list.info.id;
  guarded(listLock(id), async () => {
    const ep = state.epoch;
    try {
      const meta = await putListChanges(list, { name });
      if (ep !== state.epoch) return;
      applyListMeta(list, meta);
      updateLibraryEntry(id, { name });
      if (state.manage.draft.listId === id) {
        state.manage.draft.name = name;
        state.manage.draft.dirty = false;
      }
      await reloadListsSafe(ep);
      if (ep !== state.epoch) return;
      notify(
        tr(
          "歌单名称已保存",
          "Playlist name saved",
          "プレイリスト名を保存しました",
        ),
      );
    } catch (e) {
      await handleListError(list, e, ep);
    }
  });
}

function setListVisibility(list: TrackList, visibility: number) {
  if (!list.info) return;
  if (listBusy(list.info.id)) return;
  if (!canManageList(list)) {
    notify(
      tr(
        "仅歌单所有者可修改可见性",
        "Only the owner can change visibility",
        "オーナーのみ公開設定を変更できます",
      ),
    );
    return;
  }
  if ((list.info.visibility ?? 0) === visibility) return;
  const id = list.info.id;
  guarded(listLock(id), async () => {
    const ep = state.epoch;
    try {
      const meta = await putListChanges(list, { visibility });
      if (ep !== state.epoch) return;
      applyListMeta(list, meta);
      updateLibraryEntry(id, { visibility });
      await reloadListsSafe(ep);
      if (ep !== state.epoch) return;
      notify(
        visibility === 1
          ? tr(
              "歌单已设为公开",
              "Playlist is now public",
              "プレイリストを公開しました",
            )
          : tr(
              "歌单已设为私有",
              "Playlist is now private",
              "プレイリストを非公開にしました",
            ),
      );
    } catch (e) {
      await handleListError(list, e, ep);
    }
  });
}

function createPlaylist() {
  if (user.state !== "logged") {
    notify(tr("请先登录", "Please sign in first", "先にログインしてください"));
    return;
  }
  guarded("create-list", async () => {
    const ep = state.epoch;
    const names = new Set(library.lists.map((l) => l.name));
    let name = tr("新歌单", "New playlist", "新しいプレイリスト");
    let n = 2;
    while (names.has(name)) {
      name = tr(`新歌单 ${n}`, `New playlist ${n}`, `新しいプレイリスト ${n}`);
      n++;
    }
    const created = await api.post<Api.TrackListInfo>({
      path: "users/me/lists/new",
      obj: { id: 0, name, visibility: 0, trackids: [] },
    });
    if (ep !== state.epoch) return;
    if (!created || typeof created.id !== "number" || !(created.id > 0)) {
      throw new Error("bad_response");
    }
    try {
      await reloadLists();
    } catch (e) {
      console.warn("[Manage] reloadLists after create failed", e);
    }
    if (ep !== state.epoch) return;
    if (!library.lists.some((l) => l.id === created.id)) {
      library.lists.push({
        ...created,
        owner: created.owner ?? user.info.id,
        ownerName: created.ownerName ?? user.info.username,
        name: created.name || name,
        visibility: created.visibility ?? 0,
      });
    }
    if (listIndex.loadedList[created.id]) {
      delete listIndex.loadedList[created.id];
    }
    notify(
      tr(
        `已创建歌单《${library.lists.find((l) => l.id === created.id)?.name || name}》`,
        `Created playlist “${library.lists.find((l) => l.id === created.id)?.name || name}”`,
        `プレイリスト「${library.lists.find((l) => l.id === created.id)?.name || name}」を作成しました`,
      ),
    );
    nav("manage", created.id);
  });
}

function deleteManagedList(modal: { listId: number; name: string }) {
  const id = modal.listId;
  if (listBusy(id)) return;
  guarded(listLock(id), async () => {
    const ep = state.epoch;
    try {
      await api.delete({ path: `users/me/lists/${id}` });
      if (ep !== state.epoch) return;
      delete listIndex.loadedList[id];
      if (library.current && library.current.id === id) {
        library.current = null;
      }
      library.lists = library.lists.filter((l) => l.id !== id);
      if (state.manage.listId === id) resetManage();
      state.modal = null;
      try {
        await reloadLists();
      } catch (e) {
        console.warn("[Manage] reloadLists after delete failed", e);
      }
      if (ep !== state.epoch) return;
      notify(
        tr(
          `已移除歌单《${modal.name || tr("未命名歌单", "Untitled playlist", "無題のプレイリスト")}》`,
          `Removed playlist “${modal.name || tr("未命名歌单", "Untitled playlist", "無題のプレイリスト")}”`,
          `プレイリスト「${modal.name || tr("未命名歌单", "Untitled playlist", "無題のプレイリスト")}」を削除しました`,
        ),
      );
      nav("manage");
    } catch (e) {
      if (ep !== state.epoch) return;
      const msg = e instanceof Error ? e.message : String(e);
      if (msg === "list_not_found") {
        state.modal = null;
        library.lists = library.lists.filter((l) => l.id !== id);
        resetManage();
        try {
          await reloadLists();
        } catch {
          /* ignore */
        }
        if (ep !== state.epoch) return;
        notify(
          tr(
            "歌单不存在或已被移除",
            "Playlist no longer exists",
            "プレイリストは削除されました",
          ),
        );
        nav("manage");
        return;
      }
      notify(errorText(e));
    }
  });
}

function moveTrackInList(list: TrackList, trackId: number, delta: number) {
  if (!list.info) return;
  if (listBusy(list.info.id)) return;
  if (!canManageList(list)) {
    notify(
      tr(
        "仅歌单所有者可调整歌曲顺序",
        "Only the owner can reorder tracks",
        "オーナーのみ曲順を変更できます",
      ),
    );
    return;
  }
  const idx = list.tracks.findIndex((t) => t.id === trackId);
  const j = idx + delta;
  if (idx < 0 || j < 0 || j >= list.tracks.length) return;
  const ids = list.tracks.map((t) => t.id);
  const tmp = ids[idx];
  ids[idx] = ids[j];
  ids[j] = tmp;
  guarded(listLock(list.info.id), async () => {
    const ep = state.epoch;
    try {
      const meta = await putListChanges(list, { trackids: ids });
      if (ep !== state.epoch) return;
      applyListMeta(list, meta);
      applyTrackOrder(list, ids);
      notify(tr("已调整歌曲顺序", "Track order updated", "曲順を更新しました"));
    } catch (e) {
      await handleListError(list, e, ep);
    }
  });
}

function removeTrackFromList(list: TrackList, trackId: number) {
  if (!list.info) return;
  if (listBusy(list.info.id)) return;
  if (!canManageList(list)) {
    notify(
      tr(
        "仅歌单所有者可移除歌曲",
        "Only the owner can remove tracks",
        "オーナーのみ曲を削除できます",
      ),
    );
    return;
  }
  const idx = list.tracks.findIndex((t) => t.id === trackId);
  if (idx < 0) return;
  const ids = list.tracks.filter((_, i) => i !== idx).map((t) => t.id);
  guarded(listLock(list.info.id), async () => {
    const ep = state.epoch;
    try {
      const meta = await putListChanges(list, { trackids: ids });
      if (ep !== state.epoch) return;
      applyListMeta(list, meta);
      applyRemoveTrack(list, trackId);
      notify(
        tr(
          "已从歌单移除歌曲",
          "Removed from playlist",
          "プレイリストから削除しました",
        ),
      );
    } catch (e) {
      await handleListError(list, e, ep);
    }
  });
}

function reorderPlaylists(index: number, delta: number) {
  if (state.busy.has("reorder-lists")) return;
  const lists = library.lists;
  const j = index + delta;
  if (j < 0 || j >= lists.length) return;
  const ids = lists.map((l) => l.id);
  const tmp = ids[index];
  ids[index] = ids[j];
  ids[j] = tmp;
  const ordered = lists.slice();
  const tmpItem = ordered[index];
  ordered[index] = ordered[j];
  ordered[j] = tmpItem;
  guarded("reorder-lists", async () => {
    const ep = state.epoch;
    try {
      await user.setListids(ids);
    } catch (e) {
      if (ep === state.epoch) notify(errorText(e));
      return;
    }
    if (ep !== state.epoch) return;
    let reloaded = false;
    try {
      await reloadLists();
      reloaded = true;
    } catch (e) {
      console.warn("[Manage] reloadLists after reorder failed", e);
    }
    if (ep !== state.epoch) return;
    if (!reloaded) library.lists = ordered;
    notify(
      tr(
        "歌单顺序已更新",
        "Playlist order updated",
        "プレイリストの順序を更新しました",
      ),
    );
  });
}

/* -------------------------------------------------------------------------- */
/* Detail model helpers                                                       */
/* -------------------------------------------------------------------------- */

function resolveMember(
  trackId: number,
): { list: TrackList; track: Track } | null {
  const candidates: { list: TrackList; track: Track }[] = [];
  const seen = new Set<TrackList>();
  const push = (list?: TrackList | null) => {
    if (!list || seen.has(list)) return;
    if (!list.info || !(list.info.id > 0)) return;
    if (listIndex.loadedList[list.info.id] !== list) return;
    seen.add(list);
    const t = list.tracks.find((x) => x.id === trackId);
    if (t) candidates.push({ list, track: t });
  };
  const bindList = player.track?._bind?.list;
  if (bindList) push(bindList);
  push(library.current);
  const map = listIndex.loadedList;
  for (const k of Object.keys(map)) push(map[Number(k)]);
  if (!candidates.length) return null;
  const owned = candidates.find(
    (c) =>
      user.state === "logged" &&
      c.list.info &&
      c.list.info.owner === user.info.id,
  );
  return owned || candidates[0];
}

function findTrackFor(id: number): Track | null {
  const member = resolveMember(id);
  if (member) return member.track;
  if (library.selected && library.selected.id === id) {
    return library.selected;
  }
  return null;
}

function currentDetailTrack(): Track | null {
  const d = state.detail;
  if (d.status !== "ready" || !d.track) return null;
  const member = resolveMember(d.track.id);
  if (member && member.track.id === d.track.id) return member.track;
  return d.track;
}

function startDetailLoad(d: DetailState) {
  if (d.id <= 0) return;
  if (d.status !== "idle") return;
  d.status = "loading";
  d.error = "";
  const gen = d.gen;
  const ep = state.epoch;
  const key = d.key;
  const id = d.id;
  api.getTrack(id).then(
    (apiTrack) => {
      if (
        ep !== state.epoch ||
        state.detail.key !== key ||
        state.detail.gen !== gen
      ) {
        return;
      }
      const member = resolveMember(id);
      d.track = member ? member.track : new Track({ infoObj: apiTrack });
      d.status = "ready";
      refresh();
    },
    (e) => {
      if (
        ep !== state.epoch ||
        state.detail.key !== key ||
        state.detail.gen !== gen
      ) {
        return;
      }
      d.status = "error";
      d.error = errorText(e);
      refresh();
    },
  );
}

function retryDetail(id: number) {
  const d = state.detail;
  if (!d || d.id !== id || d.status === "loading") return;
  const member = findTrackFor(id);
  if (member) {
    d.track = member;
    d.status = "ready";
    d.error = "";
    refresh();
    return;
  }
  d.gen++;
  d.track = null;
  d.status = "idle";
  d.error = "";
  refresh();
  startDetailLoad(d);
}

function ensureMemberSearch(d: DetailState, track: Track) {
  if (d.memberSearched === d.key) return;
  d.memberSearched = d.key;
  if (user.state !== "logged") return;
  const owned = library.lists.filter((l) => l.owner === user.info.id);
  if (!owned.length) return;
  const ep = state.epoch;
  const key = d.key;
  const id = track.id;
  const subset = owned.slice(0, 12);
  const tasks = subset.map((info) => {
    try {
      const list = listIndex.getList(info.id);
      return list.fetch().then(
        () => (list.tracks.some((t) => t.id === id) ? list : null),
        () => null,
      );
    } catch {
      return Promise.resolve(null);
    }
  });
  Promise.all(tasks).then((results) => {
    if (ep !== state.epoch || state.detail.key !== key) return;
    const found = results.filter((x): x is TrackList => !!x)[0];
    if (!found) return;
    if (state.detail.track && state.detail.track.id === id) {
      if (state.detail.track.infoObj !== findTrackFor(id)?.infoObj) {
        refresh();
      } else {
        refresh();
      }
    } else if (state.detail.status === "ready") {
      refresh();
    }
  });
}

function maybeApplyTime(track: Track, d: DetailState) {
  const raw = d.timeRaw;
  if (!raw) return;
  const sec = Number(raw);
  if (!isFinite(sec) || sec <= 0) return;
  const ep = state.epoch;
  const key = d.key;
  void (async () => {
    try {
      if (player.track && player.track.id === track.id) {
        player.currentTime = sec;
        return;
      }
      await player.setTrack(track, false);
      if (ep !== state.epoch || state.detail.key !== key) return;
      if (!player.track || player.track.id !== track.id) return;
      await player.ensureLoaded();
      if (ep !== state.epoch || state.detail.key !== key) return;
      if (!player.track || player.track.id !== track.id) return;
      const dur = player.duration;
      if (!dur || !isFinite(dur) || sec < dur) {
        player.currentTime = sec;
      }
    } catch {
      /* seeking deep links must never break details */
    }
  })();
}

/* -------------------------------------------------------------------------- */
/* Detail actions                                                             */
/* -------------------------------------------------------------------------- */

function fillEditFromApi(t: Api.Track) {
  if (!state.edit) return;
  state.edit.name = t.name || "";
  state.edit.artist = t.artist || "";
  state.edit.album = t.album || "";
  state.edit.albumArtist = t.albumArtist || "";
  state.edit.dirty = false;
}

function openTagEditor() {
  const track = currentDetailTrack();
  if (!track) return;
  if (!track.canEdit) {
    notify(
      tr(
        "没有权限编辑这首歌曲",
        "You can't edit this track",
        "この曲を編集できません",
      ),
    );
    return;
  }
  state.edit = {
    trackId: track.id,
    name: track.name || "",
    artist: track.artist || "",
    album: track.album || "",
    albumArtist: track.albumArtist || "",
    dirty: false,
  };
  state.modal = { type: "tags" };
}

function saveEdit() {
  if (!state.modal || state.modal.type !== "tags") return;
  const edit = state.edit;
  if (!edit) return;
  if (state.busy.has(`edit:${edit.trackId}`)) return;
  const track = currentDetailTrack();
  if (!track || track.id !== edit.trackId) {
    notify(
      tr(
        "歌曲状态已变化，请关闭后重试",
        "Track state changed. Close and try again.",
        "曲の状態が変わりました。閉じて再試行してください",
      ),
    );
    return;
  }
  if (!track.canEdit) {
    notify(
      tr(
        "没有权限编辑这首歌曲",
        "You can't edit this track",
        "この曲を編集できません",
      ),
    );
    return;
  }
  const name = edit.name.trim();
  const artist = edit.artist.trim();
  const album = edit.album.trim();
  const albumArtist = edit.albumArtist.trim();
  if (!name) {
    notify(
      tr(
        "歌名不能为空",
        "Track title cannot be empty",
        "曲名を入力してください",
      ),
    );
    return;
  }
  if (
    name === (track.name || "") &&
    artist === (track.artist || "") &&
    album === (track.album || "") &&
    albumArtist === (track.albumArtist || "")
  ) {
    edit.dirty = false;
    state.modal = null;
    refresh();
    return;
  }
  const payload: Partial<Api.Track> = {
    id: track.id,
    name,
    artist,
    album,
    albumArtist,
    version: track.infoObj ? track.infoObj.version : undefined,
  };
  guarded(`edit:${track.id}`, async () => {
    const ep = state.epoch;
    try {
      const resp: Api.Track = await api.put({
        path: `tracks/${track.id}`,
        obj: payload,
      });
      if (ep !== state.epoch) return;
      if (resp && (resp as any).error) {
        throw new Error((resp as any).error);
      }
      if (!resp || resp.id !== track.id) throw new Error("bad_response");
      track.updateFromApiTrack(resp);
      api.onTrackInfoChanged.invoke(resp);
      if (ep !== state.epoch) return;
      if (state.edit && state.edit.trackId === track.id) {
        state.edit.dirty = false;
      }
      state.modal = null;
      notify(tr("歌曲信息已保存", "Track info saved", "曲情報を保存しました"));
    } catch (e) {
      if (ep !== state.epoch) return;
      const msg = e instanceof Error ? e.message : String(e);
      if (msg === "track_changed") {
        try {
          const latest = await api.getTrack(track.id);
          if (ep !== state.epoch) return;
          track.updateFromApiTrack(latest);
          api.onTrackInfoChanged.invoke(latest);
          if (state.edit && state.edit.trackId === track.id) {
            fillEditFromApi(latest);
          }
          notify(
            tr(
              "歌曲信息已在其他设备修改，已重新载入",
              "Track changed elsewhere. Reloaded.",
              "別端末で変更されたため再読み込みしました",
            ),
          );
        } catch (e2) {
          if (ep === state.epoch) notify(errorText(e2));
        }
      } else {
        notify(errorText(e));
      }
    }
  });
}

function chooseCover(track: Track) {
  if (!track.canEdit) {
    notify(
      tr(
        "没有权限更换封面",
        "You can't change this cover",
        "カバーを変更できません",
      ),
    );
    return;
  }
  const key = `cover:${track.id}`;
  if (state.busy.has(key)) return;
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/jpeg,image/png,image/webp";
  input.style.cssText =
    "position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;";
  document.body.appendChild(input);
  let done = false;
  const cleanup = () => {
    if (done) return;
    done = true;
    try {
      input.remove();
    } catch {
      /* ignore */
    }
  };
  input.onchange = () => {
    const file = input.files && input.files[0];
    cleanup();
    if (!file) return;
    if (file.type && file.type.indexOf("image/") !== 0) {
      notify(
        tr(
          "请选择图片文件",
          "Please choose an image file",
          "画像ファイルを選択してください",
        ),
      );
      return;
    }
    const ep = state.epoch;
    const id = track.id;
    guarded(key, async () => {
      try {
        const buf = await file.arrayBuffer();
        if (ep !== state.epoch) return;
        const resp: Api.Track = await api.put({
          path: `tracks/${id}/picture`,
          mode: "raw",
          obj: buf,
        });
        if (ep !== state.epoch) return;
        if (!resp || resp.id !== id) throw new Error("bad_response");
        const cur = currentDetailTrack();
        if (cur && cur.id === id) cur.updateFromApiTrack(resp);
        api.onTrackInfoChanged.invoke(resp);
        notify(tr("封面已更新", "Cover updated", "カバーを更新しました"));
      } catch (e) {
        if (ep === state.epoch) notify(errorText(e));
      }
    });
  };
  input.addEventListener("cancel", cleanup);
  input.click();
  setTimeout(() => {
    if (!done && (!input.files || !input.files.length)) cleanup();
  }, 120000);
}

function addTrackToPlaylist(targetId: number) {
  const source = currentDetailTrack();
  if (!source) return;
  if (user.state !== "logged") {
    notify(tr("请先登录", "Please sign in first", "先にログインしてください"));
    return;
  }
  if (listBusy(targetId)) return;
  let list: TrackList | null = null;
  guarded(listLock(targetId), async () => {
    const ep = state.epoch;
    try {
      const libInfo = library.lists.find((l) => l.id === targetId);
      if (!libInfo || libInfo.owner !== user.info.id) {
        notify(
          tr(
            "只能添加到自己的歌单",
            "You can only add to your own playlists",
            "自分のプレイリストにのみ追加できます",
          ),
        );
        return;
      }
      list = listIndex.getList(targetId);
      await list.fetch(true);
      if (ep !== state.epoch) return;
      if (!list.info || list.info.owner !== user.info.id) {
        throw new Error("permission_denied");
      }
      if (list.tracks.some((t) => t.id === source.id)) {
        state.modal = null;
        notify(
          tr(
            `《${libInfo.name}》已包含这首歌`,
            `“${libInfo.name}” already contains this track`,
            `「${libInfo.name}」には既にこの曲が含まれています`,
          ),
        );
        return;
      }
      const ids = list.tracks.map((t) => t.id);
      ids.push(source.id);
      const meta = await putListChanges(list, { trackids: ids });
      if (ep !== state.epoch) return;
      applyListMeta(list, meta);
      appendTrackToList(list, source.toApiTrack());
      if (ep !== state.epoch) return;
      state.modal = null;
      notify(
        tr(
          `已添加到《${meta.name}》`,
          `Added to “${meta.name}”`,
          `「${meta.name}」に追加しました`,
        ),
      );
    } catch (e) {
      await handleListError(list, e, ep);
    }
  });
}

function toggleTrackVisibility(track: Track) {
  if (!track.canEdit) {
    notify(
      tr(
        "没有权限修改歌曲可见性",
        "You can't change track visibility",
        "曲の公開設定を変更できません",
      ),
    );
    return;
  }
  const key = `vis:${track.id}`;
  if (state.busy.has(key)) return;
  const next = (track.visibility ?? 0) === 1 ? 0 : 1;
  guarded(key, async () => {
    const ep = state.epoch;
    try {
      await api.post({
        path: "tracks/visibility",
        obj: { trackids: [track.id], visibility: next },
      });
      if (ep !== state.epoch) return;
      const info: Api.Track = { ...track.toApiTrack(), visibility: next };
      track.updateFromApiTrack(info);
      api.onTrackInfoChanged.invoke(info);
      notify(
        next === 1
          ? tr("歌曲已设为公开", "Track is now public", "曲を公開しました")
          : tr(
              "歌曲已设为私有",
              "Track is now private",
              "曲を非公開にしました",
            ),
      );
    } catch (e) {
      if (ep === state.epoch) notify(errorText(e));
    }
  });
}

export function copyTrackLink(
  track: Track,
  mode: "public" | "details" | "timestamp",
) {
  const withTime = mode === "timestamp";
  let sec = 0;
  if (withTime && player.track && player.track.id === track.id) {
    const cur = Number(player.currentTime);
    sec = isFinite(cur) && cur > 0 ? cur : 0;
  }
  const link =
    api.appBaseUrl +
    `#${mode === "public" ? "track" : "details"}/${track.id}` +
    (withTime ? `/${sec.toFixed(1)}` : "");
  return copyText(link).then(
    () => {
      notify(
        withTime
          ? tr(
              `已复制带时间链接（${clock(sec)}）`,
              `Copied time link (${clock(sec)})`,
              `時間付きリンクをコピーしました（${clock(sec)}）`,
            )
          : tr(
              "已复制歌曲链接",
              "Track link copied",
              "曲リンクをコピーしました",
            ),
      );
    },
    (e) => {
      notify(errorText(e));
    },
  );
}

function playTrack($track: Track) {
  if (player.track && player.track.id === $track.id) {
    if (player.isPlaying) {
      player.pause();
    } else {
      const p: any = player.play();
      if (p && typeof p.then === "function") {
        p.catch((e: unknown) => notify(errorText(e)));
      }
    }
  } else {
    const p: any = player.playTrack($track);
    if (p && typeof p.then === "function") {
      p.catch((e: unknown) => notify(errorText(e)));
    }
  }
}

function playAllList(list: TrackList) {
  if (!list.tracks.length) return;
  const p: any = player.playTrack(list.tracks[0], true);
  if (p && typeof p.then === "function") {
    p.catch((e: unknown) => notify(errorText(e)));
  }
}

type DownloadOption =
  | {
      kind: "download";
      key: string;
      label: string;
      detail: string;
      url: string;
      filename: string;
    }
  | {
      kind: "convert";
      key: string;
      profile: string;
      label: string;
      detail: string;
    };

function buildDownloadOptions(track: Track): DownloadOption[] {
  const files = [...(track.files || [])].sort(
    (a, b) => (b.bitrate || 0) - (a.bitrate || 0),
  );
  const options: DownloadOption[] = [];
  const base = `${cleanName(track.artist || tr("未知艺人", "Unknown artist", "不明なアーティスト"))} - ${cleanName(track.name)}`;
  const hasOriginal = files.some((f) => f.profile === "");
  if (track.url && !hasOriginal) {
    const ext = (track.getExtensionName() || "").toLowerCase();
    options.push({
      kind: "download",
      key: "orig",
      label: tr(
        `原始文件${ext ? " · " + ext.toUpperCase() : ""}`,
        `Original${ext ? " · " + ext.toUpperCase() : ""}`,
        `オリジナル${ext ? " · " + ext.toUpperCase() : ""}`,
      ),
      detail:
        formatSize(track.size) ||
        tr("原始音质", "Original quality", "元の音質"),
      url: track.url,
      filename: `${base}${ext ? "." + ext : ""}`,
    });
  }
  for (const f of files) {
    const fmt =
      (f.format || "").toUpperCase() ||
      (f.profile ? f.profile.toUpperCase() : tr("文件", "File", "ファイル"));
    const meta = `${fmt}${f.bitrate ? ` · ${f.bitrate} Kbps` : ""}`;
    const ext = (
      f.format ||
      f.profile ||
      track.getExtensionName() ||
      "audio"
    ).toLowerCase();
    const url = track.getFileUrl(f);
    if (url && typeof url === "string") {
      options.push({
        kind: "download",
        key: `f:${f.profile || "orig"}`,
        label: meta,
        detail:
          formatSize(f.size) || tr("点击下载", "Tap to download", "タップでDL"),
        url,
        filename: `${base}.${ext}`,
      });
    } else if (track.canEdit) {
      options.push({
        kind: "convert",
        key: `c:${f.profile}`,
        profile: f.profile,
        label: meta,
        detail: tr(
          "点击转换并下载",
          "Convert & download",
          "変換してダウンロード",
        ),
      });
    }
  }
  return options;
}

function downloadOrConvert(opt: DownloadOption) {
  const track = currentDetailTrack();
  if (!track) return;
  if (opt.kind === "download") {
    const href = api.processUrl(opt.url);
    triggerDownload(href || opt.url, opt.filename);
    state.modal = null;
    notify(
      tr(
        `已开始下载：${opt.label}`,
        `Download started: ${opt.label}`,
        `ダウンロードを開始しました：${opt.label}`,
      ),
    );
    return;
  }
  if (!track.canEdit) {
    notify(
      tr(
        "没有权限转换这首歌",
        "You can't convert this track",
        "この曲を変換できません",
      ),
    );
    return;
  }
  const file = (track.files || []).find((f) => f.profile === opt.profile);
  if (!file) {
    notify(
      tr(
        "转换配置不存在",
        "Conversion profile not found",
        "変換プロファイルが見つかりません",
      ),
    );
    return;
  }
  const key = `convert:${track.id}:${opt.profile}`;
  if (state.busy.has(key)) return;
  guarded(key, async () => {
    const ep = state.epoch;
    try {
      const resp = await api.post<Api.TrackFile>({
        path: `tracks/${track.id}/convert`,
        obj: { profile: opt.profile },
      });
      if (ep !== state.epoch) return;
      if (!resp || typeof resp.size !== "number") {
        throw new Error("bad_response");
      }
      Object.assign(file, resp);
      const url = track.getFileUrl(file);
      if (url && typeof url === "string") {
        const ext = (file.format || opt.profile || "audio").toLowerCase();
        const href = api.processUrl(url);
        triggerDownload(
          href || url,
          `${cleanName(track.artist || tr("未知艺人", "Unknown artist", "不明なアーティスト"))} - ${cleanName(track.name)}.${ext}`,
        );
        state.modal = null;
        notify(
          tr(
            "转换完成，已开始下载",
            "Converted. Download started.",
            "変換が完了し、ダウンロードを開始しました",
          ),
        );
      } else {
        state.modal = null;
        notify(tr("转换已完成", "Conversion complete", "変換が完了しました"));
      }
    } catch (e) {
      if (ep === state.epoch) notify(errorText(e));
    }
  });
}

/* -------------------------------------------------------------------------- */
/* Canvas drawing helpers                                                     */
/* -------------------------------------------------------------------------- */

function card(f: Frame, x: number, y: number, w: number, h: number, r = 16) {
  if (w <= 0 || h <= 0) return;
  f.rect(x, y, w, h, r, C.line);
  f.rect(x + 1, y + 1, w - 2, h - 2, Math.max(0, r - 1), C.paper);
}

function shadowCard(
  f: Frame,
  x: number,
  y: number,
  w: number,
  h: number,
  r = 18,
) {
  const c = f.ctx;
  c.save();
  c.shadowColor = "rgba(32, 38, 35, 0.20)";
  c.shadowBlur = 28;
  c.shadowOffsetY = 10;
  c.fillStyle = C.paper;
  c.beginPath();
  c.roundRect(x, y, w, h, r);
  c.fill();
  c.restore();
  c.save();
  c.strokeStyle = C.line;
  c.lineWidth = 1;
  c.beginPath();
  c.roundRect(x + 0.5, y + 0.5, w - 1, h - 1, r);
  c.stroke();
  c.restore();
}

type BtnStyle = "solid" | "outline" | "soft" | "tint" | "ghost" | "danger";

type BtnOpts = {
  icon?: string;
  iconSize?: number;
  size?: number;
  radius?: number;
  disabled?: boolean;
  center?: boolean;
  pad?: number;
};

function uiButton(
  f: Frame,
  x: number,
  y: number,
  w: number,
  h: number,
  label: string,
  style: BtnStyle,
  onClick: () => unknown,
  opts: BtnOpts = {},
) {
  if (w <= 0 || h <= 0) return;
  const disabled = !!opts.disabled;
  const hover = f.hit(x, y, w, h, () => {
    if (!disabled) return onClick();
  });
  let bg = "transparent";
  let fg = C.ink;
  let border: string | undefined;
  if (disabled) {
    if (style === "solid") {
      bg = "#e6c9bf";
      fg = "#fffdfb";
    } else {
      bg = "#f4f2ed";
      fg = C.faint;
      if (style === "outline" || style === "danger") border = C.line;
    }
  } else {
    switch (style) {
      case "solid":
        bg = hover ? "#ad3a1b" : C.accent;
        fg = "#ffffff";
        break;
      case "outline":
        bg = hover ? C.soft : C.paper;
        fg = C.ink;
        border = hover ? "#d3cec3" : "#dedbd2";
        break;
      case "soft":
        bg = hover ? "#e8e4db" : C.soft;
        fg = C.ink;
        break;
      case "tint":
        bg = hover ? "#f2d4c6" : C.tint;
        fg = hover ? "#ad3a1b" : C.accent;
        break;
      case "ghost":
        bg = hover ? C.tint : "transparent";
        fg = C.accent;
        break;
      case "danger":
        bg = hover ? C.tint : C.paper;
        fg = C.accent;
        border = hover ? "#dfb5a5" : "#e7c8bb";
        break;
      default:
        bg = C.paper;
        fg = C.ink;
    }
  }
  const rad = opts.radius !== undefined ? opts.radius : 12;
  if (border) {
    f.rect(x, y, w, h, rad, border);
    f.rect(x + 1, y + 1, w - 2, h - 2, Math.max(0, rad - 1), bg);
  } else if (bg !== "transparent") {
    f.rect(x, y, w, h, rad, bg);
  } else if (hover && !disabled) {
    f.rect(x, y, w, h, rad, C.tint);
  }
  const size = opts.size !== undefined ? opts.size : 13;
  const weight = style === "solid" ? 600 : 500;
  const pad = opts.pad !== undefined ? opts.pad : w < 150 ? 10 : 14;
  const icon = opts.icon;
  const c = f.ctx;
  c.save();
  c.font = `${weight} ${size}px Arial, sans-serif`;
  const tw = c.measureText(label).width;
  c.restore();
  if (icon) {
    const isz = opts.iconSize !== undefined ? opts.iconSize : 17;
    const total = isz + 7 + tw;
    const startX = opts.center
      ? x + Math.max(pad, Math.floor((w - total) / 2))
      : x + pad;
    f.icon(icon, startX + isz / 2, y + h / 2, isz, fg);
    const tx = startX + isz + 7;
    f.text(label, tx, y + h / 2, size, fg, weight, w - (tx - x) - pad, "left");
  } else {
    f.text(
      label,
      x + w / 2,
      y + h / 2,
      size,
      fg,
      weight,
      w - pad * 2,
      "center",
    );
  }
}

function uiIconButton(
  f: Frame,
  x: number,
  y: number,
  w: number,
  h: number,
  icon: string,
  onClick: () => unknown,
  opts: {
    disabled?: boolean;
    size?: number;
    color?: string;
    hoverBg?: string;
    hoverColor?: string;
  } = {},
) {
  const disabled = !!opts.disabled;
  const hover = f.hit(x, y, w, h, () => {
    if (!disabled) return onClick();
  });
  if (hover && !disabled) {
    f.rect(x + 2, y + 2, w - 4, h - 4, 10, opts.hoverBg || C.soft);
  }
  f.icon(
    icon,
    x + w / 2,
    y + h / 2,
    opts.size !== undefined ? opts.size : 18,
    disabled
      ? C.faint
      : hover
        ? opts.hoverColor || C.ink
        : opts.color || C.muted,
  );
}

function segButton(
  f: Frame,
  x: number,
  y: number,
  w: number,
  h: number,
  label: string,
  active: boolean,
  onClick: () => unknown,
  disabled = false,
) {
  const hover = f.hit(x, y, w, h, () => {
    if (!disabled) return onClick();
  });
  if (active) {
    f.rect(x, y, w, h, 10, hover && !disabled ? "#ad3a1b" : C.accent);
  } else if (hover && !disabled) {
    f.rect(x, y, w, h, 10, C.soft);
  } else {
    f.rect(x, y, w, h, 10, C.line);
    f.rect(x + 1, y + 1, w - 2, h - 2, 9, C.paper);
  }
  f.text(
    label,
    x + w / 2,
    y + h / 2,
    12,
    active ? "#ffffff" : disabled ? C.faint : C.ink,
    active ? 600 : 500,
    w - 8,
    "center",
  );
}

function layoutLines(
  f: Frame,
  text: string,
  maxW: number,
  size: number,
  weight: number,
  maxLines: number,
): string[] {
  const str = String(text || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!str || maxW <= 0) return [];
  const c = f.ctx;
  c.save();
  c.font = `${weight} ${size}px Arial, sans-serif`;
  const tokens: string[] = [];
  let word = "";
  for (const ch of Array.from(str)) {
    if (ch === " ") {
      if (word) {
        tokens.push(word);
        word = "";
      }
      tokens.push(" ");
    } else if (/[\u2e80-\u9fff\uac00-\ud7af\uff00-\uffef]/.test(ch)) {
      if (word) {
        tokens.push(word);
        word = "";
      }
      tokens.push(ch);
    } else {
      word += ch;
    }
  }
  if (word) tokens.push(word);
  const lines: string[] = [];
  let cur = "";
  for (const token of tokens) {
    if (token === " " && !cur) continue;
    const test = cur + token;
    if (cur && c.measureText(test).width > maxW) {
      lines.push(cur.replace(/\s+$/, ""));
      cur = "";
      if (token === " ") continue;
      if (c.measureText(token).width > maxW) {
        for (const ch of Array.from(token)) {
          const part = cur + ch;
          if (cur && c.measureText(part).width > maxW) {
            lines.push(cur);
            cur = ch;
          } else {
            cur = part;
          }
        }
      } else {
        cur = token;
      }
    } else {
      cur = test;
    }
  }
  if (cur) lines.push(cur.replace(/\s+$/, ""));
  let result = lines;
  if (lines.length > maxLines && maxLines > 0) {
    result = lines.slice(0, maxLines);
    const last = result[maxLines - 1];
    let l = 0;
    let r = last.length;
    while (l < r) {
      const mid = Math.ceil((l + r) / 2);
      const cand = last.slice(0, mid) + "…";
      if (c.measureText(cand).width <= maxW) l = mid;
      else r = mid - 1;
    }
    result[maxLines - 1] = last.slice(0, l) + "…";
  }
  c.restore();
  return result;
}

function drawLines(
  f: Frame,
  lines: string[],
  x: number,
  topY: number,
  lineH: number,
  size: number,
  color: string,
  weight: number,
  maxW: number,
): number {
  let y = topY;
  for (const line of lines) {
    f.text(line, x, y + lineH / 2, size, color, weight, maxW, "left");
    y += lineH;
  }
  return y;
}

function modalBackdrop(
  f: Frame,
  b: Box,
  card: { x: number; y: number; w: number; h: number },
  onBackdrop?: () => unknown,
) {
  f.suspendMotion();
  // The overlay owns its scroll region, even where it overlaps the list.
  f.scrolls.length = 0;
  f.ownGestures.length = 0;
  const progress = motion.opening("dialog", card);
  const c=f.ctx;
  c.save();
  c.globalAlpha=progress;
  f.rect(b.x, b.y, b.w, b.h, 0, "#20262326");
  if(progress<1){
    const {x,y}=motion.trigger;
    const glow=c.createRadialGradient(x,y,0,x,y,1+Math.hypot(b.w,b.h)*progress);
    glow.addColorStop(0,'#ffce9ba8');glow.addColorStop(1,'#fff9f000');
    c.globalAlpha=1-progress;
    f.rect(b.x,b.y,b.w,b.h,0,glow);
  }
  c.restore();
  const action = () => {
    if (onBackdrop) return onBackdrop();
  };
  const top = Math.max(0, card.y - b.y);
  const bottom = Math.max(0, b.y + b.h - (card.y + card.h));
  const left = Math.max(0, card.x - b.x);
  const right = Math.max(0, b.x + b.w - (card.x + card.w));
  const middleH = Math.max(
    0,
    Math.min(b.y + b.h, card.y + card.h) - Math.max(b.y, card.y),
  );
  const middleY = Math.max(b.y, card.y);
  if (top > 0) f.hit(b.x, b.y, b.w, top, action);
  if (bottom > 0) f.hit(b.x, card.y + card.h, b.w, bottom, action);
  if (left > 0) f.hit(b.x, middleY, left, middleH, action);
  if (right > 0) f.hit(card.x + card.w, middleY, right, middleH, action);
}

/* -------------------------------------------------------------------------- */
/* Manage page drawing                                                        */
/* -------------------------------------------------------------------------- */

function drawPlaylistRow(
  f: Frame,
  x: number,
  y: number,
  w: number,
  h: number,
  info: Api.TrackListInfo,
  index: number,
  count: number,
  selected: boolean,
) {
  const actionW = 88;
  regions?.add(`Playlist row ${index + 1}`, x, y, w, h);
  const mainW = Math.max(40, w - actionW);
  const hover = f.hit(x, y, mainW, h, () => nav("manage", info.id));
  if (selected) {
    f.rect(x, y, w, h, 14, C.tint);
    f.rect(x + 2, y + 15, 3, h - 30, 2, C.accent);
  } else {
    f.rect(x, y, w, h, 14, C.line);
    f.rect(x + 1, y + 1, w - 2, h - 2, 13, hover ? C.soft : C.paper);
  }
  const loaded = listIndex.loadedList[info.id];
  const cov: any =
    (loaded && loaded.tracks[0]) ||
    ({ id: info.id, picurl: info.picurl } as any);
  const cover = 46;
  f.cover(cov, x + 12, y + (h - cover) / 2, cover, 9);
  const tx = x + 68;
  const textMax = Math.max(20, mainW - 68 - 6);
  f.text(
    info.name || tr("未命名歌单", "Untitled playlist", "無題のプレイリスト"),
    tx,
    y + h / 2 - 10,
    15,
    selected ? C.accent : C.ink,
    600,
    textMax,
  );
  const own = info.owner === user.info.id;
  const owner = own
    ? tr("我的歌单", "My playlist", "マイリスト")
    : info.ownerName ||
      tr(`用户 ${info.owner}`, `User ${info.owner}`, `ユーザー ${info.owner}`);
  const vis =
    (info.visibility ?? 0) === 1
      ? tr("公开", "Public", "公開")
      : tr("私有", "Private", "非公開");
  let meta = w < 320 && own ? vis : `${owner} · ${vis}`;
  if (loaded) {
    const n = loaded.tracks.length;
    meta += ` · ${tr(`${n} 首`, `${n} track${n === 1 ? "" : "s"}`, `${n} 曲`)}`;
  }
  f.text(meta, tx, y + h / 2 + 12, 11.5, C.muted, 400, textMax);

  const busy = state.busy.has("reorder-lists");
  const by = y + (h - 44) / 2;
  uiIconButton(
    f,
    x + w - 76,
    by,
    36,
    44,
    I.up,
    () => reorderPlaylists(index, -1),
    { disabled: busy || index === 0, size: 18 },
  );
  uiIconButton(
    f,
    x + w - 38,
    by,
    36,
    44,
    I.down,
    () => reorderPlaylists(index, 1),
    { disabled: busy || index >= count - 1, size: 18 },
  );
}

function drawPlaylistList(f: Frame, box: Box, selectedId: number) {
  const lists = library.lists;
  if (!lists.length) {
    const cx = box.x + box.w / 2;
    const cy = box.y + Math.min(box.h / 2, 150);
    f.rect(cx - 27, cy - 62, 54, 54, 17, C.tint);
    f.icon(I.music, cx, cy - 35, 26, C.accent);
    f.text(
      tr("还没有歌单", "No playlists yet", "プレイリストがありません"),
      cx,
      cy + 12,
      16,
      C.ink,
      600,
      box.w - 30,
      "center",
    );
    f.text(
      tr(
        "点击右上角“新建歌单”开始整理",
        "Tap “New playlist” at the top right to start",
        "右上の「新規作成」から始めましょう",
      ),
      cx,
      cy + 36,
      12,
      C.muted,
      400,
      box.w - 30,
      "center",
    );
    return;
  }
  const rowH = 70;
  const total = lists.length * rowH + 8;
  f.scroll("manage:lists", box, total, (top, offset) => {
    const start = Math.max(0, Math.floor(offset / rowH));
    const end = Math.min(lists.length, Math.ceil((offset + box.h) / rowH));
    for (let i = start; i < end; i++) {
      const l = lists[i];
      drawPlaylistRow(
        f,
        box.x,
        top + i * rowH,
        box.w,
        66,
        l,
        i,
        lists.length,
        l.id === selectedId,
      );
    }
  });
}

function drawManageEmptyPane(f: Frame, b: Box) {
  const h = Math.min(230, b.h);
  card(f, b.x, b.y, b.w, h, 18);
  const cx = b.x + b.w / 2;
  const cy = b.y + h / 2;
  f.rect(cx - 27, cy - 64, 54, 54, 17, C.tint);
  f.icon(I.list, cx, cy - 37, 26, C.accent);
  f.text(
    tr(
      "选择一个歌单进行管理",
      "Select a playlist to manage",
      "管理するプレイリストを選択",
    ),
    cx,
    cy + 12,
    15,
    C.ink,
    600,
    b.w - 32,
    "center",
  );
  f.text(
    tr(
      "可改名、设置可见性、调整歌曲顺序",
      "Rename, set visibility and reorder tracks",
      "名前・公開設定・曲順を変更できます",
    ),
    cx,
    cy + 36,
    12,
    C.muted,
    400,
    b.w - 32,
    "center",
  );
}

function drawManageTrackRow(
  f: Frame,
  list: TrackList,
  owned: boolean,
  busy: boolean,
  index: number,
  t: Track,
  x: number,
  y: number,
  w: number,
) {
  const h = 58;
  regions?.add(`Track row ${index + 1}`, x, y, w, h);
  const rowKey = `row:manage:${list.id}:${index}:${t.id}`;
  const actionsW = (owned ? 108 : 0) + 44;
  const playing = player.track === t;
  const hover = f.hit(
    x,
    y,
    w - actionsW,
    h,
    () => activateTrack(t, f, rowKey),
    () => openTrackMenu(t),
  );
  if (playing) f.rect(x, y, w, h, 12, C.tint);
  else if (hover) f.rect(x, y, w, h, 12, C.soft);

  const compact = w < 320;
  let left = x + 10;
  if (!compact) {
    f.text(
      String(index + 1).padStart(2, "0"),
      x + 20,
      y + h / 2,
      11,
      C.muted,
      500,
      22,
      "center",
    );
    left = x + 36;
  }
  if (!compact || !owned) {
    const coverSize = compact ? 36 : 40;
    rowCover(f, rowKey, t, left, y + (h - coverSize) / 2, coverSize, 8);
    left += coverSize + 10;
  }

  const durText = clock(t.length || 0);
  const showDur = !compact && w >= 430;
  let textRight = x + w - 8 - actionsW - 6;
  if (showDur) {
    const durW = 44;
    f.text(durText, textRight, y + h / 2, 11, C.muted, 400, durW, "right");
    textRight -= durW + 8;
  }
  const maxW = Math.max(20, textRight - left);
  f.text(
    t.name || tr("未命名歌曲", "Untitled track", "無題の曲"),
    left,
    y + h / 2 - 10,
    compact ? 13.5 : 14.5,
    playing ? C.accent : C.ink,
    600,
    maxW,
  );
  const sub = compact
    ? `${t.artist || tr("未知艺人", "Unknown artist", "不明なアーティスト")} · ${durText}`
    : t.artist || tr("未知艺人", "Unknown artist", "不明なアーティスト");
  f.text(sub, left, y + h / 2 + 11, 11.5, C.muted, 400, maxW);

  drawTrackMore(f, t, x + w, y, h);
  if (owned) {
    const bw = 36;
    const bh = 42;
    const by = y + (h - bh) / 2;
    const bx = x + w - actionsW;
    uiIconButton(
      f,
      bx,
      by,
      bw,
      bh,
      I.up,
      () => moveTrackInList(list, t.id, -1),
      { disabled: busy || index === 0, size: 18 },
    );
    uiIconButton(
      f,
      bx + bw,
      by,
      bw,
      bh,
      I.down,
      () => moveTrackInList(list, t.id, 1),
      { disabled: busy || index >= list.tracks.length - 1, size: 18 },
    );
    uiIconButton(
      f,
      bx + 2 * bw,
      by,
      bw,
      bh,
      I.trash,
      () => removeTrackFromList(list, t.id),
      {
        disabled: busy,
        size: 17,
        hoverBg: C.tint,
        hoverColor: C.accent,
      },
    );
  }
}

function drawManageTracks(
  f: Frame,
  box: Box,
  list: TrackList,
  owned: boolean,
  busy: boolean,
) {
  const tracks = list.tracks;
  if (!tracks.length) {
    const cx = box.x + box.w / 2;
    const cy = box.y + Math.min(box.h / 2, 110);
    f.rect(cx - 24, cy - 46, 48, 48, 15, C.soft);
    f.icon(I.music, cx, cy - 22, 22, C.faint);
    f.text(
      tr(
        "歌单里还没有歌曲",
        "No tracks in this playlist",
        "このプレイリストには曲がありません",
      ),
      cx,
      cy + 18,
      14,
      C.ink,
      500,
      box.w - 30,
      "center",
    );
    f.text(
      owned
        ? tr(
            "可通过歌曲详情中的“加到歌单”添加",
            "Add tracks from a track's details via “Add to playlist”",
            "曲の詳細から「リストに追加」で追加できます",
          )
        : tr(
            "这个歌单暂时是空的",
            "This playlist is empty",
            "このプレイリストは空です",
          ),
      cx,
      cy + 40,
      11.5,
      C.muted,
      400,
      box.w - 30,
      "center",
    );
    return;
  }
  const rowH = 62;
  const total = tracks.length * rowH + 6;
  f.scroll(
    `manage:tracks:${list.info ? list.info.id : "x"}`,
    box,
    total,
    (top, offset) => {
      const start = Math.max(0, Math.floor(offset / rowH));
      const end = Math.min(tracks.length, Math.ceil((offset + box.h) / rowH));
      for (let i = start; i < end; i++) {
        drawManageTrackRow(
          f,
          list,
          owned,
          busy,
          i,
          tracks[i],
          box.x,
          top + i * rowH,
          box.w,
        );
      }
    },
  );
}

function drawManageDetailPane(
  f: Frame,
  b: Box,
  listId: number,
  desktop: boolean,
) {
  const m = state.manage;
  if (m.status === "loading" || (!m.list && m.status !== "error")) {
    const h = Math.min(170, b.h);
    card(f, b.x, b.y, b.w, h, 16);
    f.text(
      tr("正在读取歌单…", "Loading playlist…", "プレイリストを読み込み中…"),
      b.x + b.w / 2,
      b.y + 66,
      14,
      C.muted,
      500,
      b.w - 30,
      "center",
    );
    f.rect(b.x + 24, b.y + 92, b.w - 48, 10, 5, C.soft);
    f.rect(b.x + 24, b.y + 112, (b.w - 48) * 0.6, 10, 5, C.soft);
    return;
  }
  if (m.status === "error" || !m.list || !m.list.info) {
    const h = Math.min(206, b.h);
    card(f, b.x, b.y, b.w, h, 16);
    f.text(
      tr(
        "无法读取歌单",
        "Couldn't load playlist",
        "プレイリストを読み込めません",
      ),
      b.x + b.w / 2,
      b.y + 42,
      16,
      C.ink,
      600,
      b.w - 30,
      "center",
    );
    f.text(
      m.error ||
        tr(
          "请稍后重试",
          "Please try again later",
          "後でもう一度お試しください",
        ),
      b.x + b.w / 2,
      b.y + 68,
      12,
      C.muted,
      400,
      b.w - 40,
      "center",
    );
    uiButton(
      f,
      b.x + b.w / 2 - 54,
      b.y + 94,
      108,
      40,
      state.busy.has("manage-retry")
        ? tr("读取中…", "Loading…", "読み込み中…")
        : tr("重新加载", "Reload", "再読み込み"),
      "outline",
      () => retryManage(listId),
      { center: true, size: 13, disabled: state.busy.has("manage-retry") },
    );
    return;
  }

  const list = m.list;
  const info = list.info!;
  const owned = canManageList(list);
  const busy = listBusy(info.id);
  if (
    m.draft.listId !== info.id ||
    (!m.draft.dirty && m.draft.name !== (info.name || ""))
  ) {
    m.draft = { listId: info.id, name: info.name || "", dirty: false };
  }
  const d = m.draft;
  const pad = 15;
  const cy = b.y;
  const cardH = 162;
  card(f, b.x, cy, b.w, cardH, 16);

  /* top row */
  const topY = cy + 12;
  f.text("PLAYLIST", b.x + pad, topY + 13, 10.5, C.accent, 700);
  f.text("#" + info.id, b.x + pad + 64, topY + 13, 11, C.muted, 500, 60);
  let rx = b.x + b.w - pad;
  if (owned) {
    const delW = 72;
    uiButton(
      f,
      rx - delW,
      topY,
      delW,
      27,
      tr("移除歌单", "Remove", "削除"),
      "ghost",
      () => {
        state.modal = {
          type: "deleteList",
          listId: info.id,
          name: info.name || "",
        };
      },
      { size: 12, radius: 9, pad: 6, disabled: busy },
    );
    rx -= delW + 2;
  }
  uiButton(
    f,
    rx - 64,
    topY,
    64,
    27,
    tr("打开歌单", "Open", "開く"),
    "ghost",
    () => nav("list", info.id),
    { size: 12, radius: 9, pad: 6 },
  );

  /* name row */
  const nameY = cy + 44;
  if (owned) {
    const inputW = Math.max(80, b.w - 2 * pad - 92);
    f.input("manage-name", b.x + pad, nameY, inputW, 42, {
      value: d.name,
      placeholder: tr("歌单名称", "Playlist name", "プレイリスト名"),
      maxLength: 80,
      readOnly: busy,
      onChange: (v) => {
        d.name = v;
        d.dirty = v.trim() !== (list.info ? list.info.name || "" : "");
      },
      onSubmit: () => {
        saveManageName(list);
      },
    });
    const canSave = !busy && d.dirty && !!d.name.trim();
    f.button(
      "manage-save",
      busy ? tr("保存中…", "Saving…", "保存中…") : tr("保存", "Save", "保存"),
      b.x + b.w - pad - 84,
      nameY,
      84,
      () => saveManageName(list),
      true,
      42,
      !canSave,
    );
  } else {
    f.text(
      info.name || tr("未命名歌单", "Untitled playlist", "無題のプレイリスト"),
      b.x + pad,
      nameY + 21,
      20,
      C.ink,
      700,
      b.w - 2 * pad,
    );
  }

  /* meta row */
  const ownerName =
    (info as any).ownerName ||
    (library.lists.find((l) => l.id === info.id) || ({} as any)).ownerName ||
    (info.owner === user.info.id
      ? user.info.username
      : tr(
          `用户 ${info.owner}`,
          `User ${info.owner}`,
          `ユーザー ${info.owner}`,
        ));
  const vis = (info.visibility ?? 0) === 1;
  const trackCount = list.tracks.length;
  f.text(
    tr(
      `${trackCount} 首歌曲 · 所有者 ${ownerName}`,
      `${trackCount} track${trackCount === 1 ? "" : "s"} · Owner ${ownerName}`,
      `${trackCount} 曲 · オーナー ${ownerName}`,
    ),
    b.x + pad,
    cy + 102,
    12,
    C.muted,
    400,
    b.w - 2 * pad,
  );

  /* visibility row */
  const visY = cy + 120;
  const visLabelW = 64;
  f.text(
    tr("可见性", "Visibility", "公開設定"),
    b.x + pad,
    visY + 15,
    12,
    C.muted,
    500,
    visLabelW - 4,
  );
  const vx = b.x + pad + visLabelW;
  if (owned) {
    const segW = 56;
    const segH = 30;
    segButton(
      f,
      vx,
      visY,
      segW,
      segH,
      tr("私有", "Private", "非公開"),
      !vis,
      () => setListVisibility(list, 0),
      busy,
    );
    segButton(
      f,
      vx + segW + 6,
      visY,
      segW,
      segH,
      tr("公开", "Public", "公開"),
      vis,
      () => setListVisibility(list, 1),
      busy,
    );
    const hintX = vx + 2 * segW + 14;
    if (b.w > 430) {
      f.text(
        vis
          ? tr(
              "其他用户可查看此歌单",
              "Anyone can view this playlist",
              "他のユーザーが閲覧できます",
            )
          : tr("仅自己可见", "Only visible to you", "自分のみ表示"),
        hintX,
        visY + 15,
        11.5,
        C.muted,
        400,
        Math.max(10, b.x + b.w - pad - hintX),
      );
    }
  } else {
    f.rect(vx, visY, 58, 30, 10, vis ? C.tint : C.soft);
    f.text(
      vis ? tr("公开", "Public", "公開") : tr("私有", "Private", "非公開"),
      vx + 29,
      visY + 15,
      12,
      vis ? C.accent : C.muted,
      600,
      48,
      "center",
    );
    if (b.w > 360) {
      f.text(
        tr("仅所有者可修改", "Owner only", "所有者のみ変更可"),
        vx + 68,
        visY + 15,
        11.5,
        C.muted,
        400,
        b.x + b.w - pad - vx - 68,
      );
    }
  }

  /* tracks section */
  const tracksTop = cy + cardH + 14;
  const remainH = b.y + b.h - tracksTop;
  f.text(
    tr(
      `歌曲顺序 · ${trackCount}`,
      `Track order · ${trackCount}`,
      `曲順 · ${trackCount}`,
    ),
    b.x + pad,
    tracksTop + 12,
    13,
    C.ink,
    700,
    Math.max(80, b.w - 180),
  );
  if (list.tracks.length > 0) {
    uiButton(
      f,
      b.x + b.w - 100,
      tracksTop - 1,
      100,
      30,
      tr("播放全部", "Play all", "すべて再生"),
      "soft",
      () => playAllList(list),
      { icon: I.play, iconSize: 13, size: 12, center: true, pad: 8, radius: 9 },
    );
  } else if (owned) {
    f.text(
      tr("使用右侧箭头调整顺序", "Use arrows to reorder", "矢印で並べ替え"),
      b.x + b.w - pad,
      tracksTop + 12,
      11,
      C.muted,
      400,
      150,
      "right",
    );
  }
  const listBox: Box = {
    x: b.x,
    y: tracksTop + 30,
    w: b.w,
    h: Math.max(40, remainH - 30),
  };
  drawManageTracks(f, listBox, list, owned, busy);
}

function drawManageDeleteModal(
  f: Frame,
  b: Box,
  modal: { listId: number; name: string },
) {
  const cw = Math.min(380, b.w - 20);
  const pad = 20;
  const lineH = 20;
  const msgs = layoutLines(
    f,
    tr(
      `将永久移除歌单《${modal.name || "未命名歌单"}》，歌单内的歌曲不会被删除。`,
      `Permanently remove “${modal.name || "Untitled playlist"}”? Tracks will not be deleted.`,
      `プレイリスト「${modal.name || "無題のプレイリスト"}」を完全に削除します。曲は削除されません。`,
    ),
    cw - pad * 2,
    13,
    400,
    3,
  );
  const ch = pad + 26 + 10 + Math.max(1, msgs.length) * lineH + 20 + 42 + pad;
  const cardH = Math.min(ch, b.h - 16);
  const cy = Math.max(b.y + 8, b.y + (b.h - cardH) / 2);
  const cx = b.x + (b.w - cw) / 2;
  modalBackdrop(f, b, { x: cx, y: cy, w: cw, h: cardH }, () => {
    state.modal = null;
  });
  shadowCard(f, cx, cy, cw, cardH, 18);
  f.text(
    tr("移除歌单？", "Remove playlist?", "プレイリストを削除？"),
    cx + pad,
    cy + pad + 10,
    18,
    C.ink,
    700,
    cw - 2 * pad,
  );
  drawLines(
    f,
    msgs.length
      ? msgs
      : [
          tr(
            "确定移除这个歌单吗？",
            "Remove this playlist?",
            "このプレイリストを削除しますか？",
          ),
        ],
    cx + pad,
    cy + pad + 32,
    lineH,
    13,
    C.muted,
    400,
    cw - 2 * pad,
  );
  const by = cy + cardH - pad - 42;
  const btnW = Math.min(126, Math.floor((cw - pad * 2 - 10) / 2));
  const busy = state.busy.has(listLock(modal.listId));
  f.button(
    "del-cancel",
    tr("取消", "Cancel", "キャンセル"),
    cx + cw - pad - btnW * 2 - 10,
    by,
    btnW,
    () => {
      state.modal = null;
    },
    false,
    42,
    false,
  );
  f.button(
    "del-confirm",
    busy
      ? tr("移除中…", "Removing…", "削除中…")
      : tr("确认移除", "Remove", "削除する"),
    cx + cw - pad - btnW,
    by,
    btnW,
    () => deleteManagedList(modal),
    true,
    42,
    busy,
  );
}

function drawManage(f: Frame, b: Box) {
  if (user.state !== "logged") {
    f.text(
      tr("请先登录", "Please sign in", "ログインしてください"),
      b.x,
      b.y + 30,
      14,
      C.muted,
      400,
      b.w,
    );
    return;
  }
  const seg = path();
  const raw = seg[0] === "manage" && seg[1] ? seg[1] : "";
  const n = Number(raw);
  const listId = raw && Number.isInteger(n) && n > 0 ? n : 0;
  if (listId > 0) ensureManageList(listId);

  if (state.modal && state.modal.type === "deleteList") {
    drawManageDeleteModal(f, b, state.modal);
    return;
  }

  const desktop = b.w >= 660;
  let contentTop: number;
  if (!desktop && listId > 0) {
    uiButton(
      f,
      b.x,
      b.y,
      108,
      36,
      tr("全部歌单", "All lists", "一覧"),
      "soft",
      () => nav("manage"),
      {
        icon: I.back,
        iconSize: 16,
        size: 12.5,
        center: false,
        pad: 10,
        radius: 11,
      },
    );
    f.text(
      tr("歌单管理", "Playlists", "プレイリスト"),
      b.x + b.w,
      b.y + 18,
      18,
      C.ink,
      700,
      130,
      "right",
    );
    contentTop = b.y + 48;
  } else {
    f.text(
      tr("歌单管理", "Playlists", "プレイリスト"),
      b.x,
      b.y + 20,
      desktop ? 26 : b.w < 310 ? 21 : 24,
      C.ink,
      700,
      Math.max(80, b.w - 122),
    );
    const busyCreate = state.busy.has("create-list");
    f.button(
      "manage-create",
      busyCreate
        ? tr("创建中…", "Creating…", "作成中…")
        : tr("新建歌单", "New playlist", "新規作成"),
      b.x + b.w - 108,
      b.y + 1,
      108,
      () => createPlaylist(),
      true,
      38,
      busyCreate,
    );
    contentTop = b.y + 52;
  }

  if (desktop) {
    const leftW = Math.min(320, Math.max(260, Math.floor(b.w * 0.32)));
    const gap = 24;
    const rightX = b.x + leftW + gap;
    const rightW = b.w - leftW - gap;
    f.text(
      tr(
        `全部歌单 · ${library.lists.length}`,
        `All playlists · ${library.lists.length}`,
        `すべてのプレイリスト · ${library.lists.length}`,
      ),
      b.x,
      contentTop + 8,
      12,
      C.muted,
      600,
      leftW,
    );
    const leftBox: Box = {
      x: b.x,
      y: contentTop + 28,
      w: leftW,
      h: Math.max(60, b.y + b.h - (contentTop + 28)),
    };
    drawPlaylistList(f, leftBox, listId);
    const rightBox: Box = {
      x: rightX,
      y: contentTop,
      w: rightW,
      h: Math.max(120, b.y + b.h - contentTop),
    };
    if (listId > 0) drawManageDetailPane(f, rightBox, listId, true);
    else drawManageEmptyPane(f, rightBox);
  } else if (listId > 0) {
    const box: Box = {
      x: b.x,
      y: contentTop,
      w: b.w,
      h: Math.max(120, b.y + b.h - contentTop),
    };
    drawManageDetailPane(f, box, listId, false);
  } else {
    f.text(
      tr(
        `共 ${library.lists.length} 个歌单 · 使用箭头调整顺序`,
        `${library.lists.length} playlist${library.lists.length === 1 ? "" : "s"} · Use arrows to reorder`,
        `${library.lists.length} プレイリスト · 矢印で並べ替え`,
      ),
      b.x,
      contentTop + 6,
      12,
      C.muted,
      400,
      b.w,
    );
    const box: Box = {
      x: b.x,
      y: contentTop + 24,
      w: b.w,
      h: Math.max(60, b.y + b.h - (contentTop + 24)),
    };
    drawPlaylistList(f, box, listId);
  }
}

/* -------------------------------------------------------------------------- */
/* Detail page drawing                                                        */
/* -------------------------------------------------------------------------- */

function drawMetaRow(f: Frame, x: number, y: number, w: number, track: Track) {
  const chipW = 58;
  const chipH = 27;
  let meta = tr(
    `时长 ${clock(track.length || 0)}`,
    `Length ${clock(track.length || 0)}`,
    `長さ ${clock(track.length || 0)}`,
  );
  const size = formatSize(track.size);
  if (size) meta += ` · ${size}`;
  f.text(meta, x, y + 14, 12, C.muted, 400, Math.max(20, w - chipW - 10));
  const isPublic = (track.visibility ?? 0) === 1;
  const busy = state.busy.has("vis:" + track.id);
  uiButton(
    f,
    x + w - chipW,
    y,
    chipW,
    chipH,
    isPublic ? tr("公开", "Public", "公開") : tr("私有", "Private", "非公開"),
    isPublic ? "tint" : "soft",
    () => toggleTrackVisibility(track),
    {
      size: 11.5,
      radius: 13,
      pad: 4,
      disabled: !track.canEdit || busy,
    },
  );
}

function drawPlayAndAdd(
  f: Frame,
  x: number,
  y: number,
  playW: number,
  addW: number,
  h: number,
  track: Track,
) {
  const playing = !!(
    player.track &&
    player.track.id === track.id &&
    player.isPlaying
  );
  uiButton(
    f,
    x,
    y,
    playW,
    h,
    playing ? tr("暂停", "Pause", "一時停止") : tr("播放", "Play", "再生"),
    "solid",
    () => playTrack(track),
    {
      icon: playing ? I.pause : I.play,
      iconSize: 15,
      size: 14,
      center: true,
      pad: 10,
    },
  );
  uiButton(
    f,
    x + playW + 10,
    y,
    addW,
    h,
    tr("加到歌单", "Add to playlist", "リストに追加"),
    "outline",
    () => {
      scrollTo("pick:lists", 0);
      state.modal = { type: "pick" };
    },
    { icon: I.listAdd, iconSize: 16, size: 13.5, center: true, pad: 8 },
  );
}

type ActionDef = {
  label: string;
  icon: string;
  style: BtnStyle;
  onClick: () => unknown;
  disabled?: boolean;
};

function detailActions(track: Track): ActionDef[] {
  const actions: ActionDef[] = [];
  actions.push({
    label: tr("加到歌单", "Add to playlist", "リストに追加"),
    icon: I.listAdd,
    style: "soft",
    onClick: () => {
      scrollTo("pick:lists", 0);
      state.modal = { type: "pick" };
    },
  });
  if (track.canEdit) {
    const coverBusy = state.busy.has("cover:" + track.id);
    actions.push({
      label: tr("编辑标签", "Edit tags", "タグを編集"),
      icon: I.edit,
      style: "soft",
      onClick: () => openTagEditor(),
    });
    actions.push({
      label: coverBusy
        ? tr("上传封面中…", "Uploading…", "アップロード中…")
        : tr("更换封面", "Change cover", "カバーを変更"),
      icon: I.image,
      style: "soft",
      disabled: coverBusy,
      onClick: () => chooseCover(track),
    });
    actions.push({
      label: tr("编辑歌词", "Edit lyrics", "歌詞を編集"),
      icon: I.vocals,
      style: "soft",
      onClick: () => {
        library.selected = track;
        nav("editlyrics", track.id);
      },
    });
  }
  actions.push({
    label: tr("下载 / 转换", "Download / Convert", "保存 / 変換"),
    icon: I.download,
    style: "soft",
    onClick: () => {
      scrollTo("dl:options", 0);
      state.modal = { type: "download" };
    },
  });
  if (
    user.state === "logged" &&
    user.serverOptions &&
    user.serverOptions.trackCommentsEnabled !== false
  ) {
    actions.push({
      label: tr("评论", "Comments", "コメント"),
      icon: I.comment,
      style: "soft",
      onClick: () => {
        library.selected = track;
        nav("track-comments", track.id);
      },
    });
  }
  actions.push({
    label: tr("复制链接", "Copy link", "リンクをコピー"),
    icon: I.copy,
    style: "soft",
    onClick: () => copyTrackLink(track, "details"),
  });
  actions.push({
    label: tr("复制带时间链接", "Copy time link", "時間を付けてコピー"),
    icon: I.link,
    style: "soft",
    onClick: () => copyTrackLink(track, "timestamp"),
  });
  return actions;
}

function actionsCardHeight(count: number): number {
  const rows = Math.max(1, Math.ceil(count / 2));
  const pad = 14;
  return pad * 2 + 18 + 10 + rows * 42 + (rows - 1) * 8;
}

function drawActionsCard(
  f: Frame,
  x: number,
  y: number,
  w: number,
  actions: ActionDef[],
) {
  const pad = 14;
  const rows = Math.max(1, Math.ceil(actions.length / 2));
  const h = actionsCardHeight(actions.length);
  card(f, x, y, w, h, 16);
  const innerW = w - 2 * pad;
  f.text(
    tr("操作", "Actions", "操作"),
    x + pad,
    y + pad + 9,
    12,
    C.muted,
    700,
    Math.max(40, innerW - 130),
  );
  const samePlaying =
    player.track &&
    state.detail.track &&
    player.track.id === state.detail.track.id;
  if (samePlaying) {
    f.text(
      tr(
        `当前 ${clock(player.currentTime || 0)}`,
        `Now ${clock(player.currentTime || 0)}`,
        `現在 ${clock(player.currentTime || 0)}`,
      ),
      x + w - pad,
      y + pad + 9,
      11,
      C.muted,
      400,
      110,
      "right",
    );
  }
  const colGap = 10;
  const colW = (innerW - colGap) / 2;
  const showIcons = colW >= 150;
  const btnH = 42;
  const rowGap = 8;
  for (let i = 0; i < actions.length; i++) {
    const a = actions[i];
    const row = Math.floor(i / 2);
    const col = i % 2;
    const bx = x + pad + col * (colW + colGap);
    const by = y + pad + 28 + row * (btnH + rowGap);
    uiButton(f, bx, by, colW, btnH, a.label, a.style, a.onClick, {
      icon: showIcons ? a.icon : undefined,
      iconSize: 15,
      size: colW < 145 ? 12 : 12.8,
      pad: colW < 145 ? 8 : 10,
      radius: 11,
      disabled: a.disabled,
      center: !showIcons,
    });
  }
}

function detailMemberCardHeight(
  member: { list: TrackList; track: Track } | null,
): number {
  const pad = 14;
  if (!member) return pad * 2 + 26 + 22 + 6 + 16;
  const owned =
    user.state === "logged" &&
    !!member.list.info &&
    member.list.info.owner === user.info.id;
  return pad * 2 + 26 + 22 + (owned ? 10 + 42 : 8 + 14);
}

function drawMemberCard(
  f: Frame,
  x: number,
  y: number,
  w: number,
  member: { list: TrackList; track: Track } | null,
  track: Track,
) {
  const pad = 14;
  const innerW = w - 2 * pad;
  const h = detailMemberCardHeight(member);
  card(f, x, y, w, h, 16);
  const owned = !!(
    member &&
    member.list.info &&
    user.state === "logged" &&
    member.list.info.owner === user.info.id
  );
  if (member && member.list.info) {
    const info = member.list.info;
    const vis = (info.visibility ?? 0) === 1;
    const n = member.list.tracks.length;
    const rightText = `${vis ? tr("公开", "Public", "公開") : tr("私有", "Private", "非公開")} · ${tr(`${n} 首`, `${n} track${n === 1 ? "" : "s"}`, `${n} 曲`)}`;
    f.text(
      tr("所属歌单", "Playlist", "所属プレイリスト"),
      x + pad,
      y + pad + 9,
      12,
      C.muted,
      700,
      Math.max(40, innerW - 120),
    );
    f.text(rightText, x + w - pad, y + pad + 9, 11, C.muted, 400, 110, "right");
  } else {
    f.text(
      tr("所属歌单", "Playlist", "所属プレイリスト"),
      x + pad,
      y + pad + 9,
      12,
      C.muted,
      700,
      innerW,
    );
  }
  const ty = y + pad + 26;
  if (!member) {
    f.text(
      tr("暂未加入任何歌单", "Not in any playlist", "プレイリスト未所属"),
      x + pad,
      ty + 11,
      15,
      C.ink,
      500,
      innerW,
    );
    f.text(
      tr(
        "可通过“加到歌单”添加",
        "Add it via “Add to playlist”",
        "「リストに追加」から追加できます",
      ),
      x + pad,
      ty + 36,
      11.5,
      C.muted,
      400,
      innerW,
    );
    return;
  }
  const info = member.list.info!;
  const name =
    info.name || tr("未命名歌单", "Untitled playlist", "無題のプレイリスト");
  f.text(name, x + pad, ty + 11, 16, C.ink, 600, innerW);
  if (owned) {
    const list = member.list;
    const idx = list.tracks.findIndex((t) => t.id === track.id);
    const btnTop = ty + 22 + 10;
    const gap = 8;
    const btnW = Math.floor((innerW - 2 * gap) / 3);
    const busy = listBusy(info.id);
    uiButton(
      f,
      x + pad,
      btnTop,
      btnW,
      42,
      tr("上移", "Up", "上へ"),
      "soft",
      () => moveTrackInList(list, track.id, -1),
      {
        icon: I.up,
        iconSize: 14,
        size: 12.5,
        center: true,
        pad: 6,
        radius: 11,
        disabled: busy || idx <= 0,
      },
    );
    uiButton(
      f,
      x + pad + btnW + gap,
      btnTop,
      btnW,
      42,
      tr("下移", "Down", "下へ"),
      "soft",
      () => moveTrackInList(list, track.id, 1),
      {
        icon: I.down,
        iconSize: 14,
        size: 12.5,
        center: true,
        pad: 6,
        radius: 11,
        disabled: busy || idx < 0 || idx >= list.tracks.length - 1,
      },
    );
    uiButton(
      f,
      x + pad + 2 * (btnW + gap),
      btnTop,
      innerW - 2 * (btnW + gap),
      42,
      tr("从歌单移除", "Remove", "削除"),
      "danger",
      () => removeTrackFromList(list, track.id),
      {
        size: btnW < 88 ? 11 : 12.5,
        center: true,
        pad: 4,
        radius: 11,
        disabled: busy,
      },
    );
  } else {
    const ownerName =
      (info as any).ownerName ||
      (library.lists.find((l) => l.id === info.id) || ({} as any)).ownerName ||
      (info.owner === user.info.id
        ? tr("你", "You", "あなた")
        : tr(
            `用户 ${info.owner}`,
            `User ${info.owner}`,
            `ユーザー ${info.owner}`,
          ));
    f.text(
      `${ownerName} · ${tr("仅所有者可管理", "Owner only", "所有者のみ管理可能")}`,
      x + pad,
      ty + 37,
      11.5,
      C.muted,
      400,
      innerW,
    );
  }
}

function drawDetailHeader(
  f: Frame,
  b: Box,
  backLabel: string,
  backAction: () => unknown,
  rightText: string,
  disabledBack = false,
) {
  uiButton(f, b.x, b.y, 120, 36, backLabel, "soft", backAction, {
    icon: I.back,
    iconSize: 15,
    size: 12.5,
    center: false,
    pad: 8,
    radius: 11,
    disabled: disabledBack,
  });
  f.text(
    rightText,
    b.x + b.w,
    b.y + 18,
    11,
    C.muted,
    600,
    Math.max(40, b.w - 128),
    "right",
  );
}

function drawEmptyDetails(f: Frame, box: Box, title: string, desc: string) {
  const h = Math.min(220, box.h);
  card(f, box.x, box.y, box.w, h, 18);
  const cx = box.x + box.w / 2;
  const cy = box.y + h / 2;
  f.rect(cx - 27, cy - 6, 54, 54, 17, C.tint);
  f.icon(I.music, cx, cy + 21, 26, C.accent);
  f.text(title, cx, cy - 42, 16, C.ink, 600, box.w - 30, "center");
  f.text(desc, cx, cy - 18, 12, C.muted, 400, box.w - 30, "center");
}

function drawDetailsDesktop(
  f: Frame,
  b: Box,
  track: Track,
  member: { list: TrackList; track: Track } | null,
) {
  const top = b.y + 48;
  const h = Math.max(80, b.h - 48);
  const leftW = Math.min(320, Math.max(260, Math.floor(b.w * 0.34)));
  const gap = 28;
  const rightX = b.x + leftW + gap;
  const rightW = b.w - leftW - gap;
  const coverSize = Math.min(leftW, 236);
  const titleLines = layoutLines(
    f,
    track.name || tr("未命名歌曲", "Untitled track", "無題の曲"),
    leftW - 2,
    23,
    700,
    2,
  );
  const album = track.album || "";
  const artist =
    track.artist || tr("未知艺人", "Unknown artist", "不明なアーティスト");
  const albumArtist = track.albumArtist || "";
  const albumArtistDiff = !!albumArtist && albumArtist !== artist;
  let leftTotal = coverSize + 18 + titleLines.length * 30 + 8 + 24;
  if (album) leftTotal += 22;
  if (albumArtistDiff) leftTotal += 20;
  leftTotal += 18 + 28 + 16 + 44 + 10;

  f.scroll(
    `detail:l:${track.id}`,
    { x: b.x, y: top, w: leftW, h },
    leftTotal,
    (topY) => {
      let y = topY;
      f.rect(b.x - 1, y - 1, coverSize + 2, coverSize + 2, 19, C.line);
      f.cover(track, b.x, y, coverSize, 18);
      y += coverSize + 18;
      y = drawLines(f, titleLines, b.x, y, 30, 23, C.ink, 700, leftW - 2);
      y += 8;
      f.text(artist, b.x, y + 12, 15, C.muted, 500, leftW);
      y += 24;
      if (album) {
        f.text(
          tr(`专辑 · ${album}`, `Album · ${album}`, `アルバム · ${album}`),
          b.x,
          y + 11,
          13,
          C.muted,
          400,
          leftW,
        );
        y += 22;
      }
      if (albumArtistDiff) {
        f.text(
          tr(
            `专辑艺人 · ${albumArtist}`,
            `Album artist · ${albumArtist}`,
            `アルバムアーティスト · ${albumArtist}`,
          ),
          b.x,
          y + 10,
          12.5,
          C.muted,
          400,
          leftW,
        );
        y += 20;
      }
      y += 18;
      drawMetaRow(f, b.x, y, leftW, track);
      y += 28 + 16;
      const gapP = 10;
      const playW = Math.floor((leftW - gapP) / 2);
      const addW = leftW - gapP - playW;
      drawPlayAndAdd(f, b.x, y, playW, addW, 44, track);
    },
  );

  const actions = detailActions(track);
  const memberH = detailMemberCardHeight(member);
  const actionsH = actionsCardHeight(actions.length);
  const rightTotal = memberH + 14 + actionsH + 8;
  f.scroll(
    `detail:r:${track.id}`,
    { x: rightX, y: top, w: rightW, h },
    rightTotal,
    (topY) => {
      let y = topY;
      drawMemberCard(f, rightX, y, rightW, member, track);
      y += memberH + 14;
      drawActionsCard(f, rightX, y, rightW, actions);
    },
  );
}

function drawDetailsMobile(
  f: Frame,
  b: Box,
  track: Track,
  member: { list: TrackList; track: Track } | null,
) {
  const top = b.y + 48;
  const h = Math.max(80, b.h - 48);
  const w = b.w;
  const cover = w < 300 ? 84 : 90;
  const infoX = b.x + cover + 14;
  const infoW = Math.max(80, w - cover - 14);
  const titleLines = layoutLines(
    f,
    track.name || tr("未命名歌曲", "Untitled track", "無題の曲"),
    infoW,
    19,
    700,
    2,
  );
  const album = track.album || "";
  const artist =
    track.artist || tr("未知艺人", "Unknown artist", "不明なアーティスト");
  const albumArtist = track.albumArtist || "";
  const albumArtistDiff = !!albumArtist && albumArtist !== artist;
  let infoH = titleLines.length * 24 + 6 + 18;
  if (album) infoH += 18;
  if (albumArtistDiff) infoH += 18;
  const heroH = Math.max(cover, infoH);
  const actions = detailActions(track);
  const memberH = detailMemberCardHeight(member);
  const actionsH = actionsCardHeight(actions.length);
  const total = heroH + 14 + 28 + 14 + 44 + 18 + memberH + 14 + actionsH + 10;

  f.scroll(
    `detail:body:${track.id}`,
    { x: b.x, y: top, w, h },
    total,
    (topY) => {
      let y = topY;
      f.rect(b.x - 1, y - 1, cover + 2, cover + 2, 16, C.line);
      f.cover(track, b.x, y, cover, 14);
      let iy = y + Math.max(2, Math.floor((heroH - infoH) / 2));
      iy = drawLines(f, titleLines, infoX, iy, 24, 19, C.ink, 700, infoW);
      iy += 6;
      f.text(artist, infoX, iy + 9, 13, C.muted, 500, infoW);
      iy += 18;
      if (album) {
        f.text(album, infoX, iy + 9, 12, C.muted, 400, infoW);
        iy += 18;
      }
      if (albumArtistDiff) {
        f.text(albumArtist, infoX, iy + 9, 12, C.muted, 400, infoW);
        iy += 18;
      }
      y += heroH + 14;
      drawMetaRow(f, b.x, y, w, track);
      y += 28 + 14;
      const gapP = 10;
      const playW = Math.min(122, Math.floor((w - gapP) / 2));
      const addW = w - gapP - playW;
      drawPlayAndAdd(f, b.x, y, playW, addW, 44, track);
      y += 44 + 18;
      drawMemberCard(f, b.x, y, w, member, track);
      y += memberH + 14;
      drawActionsCard(f, b.x, y, w, actions);
    },
  );
}

/* -------------------------------------------------------------------------- */
/* Detail modals                                                              */
/* -------------------------------------------------------------------------- */

function drawTagsModal(f: Frame, b: Box, track: Track) {
  if (!state.edit || state.edit.trackId !== track.id) {
    state.edit = {
      trackId: track.id,
      name: track.name || "",
      artist: track.artist || "",
      album: track.album || "",
      albumArtist: track.albumArtist || "",
      dirty: false,
    };
  }
  const e = state.edit;
  const cw = Math.min(460, b.w - 16);
  const pad = b.h < 520 ? 14 : 20;
  const labelH = 15;
  const gap = b.h < 520 ? 4 : 8;
  const baseCh = pad * 2 + 24 + 6 + 12 + 42;
  const maxInputH = b.h < 520 ? 36 : 42;
  const avail = Math.max(
    120,
    Math.min(baseCh + 4 * (labelH + maxInputH + gap), b.h - 12) - baseCh,
  );
  const inputH = Math.max(
    28,
    Math.min(maxInputH, Math.floor(avail / 4 - labelH - gap)),
  );
  const fieldH = labelH + inputH + gap;
  const ch = baseCh + 4 * fieldH;
  const cardH = Math.min(ch, b.h - 12);
  const cy = Math.max(b.y + 6, b.y + (b.h - cardH) / 2);
  const cx = b.x + (b.w - cw) / 2;
  modalBackdrop(f, b, { x: cx, y: cy, w: cw, h: cardH }, () => {});
  shadowCard(f, cx, cy, cw, cardH, 18);
  f.text(
    tr("编辑歌曲信息", "Edit track info", "曲情報を編集"),
    cx + pad,
    cy + pad + 10,
    18,
    C.ink,
    700,
    cw - 2 * pad - 40,
  );
  uiIconButton(
    f,
    cx + cw - pad - 30,
    cy + pad - 2,
    30,
    30,
    I.close,
    () => {
      state.modal = null;
    },
    { size: 15, color: C.muted },
  );
  let fy = cy + pad + 28;
  const fields: {
    key: string;
    label: string;
    prop: "name" | "artist" | "album" | "albumArtist";
    placeholder: string;
  }[] = [
    {
      key: "edit-name",
      label: tr("歌名", "Title", "曲名"),
      prop: "name",
      placeholder: tr("必填", "Required", "必須"),
    },
    {
      key: "edit-artist",
      label: tr("艺人", "Artist", "アーティスト"),
      prop: "artist",
      placeholder: tr("未知艺人", "Unknown artist", "不明なアーティスト"),
    },
    {
      key: "edit-album",
      label: tr("专辑", "Album", "アルバム"),
      prop: "album",
      placeholder: tr("可选", "Optional", "任意"),
    },
    {
      key: "edit-albumArtist",
      label: tr("专辑艺人", "Album artist", "アルバムアーティスト"),
      prop: "albumArtist",
      placeholder: tr("可选", "Optional", "任意"),
    },
  ];
  for (const field of fields) {
    f.text(field.label, cx + pad, fy + 7, 11, C.muted, 600, cw - 2 * pad);
    f.input(field.key, cx + pad, fy + labelH, cw - 2 * pad, inputH, {
      value: e[field.prop],
      placeholder: field.placeholder,
      maxLength: 120,
      onChange: (v) => {
        if (e[field.prop] !== v) {
          e[field.prop] = v;
          e.dirty = true;
        }
      },
      onSubmit: () => {
        saveEdit();
      },
    });
    fy += fieldH;
  }
  const by = cy + cardH - pad - 42;
  const btnW = Math.min(112, Math.floor((cw - pad * 2 - 10) / 2));
  const busy = state.busy.has(`edit:${e.trackId}`);
  const canSave = !busy && e.dirty && !!e.name.trim();
  f.button(
    "edit-cancel",
    tr("取消", "Cancel", "キャンセル"),
    cx + cw - pad - btnW * 2 - 10,
    by,
    btnW,
    () => {
      state.modal = null;
    },
    false,
    42,
    false,
  );
  f.button(
    "edit-save",
    busy ? tr("保存中…", "Saving…", "保存中…") : tr("保存", "Save", "保存"),
    cx + cw - pad - btnW,
    by,
    btnW,
    () => saveEdit(),
    true,
    42,
    !canSave,
  );
}

function drawPickModal(f: Frame, b: Box, track: Track) {
  const owned = library.lists.filter((l) => l.owner === user.info.id);
  const cw = Math.min(420, b.w - 16);
  const pad = 16;
  const rowH = 56;
  const fixedH = pad * 2 + 44 + 8 + 12 + 40;
  const availListH = Math.max(48, b.h - 12 - fixedH);
  let listH: number;
  if (!owned.length) {
    listH = Math.min(96, availListH);
  } else {
    const maxVisible = Math.min(owned.length, 7);
    listH = Math.max(48, Math.min(availListH, maxVisible * rowH));
  }
  const ch = fixedH + listH;
  const cardH = Math.min(ch, b.h - 12);
  const cy = Math.max(b.y + 6, b.y + (b.h - cardH) / 2);
  const cx = b.x + (b.w - cw) / 2;
  modalBackdrop(f, b, { x: cx, y: cy, w: cw, h: cardH }, () => {
    state.modal = null;
  });
  shadowCard(f, cx, cy, cw, cardH, 18);
  f.text(
    tr("加到歌单", "Add to playlist", "プレイリストに追加"),
    cx + pad,
    cy + pad + 9,
    18,
    C.ink,
    700,
    cw - 2 * pad - 36,
  );
  uiIconButton(
    f,
    cx + cw - pad - 30,
    cy + pad - 2,
    30,
    30,
    I.close,
    () => {
      state.modal = null;
    },
    { size: 15, color: C.muted },
  );
  const pickName = track.name || tr("未命名歌曲", "Untitled track", "無題の曲");
  f.text(
    tr(
      `选择要添加《${pickName}》的歌单`,
      `Choose a playlist for “${pickName}”`,
      `「${pickName}」の追加先を選択`,
    ),
    cx + pad,
    cy + pad + 29,
    11.5,
    C.muted,
    400,
    cw - 2 * pad,
  );
  const listX = cx + pad;
  const listW = cw - 2 * pad;
  const listTop = cy + pad + 44;
  if (!owned.length) {
    const ecx = listX + listW / 2;
    const ecy = listTop + listH / 2;
    f.icon(I.listAdd, ecx, ecy - 18, 24, C.faint);
    f.text(
      tr(
        "还没有自己的歌单",
        "No playlists yet",
        "プレイリストがまだありません",
      ),
      ecx,
      ecy + 8,
      13,
      C.ink,
      500,
      listW - 20,
      "center",
    );
    f.text(
      tr(
        "新建歌单后即可添加歌曲",
        "Create one to add tracks",
        "作成すると曲を追加できます",
      ),
      ecx,
      ecy + 26,
      11.5,
      C.muted,
      400,
      listW - 20,
      "center",
    );
    uiButton(
      f,
      ecx - 56,
      ecy + 42,
      112,
      30,
      tr("去新建歌单", "Create playlist", "新規作成"),
      "ghost",
      () => {
        state.modal = null;
        nav("manage");
      },
      { size: 12, center: true, pad: 6, radius: 9 },
    );
  } else {
    const total = owned.length * rowH + 4;
    f.scroll(
      "pick:lists",
      { x: listX, y: listTop, w: listW, h: listH },
      total,
      (topY, offset) => {
        const start = Math.max(0, Math.floor(offset / rowH));
        const end = Math.min(owned.length, Math.ceil((offset + listH) / rowH));
        for (let i = start; i < end; i++) {
          const l = owned[i];
          const y = topY + i * rowH;
          const rowHgt = 52;
          const busy = listBusy(l.id);
          const loaded = listIndex.loadedList[l.id];
          const contains = !!(
            loaded && loaded.tracks.some((t) => t.id === track.id)
          );
          const hover = f.hit(listX, y, listW, rowHgt, () => {
            if (busy) return;
            if (contains) {
              notify(
                tr(
                  `《${l.name}》已包含这首歌`,
                  `“${l.name}” already contains this track`,
                  `「${l.name}」には既にこの曲が含まれています`,
                ),
              );
              return;
            }
            addTrackToPlaylist(l.id);
          });
          if (contains) f.rect(listX, y, listW, rowHgt, 12, C.tint);
          else
            f.rect(
              listX,
              y,
              listW,
              rowHgt,
              12,
              hover && !busy ? C.soft : C.soft,
            );
          const cov: any =
            (loaded && loaded.tracks[0]) ||
            ({ id: l.id, picurl: l.picurl } as any);
          f.cover(cov, listX + 8, y + 7, 38, 8);
          const tx = listX + 56;
          const rightW = 64;
          f.text(
            l.name ||
              tr("未命名歌单", "Untitled playlist", "無題のプレイリスト"),
            tx,
            y + 18,
            14,
            contains ? C.accent : C.ink,
            600,
            Math.max(20, listW - 56 - rightW - 8),
          );
          let meta =
            (l.visibility ?? 0) === 1
              ? tr("公开", "Public", "公開")
              : tr("私有", "Private", "非公開");
          if (loaded) {
            const n = loaded.tracks.length;
            meta += ` · ${tr(`${n} 首`, `${n} track${n === 1 ? "" : "s"}`, `${n} 曲`)}`;
          }
          f.text(
            meta,
            tx,
            y + 35,
            11.5,
            C.muted,
            400,
            Math.max(20, listW - 56 - rightW - 8),
          );
          if (busy) {
            f.text(
              tr("添加中…", "Adding…", "追加中…"),
              listX + listW - 10,
              y + 26,
              11,
              C.muted,
              400,
              56,
              "right",
            );
          } else if (contains) {
            f.rect(listX + listW - 62, y + 13, 52, 26, 13, C.tint);
            f.text(
              tr("已包含", "Added", "追加済み"),
              listX + listW - 36,
              y + 26,
              11,
              C.accent,
              600,
              48,
              "center",
            );
          } else {
            f.rect(listX + listW - 56, y + 13, 46, 26, 13, C.accent);
            f.text(
              tr("添加", "Add", "追加"),
              listX + listW - 33,
              y + 26,
              11,
              "#ffffff",
              600,
              38,
              "center",
            );
          }
        }
      },
    );
  }
  const fy = cy + cardH - pad - 40;
  const small = cardH < ch;
  const footY = small ? cy + cardH - pad - 40 : fy;
  f.button(
    "pick-close",
    tr("关闭", "Close", "閉じる"),
    cx + cw - pad - 90,
    footY,
    90,
    () => {
      state.modal = null;
    },
    false,
    40,
    false,
  );
}

function drawDownloadModal(f: Frame, b: Box, track: Track) {
  const opts = buildDownloadOptions(track);
  const cw = Math.min(460, b.w - 16);
  const pad = 16;
  const rowH = 58;
  const fixedH = pad * 2 + 44 + 8 + 12 + 40;
  const availListH = Math.max(48, b.h - 12 - fixedH);
  const listH = Math.max(
    48,
    Math.min(availListH, Math.max(1, opts.length) * rowH),
  );
  const ch = fixedH + listH;
  const cardH = Math.min(ch, b.h - 12);
  const cy = Math.max(b.y + 6, b.y + (b.h - cardH) / 2);
  const cx = b.x + (b.w - cw) / 2;
  modalBackdrop(f, b, { x: cx, y: cy, w: cw, h: cardH }, () => {
    state.modal = null;
  });
  shadowCard(f, cx, cy, cw, cardH, 18);
  f.text(
    tr("下载与转换", "Download & convert", "ダウンロードと変換"),
    cx + pad,
    cy + pad + 9,
    18,
    C.ink,
    700,
    cw - 2 * pad - 36,
  );
  uiIconButton(
    f,
    cx + cw - pad - 30,
    cy + pad - 2,
    30,
    30,
    I.close,
    () => {
      state.modal = null;
    },
    { size: 15, color: C.muted },
  );
  f.text(
    `${track.artist || tr("未知艺人", "Unknown artist", "不明なアーティスト")} - ${track.name || tr("未命名歌曲", "Untitled track", "無題の曲")}`,
    cx + pad,
    cy + pad + 29,
    11.5,
    C.muted,
    400,
    cw - 2 * pad,
  );
  const listX = cx + pad;
  const listW = cw - 2 * pad;
  const listTop = cy + pad + 44;
  if (!opts.length) {
    f.text(
      tr(
        "暂无可用的下载或转换选项",
        "No options available",
        "利用可能なオプションなし",
      ),
      listX + listW / 2,
      listTop + listH / 2,
      13,
      C.muted,
      400,
      listW - 20,
      "center",
    );
  } else {
    const total = opts.length * rowH + 4;
    f.scroll(
      "dl:options",
      { x: listX, y: listTop, w: listW, h: listH },
      total,
      (topY, offset) => {
        const start = Math.max(0, Math.floor(offset / rowH));
        const end = Math.min(opts.length, Math.ceil((offset + listH) / rowH));
        for (let i = start; i < end; i++) {
          const opt = opts[i];
          const y = topY + i * rowH;
          const rowHgt = 54;
          const busyKey =
            opt.kind === "convert" ? `convert:${track.id}:${opt.profile}` : "";
          const busy = !!busyKey && state.busy.has(busyKey);
          const hover = f.hit(listX, y, listW, rowHgt, () => {
            if (busy) return;
            downloadOrConvert(opt);
          });
          f.rect(listX, y, listW, rowHgt, 12, hover && !busy ? C.soft : C.soft);
          f.rect(
            listX + 10,
            y + 12,
            30,
            30,
            10,
            opt.kind === "download" ? C.tint : "#f4f1ea",
          );
          f.icon(
            opt.kind === "download" ? I.download : I.convert,
            listX + 25,
            y + 27,
            16,
            C.accent,
          );
          const tx = listX + 52;
          const rightW = 66;
          f.text(
            opt.label,
            tx,
            y + 19,
            13.5,
            C.ink,
            600,
            Math.max(20, listW - 52 - rightW - 8),
          );
          f.text(
            opt.detail,
            tx,
            y + 37,
            11.5,
            C.muted,
            400,
            Math.max(20, listW - 52 - rightW - 8),
          );
          if (busy) {
            f.text(
              tr("转换中…", "Converting", "変換中…"),
              listX + listW - 10,
              y + 27,
              11,
              C.muted,
              400,
              58,
              "right",
            );
          } else if (opt.kind === "download") {
            f.rect(listX + listW - 66, y + 14, 56, 26, 13, C.accent);
            f.text(
              tr("下载", "Download", "DL"),
              listX + listW - 38,
              y + 27,
              11,
              "#ffffff",
              600,
              54,
              "center",
            );
          } else {
            f.rect(listX + listW - 66, y + 14, 56, 26, 13, C.tint);
            f.text(
              tr("转换", "Convert", "変換"),
              listX + listW - 38,
              y + 27,
              11,
              C.accent,
              600,
              54,
              "center",
            );
          }
        }
      },
    );
  }
  f.button(
    "dl-close",
    tr("关闭", "Close", "閉じる"),
    cx + cw - pad - 90,
    cy + cardH - pad - 40,
    90,
    () => {
      state.modal = null;
    },
    false,
    40,
    false,
  );
}

function drawDetailsModal(f: Frame, b: Box, track: Track) {
  if (!state.modal) return;
  if (state.modal.type === "tags") drawTagsModal(f, b, track);
  else if (state.modal.type === "pick") drawPickModal(f, b, track);
  else if (state.modal.type === "download") drawDownloadModal(f, b, track);
}

export function openTrackDetails(track: Track, modal?: "pick" | "download") {
  library.selected = track;
  nav("details", track.id);
  // Navigation clears the previous modal synchronously in routeChanged.
  if (modal) {
    scrollTo(modal === "pick" ? "pick:lists" : "dl:options", 0);
    state.modal = { type: modal };
  }
}

function drawDetails(f: Frame, b: Box) {
  if (user.state !== "logged") {
    f.text(
      tr("请先登录", "Please sign in", "ログインしてください"),
      b.x,
      b.y + 30,
      14,
      C.muted,
      400,
      b.w,
    );
    return;
  }
  const seg = path();
  const rawId = seg[1] !== undefined ? seg[1] : "";
  const timeRaw = seg[2] !== undefined ? seg[2] : "";
  const id = Number(rawId);
  const valid = !!rawId && Number.isInteger(id) && id > 0;
  const key = `${rawId}/${timeRaw}`;
  if (state.detail.key !== key) {
    const prevGen = state.detail.gen;
    state.detail = {
      key,
      id: valid ? id : 0,
      timeRaw,
      track: null,
      status: "idle",
      error: "",
      gen: prevGen + 1,
      timeApplied: "",
      memberSearched: "",
    };
    state.edit = null;
    if (valid) {
      const t = findTrackFor(id);
      if (t) {
        state.detail.track = t;
        state.detail.status = "ready";
      }
      scrollTo(`detail:l:${id}`, 0);
      scrollTo(`detail:r:${id}`, 0);
      scrollTo(`detail:body:${id}`, 0);
    }
  }
  const d = state.detail;
  if (!valid) {
    drawDetailHeader(
      f,
      b,
      tr("返回音乐库", "Library", "ライブラリ"),
      () => nav("home"),
      "",
    );
    drawEmptyDetails(
      f,
      { x: b.x, y: b.y + 48, w: b.w, h: Math.max(120, b.h - 48) },
      tr("未选择歌曲", "No track selected", "曲が未選択"),
      tr(
        "请从播放列表中选择一首歌曲查看详情。",
        "Select a track from a playlist.",
        "プレイリストから曲を選択してください",
      ),
    );
    return;
  }
  if (d.status === "idle") startDetailLoad(d);
  const loading = d.status === "idle" || d.status === "loading";
  if (loading) {
    drawDetailHeader(
      f,
      b,
      tr("返回音乐库", "Library", "ライブラリ"),
      () => nav("home"),
      `TRACK · #${id}`,
    );
    const h = Math.min(150, Math.max(100, b.h - 48));
    card(f, b.x, b.y + 48, b.w, h, 18);
    f.text(
      tr("正在读取歌曲信息…", "Loading track…", "曲情報を読み込み中…"),
      b.x + b.w / 2,
      b.y + 48 + h / 2 - 10,
      14,
      C.muted,
      500,
      b.w - 30,
      "center",
    );
    f.rect(b.x + 26, b.y + 48 + h / 2 + 14, (b.w - 52) * 0.6, 10, 5, C.soft);
    return;
  }
  if (d.status === "error" || !d.track) {
    const member = resolveMember(id);
    drawDetailHeader(
      f,
      b,
      member
        ? tr("返回歌单", "Playlist", "プレイリスト")
        : tr("返回音乐库", "Library", "ライブラリ"),
      member ? () => nav("list", member.list.info!.id) : () => nav("home"),
      `TRACK · #${id}`,
    );
    const box: Box = {
      x: b.x,
      y: b.y + 48,
      w: b.w,
      h: Math.max(160, b.h - 48),
    };
    const h = Math.min(196, box.h);
    card(f, box.x, box.y, box.w, h, 18);
    const cx = box.x + box.w / 2;
    f.text(
      tr("无法读取歌曲信息", "Couldn't load track", "曲情報を読み込めません"),
      cx,
      box.y + 46,
      16,
      C.ink,
      600,
      box.w - 30,
      "center",
    );
    f.text(
      d.error ||
        tr(
          "请稍后重试",
          "Please try again later",
          "後でもう一度お試しください",
        ),
      cx,
      box.y + 72,
      12,
      C.muted,
      400,
      box.w - 40,
      "center",
    );
    uiButton(
      f,
      cx - 54,
      box.y + 100,
      108,
      40,
      tr("重新加载", "Reload", "再読み込み"),
      "outline",
      () => retryDetail(id),
      {
        center: true,
        size: 13,
      },
    );
    return;
  }
  const member = resolveMember(id);
  const track = member ? member.track : d.track;
  if (!member && d.memberSearched !== key) ensureMemberSearch(d, track);
  if (d.timeApplied !== key) {
    d.timeApplied = key;
    maybeApplyTime(track, d);
  }
  if (state.modal) {
    drawDetailsModal(f, b, track);
    return;
  }
  drawDetailHeader(
    f,
    b,
    member
      ? tr("返回歌单", "Playlist", "プレイリスト")
      : tr("返回音乐库", "Library", "ライブラリ"),
    member ? () => nav("list", member.list.info!.id) : () => nav("home"),
    `TRACK · #${id}`,
  );
  if (b.w >= 620) {
    drawDetailsDesktop(f, b, track, member);
  } else {
    drawDetailsMobile(f, b, track, member);
  }
}

/* -------------------------------------------------------------------------- */
/* Exports                                                                    */
/* -------------------------------------------------------------------------- */

export const manage: Page = (f, b) => {
  setup();
  routeChanged(path());
  drawManage(f, b);
};

export const details: Page = (f, b) => {
  setup();
  routeChanged(path());
  drawDetails(f, b);
};
