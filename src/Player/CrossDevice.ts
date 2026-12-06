// file: CrossDevice.ts

import {
  msgcli,
  ClientInfo,
  ClientPlayingState,
  RemoteCommand,
  ClientsChangedEvent,
  ClientCommandEvent,
  ClientCommandResultEvent,
  PlayingStateNowPlaying,
  PlayingStateTrackInfo,
} from "../API/MessageClient";
import { playerCore, PlayResult } from "./PlayerCore";
import type { listenTogether } from "./ListenTogether";
import { user } from "../API/User";
import { api } from "../API/Api";
import { Api } from "../API/apidef";
import { listIndex } from "../Track/ListIndex";
import { uploads } from "../Track/Uploads";
import { Track } from "../Track/Track";
import { Callbacks, Action, SettingItem, numLimit } from "../Infra/utils";
import { Toast } from "../Infra/viewlib";
import { I } from "../I18n/I18n";

export type { ClientInfo, ClientPlayingState, RemoteCommand };

export interface CommandResult {
  ok: boolean;
  error?: string;
  roomId?: string;
}

const MAX_DEVICE_NAME_LEN = 64;
const VOLUME_DEBOUNCE_MS = 180;
const COMMAND_TIMEOUT_MS = 5000;

export function detectDefaultDeviceName(userAgent?: string): string {
  const ua =
    userAgent ?? (typeof navigator !== "undefined" ? navigator.userAgent : "");
  let browser = "Browser";
  if (/Electron\//i.test(ua)) browser = "Desktop";
  else if (/Edg(?:e|A|iOS)?\//i.test(ua)) browser = "Edge";
  else if (/OPR\/|Opera/i.test(ua)) browser = "Opera";
  else if (/Firefox\/|FxiOS\//i.test(ua)) browser = "Firefox";
  else if (/CriOS\//i.test(ua)) browser = "Chrome";
  else if (/Chrome\/|Chromium\//i.test(ua)) browser = "Chrome";
  else if (/Safari\//i.test(ua)) browser = "Safari";

  let os = "";
  if (/iPhone/i.test(ua)) os = "iOS";
  else if (/iPad/i.test(ua)) os = "iPadOS";
  else if (/iPod/i.test(ua)) os = "iOS";
  else if (/Android/i.test(ua)) os = "Android";
  else if (/Windows/i.test(ua)) os = "Windows";
  else if (/Macintosh|Mac OS X/i.test(ua)) os = "macOS";
  else if (/CrOS/i.test(ua)) os = "ChromeOS";
  else if (/Linux/i.test(ua)) os = "Linux";

  const combined = os ? `${browser} · ${os}` : browser;
  return combined.slice(0, MAX_DEVICE_NAME_LEN);
}

export function estimatePosition(
  playing: ClientPlayingState | null | undefined,
  serverNow: number,
): number {
  if (!playing) return 0;
  const base = Number.isFinite(playing.positionSec)
    ? Math.max(0, playing.positionSec)
    : 0;
  let pos = base;
  if (!playing.paused) {
    const rate =
      Number.isFinite(playing.playbackRate) && playing.playbackRate > 0
        ? playing.playbackRate
        : 1;
    const anchor = Number.isFinite(playing.anchorServerTime)
      ? playing.anchorServerTime
      : serverNow;
    const elapsedSec = Math.max(0, (serverNow - anchor) / 1000);
    pos = base + elapsedSec * rate;
  }
  if (Number.isFinite(playing.length) && playing.length > 0) {
    pos = Math.min(pos, playing.length);
  }
  return Math.max(0, pos);
}

interface PendingCommand {
  targetClientId: string;
  resolve: (res: CommandResult) => void;
  timer: ReturnType<typeof setTimeout>;
}

export const crossDevice = new (class CrossDevice {
  siDevice = new SettingItem("mcloud-device", "json", {
    name: "",
  });

  clients: ClientInfo[] = [];
  onClientsChanged = new Callbacks<Action>();
  onDeviceNameChanged = new Callbacks<Action>();

  private _inited = false;
  private _listening!: typeof listenTogether;
  private _creatingRoom: Promise<CommandResult> | null = null;
  private _stateReportQueued = false;
  private _stateReportSeq = 0;
  private _volumeDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private _cmdSeq = 0;
  private _pendingCommands = new Map<string, PendingCommand>();
  private _autoplayToast: Toast | null = null;
  private _openDialogHandler: ((ev?: MouseEvent) => void) | null = null;

  get deviceName(): string {
    const saved =
      typeof this.siDevice.data?.name === "string"
        ? this.siDevice.data.name.trim()
        : "";
    if (saved) return saved.slice(0, MAX_DEVICE_NAME_LEN);
    return detectDefaultDeviceName();
  }

  get selfClientId(): string | null {
    return msgcli.clientId;
  }

  get otherClients(): ClientInfo[] {
    const selfId = msgcli.clientId;
    return this.clients.filter((c) => c.id !== selfId);
  }

  getClient(clientId: string): ClientInfo | undefined {
    return this.clients.find((c) => c.id === clientId);
  }

  registerDialogOpener(fn: (ev?: MouseEvent) => void) {
    this._openDialogHandler = fn;
  }

  openUI(ev?: MouseEvent) {
    this._openDialogHandler?.(ev);
  }

  init(listening: typeof listenTogether) {
    if (this._inited) return;
    this._inited = true;
    this._listening = listening;

    msgcli.setClientName(this.deviceName);

    msgcli.listenEvent(
      "clients-changed",
      (data: ClientsChangedEvent) => {
        if (data && Array.isArray(data.clients)) {
          this.setClients(data.clients);
        }
      },
      true,
    );
    msgcli.listenEvent(
      "client-command",
      (data: ClientCommandEvent) => {
        this.handleIncomingCommand(data);
      },
      true,
    );
    msgcli.listenEvent(
      "client-command-result",
      (data: ClientCommandResultEvent) => {
        this.handleCommandResult(data);
      },
      true,
    );

    msgcli.onLogin.add(() => {
      this.handleLogin();
    });
    msgcli.onDisconnected.add(() => {
      this.handleDisconnect();
    });
    user.onSwitchedUser.add((userInfo) => {
      if (!userInfo) {
        this.handleLogout();
      }
    });

    playerCore.onTrackChanged.add(() => this.scheduleStateReport());
    playerCore.onStateChanged.add(() => {
      if (playerCore.isPlaying && this._autoplayToast) {
        this._autoplayToast.close();
        this._autoplayToast = null;
      }
      this.scheduleStateReport();
    });
    playerCore.onSeeked.add(() => this.scheduleStateReport());
    playerCore.onRateChanged.add(() => this.scheduleStateReport());
    playerCore.onVolumeChanged.add(() => this.scheduleVolumeStateReport());

    if (msgcli.connected && msgcli.loginState === "done") {
      this.handleLogin();
    }
  }

  async setDeviceName(name: string) {
    const normalized = (name ?? "").trim().slice(0, MAX_DEVICE_NAME_LEN);
    const finalName = normalized || detectDefaultDeviceName();
    this.siDevice.data = { ...this.siDevice.data, name: normalized };
    this.siDevice.save();
    await msgcli.setClientName(finalName);
    if (msgcli.clientId) {
      const self = this.clients.find((c) => c.id === msgcli.clientId);
      if (self) self.name = finalName;
    }
    this.onDeviceNameChanged.invoke();
    this.onClientsChanged.invoke();
    return finalName;
  }

  async refreshClients(): Promise<ClientInfo[]> {
    if (!msgcli.connected || msgcli.loginState !== "done") return [];
    const ans = await msgcli.sendQueryAsync({ cmd: "getClients" });
    if (ans.resp === "ok" && Array.isArray(ans.clients)) {
      this.setClients(ans.clients);
    }
    return this.clients;
  }

  private handleLogin() {
    this.refreshClients().catch(() => {});
    this.reportPlayingStateNow();
  }

  private handleDisconnect() {
    this.clearReportTimers();
    this.resolveAllPending("disconnected");
    this.setClients([]);
  }

  private handleLogout() {
    this.clearReportTimers();
    this.resolveAllPending("logged_out");
    this.setClients([]);
  }

  private setClients(clients: ClientInfo[]) {
    this.clients = clients;
    const onlineIds = new Set(clients.map((c) => c.id));
    for (const [cmdId, pending] of [...this._pendingCommands.entries()]) {
      if (!onlineIds.has(pending.targetClientId)) {
        this.finishPending(cmdId, { ok: false, error: "client_disconnected" });
      }
    }
    this.onClientsChanged.invoke();
  }

  private clearReportTimers() {
    ++this._stateReportSeq;
    this._stateReportQueued = false;
    if (this._volumeDebounceTimer != null) {
      clearTimeout(this._volumeDebounceTimer);
      this._volumeDebounceTimer = null;
    }
  }

  private scheduleStateReport() {
    if (!msgcli.connected || msgcli.loginState !== "done") return;
    if (this._volumeDebounceTimer != null) {
      clearTimeout(this._volumeDebounceTimer);
      this._volumeDebounceTimer = null;
    }
    if (this._stateReportQueued) return;
    this._stateReportQueued = true;
    const seq = ++this._stateReportSeq;
    queueMicrotask(() => {
      if (seq !== this._stateReportSeq) return;
      this._stateReportQueued = false;
      this.sendPlayingState();
    });
  }

  private scheduleVolumeStateReport() {
    if (!msgcli.connected || msgcli.loginState !== "done") return;
    if (this._stateReportQueued) return;
    if (this._volumeDebounceTimer != null) {
      clearTimeout(this._volumeDebounceTimer);
    }
    this._volumeDebounceTimer = setTimeout(() => {
      this._volumeDebounceTimer = null;
      this.sendPlayingState();
    }, VOLUME_DEBOUNCE_MS);
  }

  reportPlayingStateNow() {
    this.clearReportTimers();
    this.sendPlayingState();
  }

  buildPlayingStatePayload() {
    const track = playerCore.track;
    const hasTrack = Boolean(track && track.id);
    const nowPlaying: PlayingStateNowPlaying | null = hasTrack
      ? {
          listid: track!._bind?.list?.id ?? 0,
          position: track!._bind?.position ?? 0,
          trackid: track!.id,
          profile: playerCore.trackProfile?.profile ?? "",
        }
      : null;
    const duration = playerCore.duration;
    const trackInfo: PlayingStateTrackInfo | null = hasTrack
      ? {
          name: track!.name ?? "",
          artist: track!.artist ?? "",
          thumburl: track!.thumburl ?? "",
          length:
            typeof duration === "number" && Number.isFinite(duration)
              ? duration
              : track!.length ?? 0,
        }
      : null;
    const pos = playerCore.currentTime;
    const rate = playerCore.playbackRate;
    const vol = playerCore.volume;
    return {
      cmd: "playingState" as const,
      nowPlaying,
      trackInfo,
      paused: !playerCore.isPlaying,
      positionSec: typeof pos === "number" && Number.isFinite(pos) && pos >= 0 ? pos : 0,
      playbackRate:
        typeof rate === "number" && Number.isFinite(rate) && rate > 0 ? rate : 1,
      volume:
        typeof vol === "number" && Number.isFinite(vol)
          ? numLimit(vol, 0, 1)
          : 1,
      justStarted: false as const,
    };
  }

  private sendPlayingState() {
    if (!msgcli.connected || msgcli.loginState !== "done") return;
    try {
      msgcli.sendQuery(this.buildPlayingStatePayload(), null);
    } catch (err) {
      console.warn("[CrossDevice] failed to send playingState", err);
    }
  }

  private findTrackInList(
    tracks: Track[] | undefined,
    position: number | undefined,
    trackid: number,
  ): Track | null {
    if (!tracks || tracks.length === 0) return null;
    if (
      typeof position === "number" &&
      position >= 0 &&
      position < tracks.length &&
      tracks[position]?.id === trackid
    ) {
      return tracks[position];
    }
    return tracks.find((t) => t?.id === trackid) ?? null;
  }

  async resolveTrack(
    listid?: number,
    position?: number,
    trackid?: number,
  ): Promise<Track | null> {
    if (typeof trackid !== "number" || !Number.isFinite(trackid) || trackid <= 0) {
      return null;
    }
    if (typeof listid === "number" && Number.isFinite(listid) && listid > 0) {
      try {
        const list = listIndex.getList(listid);
        let found = this.findTrackInList(list.tracks, position, trackid);
        if (!found) {
          await list.fetch();
          found = this.findTrackInList(list.tracks, position, trackid);
        }
        if (found) return found;
      } catch (err) {
        console.warn("[CrossDevice] failed to resolve track from list", listid, err);
      }
    } else if (listid === 0 && uploads?.tracks?.length) {
      const found = this.findTrackInList(uploads.tracks, position, trackid);
      if (found) return found;
    }
    try {
      const info = await api.get<Api.Track>("tracks/" + trackid);
      if (info && info.id) {
        return new Track({ infoObj: info });
      }
    } catch (err) {
      console.warn("[CrossDevice] failed to fetch track", trackid, err);
    }
    return null;
  }

  private showAutoplayBlockedToast(trackName?: string) {
    if (this._autoplayToast) {
      this._autoplayToast.close();
      this._autoplayToast = null;
    }
    const msg = trackName
      ? I`Tap here to resume "${trackName}"`
      : I`Tap here to start playback`;
    const toast = Toast.show(msg, 15000);
    this._autoplayToast = toast;
    if (toast) {
      toast.toggleClass?.("clickable", true);
      toast.toggleClass?.("cross-device-toast", true);
      toast.onActive?.add(() => {
        toast.close();
        if (this._autoplayToast === toast) this._autoplayToast = null;
        playerCore.play();
      });
    }
  }

  private async handleIncomingCommand(ev: ClientCommandEvent) {
    if (!ev || !ev.command || !ev.commandId || !ev.fromClientId) return;
    let result: CommandResult = { ok: false, error: "unknown_error" };
    try {
      result = await this.executeCommand(ev.command);
    } catch (err) {
      console.error("[CrossDevice] error executing remote command", ev, err);
      result = {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      this.sendCommandResult(ev.fromClientId, ev.commandId, result);
      this.reportPlayingStateNow();
    }
  }

  private async executeCommand(cmd: RemoteCommand): Promise<CommandResult> {
    switch (cmd.action) {
      case "joinRoom":
        return this.joinDeviceRoom(cmd.roomId);
      case "inviteToRoom":
        return this.getOrCreateDeviceRoom();
      case "play": {
        if (!playerCore.track) return { ok: false, error: "no_track" };
        const res = await playerCore.playWithResult();
        if (!res.ok && res.error === "autoplay_blocked") {
          this.showAutoplayBlockedToast(playerCore.track?.name);
        }
        return res;
      }
      case "pause": {
        playerCore.pause();
        return { ok: true };
      }
      case "togglePlay": {
        if (playerCore.isPlaying) {
          playerCore.pause();
          return { ok: true };
        }
        if (!playerCore.track) return { ok: false, error: "no_track" };
        const res = await playerCore.playWithResult();
        if (!res.ok && res.error === "autoplay_blocked") {
          this.showAutoplayBlockedToast(playerCore.track?.name);
        }
        return res;
      }
      case "seek": {
        if (
          typeof cmd.positionSec !== "number" ||
          !Number.isFinite(cmd.positionSec) ||
          cmd.positionSec < 0
        ) {
          return { ok: false, error: "bad_arg" };
        }
        if (!playerCore.track) return { ok: false, error: "no_track" };
        const dur = playerCore.duration;
        const target =
          typeof dur === "number" && Number.isFinite(dur) && dur > 0
            ? Math.min(cmd.positionSec, dur)
            : cmd.positionSec;
        playerCore.currentTime = target;
        return { ok: true };
      }
      case "next": {
        const nextTrack = playerCore.getNextTrack(1);
        if (!nextTrack) return { ok: false, error: "no_next_track" };
        const res = await playerCore.loadTrackAt(nextTrack, 0, true, "");
        if (!res.ok && res.error === "autoplay_blocked") {
          this.showAutoplayBlockedToast(nextTrack.name);
        }
        return res;
      }
      case "prev": {
        const prevTrack = playerCore.getNextTrack(-1);
        if (!prevTrack) return { ok: false, error: "no_prev_track" };
        const res = await playerCore.loadTrackAt(prevTrack, 0, true, "");
        if (!res.ok && res.error === "autoplay_blocked") {
          this.showAutoplayBlockedToast(prevTrack.name);
        }
        return res;
      }
      case "setVolume": {
        if (typeof cmd.volume !== "number" || !Number.isFinite(cmd.volume)) {
          return { ok: false, error: "bad_arg" };
        }
        playerCore.volume = numLimit(cmd.volume, 0, 1);
        return { ok: true };
      }
      case "loadTrack": {
        if (
          typeof cmd.trackid !== "number" ||
          !Number.isFinite(cmd.trackid) ||
          cmd.trackid <= 0
        ) {
          return { ok: false, error: "bad_arg" };
        }
        const track = await this.resolveTrack(
          cmd.listid,
          cmd.position,
          cmd.trackid,
        );
        if (!track) return { ok: false, error: "track_not_found" };
        const pos =
          typeof cmd.positionSec === "number" &&
          Number.isFinite(cmd.positionSec) &&
          cmd.positionSec >= 0
            ? cmd.positionSec
            : 0;
        const autoplay = Boolean(cmd.autoplay);
        user._ignore_track_once = track;
        let res: PlayResult;
        try {
          res = await playerCore.loadTrackAt(track, pos, autoplay, "restore");
        } finally {
          if (user._ignore_track_once === track) {
            user._ignore_track_once = null;
          }
        }
        if (!res.ok && res.error === "autoplay_blocked") {
          this.showAutoplayBlockedToast(track.name);
        }
        return res;
      }
      default:
        return { ok: false, error: "unsupported_action" };
    }
  }

  private sendCommandResult(
    targetClientId: string,
    commandId: string,
    result: CommandResult,
  ) {
    if (!msgcli.connected || msgcli.loginState !== "done") return;
    try {
      msgcli.sendQuery({
        cmd: "clientCommandResult",
        targetClientId,
        commandId,
        ok: result.ok,
        error: result.ok ? undefined : result.error,
        roomId: result.ok ? result.roomId : undefined,
      }, null);
    } catch (err) {
      console.warn("[CrossDevice] failed to send clientCommandResult", err);
    }
  }

  private handleCommandResult(ev: ClientCommandResultEvent) {
    if (!ev || !ev.commandId) return;
    const pending = this._pendingCommands.get(ev.commandId);
    if (!pending || pending.targetClientId !== ev.fromClientId) return;
    this.finishPending(ev.commandId, {
      ok: Boolean(ev.ok),
      error: ev.ok ? undefined : ev.error || "failed",
      roomId: ev.ok ? ev.roomId : undefined,
    });
  }

  private finishPending(commandId: string, res: CommandResult) {
    const entry = this._pendingCommands.get(commandId);
    if (!entry) return;
    this._pendingCommands.delete(commandId);
    clearTimeout(entry.timer);
    entry.resolve(res);
  }

  private resolveAllPending(error: string) {
    for (const cmdId of [...this._pendingCommands.keys()]) {
      this.finishPending(cmdId, { ok: false, error });
    }
  }

  private showCommandErrorToast(clientId: string, error?: string) {
    const targetName = this.getClient(clientId)?.name;
    let msg: string;
    switch (error) {
      case "autoplay_blocked":
        msg = targetName
          ? I`Playback paused on "${targetName}". Tap Play on that device to start.`
          : I`Playback paused on target device. Tap Play on that device to start.`;
        break;
      case "already_in_room":
        msg = I`Leave the other room before connecting these devices.`;
        break;
      case "together_unsupported":
        msg = I`Update MusicCloud to use Listen Together on these devices.`;
        break;
      case "room_not_found":
        msg = I`Room not found.`;
        break;
      case "client_not_found":
      case "client_disconnected":
        msg = I`Device is no longer online.`;
        break;
      case "timeout":
        msg = I`Device did not respond.`;
        break;
      case "no_track":
        msg = I`No track loaded on that device.`;
        break;
      case "no_next_track":
      case "no_prev_track":
        msg = I`No more tracks in playlist.`;
        break;
      case "not_connected":
        msg = I`Not connected to server.`;
        break;
      default:
        msg = I`Remote command failed.`;
        break;
    }
    Toast.show(msg, 4000);
  }

  async sendCommand(
    clientId: string,
    command: RemoteCommand,
    options?: { silent?: boolean },
  ): Promise<CommandResult> {
    if (!msgcli.connected || msgcli.loginState !== "done") {
      const res: CommandResult = { ok: false, error: "not_connected" };
      if (!options?.silent) this.showCommandErrorToast(clientId, res.error);
      return res;
    }

    const commandId = `cmd_${Date.now()}_${++this._cmdSeq}`;
    let activeCmdId = commandId;

    const resultPromise = new Promise<CommandResult>((resolve) => {
      const timer = setTimeout(() => {
        this.finishPending(activeCmdId, { ok: false, error: "timeout" });
      }, COMMAND_TIMEOUT_MS);
      this._pendingCommands.set(commandId, {
        targetClientId: clientId,
        resolve,
        timer,
      });
    });

    msgcli.sendQueryAsync({
      cmd: "clientCommand",
      targetClientId: clientId,
      commandId,
      command,
    }).then(ans => {
      if (ans.resp !== "ok") {
        this.finishPending(activeCmdId, {
          ok: false,
          error: ans.reason || ans.resp || "failed",
        });
      } else if (ans.commandId && ans.commandId !== activeCmdId) {
        const entry = this._pendingCommands.get(activeCmdId);
        if (entry) {
          this._pendingCommands.delete(activeCmdId);
          activeCmdId = ans.commandId;
          this._pendingCommands.set(activeCmdId, entry);
        }
      }
    }).catch(err => {
      this.finishPending(activeCmdId, {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    });

    const result = await resultPromise;
    if (!result.ok && !options?.silent) {
      this.showCommandErrorToast(clientId, result.error);
    }
    return result;
  }

  private async getOrCreateDeviceRoom(): Promise<CommandResult> {
    if (!msgcli.connected || msgcli.loginState !== "done") return { ok: false, error: "not_connected" };
    const room = this._listening.room;
    if (room) return { ok: true, roomId: room.roomId };
    // Two device cards may be selected before the create response arrives.
    if (this._creatingRoom) return this._creatingRoom;
    this._creatingRoom = this._listening.createRoom("host").then(res => ({
      ok: res.ok, roomId: res.room?.roomId, error: res.error,
    }));
    try {
      return await this._creatingRoom;
    } finally {
      this._creatingRoom = null;
    }
  }

  private async joinDeviceRoom(roomId?: string): Promise<CommandResult> {
    if (typeof roomId !== "string" || !roomId.trim()) return { ok: false, error: "bad_arg" };
    const { ok, error } = await this._listening.joinRoom(roomId, true);
    return { ok, error };
  }

  isInSameRoom(clientId: string): boolean {
    return Boolean(this._listening.room?.members.some(m => m.clientId === clientId));
  }

  async listenWith(client: ClientInfo): Promise<boolean> {
    if (this.isInSameRoom(client.id)) return true;
    let result: CommandResult;
    try {
      if (!this._listening.room && !playerCore.isPlaying && client.playing?.trackid &&
          (!client.playing.paused || !playerCore.track?.id)) {
        // Keep the selected device's track and position; join its room here.
        const invite = await this.sendCommand(client.id, { action: "inviteToRoom" }, { silent: true });
        result = invite.ok ? await this.joinDeviceRoom(invite.roomId) : invite;
      } else {
        const host = await this.getOrCreateDeviceRoom();
        result = host.ok
          ? await this.sendCommand(client.id, { action: "joinRoom", roomId: host.roomId }, { silent: true })
          : host;
      }
    } catch {
      result = { ok: false, error: "failed" };
    }
    if (!result.ok) {
      // Loading the track can take longer than the command timeout. Room membership
      // is enough to confirm that the device joined; playback has its own status.
      if (result.error === "timeout" && this.isInSameRoom(client.id)) return true;
      const unsupported = ["unsupported_action", "client_unsupported", "bad_arg", "unknownCmd"].includes(result.error ?? "");
      this.showCommandErrorToast(client.id, unsupported ? "together_unsupported" : result.error);
    }
    return result.ok;
  }

  async pullFrom(client: ClientInfo): Promise<boolean> {
    const playing = client?.playing;
    if (!playing || !playing.trackid) {
      Toast.show(I`No track loaded on that device.`, 3000);
      return false;
    }
    const track = await this.resolveTrack(
      playing.listid,
      playing.position,
      playing.trackid,
    );
    if (!track) {
      Toast.show(I`Failed to load track.`, 3000);
      return false;
    }
    const pos = estimatePosition(playing, msgcli.getServerNow());
    user._ignore_track_once = track;
    let res: PlayResult;
    try {
      res = await playerCore.loadTrackAt(track, pos, true, "restore");
    } finally {
      if (user._ignore_track_once === track) {
        user._ignore_track_once = null;
      }
    }
    if (!res.ok) {
      if (res.error === "autoplay_blocked") {
        this.showAutoplayBlockedToast(track.name);
      }
      return false;
    }
    if (!playing.paused) {
      this.sendCommand(client.id, { action: "pause" }, { silent: true });
    }
    return true;
  }

  async pushTo(client: ClientInfo): Promise<boolean> {
    const track = playerCore.track;
    if (!track || !track.id) {
      Toast.show(I`No track is currently playing.`, 3000);
      return false;
    }
    const pos = playerCore.currentTime;
    const positionSec =
      typeof pos === "number" && Number.isFinite(pos) && pos >= 0 ? pos : 0;
    const wasPlaying = playerCore.isPlaying;
    const listid = track._bind?.list?.id ?? 0;
    const position = track._bind?.position ?? 0;
    const trackid = track.id;

    const res = await this.sendCommand(client.id, {
      action: "loadTrack",
      listid,
      position,
      trackid,
      positionSec,
      autoplay: wasPlaying,
    });
    if (wasPlaying && (res.ok || res.error === "autoplay_blocked")) {
      playerCore.pause();
    }
    return res.ok;
  }
})();
