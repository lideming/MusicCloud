// file: ListenTogether.ts

import {
  msgcli,
  LtControlMode,
  LtMemberInfo,
  LtPlaybackState,
  LtRoomSnapshot,
  MusicPrepareEvent,
  MusicRoundEvent,
  LtRoomUpdatedEvent,
  LtStateUpdatedEvent,
  MusicResultEvent,
  LtInitialStatePayload,
  PlayingStateNowPlaying,
  PlayingStateTrackInfo,
} from "../API/MessageClient";
import { playerCore, PlayResult } from "./PlayerCore";
import { playerFX } from "./PlayerFX";
import { crossDevice } from "./CrossDevice";
import {
  isMicrophoneCaptureSupported,
  requestMicrophoneStream,
  stopMediaStream,
  recordMicrophone,
} from "./AcousticSync";
import { estimateMusicOffsets } from "./MusicSpectrum";
import { user } from "../API/User";
import { router } from "../Infra/Router";
import { Callbacks, Action, numLimit } from "../Infra/utils";
import { Toast } from "../Infra/viewlib";
import { I } from "../I18n/I18n";

export type {
  LtControlMode,
  LtMemberInfo,
  LtPlaybackState,
  LtRoomSnapshot,
  MusicPrepareEvent,
  MusicRoundEvent,
  MusicResultEvent,
};

export type CalibrationPhase =
  | "idle"
  | "preparing"
  | "recording"
  | "listening"
  | "verifying"
  | "analyzing"
  | "done"
  | "error";

export interface CalibrationStatus {
  phase: CalibrationPhase;
  detectedCount?: number;
  totalCount?: number;
  error?: string;
}

interface MusicCalibration {
  id: string;
  revision: number;
  round: number;
  origin: "manual" | "automatic" | "participant";
  clients: string[];
  mic: MediaStream | null;
  abort: AbortController;
  marker: Awaited<ReturnType<typeof playerFX.markMusic>> | null;
  timer?: ReturnType<typeof setTimeout>;
  settle?: ReturnType<typeof setTimeout>;
}

// A remote prepare cancels the local start timer. Stagger listeners so that the
// first enabled member normally wins without other members even opening a mic.
const AUTO_SETTLE_MS = 2500;
const AUTO_MEMBER_STAGGER_MS = 800;
const AUTO_RETRY_MS = 25000;
interface AutoCalibration {
  activation: AbortController;
  ready: boolean;
  failures: number;
  timer?: ReturnType<typeof setTimeout>;
}

const DRIFT_INTERVAL_NORMAL_MS = 1000;
const DRIFT_INTERVAL_CALIBRATED_MS = 1000;
const DRIFT_DEADBAND_NORMAL_SEC = 0.25;
const DRIFT_DEADBAND_CALIBRATED_SEC = 0.15;
const DRIFT_SEEK_THRESHOLD_SEC = 1.5;
const MANUAL_TRIM_LIMIT_MS = 100;

export function parseRoomId(input: string): string {
  const trimmed = (input ?? "").trim();
  if (!trimmed) return "";
  const hashMatch = trimmed.match(/#lt\/([A-Za-z0-9_-]+)/i);
  if (hashMatch) return hashMatch[1];
  const pathMatch = trimmed.match(/(?:^|\/)lt\/([A-Za-z0-9_-]+)/i);
  if (pathMatch) return pathMatch[1];
  return trimmed;
}

export function estimateLtPosition(
  state: LtPlaybackState | null | undefined,
  serverNow: number,
): number {
  if (!state) return 0;
  const base = Number.isFinite(state.positionSec)
    ? Math.max(0, state.positionSec)
    : 0;
  let pos = base;
  if (!state.paused) {
    const rate =
      Number.isFinite(state.playbackRate) && state.playbackRate > 0
        ? state.playbackRate
        : 1;
    const anchor = Number.isFinite(state.anchorServerTime)
      ? state.anchorServerTime
      : serverNow;
    const elapsedSec = Math.max(0, (serverNow - anchor) / 1000);
    pos = base + elapsedSec * rate;
  }
  if (Number.isFinite(state.length) && state.length > 0) {
    pos = Math.min(pos, state.length);
  }
  return Math.max(0, pos);
}

export const listenTogether = new (class ListenTogether {
  room: LtRoomSnapshot | null = null;
  inaccessibleTrackName: string | null = null;
  pendingJoinRoomId: string | null = null;
  manualTrimMs = 0;
  calibrationStatus: CalibrationStatus = { phase: "idle" };

  onRoomChanged = new Callbacks<Action>();
  onCalibrationChanged = new Callbacks<Action>();

  private _inited = false;
  private _openDialogHandler: ((ev?: MouseEvent) => void) | null = null;
  private _applyDepth = 0;
  private _applySeq = 0;
  private _lastAppliedRevision = -1;
  private _expectedPllRate: number | null = null;
  private _expectedSeekTarget: number | null = null;
  private _suppressSeekEchoUntil = 0;
  private _nominalPlaybackRate = 1;
  private _statePushQueued = false;
  private _statePushSeq = 0;
  private _driftTimer: ReturnType<typeof setInterval> | null = null;
  private _driftIntervalMs = 0;
  private _autoplayToast: Toast | null = null;

  private _music: MusicCalibration | null = null;
  private _auto: AutoCalibration | null = null;
  private _lastMusicId: string | null = null;
  private _pendingPrepare?: MusicPrepareEvent;
  // Room-position bias of this media element when the last mic verification passed.
  // Used only to keep the coarse playback controller from undoing that acoustic alignment.
  private _verifiedMediaBias = 0;

  get inRoom(): boolean {
    return this.room !== null;
  }

  get isHost(): boolean {
    return Boolean(
      this.room && msgcli.clientId && this.room.hostClientId === msgcli.clientId,
    );
  }

  get canControl(): boolean {
    return Boolean(
      this.room && (this.room.controlMode === "all" || this.isHost),
    );
  }

  get selfMember(): LtMemberInfo | null {
    if (!this.room || !msgcli.clientId) return null;
    return this.room.members.find((m) => m.clientId === msgcli.clientId) ?? null;
  }

  get isCalibrated(): boolean {
    return Boolean(this.room?.calibratedAt);
  }

  get effectiveSyncDelayMs(): number {
    if (!this.inRoom) return 0;
    const base = this.selfMember?.syncDelayMs ?? 0;
    const safeBase = Number.isFinite(base) ? base : 0;
    return Math.max(0, Math.min(2000, safeBase + this.manualTrimMs));
  }

  get applyingRemoteState(): boolean {
    return this._applyDepth > 0;
  }

  get isCalibrating(): boolean {
    return !!this._music;
  }

  isInSameRoom(clientId: string): boolean {
    return Boolean(this.room?.members.some((m) => m.clientId === clientId));
  }

  formatSameAccountError(error?: string, targetName?: string): string {
    switch (error) {
      case "unknownCmd":
        return I`Server needs an update to add devices directly.`;
      case "client_unsupported":
        return targetName
          ? I`Refresh MusicCloud on "${targetName}" to use Listen Together.`
          : I`Refresh MusicCloud on that device to use Listen Together.`;
      case "client_not_found":
        return I`Device is no longer online.`;
      case "already_in_room":
        return I`That device is already in another room.`;
      case "not_connected":
        return I`Not connected to server.`;
      default:
        return I`Failed to update room devices.`;
    }
  }

  get canStartAcousticCalibration(): boolean {
    return Boolean(
      this.inRoom &&
      this.room!.members.length >= 2 &&
      this.room!.members.length <= 4 &&
      this.playingRoomTrack &&
      !this._music &&
      !playerFX.isNativeAudioBypass &&
      isMicrophoneCaptureSupported(),
    );
  }

  registerDialogOpener(fn: (ev?: MouseEvent) => void) {
    this._openDialogHandler = fn;
  }

  openUI(ev?: MouseEvent) {
    this._openDialogHandler?.(ev);
  }

  init() {
    if (this._inited) return;
    this._inited = true;

    router.addRoute({
      path: ["lt"],
      onNav: (arg) => {
        const code = parseRoomId(arg.remaining[0] ?? "");
        if (code) {
          this.pendingJoinRoomId = code;
          if (msgcli.connected && msgcli.loginState === "done" && !this.inRoom) {
            this.joinRoom(code).catch(() => {});
          }
        }
        this.openUI();
      },
    });

    msgcli.listenEvent(
      "lt-room-updated",
      (data: LtRoomUpdatedEvent) => this.handleRoomUpdated(data),
      true,
    );
    msgcli.listenEvent(
      "lt-state-updated",
      (data: LtStateUpdatedEvent) => this.handleStateUpdated(data),
      true,
    );
    msgcli.listenEvent("lt-music-prepare", (e: MusicPrepareEvent) => void this.prepareMusic(e), true);
    msgcli.listenEvent("lt-music-capture", (e: MusicRoundEvent) => this.captureMusic(e), true);
    msgcli.listenEvent("lt-music-result", (e: MusicResultEvent) => this.musicResult(e), true);

    msgcli.onLogin.add(() => {
      if (this.pendingJoinRoomId && !this.inRoom) {
        const code = this.pendingJoinRoomId;
        this.joinRoom(code).catch(() => {});
      }
    });

    msgcli.onDisconnected.add(() => {
      if (this.inRoom || this._music) {
        this.clearRoomState();
      }
    });

    user.onSwitchedUser.add((userInfo) => {
      if (!userInfo && (this.inRoom || this._music)) {
        this.clearRoomState();
      }
    });

    playerCore.onTrackChanged.add(() => {
      this.playbackDiscontinuity();
      if (!this.inRoom || this.applyingRemoteState) return;
      this.inaccessibleTrackName = null;
      if (this.canControl) this.scheduleStatePush();
    });

    playerCore.onStateChanged.add(() => {
      if (playerCore.state !== "playing") this.playbackDiscontinuity();
      if (playerCore.isPlaying && this._autoplayToast) {
        this._autoplayToast.close();
        this._autoplayToast = null;
      }
      if (!this.inRoom) return;
      if (!this.applyingRemoteState && this.canControl) {
        this.scheduleStatePush();
      }
      this.syncDriftLoop();
      this.updateAutoTimer();
      this.resumePendingPrepare();
    });

    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        if (this._auto && !this._auto.ready) this.setAutomaticCalibration(false);
        if (this._music && this._music.origin !== "participant") this.cancelAcousticCalibration();
      }
      this.updateAutoTimer();
    });
    playerCore.audio.addEventListener("seeking", () => this.playbackDiscontinuity());
    playerCore.onSeeked.add(() => {
      this.playbackDiscontinuity();
      this.resumePendingPrepare();
      if (!this.inRoom || this.applyingRemoteState) return;
      if (
        this._expectedSeekTarget !== null &&
        Date.now() < this._suppressSeekEchoUntil &&
        typeof playerCore.currentTime === "number" &&
        Math.abs(playerCore.currentTime - this._expectedSeekTarget) < 0.75
      ) {
        return;
      }
      this._expectedSeekTarget = null;
      if (this.canControl) this.scheduleStatePush();
    });

    playerCore.onRateChanged.add(() => {
      if (!this.inRoom || this.applyingRemoteState) {
        return;
      }
      const rate = playerCore.playbackRate;
      if (
        this._expectedPllRate !== null &&
        typeof rate === "number" &&
        Math.abs(rate - this._expectedPllRate) < 1e-3
      ) {
        return;
      }
      this._expectedPllRate = null;
      this.playbackDiscontinuity();
      if (typeof rate === "number" && Number.isFinite(rate) && rate > 0) {
        this._nominalPlaybackRate = rate;
      }
      if (this.canControl) this.scheduleStatePush();
    });
  }

  getInviteUrl(): string {
    if (!this.room) return "";
    const base =
      typeof window !== "undefined" ? window.location.href.split("#")[0] : "";
    return `${base}#lt/${encodeURIComponent(this.room.roomId)}`;
  }

  async copyInviteLink(): Promise<boolean> {
    const url = this.getInviteUrl();
    if (!url) return false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
      } else if (typeof document !== "undefined") {
        const ta = document.createElement("textarea");
        ta.value = url;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      } else {
        return false;
      }
      Toast.show(I`Invite link copied.`, 2500);
      return true;
    } catch {
      Toast.show(I`Failed to copy invite link.`, 3000);
      return false;
    }
  }

  buildCurrentPlaybackPayload(): LtInitialStatePayload {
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
            typeof duration === "number" && Number.isFinite(duration) ? duration : (track!.length ?? 0),
        }
      : null;
    const pos = playerCore.currentTime;
    const rate = this._nominalPlaybackRate;
    return {
      nowPlaying,
      trackInfo,
      paused: !playerCore.isPlaying,
      positionSec: typeof pos === "number" && Number.isFinite(pos) && pos >= 0 ? pos : 0,
      playbackRate: typeof rate === "number" && Number.isFinite(rate) && rate > 0 ? rate : 1,
    };
  }

  async createRoom(
    controlMode: LtControlMode = "host",
  ): Promise<{ ok: boolean; room?: LtRoomSnapshot; error?: string }> {
    if (!msgcli.connected || msgcli.loginState !== "done") {
      return { ok: false, error: "not_connected" };
    }
    const rate = playerCore.playbackRate;
    this._nominalPlaybackRate =
      typeof rate === "number" && Number.isFinite(rate) && rate > 0 ? rate : 1;

    const initialState = playerCore.track?.id
      ? this.buildCurrentPlaybackPayload()
      : undefined;

    const ans = await msgcli.sendQueryAsync({
      cmd: "lt.create",
      controlMode,
      initialState,
    });
    if (ans.resp !== "ok" || !ans.room) {
      return { ok: false, error: ans.reason || ans.resp || "failed" };
    }

    this.enterRoom(ans.room);
    void msgcli.syncClock(5).catch(() => {});
    return { ok: true, room: ans.room };
  }

  async joinRoom(
    roomIdOrUrl: string,
  ): Promise<{ ok: boolean; room?: LtRoomSnapshot; error?: string }> {
    const roomId = parseRoomId(roomIdOrUrl);
    if (!roomId) {
      return { ok: false, error: "invalid_room_id" };
    }
    if (this.room?.roomId === roomId) return { ok: true, room: this.room };
    if (!msgcli.connected || msgcli.loginState !== "done") {
      this.pendingJoinRoomId = roomId;
      return { ok: false, error: "not_connected" };
    }

    this.pendingJoinRoomId = null;
    const ans = await msgcli.sendQueryAsync({
      cmd: "lt.join",
      roomId,
    });
    if (ans.resp !== "ok" || !ans.room) {
      return { ok: false, error: ans.reason || ans.resp || "failed" };
    }

    this.enterRoom(ans.room);
    void msgcli
      .syncClock(5)
      .then(() => {
        if (this.inRoom) this.runDriftCheck();
      })
      .catch(() => {});

    if (ans.room.state) {
      await this.applyRemoteState(ans.room.state, true);
    }
    return { ok: true, room: ans.room };
  }

  async addSameAccountDevice(
    targetClientId: string,
  ): Promise<{ ok: boolean; room?: LtRoomSnapshot; error?: string }> {
    if (!targetClientId) return { ok: false, error: "bad_arg" };
    if (this.isInSameRoom(targetClientId)) return { ok: true, room: this.room! };
    if (!msgcli.connected || msgcli.loginState !== "done") {
      return { ok: false, error: "not_connected" };
    }

    const initialState = !this.inRoom ? this.buildCurrentPlaybackPayload() : null;
    const ans = await msgcli.sendQueryAsync({
      cmd: "lt.addClient",
      targetClientId,
      ...(!this.inRoom ? { controlMode: "host" as const } : {}),
      ...(initialState?.nowPlaying ? { initialState } : {}),
    });
    if (ans.resp !== "ok" || !ans.room) {
      return { ok: false, error: ans.reason || ans.resp || "failed" };
    }

    const room: LtRoomSnapshot = ans.room;
    if (this.room?.roomId !== room.roomId) {
      this.enterRoom(room);
      void msgcli
        .syncClock(5)
        .then(() => {
          if (this.inRoom) this.runDriftCheck();
        })
        .catch(() => {});
      if (room.state) {
        if (room.state.updatedByClientId === msgcli.clientId) {
          this._lastAppliedRevision = Math.max(
            this._lastAppliedRevision,
            room.state.revision,
          );
        } else {
          await this.applyRemoteState(room.state, true);
        }
      }
    } else {
      this.room = room;
      this.onRoomChanged.invoke();
    }
    return { ok: true, room };
  }

  async removeSameAccountDevice(
    targetClientId: string,
  ): Promise<{ ok: boolean; room?: LtRoomSnapshot; error?: string }> {
    if (!targetClientId) return { ok: false, error: "bad_arg" };
    if (!this.inRoom || !msgcli.connected || msgcli.loginState !== "done") {
      return { ok: false, error: "not_connected" };
    }
    const ans = await msgcli.sendQueryAsync({
      cmd: "lt.removeClient",
      targetClientId,
    });
    if (ans.resp !== "ok" || !ans.room) {
      return { ok: false, error: ans.reason || ans.resp || "failed" };
    }
    this.room = ans.room;
    this.onRoomChanged.invoke();
    return { ok: true, room: ans.room };
  }

  async leaveRoom(): Promise<void> {
    const wasConnected = msgcli.connected && msgcli.loginState === "done";
    const wasInRoom = this.inRoom;
    this.clearRoomState();
    if (wasInRoom && wasConnected) {
      try {
        await msgcli.sendQueryAsync({ cmd: "lt.leave" });
      } catch {}
    }
  }

  async setControlMode(controlMode: LtControlMode): Promise<boolean> {
    if (!this.inRoom || !msgcli.connected || msgcli.loginState !== "done") {
      return false;
    }
    const ans = await msgcli.sendQueryAsync({
      cmd: "lt.setControlMode",
      controlMode,
    });
    if (ans.resp === "ok" && ans.room) {
      this.room = ans.room;
      this.onRoomChanged.invoke();
      return true;
    }
    return false;
  }

  async transferHost(targetClientId: string): Promise<boolean> {
    if (!this.inRoom || !msgcli.connected || msgcli.loginState !== "done") {
      return false;
    }
    const ans = await msgcli.sendQueryAsync({
      cmd: "lt.transferHost",
      targetClientId,
    });
    if (ans.resp === "ok" && ans.room) {
      this.room = ans.room;
      this.onRoomChanged.invoke();
      return true;
    }
    return false;
  }

  setManualTrimMs(trimMs: number) {
    const clamped = Number.isFinite(trimMs)
      ? Math.round(numLimit(trimMs, -MANUAL_TRIM_LIMIT_MS, MANUAL_TRIM_LIMIT_MS))
      : 0;
    if (this._music) return;
    this.manualTrimMs = clamped;
    if (this.inRoom) {
      playerFX.setSyncDelayMs(this.effectiveSyncDelayMs);
    }
    this.onRoomChanged.invoke();
  }

  private get playingRoomTrack() {
    return (
      !!this.room?.state &&
      !this.room.state.paused &&
      playerCore.state === "playing" &&
      !playerCore.audio.seeking &&
      this.room.state.trackid === playerCore.track?.id
    );
  }

  async resetAcousticCalibration(): Promise<boolean> {
    if (!this.room?.calibratedAt || !msgcli.connected) return false;
    const ans = await msgcli.sendQueryAsync({
      cmd: "lt.musicReset",
      roomId: this.room.roomId,
      calibratedAt: this.room.calibratedAt,
    });
    return ans.resp === "ok";
  }

  private beginMusic(id: string, revision: number, origin: MusicCalibration["origin"]): MusicCalibration {
    const run: MusicCalibration = {
      id,
      revision,
      origin,
      round: 0,
      clients: [],
      mic: null,
      abort: new AbortController(),
      marker: null,
    };
    this._music = run;
    this.updateAutoTimer();
    this.stopDriftLoop(false);
    this.armTimeout(run);
    return run;
  }

  private armTimeout(run: MusicCalibration) {
    clearTimeout(run.timer);
    run.timer = setTimeout(() => this.failMusic(run, "calibration_timeout"), 29000);
  }

  get automaticCalibration(): boolean { return this._auto !== null; }

  private get autoEligible(): boolean {
    return this.canStartAcousticCalibration && msgcli.connected && !!this.selfMember &&
      !document.hidden && !this.applyingRemoteState && !this._statePushQueued &&
      !this.room?.activeCalibrationId && !this.isCalibrated;
  }

  private stopAuto() {
    if (!this._auto) return;
    clearTimeout(this._auto.timer);
    this._auto.activation.abort();
    this._auto = null;
  }

  async setAutomaticCalibration(enabled: boolean): Promise<void> {
    if (enabled === this.automaticCalibration) return;
    if (!enabled) {
      this.stopAuto();
      if (this._music?.origin === "automatic") this.cancelAcousticCalibration();
      if (!this._music && !this.isCalibrated) this.setCalibrationStatus({ phase: "idle" });
      else this.onCalibrationChanged.invoke();
      return;
    }
    if (!this.inRoom || !msgcli.connected || document.hidden) return;
    if (playerFX.isNativeAudioBypass || !isMicrophoneCaptureSupported()) {
      this.setCalibrationStatus({ phase: "error", error: playerFX.isNativeAudioBypass ? "native_audio_unsupported" : "mic_unsupported" });
      return;
    }
    const auto: AutoCalibration = { activation: new AbortController(), ready: false, failures: 0 };
    this._auto = auto;
    if (this.autoEligible) {
      // The first measurement can use even a one-time grant from this gesture.
      auto.ready = true;
      await this.startMusic("automatic", true);
      return;
    }
    if (!this._music && !this.isCalibrated) this.setCalibrationStatus({ phase: "preparing" });
    else this.onCalibrationChanged.invoke();
    try {
      await Promise.all([
        playerFX.prepareMusicAudio(auto.activation.signal),
        requestMicrophoneStream().then(stopMediaStream),
      ]);
      if (this._auto !== auto) return;
      auto.ready = true;
      if (!this._music && !this.isCalibrated) this.setCalibrationStatus({ phase: "idle" });
      this.updateAutoTimer();
    } catch (error) {
      if (this._auto !== auto) return;
      this.stopAuto();
      this.setCalibrationStatus({ phase: "error", error: this.microphoneError(error) });
    }
  }

  private updateAutoTimer(newSegment = false) {
    const auto = this._auto;
    if (!auto) return;
    if (newSegment || !auto.ready || !this.autoEligible) {
      clearTimeout(auto.timer);
      auto.timer = undefined;
      if (newSegment) auto.failures = 0;
    }
    if (!auto.ready || !this.autoEligible || auto.timer !== undefined) return;
    const slot = this.room!.members.findIndex(m => m.clientId === msgcli.clientId);
    const delay = auto.failures ? AUTO_RETRY_MS * Math.min(auto.failures, 3) : AUTO_SETTLE_MS;
    auto.timer = setTimeout(() => {
      auto.timer = undefined;
      if (this._auto === auto && this.autoEligible) void this.startMusic("automatic", false);
    }, delay + slot * AUTO_MEMBER_STAGGER_MS);
  }

  private microphoneError(error: unknown) {
    return (error as Error)?.name === "NotAllowedError" ? "mic_denied" : "calibration_failed";
  }

  async startAcousticCalibration(): Promise<boolean> {
    return this.startMusic("manual", true);
  }

  private async startMusic(origin: "manual" | "automatic", userGesture: boolean): Promise<boolean> {
    if (!this.canStartAcousticCalibration || !msgcli.connected || !this.room?.state) return false;
    const roomId = this.room.roomId;
    const run = this.beginMusic(crypto.randomUUID(), this.room.state.revision, origin);
    this.setCalibrationStatus({ phase: "preparing" });
    try {
      if (!userGesture) {
        // A tab may have received a one-time grant, or the user may have revoked
        // access between tracks. Never open a new permission dialog on a timer.
        const permission = await navigator.permissions?.query({ name: "microphone" as PermissionName }).catch(() => null);
        if (this._music !== run) return false;
        // Some browsers can grant getUserMedia but do not implement the
        // microphone permission query. Use the grant made at switch-on there.
        if (permission && permission.state !== "granted") {
          this.failMusic(run, "mic_reauthorize", false);
          return false;
        }
      }
      const audio = playerFX.prepareMusicAudio(run.abort.signal);
      const microphone = requestMicrophoneStream().then((mic) => {
        if (this._music !== run) {
          stopMediaStream(mic);
          return;
        }
        run.mic = mic;
        for (const track of mic.getTracks())
          track.addEventListener("ended", () => this.failMusic(run, "mic_failed"), {
            once: true,
            signal: run.abort.signal,
          });
      });
      await Promise.all([audio, microphone]);
      if (this._music !== run) return false;
      const ans = await msgcli.sendQueryAsync({
        cmd: "lt.musicStart",
        roomId,
        revision: run.revision,
        calibrationId: run.id,
      });
      if (ans.resp !== "ok") {
        this.failMusic(run, ans.reason || ans.resp, false);
        return false;
      }
      return this._music === run;
    } catch (err) {
      this.failMusic(
        run,
        this.microphoneError(err),
      );
      return false;
    }
  }

  cancelAcousticCalibration() {
    if (this._music) this.failMusic(this._music, "calibration_interrupted");
  }

  private enterRoom(room: LtRoomSnapshot) {
    if (this.room && this.room.roomId !== room.roomId) this.clearRoomState();
    this.stopDriftLoop(false);
    this.room = room;
    this.inaccessibleTrackName = null;
    this.manualTrimMs = 0;
    this._lastAppliedRevision = room.state?.revision ?? -1;
    this._nominalPlaybackRate =
      room.state && Number.isFinite(room.state.playbackRate) && room.state.playbackRate > 0
        ? room.state.playbackRate
        : 1;
    this.calibrationStatus = room.calibratedAt
      ? {
          phase: "done",
          detectedCount: room.members.filter((m) => m.acousticOffsetMs != null).length,
          totalCount: room.members.length,
        }
      : { phase: "idle" };

    if (this.effectiveSyncDelayMs > 0) {
      playerFX.setSyncDelayMs(this.effectiveSyncDelayMs);
    } else {
      playerFX.setSyncDelayMs(0);
    }

    this.syncDriftLoop();
    this.onRoomChanged.invoke();
    this.onCalibrationChanged.invoke();
  }

  private clearRoomState() {
    ++this._applySeq;
    ++this._statePushSeq;
    this._statePushQueued = false;
    this.stopDriftLoop(true);
    this.stopAuto();
    this.releaseMusic();
    this._pendingPrepare = undefined;
    this._verifiedMediaBias = 0;
    if (this._autoplayToast) {
      this._autoplayToast.close();
      this._autoplayToast = null;
    }

    playerFX.setSyncDelayMs(0);
    this._nominalPlaybackRate = 1;
    this.setAudioPlaybackRate(1);

    this.room = null;
    this.inaccessibleTrackName = null;
    this.manualTrimMs = 0;
    this._lastAppliedRevision = -1;
    this.calibrationStatus = { phase: "idle" };

    this.onRoomChanged.invoke();
    this.onCalibrationChanged.invoke();
  }

  private releaseMusic() {
    const run = this._music;
    if (!run) return;
    this._lastMusicId = run.id;
    this._music = null;
    clearTimeout(run.timer);
    clearTimeout(run.settle);
    run.abort.abort();
    stopMediaStream(run.mic);
  }

  private failMusic(run: MusicCalibration, error: string, notify = true) {
    if (this._music !== run) return;
    this.releaseMusic();
    playerFX.setSyncDelayMs(this.effectiveSyncDelayMs);
    const auto = this._auto;
    if (auto && run.origin !== "manual") {
      const retry = ["insufficient_detections", "verification_failed", "calibration_timeout", "calibration_busy", "calibration_interrupted", "delay_out_of_range"].includes(error);
      if (retry) ++auto.failures;
      else if (run.origin === "automatic" && error !== "playback_changed") this.stopAuto();
    }
    this.setCalibrationStatus({ phase: "error", error });
    this.syncDriftLoop();
    this.updateAutoTimer();
    if (notify && msgcli.connected)
      void msgcli.sendQueryAsync({ cmd: "lt.musicCancel", calibrationId: run.id }).catch(() => {});
  }

  private playbackDiscontinuity() {
    this.cancelAcousticCalibration();
    if (this.room?.calibratedAt) {
      void this.resetAcousticCalibration().catch(() => {});
      this.clearVerifiedMusic();
    }
    this.updateAutoTimer(true);
  }

  private clearVerifiedMusic() {
    if (this.room) {
      this.room.calibratedAt = null;
      for (const m of this.room.members) {
        m.acousticOffsetMs = null;
        m.syncDelayMs = 0;
      }
    }
    this.manualTrimMs = 0;
    this._verifiedMediaBias = 0;
    playerFX.setSyncDelayMs(0);
    if (this.calibrationStatus.phase === "done") this.setCalibrationStatus({ phase: "idle" });
  }

  private setCalibrationStatus(status: CalibrationStatus) {
    this.calibrationStatus = status;
    this.onCalibrationChanged.invoke();
  }

  private setAudioPlaybackRate(rate: number) {
    if (!playerCore.audio) return;
    if (Math.abs(playerCore.audio.playbackRate - rate) < 1e-4) return;
    // Media element ratechange fires asynchronously in browsers; match against
    // the expected PLL rate instead of a synchronous boolean flag.
    this._expectedPllRate = rate;
    playerCore.audio.playbackRate = rate;
  }

  private seekWithoutEcho(targetPos: number) {
    this._expectedSeekTarget = targetPos;
    this._suppressSeekEchoUntil = Date.now() + 600;
    this._applyDepth++;
    try {
      playerCore.currentTime = targetPos;
    } finally {
      this._applyDepth--;
    }
  }

  private scheduleStatePush() {
    if (!this.inRoom || !this.canControl || this.applyingRemoteState) return;
    if (!msgcli.connected || msgcli.loginState !== "done") return;
    if (this._statePushQueued) return;
    this._statePushQueued = true;
    const seq = ++this._statePushSeq;
    queueMicrotask(() => {
      if (seq !== this._statePushSeq) return;
      this._statePushQueued = false;
      this.pushStateNow();
      this.updateAutoTimer();
    });
  }

  private pushStateNow() {
    if (!this.inRoom || !this.canControl || this.applyingRemoteState) return;
    if (!msgcli.connected || msgcli.loginState !== "done") return;
    const payload = this.buildCurrentPlaybackPayload();
    msgcli
      .sendQueryAsync({
        cmd: "lt.updateState",
        ...payload,
      })
      .then((ans) => {
        if (ans.resp === "ok" && typeof ans.revision === "number") {
          this._lastAppliedRevision = Math.max(
            this._lastAppliedRevision,
            ans.revision,
          );
        }
      })
      .catch((err) => {
        console.warn("[ListenTogether] failed to push state", err);
      });
  }

  private handleRoomUpdated(ev: LtRoomUpdatedEvent) {
    if (!ev || !ev.room) return;
    if (!this.inRoom) {
      const joinedSelf =
        Boolean(msgcli.clientId) &&
        ev.room.members.some((m) => m.clientId === msgcli.clientId);
      if (!joinedSelf) return;
      this.enterRoom(ev.room);
      void msgcli
        .syncClock(5)
        .then(() => {
          if (this.inRoom) this.runDriftCheck();
        })
        .catch(() => {});
      if (ev.room.state) {
        if (ev.room.state.updatedByClientId === msgcli.clientId) {
          this._lastAppliedRevision = Math.max(
            this._lastAppliedRevision,
            ev.room.state.revision,
          );
        } else {
          void this.applyRemoteState(ev.room.state, true);
        }
      }
      return;
    }
    if (this.room!.roomId !== ev.room.roomId) return;

    const stillMember = !msgcli.clientId || ev.room.members.some((m) => m.clientId === msgcli.clientId);
    if (!stillMember) {
      if (
        this.room!.state?.trackid &&
        playerCore.track?.id === this.room!.state.trackid &&
        playerCore.isPlaying
      ) {
        playerCore.pause();
      }
      this.clearRoomState();
      return;
    }

    const wasVerified = this.isCalibrated;
    const run = this._music;
    const membersChanged =
      this.room!.members.length !== ev.room.members.length ||
      this.room!.members.some((m) => !ev.room.members.some((n) => n.clientId === m.clientId));
    this.room = ev.room;
    if (run && (membersChanged || (run.round && ev.room.activeCalibrationId !== run.id))) {
      this.failMusic(run, "calibration_interrupted", false);
    }
    if (wasVerified && !ev.room.calibratedAt) this.clearVerifiedMusic();
    if (!this._music) playerFX.setSyncDelayMs(this.effectiveSyncDelayMs);
    this.updateAutoTimer(membersChanged);
    this.syncDriftLoop();
    this.onRoomChanged.invoke();
  }

  private handleStateUpdated(ev: LtStateUpdatedEvent) {
    if (!ev || !this.inRoom || ev.roomId !== this.room!.roomId) return;
    const state = ev.state;
    if (state && this.room!.state && state.revision <= this.room!.state.revision) return;
    if (this._music) this.failMusic(this._music, "playback_changed", false);
    if (this.isCalibrated) this.clearVerifiedMusic();
    if (state) {
      this.room!.state = state;
    } else {
      this.room!.state = null;
    }

    // State changes invalidate any previous run on the server, even when our
    // cached room snapshot still includes its activeCalibrationId.
    this.room!.activeCalibrationId = null;
    this.updateAutoTimer(true);

    // Anti-echo: don't re-load or seek ourselves on our own broadcast
    if (state && msgcli.clientId && state.updatedByClientId === msgcli.clientId) {
      this._lastAppliedRevision = Math.max(this._lastAppliedRevision, state.revision);
      if (Number.isFinite(state.playbackRate) && state.playbackRate > 0) {
        this._nominalPlaybackRate = state.playbackRate;
      }
      this.syncDriftLoop();
      this.onRoomChanged.invoke();
      return;
    }

    void this.applyRemoteState(state, false);
    this.onRoomChanged.invoke();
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
        if (this.inRoom && this.room?.state && !this.room.state.paused) {
          const freshPos = estimateLtPosition(
            this.room.state,
            msgcli.getServerNow(),
          );
          this._applyDepth++;
          try {
            playerCore.currentTime = freshPos;
          } finally {
            this._applyDepth--;
          }
        }
        void playerCore.play();
      });
    }
  }

  private async applyRemoteState(
    state: LtPlaybackState | null,
    force: boolean,
  ): Promise<void> {
    if (!state) return;
    if (!force && state.revision <= this._lastAppliedRevision) return;
    this._lastAppliedRevision = Math.max(
      this._lastAppliedRevision,
      state.revision,
    );

    const applySeq = ++this._applySeq;
    const rate =
      Number.isFinite(state.playbackRate) && state.playbackRate > 0
        ? state.playbackRate
        : 1;
    this._nominalPlaybackRate = rate;

    this._applyDepth++;
    try {
      if (!state.trackid) {
        this.inaccessibleTrackName = null;
        if (playerCore.isPlaying) playerCore.pause();
        this.stopDriftLoop(false);
        return;
      }

      let track =
        playerCore.track && playerCore.track.id === state.trackid
          ? playerCore.track
          : null;
      if (!track) {
        track = await crossDevice.resolveTrack(
          state.listid,
          state.position,
          state.trackid,
        );
      }

      if (applySeq !== this._applySeq || !this.inRoom) return;

      if (!track) {
        this.inaccessibleTrackName = state.trackName || `#${state.trackid}`;
        if (playerCore.isPlaying) playerCore.pause();
        this.stopDriftLoop(false);
        this.onRoomChanged.invoke();
        return;
      }

      this.inaccessibleTrackName = null;
      const targetPos = estimateLtPosition(state, msgcli.getServerNow());
      const sameLoaded =
        playerCore.track === track && playerCore.audioLoaded;

      let res: PlayResult = { ok: true };
      if (sameLoaded) {
        this.setAudioPlaybackRate(rate);
        if (state.paused) {
          playerCore.pause();
          const cur = playerCore.currentTime ?? 0;
          if (!Number.isFinite(cur) || Math.abs(cur - targetPos) > 0.05) {
            this.seekWithoutEcho(targetPos);
          }
        } else {
          const cur = playerCore.currentTime ?? 0;
          const threshold = this.isCalibrated ? 0.15 : 0.35;
          if (
            !playerCore.isPlaying ||
            !Number.isFinite(cur) ||
            Math.abs(cur - targetPos) > threshold
          ) {
            this.seekWithoutEcho(targetPos);
          }
          if (!playerCore.isPlaying) {
            res = await playerCore.playWithResult();
          }
        }
      } else {
        this._expectedSeekTarget = targetPos;
        this._suppressSeekEchoUntil = Date.now() + 1000;
        user._ignore_track_once = track;
        try {
          res = await playerCore.loadTrackAt(
            track,
            targetPos,
            !state.paused,
            "restore",
          );
        } finally {
          if (user._ignore_track_once === track) {
            user._ignore_track_once = null;
          }
        }
        if (applySeq !== this._applySeq || !this.inRoom) return;
        this.setAudioPlaybackRate(rate);
        if (!state.paused && res.ok) {
          const freshPos = estimateLtPosition(state, msgcli.getServerNow());
          const cur = playerCore.currentTime ?? 0;
          if (Number.isFinite(cur) && Math.abs(cur - freshPos) > 0.4) {
            this.seekWithoutEcho(freshPos);
          }
        }
      }

      if (applySeq !== this._applySeq || !this.inRoom) return;
      if (!res.ok && res.error === "autoplay_blocked") {
        this.showAutoplayBlockedToast(track.name);
      }
      this.syncDriftLoop();
      this.onRoomChanged.invoke();
    } finally {
      this._applyDepth--;
      this.updateAutoTimer();
      this.resumePendingPrepare();
    }
  }

  private shouldRunDriftLoop(): boolean {
    const state = this.room?.state;
    return Boolean(
      this.inRoom &&
      !this._music &&
      state &&
      !state.paused &&
      state.trackid > 0 &&
      !this.inaccessibleTrackName &&
      playerCore.track?.id === state.trackid &&
      playerCore.isPlaying,
    );
  }

  private syncDriftLoop() {
    if (!this.shouldRunDriftLoop()) {
      this.stopDriftLoop(false);
      return;
    }
    const desiredInterval = this.isCalibrated
      ? DRIFT_INTERVAL_CALIBRATED_MS
      : DRIFT_INTERVAL_NORMAL_MS;
    if (this._driftTimer != null && this._driftIntervalMs === desiredInterval) {
      return;
    }
    this.stopDriftLoop(false);
    this._driftIntervalMs = desiredInterval;
    this._driftTimer = setInterval(() => {
      this.runDriftCheck();
    }, desiredInterval);
  }

  private stopDriftLoop(resetToUnity: boolean) {
    if (this._driftTimer != null) {
      clearInterval(this._driftTimer);
      this._driftTimer = null;
      this._driftIntervalMs = 0;
    }
    const targetRate = resetToUnity ? 1 : this._nominalPlaybackRate;
    this.setAudioPlaybackRate(targetRate);
  }

  runDriftCheck() {
    if (!this.shouldRunDriftLoop()) {
      this.stopDriftLoop(false);
      return;
    }
    const state = this.room!.state!;
    const targetRate =
      Number.isFinite(state.playbackRate) && state.playbackRate > 0 ? state.playbackRate : 1;
    const targetPos = estimateLtPosition(state, msgcli.getServerNow());
    const currentPos = playerCore.currentTime;
    if (typeof currentPos !== "number" || !Number.isFinite(currentPos)) return;

    const drift = currentPos - targetPos - this._verifiedMediaBias;
    const absDrift = Math.abs(drift);
    const deadband = this.isCalibrated ? DRIFT_DEADBAND_CALIBRATED_SEC : DRIFT_DEADBAND_NORMAL_SEC;

    if (absDrift <= deadband) {
      this.setAudioPlaybackRate(targetRate);
    } else if (absDrift < DRIFT_SEEK_THRESHOLD_SEC) {
      const nudge = numLimit(absDrift * 0.18, 0.015, 0.06);
      const nextRate = drift > 0 ? Math.max(0.5, targetRate - nudge) : targetRate + nudge;
      this.setAudioPlaybackRate(nextRate);
    } else {
      this.setAudioPlaybackRate(targetRate);
      this.seekWithoutEcho(targetPos);
    }
  }

  private resumePendingPrepare() {
    const e = this._pendingPrepare;
    if (!e || this.applyingRemoteState || !this.playingRoomTrack) return;
    this._pendingPrepare = undefined;
    if (e.roomId === this.room?.roomId && e.revision === this.room.state?.revision) void this.prepareMusic(e);
  }

  private async prepareMusic(e: MusicPrepareEvent) {
    if (
      !this.room ||
      this.room.roomId !== e.roomId ||
      !msgcli.clientId ||
      !e.clients.includes(msgcli.clientId) ||
      this._lastMusicId === e.calibrationId
    )
      return;
    const slot = e.clients.indexOf(msgcli.clientId);
    let run = this._music;
    // Only the initiating gesture can supply a microphone. Never prompt on a broadcast.
    if ((!run || run.id !== e.calibrationId) && (slot === 0 || e.round !== 1)) return;
    if (!run || run.id !== e.calibrationId) {
      // The host may already be playing while this phone is buffering or applying
      // the same seek. The room waits for every ready reply before recording.
      if (slot !== 0 && e.revision === this.room.state?.revision && !this.room.state?.paused &&
          (this.applyingRemoteState || !this.playingRoomTrack)) {
        this._pendingPrepare = e;
        return;
      }
      if (run) this.failMusic(run, "calibration_busy", false);
      run = this.beginMusic(e.calibrationId, e.revision, "participant");
    }
    if (e.round !== run.round + 1) return;
    if (
      !this.playingRoomTrack ||
      e.revision !== this.room.state?.revision ||
      this.applyingRemoteState ||
      (slot === 0 && !run.mic)
    ) {
      this.failMusic(run, "playback_changed");
      return;
    }
    run.round = e.round;
    run.clients = e.clients;
    const { signal } = run.abort;
    this.armTimeout(run);
    this.setCalibrationStatus({
      phase: e.round === 2 ? "verifying" : "listening",
      totalCount: e.clients.length,
    });
    try {
      const marker =
        run.marker ?? (await playerFX.markMusic(slot, e.clients.length, slot === 0, signal));
      if (signal.aborted) return;
      run.marker = marker;
      if (e.round === 2) playerFX.setSyncDelayMs(e.delays![slot]);
      const ans = await msgcli.sendQueryAsync({
        cmd: "lt.musicReady",
        calibrationId: run.id,
        round: e.round,
        delayMs: playerFX.syncDelayMs,
      });
      if (ans.resp !== "ok" && !signal.aborted && run.round === e.round)
        this.failMusic(run, ans.reason || ans.resp);
    } catch (err) {
      if (!signal.aborted)
        this.failMusic(run, err instanceof Error ? err.message : "calibration_failed");
    }
  }

  private captureMusic(e: MusicRoundEvent) {
    const run = this._music;
    if (
      !run?.mic ||
      run.id !== e.calibrationId ||
      run.round !== e.round ||
      run.settle !== undefined ||
      this.room?.roomId !== e.roomId
    )
      return;
    // Discard audio already queued before participants installed their markers / delays.
    run.settle = setTimeout(() => void this.measureMusic(run), 2200);
  }

  private async measureMusic(run: MusicCalibration) {
    if (this._music !== run) return;
    const round = run.round;
    const { signal } = run.abort;
    try {
      this.setCalibrationStatus({
        phase: round === 2 ? "verifying" : "recording",
        totalCount: run.clients.length,
      });
      const mic = await recordMicrophone(4000, playerFX.ctx, run.mic!, signal);
      if (signal.aborted) return;
      if (!this.playingRoomTrack) throw new Error("playback_changed");
      const reference = run.marker!.finish();
      this.setCalibrationStatus({ phase: "analyzing" });
      const matches = estimateMusicOffsets(reference, mic, run.clients.length, diagnostics =>
        console.debug("[ListenTogether] music measurement", round, diagnostics));
      if (matches.length !== run.clients.length || matches.some((m) => !m || !Number.isFinite(m.lagMs)))
        throw new Error("insufficient_detections");
      run.settle = undefined;
      const ans = await msgcli.sendQueryAsync({
        cmd: "lt.musicMeasure",
        calibrationId: run.id,
        round,
        lagsMs: matches.map((m) => m!.lagMs),
      });
      if (ans.resp !== "ok" && !signal.aborted) this.failMusic(run, ans.reason || ans.resp);
    } catch (err) {
      if (!signal.aborted)
        this.failMusic(run, err instanceof Error ? err.message : "calibration_failed");
    }
  }

  private musicResult(e: MusicResultEvent) {
    const run = this._music;
    if (this.room?.roomId !== e.roomId) return;
    if (this._pendingPrepare?.calibrationId === e.calibrationId) this._pendingPrepare = undefined;
    if (!run || run.id !== e.calibrationId) {
      // A local failure releases its microphone before the cancellation reply arrives.
      if (!run && this.room.activeCalibrationId === e.calibrationId) {
        this.room.activeCalibrationId = null;
        this.updateAutoTimer();
      }
      return;
    }
    this.room = e.room;
    if (e.error || run.round !== 2 || !this.room.calibratedAt || !this.playingRoomTrack) {
      this.failMusic(run, e.error || "playback_changed", false);
      return;
    }
    this.releaseMusic();
    this.manualTrimMs = 0; // absorbed into this round's measured absolute delay
    playerFX.setSyncDelayMs(this.effectiveSyncDelayMs);
    const cur = playerCore.currentTime;
    this._verifiedMediaBias =
      typeof cur === "number" && Number.isFinite(cur)
        ? cur - estimateLtPosition(this.room.state, msgcli.getServerNow())
        : 0;
    this.setCalibrationStatus({
      phase: "done",
      detectedCount: run.clients.length,
      totalCount: run.clients.length,
    });
    this.syncDriftLoop();
    this.onRoomChanged.invoke();
  }
})();
