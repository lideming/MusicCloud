// file: CrossDeviceDialog.tsx

import {
  ButtonView,
  Dialog,
  Ref,
  TextBtn,
  TextCompositionWatcher,
  TextView,
  Toast,
  View,
  formatDuration,
  jsx,
  listenPointerEvents,
  numLimit,
} from "../Infra/viewlib";
import { I } from "../I18n/I18n";
import { api } from "../API/Api";
import { msgcli, ClientInfo } from "../API/MessageClient";
import { playerCore } from "./PlayerCore";
import { crossDevice, estimatePosition } from "./CrossDevice";
import { listenTogether } from "./ListenTogether";
import { playerFX } from "./PlayerFX";
import svgPlay from "../../resources/play.svg";
import svgPause from "../../resources/pause.svg";
import svgPrev from "../../resources/prev.svg";
import svgNext from "../../resources/next.svg";
import svgVolume from "../../resources/volume.svg";

let sharedDialog: CrossDeviceDialog | null = null;

export function openCrossDeviceDialog(ev?: MouseEvent) {
  if (!sharedDialog) sharedDialog = new CrossDeviceDialog();
  sharedDialog.center();
  sharedDialog.show(ev);
}

export function initCrossDeviceUI() {
  crossDevice.registerDialogOpener((ev) => openCrossDeviceDialog(ev));
}

export class CrossDeviceDialog extends Dialog {
  private _tickTimer: ReturnType<typeof setInterval> | null = null;
  private _editingName = false;
  private _cards = new Map<string, RemoteDeviceCard>();
  private _compositionWatcher: TextCompositionWatcher | null = null;

  private _refDeviceName = new Ref<HTMLElement>();
  private _refNameDisplayRow = new Ref<HTMLElement>();
  private _refRenameRow = new Ref<HTMLElement>();
  private _refRenameInput = new Ref<HTMLInputElement>();
  private _refCurrentTrack = new Ref<HTMLElement>();
  private _refCurrentStatus = new Ref<HTMLElement>();
  private _refSpeaker = new Ref<HTMLSelectElement>();
  private _listContainer = new View({ tag: "div.cd-device-list" });
  private _emptyView = new TextView({
    tag: "div.cd-empty",
    text: () => I`No other devices online.`,
  });

  private _btnRename = new TextBtn({
    text: () => I`Rename`,
    onActive: () => this.startRename(),
  });
  private _btnSaveName = new ButtonView({
    text: () => I`Save`,
    type: "inline",
    onActive: () => this.saveRename(),
  });
  private _btnCancelName = new ButtonView({
    text: () => I`Cancel`,
    type: "inline",
    onActive: () => this.cancelRename(),
  });

  private _onClientsChangedCb = () => this.renderAll();
  private _onDeviceNameChangedCb = () => this.updateCurrentDevice();
  private _onPlayerChangedCb = () => {
    this.updateCurrentDevice();
    this.updateCardsPushState();
  };

  constructor() {
    super();
    this.width = "460px";
    this.toggleClass("cross-device-dialog", true);
    this._btnSaveName.toggleClass("btn-primary", true);

    this.addContent(
      <div class="cd-section cd-current-device">
        <div class="cd-section-label">{() => I`This device`}</div>
        <div ref={this._refNameDisplayRow} class="cd-current-header">
          <span ref={this._refDeviceName} class="cd-device-name"></span>
          {this._btnRename}
        </div>
        <div ref={this._refRenameRow} class="cd-rename-row" hidden>
          <input
            ref={this._refRenameInput}
            type="text"
            class="input-text cd-rename-input"
            maxLength={64}
          />
          <div class="cd-rename-actions">
            {this._btnSaveName}
            {this._btnCancelName}
          </div>
        </div>
        <div class="cd-current-summary">
          <span ref={this._refCurrentTrack} class="cd-current-track"></span>
          <span ref={this._refCurrentStatus} class="cd-status-badge"></span>
        </div>
        <label class="cd-speaker-channel" hidden={playerFX.isNativeAudioBypass}>
          <span>{() => I`Speaker output`}</span>{" "}
          <select ref={this._refSpeaker}>
            <option value="stereo">{() => I`Stereo`}</option>
            <option value="left">{() => I`Left channel`}</option>
            <option value="right">{() => I`Right channel`}</option>
          </select>
        </label>
      </div>,
    );

    this.addContent(
      <div class="cd-section cd-remote-section">
        <div class="cd-section-label">{() => I`Other devices`}</div>
        {this._listContainer}
      </div>,
    );

    const speaker = this._refSpeaker.value!;
    speaker.value = playerFX.speakerChannel;
    speaker.addEventListener("change", () => {
      const value = speaker.value;
      if (value === "left" || value === "right" || value === "stereo") playerFX.setSpeakerChannel(value);
    });
    this._compositionWatcher = new TextCompositionWatcher(
      this._refRenameInput.value!,
    );
    this._refRenameInput.value!.addEventListener("keydown", (ev) => {
      if (this._compositionWatcher?.isCompositing) return;
      if (ev.code === "Enter") {
        ev.preventDefault();
        ev.stopPropagation();
        this.saveRename();
      } else if (ev.code === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        this.cancelRename();
      }
    });

    this.onShown.add(() => this.handleShown());
    this.onClose.add(() => this.handleClosed());
  }

  override updateDom() {
    this.title = I`Devices`;
    this.btnClose.updateWith({ text: I`Close` });
    super.updateDom();
  }

  private handleShown() {
    crossDevice.onClientsChanged.add(this._onClientsChangedCb);
    listenTogether.onRoomChanged.add(this._onClientsChangedCb);
    crossDevice.onDeviceNameChanged.add(this._onDeviceNameChangedCb);
    playerCore.onTrackChanged.add(this._onPlayerChangedCb);
    playerCore.onStateChanged.add(this._onPlayerChangedCb);

    this.cancelRename();
    if (this._refSpeaker.value) {
      this._refSpeaker.value.value = playerFX.speakerChannel;
    }
    this.renderAll();
    crossDevice.refreshClients().catch(() => {});

    if (this._tickTimer != null) clearInterval(this._tickTimer);
    this._tickTimer = setInterval(() => {
      this.tickAll();
    }, 1000);
  }

  private handleClosed() {
    if (this._tickTimer != null) {
      clearInterval(this._tickTimer);
      this._tickTimer = null;
    }
    crossDevice.onClientsChanged.remove(this._onClientsChangedCb);
    listenTogether.onRoomChanged.remove(this._onClientsChangedCb);
    crossDevice.onDeviceNameChanged.remove(this._onDeviceNameChangedCb);
    playerCore.onTrackChanged.remove(this._onPlayerChangedCb);
    playerCore.onStateChanged.remove(this._onPlayerChangedCb);

    for (const card of this._cards.values()) {
      card.dispose();
    }
    this.cancelRename();
  }

  private startRename() {
    this._editingName = true;
    const input = this._refRenameInput.value!;
    input.value = crossDevice.deviceName;
    this._refNameDisplayRow.value!.hidden = true;
    this._refRenameRow.value!.hidden = false;
    input.focus();
    input.select();
  }

  private cancelRename() {
    this._editingName = false;
    if (this._refNameDisplayRow.value) {
      this._refNameDisplayRow.value.hidden = false;
    }
    if (this._refRenameRow.value) {
      this._refRenameRow.value.hidden = true;
    }
  }

  private async saveRename() {
    if (!this._editingName) return;
    const nextName = this._refRenameInput.value!.value;
    this.cancelRename();
    await crossDevice.setDeviceName(nextName);
    this.updateCurrentDevice();
  }

  private renderAll() {
    this.updateCurrentDevice();
    this.updateRemoteDevices();
  }

  private updateCurrentDevice() {
    if (this._refDeviceName.value) {
      this._refDeviceName.value.textContent = crossDevice.deviceName;
    }
    const track = playerCore.track;
    if (this._refCurrentTrack.value && this._refCurrentStatus.value) {
      if (track) {
        this._refCurrentTrack.value.textContent = track.artist
          ? `${track.name} - ${track.artist}`
          : track.name;
        this._refCurrentStatus.value.textContent = playerCore.isPlaying
          ? I`Playing`
          : I`Paused`;
        this._refCurrentStatus.value.classList.toggle(
          "is-playing",
          playerCore.isPlaying,
        );
      } else {
        this._refCurrentTrack.value.textContent = I`Idle`;
        this._refCurrentStatus.value.textContent = "";
        this._refCurrentStatus.value.classList.remove("is-playing");
      }
    }
  }

  private updateCardsPushState() {
    const hasLocalTrack = Boolean(playerCore.track?.id);
    for (const card of this._cards.values()) {
      card.setHasLocalTrack(hasLocalTrack);
    }
  }

  private updateRemoteDevices() {
    const others = crossDevice.otherClients;
    const nextIds = new Set(others.map((c) => c.id));
    const hasLocalTrack = Boolean(playerCore.track?.id);

    for (const [id, card] of [...this._cards.entries()]) {
      if (!nextIds.has(id)) {
        card.dispose();
        card.removeFromParent();
        this._cards.delete(id);
      }
    }

    if (others.length === 0) {
      if (!this._emptyView.parentView) {
        this._listContainer.appendView(this._emptyView);
      }
      this._emptyView.updateDom();
      return;
    }

    if (this._emptyView.parentView) {
      this._emptyView.removeFromParent();
    }

    for (const client of others) {
      let card = this._cards.get(client.id);
      if (!card) {
        card = new RemoteDeviceCard(client, hasLocalTrack, () => {
          this.close();
          listenTogether.openUI();
        });
        this._cards.set(client.id, card);
        this._listContainer.appendView(card);
      } else {
        card.updateClient(client, hasLocalTrack);
      }
    }
  }

  private tickAll() {
    const now = msgcli.getServerNow();
    for (const card of this._cards.values()) {
      card.tick(now);
    }
  }
}

class RemoteDeviceCard extends View {
  client: ClientInfo;
  private _hasLocalTrack: boolean;
  private _onEnteredRoom: () => void;
  private _connecting = false;
  private _isSeeking = false;
  private _seekPreviewSec = 0;
  private _isAdjustingVolume = false;
  private _volumeDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private _lastSentVolume: number | null = null;

  private _refName = new Ref<HTMLElement>();
  private _refStatus = new Ref<HTMLElement>();
  private _refThumb = new Ref<HTMLImageElement>();
  private _refTrackRow = new Ref<HTMLElement>();
  private _refTrackTitle = new Ref<HTMLElement>();
  private _refTrackArtist = new Ref<HTMLElement>();
  private _refProgressRow = new Ref<HTMLElement>();
  private _refControlsRow = new Ref<HTMLElement>();
  private _refCurrentTime = new Ref<HTMLElement>();
  private _refTotalTime = new Ref<HTMLElement>();
  private _refProgressBg = new Ref<HTMLElement>();
  private _refProgressFill = new Ref<HTMLElement>();
  private _refBtnPrev = new Ref<HTMLElement>();
  private _refBtnPlay = new Ref<HTMLElement>();
  private _refBtnNext = new Ref<HTMLElement>();
  private _refVolumeSlider = new Ref<HTMLInputElement>();
  private _refVolumePct = new Ref<HTMLElement>();

  private _btnPull = new ButtonView({
    text: () => I`Play here`,
    type: "inline",
    onActive: () => {
      if (this.hasRemoteTrack) crossDevice.pullFrom(this.client);
    },
  });
  private _btnPush = new ButtonView({
    text: () => I`Send here`,
    type: "inline",
    onActive: () => {
      if (this._hasLocalTrack) crossDevice.pushTo(this.client);
    },
  });

  private _btnTogether: ButtonView;

  private async handleTogether() {
    if (this._connecting) return;
    if (listenTogether.isInSameRoom(this.client.id)) {
      this._onEnteredRoom();
      return;
    }
    this._connecting = true;
    this._btnTogether.updateWith({ disabled: true });
    try {
      const res = await listenTogether.addSameAccountDevice(this.client.id);
      if (res.ok) {
        this._onEnteredRoom();
      } else {
        Toast.show(
          listenTogether.formatSameAccountError(res.error, this.client.name),
          4000,
        );
      }
    } finally {
      this._connecting = false;
      this._btnTogether.updateWith({ disabled: false });
    }
  }

  constructor(client: ClientInfo, hasLocalTrack: boolean, onEnteredRoom: () => void) {
    super();
    this.client = client;
    this._hasLocalTrack = hasLocalTrack;
    this._onEnteredRoom = onEnteredRoom;
    this._btnTogether = new ButtonView({
      type: "inline",
      text: () => this._connecting ? I`Connecting...` :
        listenTogether.isInSameRoom(this.client.id) ? I`In this room` : I`Listen Together`,
      onActive: () => this.handleTogether(),
    });
    this.ensureDom();
    this.updateClient(client, hasLocalTrack);
  }

  private get hasRemoteTrack(): boolean {
    return Boolean(this.client.playing && this.client.playing.trackid);
  }

  createDom() {
    return (
      <div class="cd-card">
        <div class="cd-card-header">
          <span ref={this._refName} class="cd-card-name"></span>
          <span ref={this._refStatus} class="cd-status-badge"></span>
        </div>
        <div ref={this._refTrackRow} class="cd-card-track">
          <img ref={this._refThumb} class="cd-card-thumb" src="" hidden />
          <div class="cd-card-track-text">
            <div ref={this._refTrackTitle} class="cd-card-title"></div>
            <div ref={this._refTrackArtist} class="cd-card-artist"></div>
          </div>
        </div>
        <div ref={this._refProgressRow} class="cd-progress-row">
          <span ref={this._refCurrentTime} class="cd-time">
            --:--
          </span>
          <div ref={this._refProgressBg} class="cd-progress-bg">
            <div ref={this._refProgressFill} class="cd-progress-fill"></div>
          </div>
          <span ref={this._refTotalTime} class="cd-time">
            --:--
          </span>
        </div>
        <div ref={this._refControlsRow} class="cd-controls-row">
          <div class="cd-transport">
            <div
              ref={this._refBtnPrev}
              class="cd-icon-btn clickable"
              innerHTML={svgPrev}
            ></div>
            <div
              ref={this._refBtnPlay}
              class="cd-icon-btn cd-play-btn clickable"
              innerHTML={svgPlay}
            ></div>
            <div
              ref={this._refBtnNext}
              class="cd-icon-btn clickable"
              innerHTML={svgNext}
            ></div>
          </div>
          <div class="cd-volume">
            <span class="cd-volume-icon" innerHTML={svgVolume}></span>
            <input
              ref={this._refVolumeSlider}
              type="range"
              class="cd-volume-slider"
              min="0"
              max="100"
              step="1"
            />
            <span ref={this._refVolumePct} class="cd-volume-pct">
              100%
            </span>
          </div>
        </div>
        <div class="cd-handoff-row">
          {this._btnPull}
          {this._btnPush}
          {this._btnTogether}
        </div>
      </div>
    );
  }

  postCreateDom() {
    super.postCreateDom();
    this._btnPull.toggleClass("btn-primary", true);

    this._refBtnPrev.value!.addEventListener("click", () => {
      if (!this.hasRemoteTrack) return;
      crossDevice.sendCommand(this.client.id, { action: "prev" });
    });
    this._refBtnPlay.value!.addEventListener("click", () => {
      if (!this.hasRemoteTrack) return;
      const action = this.client.playing?.paused ? "play" : "pause";
      crossDevice.sendCommand(this.client.id, { action });
    });
    this._refBtnNext.value!.addEventListener("click", () => {
      if (!this.hasRemoteTrack) return;
      crossDevice.sendCommand(this.client.id, { action: "next" });
    });

    listenPointerEvents(this._refProgressBg.value!, (e) => {
      const length = this.client.playing?.length ?? 0;
      if (!this.hasRemoteTrack || !Number.isFinite(length) || length <= 0) {
        return;
      }
      e.ev.preventDefault();
      const rect = this._refProgressBg.value!.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = numLimit((e.point.clientX - rect.left) / rect.width, 0, 1);
      const posSec = ratio * length;

      if (e.action === "down") {
        this._isSeeking = true;
        this._seekPreviewSec = posSec;
        this.renderProgress(posSec, length);
        return "track";
      } else if (e.action === "move") {
        this._seekPreviewSec = posSec;
        this.renderProgress(posSec, length);
      } else if (e.action === "up") {
        this._isSeeking = false;
        if (e.ev.type !== "touchcancel") {
          this.renderProgress(posSec, length);
          crossDevice.sendCommand(this.client.id, {
            action: "seek",
            positionSec: posSec,
          });
        } else {
          this.tick(msgcli.getServerNow());
        }
      }
    });

    const slider = this._refVolumeSlider.value!;
    const sendVol = (vol: number) => {
      const rounded = Math.round(numLimit(vol, 0, 1) * 100) / 100;
      if (this._lastSentVolume === rounded) return;
      this._lastSentVolume = rounded;
      crossDevice.sendCommand(this.client.id, {
        action: "setVolume",
        volume: rounded,
      });
    };
    slider.addEventListener("pointerdown", () => {
      this._isAdjustingVolume = true;
    });
    const endVolAdjust = () => {
      this._isAdjustingVolume = false;
    };
    slider.addEventListener("pointerup", endVolAdjust);
    slider.addEventListener("pointercancel", endVolAdjust);
    slider.addEventListener("blur", endVolAdjust);
    slider.addEventListener("input", () => {
      const pct = Number(slider.value);
      this._refVolumePct.value!.textContent = `${pct}%`;
      if (this._volumeDebounceTimer != null) {
        clearTimeout(this._volumeDebounceTimer);
      }
      this._volumeDebounceTimer = setTimeout(() => {
        this._volumeDebounceTimer = null;
        sendVol(pct / 100);
      }, 120);
    });
    slider.addEventListener("change", () => {
      if (this._volumeDebounceTimer != null) {
        clearTimeout(this._volumeDebounceTimer);
        this._volumeDebounceTimer = null;
      }
      const pct = Number(slider.value);
      this._refVolumePct.value!.textContent = `${pct}%`;
      sendVol(pct / 100);
    });
  }

  setHasLocalTrack(hasLocalTrack: boolean) {
    this._hasLocalTrack = hasLocalTrack;
    this._btnPush.updateWith({ disabled: !hasLocalTrack });
  }

  updateClient(client: ClientInfo, hasLocalTrack: boolean) {
    this.client = client;
    this._hasLocalTrack = hasLocalTrack;

    const playing = client.playing;
    const hasTrack = Boolean(playing && playing.trackid);
    const isPlaying = Boolean(hasTrack && !playing!.paused);

    this._refName.value!.textContent = client.name;
    this._refStatus.value!.textContent = hasTrack
      ? isPlaying
        ? I`Playing`
        : I`Paused`
      : I`Idle`;
    this._refStatus.value!.classList.toggle("is-playing", isPlaying);

    if (hasTrack && playing!.thumburl) {
      const url = api.processUrl(playing!.thumburl);
      if (this._refThumb.value!.getAttribute("data-src") !== url) {
        this._refThumb.value!.setAttribute("data-src", url);
        this._refThumb.value!.src = url;
      }
      this._refThumb.value!.hidden = false;
    } else {
      this._refThumb.value!.hidden = true;
    }

    if (hasTrack) {
      this._refTrackTitle.value!.textContent = playing!.trackName || I`Idle`;
      this._refTrackArtist.value!.textContent = playing!.trackArtist || "";
      this._refTrackArtist.value!.hidden = !playing!.trackArtist;
    } else {
      this._refTrackTitle.value!.textContent = I`Idle`;
      this._refTrackArtist.value!.textContent = "";
      this._refTrackArtist.value!.hidden = true;
    }

    this._refTrackRow.value!.hidden = !hasTrack;
    this._refProgressRow.value!.hidden = !hasTrack;
    this._refControlsRow.value!.hidden = !hasTrack;
    this._refBtnPrev.value!.classList.toggle("disabled", !hasTrack);
    this._refBtnPlay.value!.classList.toggle("disabled", !hasTrack);
    this._refBtnNext.value!.classList.toggle("disabled", !hasTrack);
    this._refBtnPrev.value!.title = I`prev_track`;
    this._refBtnNext.value!.title = I`next_track`;
    this._refBtnPlay.value!.title = isPlaying ? I`Pause` : I`Play`;
    this._refBtnPlay.value!.innerHTML = isPlaying ? svgPause : svgPlay;

    if (!this._isAdjustingVolume && playing && Number.isFinite(playing.volume)) {
      const pct = Math.round(numLimit(playing.volume, 0, 1) * 100);
      this._refVolumeSlider.value!.value = String(pct);
      this._refVolumePct.value!.textContent = `${pct}%`;
      this._lastSentVolume = pct / 100;
    }

    this._btnTogether.updateDom();
    this._btnPull.updateWith({ disabled: !hasTrack });
    this._btnPush.updateWith({ disabled: !hasLocalTrack });

    this.tick(msgcli.getServerNow());
  }

  tick(serverNow: number) {
    const playing = this.client.playing;
    if (!playing || !playing.trackid || this._isSeeking) return;
    const pos = estimatePosition(playing, serverNow);
    this.renderProgress(pos, playing.length);
  }

  private renderProgress(posSec: number, lengthSec: number) {
    this._refCurrentTime.value!.textContent = formatDuration(posSec);
    this._refTotalTime.value!.textContent =
      lengthSec > 0 ? formatDuration(lengthSec) : "--:--";
    const pct =
      lengthSec > 0 ? numLimit((posSec / lengthSec) * 100, 0, 100) : 0;
    this._refProgressFill.value!.style.width = `${pct}%`;
  }

  dispose() {
    if (this._volumeDebounceTimer != null) {
      clearTimeout(this._volumeDebounceTimer);
      this._volumeDebounceTimer = null;
    }
  }
}
