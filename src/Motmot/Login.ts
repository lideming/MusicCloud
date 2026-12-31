import { tr } from "./Locale";
import { user, playerCore, listIndex, Track, uploads } from "../main";
import type { Api } from "../API/apidef";
import type { TrackList } from "../Track/TrackList";

export function loginFailure(err: unknown, restoring = false): unknown {
  const message = err instanceof Error ? err.message : String(err ?? "");
  if (restoring && /^HTTP status (401|403|450)$/.test(message))
    return new Error(
      tr(
        "登录已过期，请重新登录",
        "Session expired. Please sign in again.",
        "ログインの有効期限が切れました。再度ログインしてください",
      ),
    );
  if (
    message === "proof_failed" ||
    message === "login_failed" ||
    message === "HTTP status 401" ||
    message === "HTTP status 403"
  )
    return new Error(
      tr(
        "用户名或密码不正确",
        "Incorrect username or password",
        "ユーザー名またはパスワードが正しくありません",
      ),
    );
  if (message === "invalid_proof" || /proof of work/i.test(message))
    return new Error(
      tr(
        "验证失败，请重试",
        "Verification failed. Please try again.",
        "認証に失敗しました。もう一度お試しください",
      ),
    );
  if (/Failed to fetch|NetworkError|Load failed|fetch failed/i.test(message))
    return new Error(
      tr(
        "无法连接服务器，请检查网络或服务器地址",
        "Server unreachable. Check network/address.",
        "サーバーに接続できません。アドレスを確認してください",
      ),
    );
  if (/aborted|timed? ?out/i.test(message))
    return new Error(
      tr(
        "连接服务器超时，请检查服务器地址或网络",
        "Server connection timed out. Check address/network.",
        "接続がタイムアウトしました。アドレスを確認してください",
      ),
    );
  return err;
}

export function registerFailure(err: unknown): unknown {
  const message = err instanceof Error ? err.message : String(err ?? "");
  if (message === "dup_user" || /same username/i.test(message))
    return new Error(
      tr(
        "该用户名已存在",
        "That username is already taken",
        "そのユーザー名はすでに使われています",
      ),
    );
  if (
    message === "invalid_proof" ||
    message === "proof_failed" ||
    /proof of work/i.test(message)
  )
    return new Error(
      tr(
        "验证失败，请重试",
        "Verification failed. Please try again.",
        "認証に失敗しました。もう一度お試しください",
      ),
    );
  if (message === "bad_arg" || /Invalid arguments/i.test(message))
    return new Error(
      tr(
        "请求参数无效",
        "Invalid request parameters",
        "リクエストパラメータが無効です",
      ),
    );
  return loginFailure(err);
}
export function invalidResponse() {
  return new Error(
    tr(
      "登录失败，请检查服务器地址",
      "Sign-in failed. Check the server address.",
      "ログインできません。サーバーを確認してください",
    ),
  );
}

export function restoreSession(baseUrl: string) {
  const preload = window["preload"];
  const info = user.info;
  if (preload?.inputToken) info.token = preload.inputToken;
  else if (info.lastBaseUrl && info.lastBaseUrl !== baseUrl) {
    info.token = "";
    info.passwd = undefined;
  }
  if (!info.token && !(info.username && info.passwd)) {
    user.setState("none");
    return;
  }
  const preLogin =
    preload?.preLoginTask ??
    (info.token && preload?.fetchUser(baseUrl, info.token));
  return user.login(
    preLogin ? { preLogin, isAutoLogin: true } : { info, isAutoLogin: true },
  );
}

let restoringTrack: Track | null | undefined;
export function restoringQueue() {
  return restoringTrack !== undefined && playerCore.track === restoringTrack;
}
export async function restorePlaying(playing: Api.TrackLocation) {
  if (!playing.trackid) return;
  const current = playing.track ? new Track({ infoObj: playing.track }) : null;
  restoringTrack = current;
  try {
    if (current) {
      user._ignore_track_once = current;
      await playerCore.setTrack(current, false, "restore");
    }
    const list: TrackList = playing.listid
      ? listIndex.getList(playing.listid)
      : uploads;
    await list.fetch();
    if (playerCore.track !== current || user.state !== "logged") return;
    const position =
      list.tracks[playing.position]?.id === playing.trackid
        ? playing.position
        : list.tracks.findIndex((t) => t.id === playing.trackid);
    const track = list.tracks[position];
    if (!track) return;
    if (!current) {
      user._ignore_track_once = track;
      await playerCore.setTrack(track, false, "restore");
      return;
    }
    // Adopt the list slot in place. Reloading the player here would cancel a
    // user's pending play/seek and discard any in-flight lyrics request.
    const info = track.toApiTrack();
    current.updateFromApiTrack({
      ...info,
      lyrics: current.lyrics ?? info.lyrics,
    });
    current._bind = { list, position };
    // The uploads store owns UploadTrack objects with extra upload state.
    if (list !== uploads) {
      list.tracks[position] = current;
      const shuffled = list.tracksSuffled;
      const i = shuffled?.indexOf(track) ?? -1;
      if (shuffled && i >= 0) shuffled[i] = current;
    }
  } catch (error) {
    console.warn("[User] could not restore the playback queue", error);
  } finally {
    restoringTrack = undefined;
    user.onStateChanged.invoke();
  }
}
