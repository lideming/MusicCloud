// file: ListenTogether.ts

import {
  msgcli,
  LtControlMode,
  LtMemberInfo,
  LtPlaybackState,
  LtRoomSnapshot,
  LtCalibrateSchedule,
  LtRoomUpdatedEvent,
  LtStateUpdatedEvent,
  LtCalibrateResultEvent,
  LtInitialStatePayload,
  PlayingStateNowPlaying,
  PlayingStateTrackInfo,
} from "../API/MessageClient";
import { playerCore, PlayResult } from "./PlayerCore";
import { playerFX } from "./PlayerFX";
import { crossDevice } from "./CrossDevice";
import {
  generateChirp,
  analyzeCalibrationRecording,
  isMicrophoneCaptureSupported,
  requestMicrophoneStream,
  stopMediaStream,
  recordMicrophone,
} from "./AcousticSync";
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
  LtCalibrateSchedule,
  LtCalibrateResultEvent,
};

export type CalibrationPhase =
  | "idle"
  | "preparing"
  | "recording"
  | "listening"
  | "analyzing"
  | "done"
  | "error";

export interface CalibrationStatus {
  phase: CalibrationPhase;
  detectedCount?: number;
  totalCount?: number;
  error?: string;
}

const DRIFT_INTERVAL_NORMAL_MS = 1000;
const DRIFT_INTERVAL_CALIBRATED_MS = 300;
const DRIFT_DEADBAND_NORMAL_SEC = 0.25;
const DRIFT_DEADBAND_CALIBRATED_SEC = 0.025;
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

  private _pendingMicStream: MediaStream | null = null;
  private _handledCalibrationId: string | null = null;
  private _unduckTimer: ReturnType<typeof setTimeout> | null = null;
  private _calibFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private _calibrating = false;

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
    return this._calibrating;
  }

  get canStartAcousticCalibration(): boolean {
    return Boolean(
      this.inRoom &&
        this.room!.members.length >= 2 &&
        !this._calibrating &&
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
    msgcli.listenEvent(
      "lt-calibrate-schedule",
      (data: LtCalibrateSchedule) => {
        void this.handleCalibrateSchedule(data);
      },
      true,
    );
    msgcli.listenEvent(
      "lt-calibrate-result",
      (data: LtCalibrateResultEvent) => this.handleCalibrateResult(data),
      true,
    );

    msgcli.onLogin.add(() => {
      if (this.pendingJoinRoomId && !this.inRoom) {
        const code = this.pendingJoinRoomId;
        this.joinRoom(code).catch(() => {});
      }
    });

    msgcli.onDisconnected.add(() => {
      if (this.inRoom || this._calibrating) {
        this.clearRoomState();
      }
    });

    user.onSwitchedUser.add((userInfo) => {
      if (!userInfo && (this.inRoom || this._calibrating)) {
        this.clearRoomState();
      }
    });

    playerCore.onTrackChanged.add(() => {
      if (!this.inRoom || this.applyingRemoteState) return;
      this.inaccessibleTrackName = null;
      if (this.canControl) this.scheduleStatePush();
    });

    playerCore.onStateChanged.add(() => {
      if (playerCore.isPlaying && this._autoplayToast) {
        this._autoplayToast.close();
        this._autoplayToast = null;
      }
      if (!this.inRoom) return;
      if (!this.applyingRemoteState && this.canControl) {
        this.scheduleStatePush();
      }
      this.syncDriftLoop();
    });

    playerCore.onSeeked.add(() => {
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
            typeof duration === "number" && Number.isFinite(duration)
              ? duration
              : track!.length ?? 0,
        }
      : null;
    const pos = playerCore.currentTime;
    const rate = this._nominalPlaybackRate;
    return {
      nowPlaying,
      trackInfo,
      paused: !playerCore.isPlaying,
      positionSec:
        typeof pos === "number" && Number.isFinite(pos) && pos >= 0 ? pos : 0,
      playbackRate:
        typeof rate === "number" && Number.isFinite(rate) && rate > 0 ? rate : 1,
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
    this.manualTrimMs = clamped;
    if (this.inRoom) {
      playerFX.setSyncDelayMs(this.effectiveSyncDelayMs);
    }
    this.onRoomChanged.invoke();
  }

  async resetAcousticCalibration(): Promise<boolean> {
    if (!this.inRoom || !msgcli.connected || msgcli.loginState !== "done") {
      return false;
    }
    const ans = await msgcli.sendQueryAsync({
      cmd: "lt.calibrateApply",
      reset: true,
    });
    if (ans.resp === "ok" && ans.room) {
      this.room = ans.room;
      this.manualTrimMs = 0;
      playerFX.setSyncDelayMs(0);
      this.setCalibrationStatus({ phase: "idle" });
      this.syncDriftLoop();
      this.onRoomChanged.invoke();
      return true;
    }
    return false;
  }

  async startAcousticCalibration(): Promise<boolean> {
    if (!this.inRoom || this.room!.members.length < 2) {
      this.setCalibrationStatus({ phase: "error", error: "need_two_devices" });
      return false;
    }
    if (playerFX.isNativeAudioBypass) {
      this.setCalibrationStatus({ phase: "error", error: "native_audio_unsupported" });
      return false;
    }
    if (!isMicrophoneCaptureSupported()) {
      this.setCalibrationStatus({ phase: "error", error: "mic_unsupported" });
      return false;
    }
    if (this._calibrating) return false;
    if (!msgcli.connected || msgcli.loginState !== "done") {
      this.setCalibrationStatus({ phase: "error", error: "not_connected" });
      return false;
    }

    this._calibrating = true;
    this.setCalibrationStatus({ phase: "preparing" });

    // Acquire WebAudio & microphone permission synchronously inside user gesture
    let micStream: MediaStream | null = null;
    try {
      playerFX.initWebAudio();
      playerFX.resumeWebAudio();
      micStream = await requestMicrophoneStream();
    } catch (err: any) {
      this._calibrating = false;
      const errName = err?.name || err?.message || "";
      const code =
        errName === "NotAllowedError" || errName === "PermissionDeniedError"
          ? "mic_denied"
          : errName === "mic_unsupported"
            ? "mic_unsupported"
            : "mic_failed";
      this.setCalibrationStatus({ phase: "error", error: code });
      return false;
    }

    if (!this.inRoom) {
      stopMediaStream(micStream);
      this._calibrating = false;
      return false;
    }

    try {
      await msgcli.syncClock(5);
      if (!this.inRoom || !msgcli.connected) {
        stopMediaStream(micStream);
        this._calibrating = false;
        return false;
      }

      this._pendingMicStream = micStream;
      const ans = await msgcli.sendQueryAsync({
        cmd: "lt.calibrateStart",
        leadInMs: 1200,
        slotSpacingMs: 850,
      });

      if (ans.resp !== "ok" || !ans.schedule) {
        this.releasePendingMicStream();
        this._calibrating = false;
        this.setCalibrationStatus({
          phase: "error",
          error: ans.reason || ans.resp || "calibrate_start_failed",
        });
        return false;
      }

      // Trigger handler directly if broadcast hasn't arrived yet (deduped by calibrationId)
      void this.handleCalibrateSchedule(ans.schedule);
      return true;
    } catch (err: any) {
      this.releasePendingMicStream();
      this._calibrating = false;
      this.setCalibrationStatus({
        phase: "error",
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  }

  private enterRoom(room: LtRoomSnapshot) {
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
    this.clearUnduckTimer();
    this.releasePendingMicStream();
    this._calibrating = false;
    this._handledCalibrationId = null;
    if (this._autoplayToast) {
      this._autoplayToast.close();
      this._autoplayToast = null;
    }

    playerFX.setCalibrationDucking(false);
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

  private releasePendingMicStream() {
    if (this._pendingMicStream) {
      stopMediaStream(this._pendingMicStream);
      this._pendingMicStream = null;
    }
  }

  private clearUnduckTimer() {
    if (this._unduckTimer != null) {
      clearTimeout(this._unduckTimer);
      this._unduckTimer = null;
    }
    if (this._calibFallbackTimer != null) {
      clearTimeout(this._calibFallbackTimer);
      this._calibFallbackTimer = null;
    }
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
    if (!this.inRoom || this.room!.roomId !== ev.room.roomId) return;

    const stillMember =
      !msgcli.clientId ||
      ev.room.members.some((m) => m.clientId === msgcli.clientId);
    if (!stillMember) {
      this.clearRoomState();
      return;
    }

    this.room = ev.room;
    playerFX.setSyncDelayMs(this.effectiveSyncDelayMs);
    this.syncDriftLoop();
    this.onRoomChanged.invoke();
  }

  private handleStateUpdated(ev: LtStateUpdatedEvent) {
    if (!ev || !this.inRoom || ev.roomId !== this.room!.roomId) return;
    const state = ev.state;
    if (state) {
      if (
        this.room!.state &&
        state.revision < this.room!.state.revision
      ) {
        return;
      }
      this.room!.state = state;
    } else {
      this.room!.state = null;
    }

    // Anti-echo: don't re-load or seek ourselves on our own broadcast
    if (state && msgcli.clientId && state.updatedByClientId === msgcli.clientId) {
      this._lastAppliedRevision = Math.max(
        this._lastAppliedRevision,
        state.revision,
      );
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
    }
  }

  private shouldRunDriftLoop(): boolean {
    const state = this.room?.state;
    return Boolean(
      this.inRoom &&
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
      Number.isFinite(state.playbackRate) && state.playbackRate > 0
        ? state.playbackRate
        : 1;
    const targetPos = estimateLtPosition(state, msgcli.getServerNow());
    const currentPos = playerCore.currentTime;
    if (typeof currentPos !== "number" || !Number.isFinite(currentPos)) return;

    const drift = currentPos - targetPos;
    const absDrift = Math.abs(drift);
    const deadband = this.isCalibrated
      ? DRIFT_DEADBAND_CALIBRATED_SEC
      : DRIFT_DEADBAND_NORMAL_SEC;

    if (absDrift <= deadband) {
      this.setAudioPlaybackRate(targetRate);
    } else if (absDrift < DRIFT_SEEK_THRESHOLD_SEC) {
      const nudge = numLimit(absDrift * 0.18, 0.015, 0.06);
      const nextRate =
        drift > 0 ? Math.max(0.5, targetRate - nudge) : targetRate + nudge;
      this.setAudioPlaybackRate(nextRate);
    } else {
      this.setAudioPlaybackRate(targetRate);
      this.seekWithoutEcho(targetPos);
    }
  }

  private async handleCalibrateSchedule(
    schedule: LtCalibrateSchedule,
  ): Promise<void> {
    if (!schedule || !this.inRoom || schedule.roomId !== this.room!.roomId) {
      return;
    }
    if (this._handledCalibrationId === schedule.calibrationId) return;
    this._handledCalibrationId = schedule.calibrationId;

    const isListener =
      Boolean(msgcli.clientId) &&
      schedule.listenerClientId === msgcli.clientId;
    const mySlot = schedule.slots.find((s) => s.clientId === msgcli.clientId);

    if (!playerFX.isNativeAudioBypass) {
      playerFX.initWebAudio();
      playerFX.resumeWebAudio();
      playerFX.setCalibrationDucking(true);

      if (mySlot && playerFX.ctx) {
        const sr = playerFX.ctx.sampleRate || 48000;
        const chirp = generateChirp(sr);
        const deltaSec =
          (mySlot.emitServerTime - msgcli.getServerNow()) / 1000;
        const audioTime = Math.max(
          playerFX.ctx.currentTime + 0.01,
          playerFX.ctx.currentTime + deltaSec,
        );
        playerFX.scheduleCalibrationChirp(audioTime, chirp, 0.7);
      }
    }

    const lastEmitTime = schedule.slots.reduce(
      (max, s) => Math.max(max, s.emitServerTime),
      schedule.startServerTime,
    );

    if (!isListener) {
      this.setCalibrationStatus({
        phase: "listening",
        totalCount: schedule.slots.length,
      });
      this.clearUnduckTimer();
      const unduckMs = Math.max(
        300,
        lastEmitTime - msgcli.getServerNow() + 650,
      );
      this._unduckTimer = setTimeout(() => {
        this._unduckTimer = null;
        playerFX.setCalibrationDucking(false);
        if (this.calibrationStatus.phase === "listening") {
          this.setCalibrationStatus({ phase: "analyzing" });
          this._calibFallbackTimer = setTimeout(() => {
            this._calibFallbackTimer = null;
            if (this.calibrationStatus.phase === "analyzing") {
              this.setCalibrationStatus(
                this.isCalibrated
                  ? {
                      phase: "done",
                      detectedCount: this.room!.members.filter(
                        (m) => m.acousticOffsetMs != null,
                      ).length,
                      totalCount: this.room!.members.length,
                    }
                  : { phase: "idle" },
              );
            }
          }, 5000);
        }
      }, unduckMs);
      return;
    }

    // Listener path: record across all slots, analyze, and submit offsets
    const stream = this._pendingMicStream;
    this._pendingMicStream = null;

    this.setCalibrationStatus({
      phase: "recording",
      totalCount: schedule.slots.length,
    });

    try {
      const recordDurationMs = Math.max(
        1500,
        lastEmitTime - msgcli.getServerNow() + 750,
      );
      const anchorAudioTime = playerFX.ctx.currentTime;
      const anchorServerTime = msgcli.getServerNow();

      const recorded = await recordMicrophone(
        recordDurationMs,
        playerFX.ctx,
        stream ?? undefined,
      );
      playerFX.setCalibrationDucking(false);

      if (!this.inRoom || this.room!.roomId !== schedule.roomId) {
        this._calibrating = false;
        return;
      }

      this.setCalibrationStatus({
        phase: "analyzing",
        totalCount: schedule.slots.length,
      });

      const recordStartServerTime =
        anchorServerTime + (recorded.startAudioTime - anchorAudioTime) * 1000;
      const expectedSlot0Sample =
        schedule.slots.length > 0
          ? Math.round(
              ((schedule.slots[0].emitServerTime - recordStartServerTime) /
                1000) *
                recorded.sampleRate,
            )
          : undefined;

      const analysis = analyzeCalibrationRecording(
        recorded.samples,
        recorded.sampleRate,
        schedule.slots,
        {
          expectedSlot0Sample:
            typeof expectedSlot0Sample === "number" && expectedSlot0Sample >= 0
              ? expectedSlot0Sample
              : undefined,
        },
      );

      const detected = analysis.results.filter((r) => r.detected);
      if (!analysis.ok || detected.length < 2) {
        this._calibrating = false;
        this.setCalibrationStatus({
          phase: "error",
          detectedCount: detected.length,
          totalCount: schedule.slots.length,
          error: analysis.reason || "insufficient_detections",
        });
        return;
      }

      const applyAns = await msgcli.sendQueryAsync({
        cmd: "lt.calibrateApply",
        calibrationId: schedule.calibrationId,
        offsets: detected.map((r) => ({
          clientId: r.clientId,
          offsetMs: Math.round(r.offsetMs * 100) / 100,
          confidence: Math.round(r.confidence * 100) / 100,
        })),
        verifyChimeDelayMs: 600,
      });

      this._calibrating = false;
      if (applyAns.resp !== "ok") {
        this.setCalibrationStatus({
          phase: "error",
          detectedCount: detected.length,
          totalCount: schedule.slots.length,
          error: applyAns.reason || applyAns.resp || "calibrate_apply_failed",
        });
      }
    } catch (err: any) {
      playerFX.setCalibrationDucking(false);
      stopMediaStream(stream);
      this._calibrating = false;
      this.setCalibrationStatus({
        phase: "error",
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private handleCalibrateResult(ev: LtCalibrateResultEvent) {
    if (!ev || !this.inRoom || ev.roomId !== this.room!.roomId) return;
    this.clearUnduckTimer();
    playerFX.setCalibrationDucking(false);
    this._calibrating = false;

    if (ev.room) {
      this.room = ev.room;
    }

    if (ev.reset) {
      this.manualTrimMs = 0;
      playerFX.setSyncDelayMs(0);
      this.setCalibrationStatus({ phase: "idle" });
    } else {
      const delayMs = this.effectiveSyncDelayMs;
      playerFX.setSyncDelayMs(delayMs);

      if (
        typeof ev.verifyChimeServerTime === "number" &&
        Number.isFinite(ev.verifyChimeServerTime) &&
        !playerFX.isNativeAudioBypass
      ) {
        playerFX.initWebAudio();
        playerFX.resumeWebAudio();
        const targetServerTime = ev.verifyChimeServerTime + delayMs;
        const deltaSec = (targetServerTime - msgcli.getServerNow()) / 1000;
        const chimeAudioTime = Math.max(
          playerFX.ctx.currentTime + 0.01,
          playerFX.ctx.currentTime + deltaSec,
        );
        playerFX.scheduleConfirmChime(chimeAudioTime);
      }

      const detectedCount = this.room!.members.filter(
        (m) => m.acousticOffsetMs != null,
      ).length;
      this.setCalibrationStatus({
        phase: "done",
        detectedCount,
        totalCount: this.room!.members.length,
      });
    }

    this.syncDriftLoop();
    this.onRoomChanged.invoke();
  }
})();
