// file: ListenTogetherDialog.tsx

import {
  ButtonView,
  Dialog,
  Ref,
  TextCompositionWatcher,
  View,
  jsx,
} from "../Infra/viewlib";
import { I } from "../I18n/I18n";
import { msgcli, ClientInfo } from "../API/MessageClient";
import { user } from "../API/User";
import { crossDevice } from "./CrossDevice";
import { playerFX } from "./PlayerFX";
import {
  listenTogether,
  LtMemberInfo,
  CalibrationStatus,
} from "./ListenTogether";

let sharedDialog: ListenTogetherDialog | null = null;

export function openListenTogetherDialog(ev?: MouseEvent) {
  if (!sharedDialog) sharedDialog = new ListenTogetherDialog();
  sharedDialog.center();
  sharedDialog.show(ev);
}

export function initListenTogetherUI() {
  listenTogether.registerDialogOpener((ev) => openListenTogetherDialog(ev));
}

export class ListenTogetherDialog extends Dialog {
  private _compositionWatcher: TextCompositionWatcher | null = null;
  private _busy = false;
  private _pendingClientIds = new Set<string>();

  private _refLobby = new Ref<HTMLElement>();
  private _refRoom = new Ref<HTMLElement>();
  private _refLobbyDevicesCard = new Ref<HTMLElement>();
  private _lobbyDevicesContainer = new View({ tag: "div.lt-device-list" });
  private _refJoinInput = new Ref<HTMLInputElement>();
  private _refLobbyError = new Ref<HTMLElement>();

  private _refRoomCode = new Ref<HTMLElement>();
  private _refControlLabel = new Ref<HTMLElement>();
  private _refControlModeText = new Ref<HTMLElement>();
  private _refTrackBanner = new Ref<HTMLElement>();
  private _refTrackName = new Ref<HTMLElement>();
  private _refTrackStatus = new Ref<HTMLElement>();
  private _refPrivateNotice = new Ref<HTMLElement>();
  private _refMembersLabel = new Ref<HTMLElement>();
  private _membersContainer = new View({ tag: "div.lt-member-list" });
  private _refAddDevicesSection = new Ref<HTMLElement>();
  private _roomDevicesContainer = new View({ tag: "div.lt-device-list" });
  private _refRoomError = new Ref<HTMLElement>();

  private _refCalibStatus = new Ref<HTMLElement>();
  private _refSpeaker = new Ref<HTMLSelectElement>();
  private _refTrimRow = new Ref<HTMLElement>();
  private _refTrimSlider = new Ref<HTMLInputElement>();
  private _refTrimValue = new Ref<HTMLElement>();

  private _btnCreate = new ButtonView({
    text: () => I`Create room`,
    type: "big",
    onActive: () => void this.handleCreate(),
  });
  private _btnJoin = new ButtonView({
    text: () => I`Join`,
    type: "inline",
    onActive: () => void this.handleJoin(),
  });
  private _btnCopyLink = new ButtonView({
    text: () => I`Copy link`,
    type: "inline",
    onActive: () => void listenTogether.copyInviteLink(),
  });
  private _btnLeave = new ButtonView({
    text: () => I`Leave room`,
    type: "inline",
    onActive: () => void listenTogether.leaveRoom(),
  });
  private _btnToggleControl = new ButtonView({
    text: () =>
      listenTogether.room?.controlMode === "all"
        ? I`Everyone`
        : I`Host only`,
    type: "inline",
    onActive: () => void this.handleToggleControlMode(),
  });
  private _refAuto = new Ref<HTMLInputElement>();
  private _btnResetCalibrate = new ButtonView({
    text: () => I`Reset calibration`,
    type: "inline",
    onActive: () => void listenTogether.resetAcousticCalibration(),
  });

  private _onChangedCb = () => this.renderAll();

  constructor() {
    super();
    this.width = "460px";
    this.toggleClass("listen-together-dialog", true);

    this._btnCreate.toggleClass("btn-primary", true);
    this._btnLeave.toggleClass("btn-danger", true);

    this.addContent(
      <div ref={this._refLobby} class="lt-lobby">
        <div ref={this._refLobbyDevicesCard} class="lt-card" hidden>
          <div class="lt-section-label">{() => I`My online devices`}</div>
          {this._lobbyDevicesContainer}
        </div>
        <div class="lt-card">
          <div class="lt-hint">
            {() => I`Listen to the same music in sync with friends or across devices.`}
          </div>
          {this._btnCreate}
        </div>
        <div class="lt-card">
          <div class="lt-section-label">{() => I`Join a room`}</div>
          <div class="lt-join-row">
            <input
              ref={this._refJoinInput}
              type="text"
              class="input-text lt-join-input"
              maxLength={128}
            />
            {this._btnJoin}
          </div>
          <div ref={this._refLobbyError} class="lt-error" hidden></div>
        </div>
      </div>,
    );

    this.addContent(
      <div ref={this._refRoom} class="lt-room" hidden>
        <div class="lt-card lt-header-card">
          <div class="lt-room-top">
            <div>
              <div class="lt-section-label">{() => I`Room code`}</div>
              <div ref={this._refRoomCode} class="lt-room-code"></div>
            </div>
            <div class="lt-header-actions">
              {this._btnCopyLink}
              {this._btnLeave}
            </div>
          </div>
          <div class="lt-control-row">
            <span ref={this._refControlLabel} class="lt-control-label">
              {() => I`Playback control`}
            </span>
            <span
              ref={this._refControlModeText}
              class="lt-control-mode-text"
              hidden
            ></span>
            {this._btnToggleControl}
          </div>
        </div>

        <div class="lt-card lt-track-card">
          <div ref={this._refPrivateNotice} class="lt-private-notice" hidden></div>
          <div ref={this._refTrackBanner} class="lt-track-row">
            <span ref={this._refTrackName} class="lt-track-name"></span>
            <span ref={this._refTrackStatus} class="cd-status-badge"></span>
          </div>
        </div>

        <div class="lt-card">
          <div ref={this._refMembersLabel} class="lt-section-label"></div>
          {this._membersContainer}
          <div ref={this._refAddDevicesSection} class="lt-add-devices" hidden>
            <div class="lt-section-label">{() => I`Add another device`}</div>
            {this._roomDevicesContainer}
          </div>
          <div ref={this._refRoomError} class="lt-error" hidden></div>
        </div>

        <div class="lt-card lt-calib-card">
          <div class="lt-section-label">{() => I`Physical sync`}</div>
          <div class="lt-hint">
            {() =>
              I`Turn this on on one device near your listening position. Its microphone measures while 2–4 devices play the same song.`
            }
          </div>
          <div ref={this._refCalibStatus} class="lt-calib-status" hidden></div>
          <div class="lt-calib-actions">
            <label>
              <input ref={this._refAuto} type="checkbox" />
              {() => I`Automatic calibration on this device`}
            </label>
            {this._btnResetCalibrate}
          </div>
          <div ref={this._refTrimRow} class="lt-trim-row" hidden>
            <span class="lt-trim-label">{() => I`Fine-tune`}</span>
            <input
              ref={this._refTrimSlider}
              type="range"
              class="lt-trim-slider"
              min="-100"
              max="100"
              step="1"
              value="0"
            />
            <span ref={this._refTrimValue} class="lt-trim-value">
              0 ms
            </span>
          </div>
          <label class="lt-speaker-row" hidden={playerFX.isNativeAudioBypass}>
            <span class="lt-speaker-label">{() => I`Speaker output`}</span>
            <select ref={this._refSpeaker}>
              <option value="stereo">{() => I`Stereo`}</option>
              <option value="left">{() => I`Left channel`}</option>
              <option value="right">{() => I`Right channel`}</option>
            </select>
          </label>
        </div>
      </div>,
    );

    const joinInput = this._refJoinInput.value!;
    this._compositionWatcher = new TextCompositionWatcher(joinInput);
    joinInput.addEventListener("keydown", (ev) => {
      if (this._compositionWatcher?.isCompositing) return;
      if (ev.code === "Enter") {
        ev.preventDefault();
        ev.stopPropagation();
        void this.handleJoin();
      }
    });

    const auto = this._refAuto.value!;
    auto.addEventListener("change", () => void listenTogether.setAutomaticCalibration(auto.checked));
    const speaker = this._refSpeaker.value!;
    speaker.value = playerFX.speakerChannel;
    speaker.addEventListener("change", () => {
      const value = speaker.value;
      if (value === "left" || value === "right" || value === "stereo") {
        playerFX.setSpeakerChannel(value);
      }
    });
    const trimSlider = this._refTrimSlider.value!;
    trimSlider.addEventListener("input", () => {
      const val = Number(trimSlider.value);
      listenTogether.setManualTrimMs(val);
    });

    this.onShown.add(() => this.handleShown());
    this.onClose.add(() => this.handleClosed());
  }

  override updateDom() {
    this.title = I`Listen Together`;
    this.btnClose.updateWith({ text: I`Close` });
    if (this._refJoinInput.value) {
      this._refJoinInput.value.placeholder = I`Room code or invite link`;
    }
    super.updateDom();
  }

  private handleShown() {
    listenTogether.onRoomChanged.add(this._onChangedCb);
    listenTogether.onCalibrationChanged.add(this._onChangedCb);
    crossDevice.onClientsChanged.add(this._onChangedCb);
    if (
      listenTogether.pendingJoinRoomId &&
      this._refJoinInput.value &&
      !this._refJoinInput.value.value
    ) {
      this._refJoinInput.value.value = listenTogether.pendingJoinRoomId;
    }
    this.setLobbyError("");
    this.setRoomError("");
    this.renderAll();
    crossDevice.refreshClients().catch(() => {});
  }

  private handleClosed() {
    listenTogether.onRoomChanged.remove(this._onChangedCb);
    listenTogether.onCalibrationChanged.remove(this._onChangedCb);
    crossDevice.onClientsChanged.remove(this._onChangedCb);
  }

  private setLobbyError(text: string) {
    if (!this._refLobbyError.value) return;
    this._refLobbyError.value.textContent = text;
    this._refLobbyError.value.hidden = !text;
  }

  private setRoomError(text: string) {
    if (!this._refRoomError.value) return;
    this._refRoomError.value.textContent = text;
    this._refRoomError.value.hidden = !text;
  }

  private async handleAddDevice(client: ClientInfo) {
    if (this._pendingClientIds.has(client.id)) return;
    this._pendingClientIds.add(client.id);
    this.setLobbyError("");
    this.setRoomError("");
    this.renderAll();
    try {
      const res = await listenTogether.addSameAccountDevice(client.id);
      if (!res.ok) {
        const msg = listenTogether.formatSameAccountError(res.error, client.name);
        if (listenTogether.inRoom) this.setRoomError(msg);
        else this.setLobbyError(msg);
      }
    } finally {
      this._pendingClientIds.delete(client.id);
      this.renderAll();
    }
  }

  private async handleRemoveDevice(member: LtMemberInfo) {
    if (this._pendingClientIds.has(member.clientId)) return;
    this._pendingClientIds.add(member.clientId);
    this.setRoomError("");
    this.renderAll();
    try {
      const res = await listenTogether.removeSameAccountDevice(member.clientId);
      if (!res.ok) {
        this.setRoomError(
          listenTogether.formatSameAccountError(res.error, member.clientName),
        );
      }
    } finally {
      this._pendingClientIds.delete(member.clientId);
      this.renderAll();
    }
  }

  private async handleCreate() {
    if (this._busy) return;
    this._busy = true;
    this.setLobbyError("");
    this.renderAll();
    try {
      const res = await listenTogether.createRoom("host");
      if (!res.ok) {
        this.setLobbyError(this.formatRoomError(res.error));
      }
    } finally {
      this._busy = false;
      this.renderAll();
    }
  }

  private async handleJoin() {
    if (this._busy) return;
    const raw = this._refJoinInput.value?.value ?? "";
    if (!raw.trim()) {
      this.setLobbyError(I`Please enter a room code or invite link.`);
      return;
    }
    this._busy = true;
    this.setLobbyError("");
    this.renderAll();
    try {
      const res = await listenTogether.joinRoom(raw);
      if (!res.ok) {
        this.setLobbyError(this.formatRoomError(res.error));
      } else if (this._refJoinInput.value) {
        this._refJoinInput.value.value = "";
      }
    } finally {
      this._busy = false;
      this.renderAll();
    }
  }

  private async handleToggleControlMode() {
    if (!listenTogether.isHost || !listenTogether.room) return;
    const next = listenTogether.room.controlMode === "host" ? "all" : "host";
    await listenTogether.setControlMode(next);
  }

  private formatRoomError(code?: string): string {
    switch (code) {
      case "not_connected":
        return I`Not connected to server.`;
      case "room_not_found":
      case "not_found":
        return I`Room not found.`;
      case "invalid_room_id":
        return I`Please enter a room code or invite link.`;
      default:
        return I`Failed to join room.`;
    }
  }

  private formatCalibrationStatus(status: CalibrationStatus): {
    text: string;
    isError: boolean;
  } {
    switch (status.phase) {
      case "preparing":
        return { text: I`Preparing microphone...`, isError: false };
      case "recording":
        return { text: I`Measuring the music at the microphone...`, isError: false };
      case "verifying":
        return { text: I`Checking the corrected music delay...`, isError: false };
      case "listening":
        return { text: I`Calibrating with room...`, isError: false };
      case "analyzing":
        return { text: I`Analyzing delay...`, isError: false };
      case "done": {
        const d = status.detectedCount ?? 0;
        const t = status.totalCount ?? 0;
        return {
          text:
            t > 0
              ? I`Calibrated (${d}/${t} devices)`
              : I`Calibration complete.`,
          isError: false,
        };
      }
      case "error": {
        let msg: string;
        if (listenTogether.automaticCalibration) {
          if (["insufficient_detections", "verification_failed", "delay_out_of_range", "calibration_timeout"].includes(status.error ?? ""))
            return { text: I`Waiting for another passage before measuring again.`, isError: false };
          if (["calibration_interrupted", "calibration_busy", "playback_changed"].includes(status.error ?? ""))
            return { text: I`Waiting for stable playback on 2–4 devices.`, isError: false };
        }
        switch (status.error) {
          case "mic_reauthorize":
            msg = I`Microphone access is needed again. Turn automatic calibration on while music is playing.`;
            break;
          case "mic_denied":
            msg = I`Microphone permission denied.`;
            break;
          case "mic_unsupported":
            msg = I`Microphone is not available in this browser.`;
            break;
          case "native_audio_unsupported":
            msg = I`Acoustic calibration is not supported on this audio output.`;
            break;
          case "need_two_devices":
            msg = I`At least 2 devices are needed to calibrate.`;
            break;
          case "unknownCmd":
            msg = I`The app and server use different calibration versions. Refresh all players before retrying.`;
            break;
          case "calibration_timeout":
            msg = I`Calibration timed out. Check that all devices are playing and try again.`;
            break;
          case "verification_failed":
            msg = I`The speakers were still out of sync on the second measurement. The correction was not saved.`;
            break;
          case "insufficient_detections":
            msg = I`Could not distinguish every speaker. Try a brighter passage and check that all devices are audible.`;
            break;
          default:
            msg = I`Calibration failed. Please try again.`;
            break;
        }
        return { text: msg, isError: true };
      }
      default:
        return { text: listenTogether.automaticCalibration ? I`Waiting for stable playback on 2–4 devices.` : "", isError: false };
    }
  }

  private renderAll() {
    const room = listenTogether.room;
    const inRoom = Boolean(room);

    if (this._refLobby.value) this._refLobby.value.hidden = inRoom;
    if (this._refRoom.value) this._refRoom.value.hidden = !inRoom;

    this._btnCreate.updateWith({ disabled: this._busy });
    this._btnJoin.updateWith({ disabled: this._busy });

    if (!room) {
      const others = crossDevice.otherClients;
      if (this._refLobbyDevicesCard.value) {
        this._refLobbyDevicesCard.value.hidden = others.length === 0;
      }
      this.renderDeviceChoices(this._lobbyDevicesContainer, others, false);
      return;
    }

    if (this._refRoomCode.value) {
      this._refRoomCode.value.textContent = room.roomId;
    }

    const isHost = listenTogether.isHost;
    const modeLabel =
      room.controlMode === "all" ? I`Everyone` : I`Host only`;
    this._btnToggleControl.hidden = !isHost;
    this._btnToggleControl.updateWith({ text: modeLabel });
    if (this._refControlModeText.value) {
      this._refControlModeText.value.hidden = isHost;
      this._refControlModeText.value.textContent = modeLabel;
    }

    // Track status / private track notice
    const inaccessible = listenTogether.inaccessibleTrackName;
    if (this._refPrivateNotice.value) {
      this._refPrivateNotice.value.hidden = !inaccessible;
      if (inaccessible) {
        this._refPrivateNotice.value.textContent = I`Cannot play "${inaccessible}" (private track).`;
      }
    }
    if (this._refTrackBanner.value) {
      this._refTrackBanner.value.hidden = Boolean(inaccessible);
    }
    if (!inaccessible && this._refTrackName.value && this._refTrackStatus.value) {
      const st = room.state;
      if (st && st.trackid) {
        this._refTrackName.value.textContent = st.trackArtist
          ? `${st.trackName} - ${st.trackArtist}`
          : st.trackName;
        this._refTrackStatus.value.textContent = st.paused
          ? I`Paused`
          : I`Playing`;
        this._refTrackStatus.value.classList.toggle("is-playing", !st.paused);
      } else {
        this._refTrackName.value.textContent = I`No track playing yet`;
        this._refTrackStatus.value.textContent = "";
        this._refTrackStatus.value.classList.remove("is-playing");
      }
    }

    // Members
    if (this._refMembersLabel.value) {
      this._refMembersLabel.value.textContent = I`Members (${room.members.length})`;
    }
    this.renderMembers(room.members, Boolean(room.calibratedAt), isHost);

    const availableOthers = crossDevice.otherClients.filter(
      (c) => !room.members.some((m) => m.clientId === c.id),
    );
    if (this._refAddDevicesSection.value) {
      this._refAddDevicesSection.value.hidden = availableOthers.length === 0;
    }
    this.renderDeviceChoices(this._roomDevicesContainer, availableOthers, true);

    // Acoustic calibration section
    const calibrated = listenTogether.isCalibrated;
    const status = this.formatCalibrationStatus(listenTogether.calibrationStatus);
    if (this._refCalibStatus.value) {
      this._refCalibStatus.value.hidden = !status.text;
      this._refCalibStatus.value.textContent = status.text;
      this._refCalibStatus.value.classList.toggle("is-error", status.isError);
    }

    const auto = this._refAuto.value!;
    const enabled = listenTogether.automaticCalibration;
    if (auto.defaultChecked !== enabled) auto.defaultChecked = enabled;
    auto.checked = enabled;
    this._btnResetCalibrate.hidden = !calibrated;
    this._btnResetCalibrate.updateWith({
      disabled: listenTogether.isCalibrating,
    });

    if (this._refTrimRow.value && this._refTrimSlider.value && this._refTrimValue.value) {
      this._refTrimRow.value.hidden = !calibrated;
      this._refTrimSlider.value.disabled = listenTogether.isCalibrating;
      const trim = listenTogether.manualTrimMs;
      const value = String(trim);
      if (this._refTrimSlider.value.defaultValue !== value) this._refTrimSlider.value.defaultValue = value;
      this._refTrimSlider.value.value = value;
      this._refTrimValue.value.textContent = `${trim > 0 ? "+" : ""}${trim} ms`;
    }
    if (this._refSpeaker.value) {
      this._refSpeaker.value.value = playerFX.speakerChannel;
    }
  }

  private formatDeviceMeta(client: ClientInfo): string {
    const p = client.playing;
    if (!p || !p.trackid) return I`Idle`;
    const title = p.trackName || `#${p.trackid}`;
    return p.paused ? `${title} · ${I`Paused`}` : `${title} · ${I`Playing`}`;
  }

  private renderDeviceChoices(
    container: View,
    clients: ClientInfo[],
    inRoom: boolean,
  ) {
    container.removeAllView();
    for (const client of clients) {
      const pending = this._pendingClientIds.has(client.id);
      const btn = new ButtonView({
        text: () =>
          pending
            ? I`Connecting...`
            : inRoom
              ? I`Add`
              : I`Listen Together`,
        type: "inline",
        disabled: pending,
        onActive: () => void this.handleAddDevice(client),
      });
      if (!inRoom) btn.toggleClass("btn-primary", true);
      const row = new View(
        (
          <div class="lt-device-row">
            <div class="lt-device-info">
              <div class="lt-member-name">{client.name}</div>
              <div class="lt-device-meta">{this.formatDeviceMeta(client)}</div>
            </div>
            <div class="lt-member-right">{btn}</div>
          </div>
        ),
      );
      container.appendView(row);
    }
  }

  private renderMembers(
    members: LtMemberInfo[],
    calibrated: boolean,
    isHost: boolean,
  ) {
    this._membersContainer.removeAllView();
    const selfId = msgcli.clientId;
    const selfUserId = user.info.id;
    const selfUsername = user.info.username;

    for (const member of members) {
      const isSelf = member.clientId === selfId;
      const isOwnOtherDevice = !isSelf && selfUserId > 0 && member.userId === selfUserId;
      const showUser =
        member.username && member.username !== selfUsername ? member.username : "";
      const delayText = calibrated
        ? member.acousticOffsetMs != null
          ? `${Math.round(member.syncDelayMs)} ms`
          : "--"
        : "";

      const btnTransfer =
        isHost && !isSelf
          ? new ButtonView({
              text: () => I`Make host`,
              type: "inline",
              onActive: () => void listenTogether.transferHost(member.clientId),
            })
          : null;
      const btnRemove = isOwnOtherDevice
        ? new ButtonView({
            text: () => I`Remove`,
            type: "inline",
            disabled: this._pendingClientIds.has(member.clientId),
            onActive: () => void this.handleRemoveDevice(member),
          })
        : null;

      const mainChildren: any[] = [
        <span class="lt-member-name">
          {member.clientName || member.username}
        </span>,
      ];
      if (showUser) {
        mainChildren.push(<span class="lt-member-user">{showUser}</span>);
      }
      if (isSelf) {
        mainChildren.push(<span class="lt-pill">{I`You`}</span>);
      }
      if (member.isHost) {
        mainChildren.push(
          <span class="lt-pill lt-pill-host">{I`Host`}</span>,
        );
      }

      const rightChildren: any[] = [];
      if (delayText) {
        rightChildren.push(
          <span class="lt-pill lt-pill-delay">{delayText}</span>,
        );
      }
      if (btnTransfer) {
        rightChildren.push(btnTransfer);
      }
      if (btnRemove) {
        rightChildren.push(btnRemove);
      }

      const row = new View(
        (
          <div class="lt-member-row">
            <div class="lt-member-main">{mainChildren}</div>
            <div class="lt-member-right">{rightChildren}</div>
          </div>
        ),
      );
      this._membersContainer.appendView(row);
    }
  }
}
