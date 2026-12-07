import { user } from "./User";
import { api } from "./Api";
import { Callbacks, Action } from "../Infra/utils";

export const msgcli = new (class MessageClient {
  ws: WebSocket | null = null;

  get connected() {
    return this.ws?.readyState === WebSocket.OPEN;
  }
  loginState: "" | "sent" | "done" = "";
  clientId: string | null = null;
  clientName = "";
  serverTimeOffsetMs = 0;

  onConnected = new Callbacks<Action>();
  onDisconnected = new Callbacks<Action>();
  onLogin = new Callbacks<Action>();

  lastQueryId = 0;
  queries: Record<number, Action<QueryAnswer>> = {};
  events: Map<string, Set<Action<any>>> = new Map();
  permEvents: Map<string, Set<Action<any>>> = new Map();

  private _inited = false;
  private _loginSeq = 0;
  private _reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  init() {
    if (this._inited) return;
    this._inited = true;

    user.onSwitchedUser.add(() => {
      if (api.defaultAuth) {
        if (this.connected) this.login(api.defaultAuth);
      } else if (this.connected && (this.loginState !== "" || this.clientId !== null)) {
        this.logout();
      } else {
        ++this._loginSeq;
        this.loginState = "";
        this.clientId = null;
      }
    });
    this.onConnected.add(() => {
      this.listenPermEvents();
      if (user.state === "logged" && api.defaultAuth) {
        this.login(api.defaultAuth);
      }
    });
    this.connect();
  }

  getServerNow() {
    return Date.now() + this.serverTimeOffsetMs;
  }

  private updateServerTimeOffset(t0: number, serverTime: number | undefined) {
    if (typeof serverTime === "number" && Number.isFinite(serverTime)) {
      const t1 = Date.now();
      this.serverTimeOffsetMs = serverTime - (t0 + t1) / 2;
    }
  }

  private listenPermEvents() {
    const eventlist: string[] = [];
    for (const [key, listeners] of this.permEvents.entries()) {
      if (listeners.size === 0) continue;
      let active = this.events.get(key);
      if (!active) {
        active = new Set();
        this.events.set(key, active);
      }
      for (const cb of listeners) {
        active.add(cb);
      }
      eventlist.push(key);
    }
    if (eventlist.length === 0) return;
    this.sendQuery(
      {
        cmd: "listenEvent",
        events: eventlist,
      },
      null
    );
  }

  private getUrl() {
    var match = api.baseUrl.match(/^(?:(https?:)?\/\/([\w\-\.:]+))?(\/)?(.*)$/);
    if (!match) throw new Error("cannot generate websocket URL");
    var [_, protocol, host, pathroot, path] = match;
    protocol = protocol || window.location.protocol;
    host = host || window.location.host;
    protocol = protocol === "https:" ? "wss://" : "ws://";
    path = pathroot ? "/" + path : window.location.pathname + path;
    return protocol + host + path + "ws";
  }

  private connect() {
    if (this._reconnectTimer != null) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    this.ws = new WebSocket(this.getUrl());
    this.ws.onopen = () => {
      this.onConnected.invoke();
    };
    this.ws.onclose = (ev) => {
      console.warn("[MsgCli] ws close", { code: ev.code, reason: ev.reason });
      this.ws = null;
      ++this._loginSeq;
      this.loginState = "";
      this.clientId = null;
      this.events.clear();
      var queries = this.queries;
      this.queries = {};
      for (const key in queries) {
        if (queries.hasOwnProperty(key)) {
          try {
            queries[key]({
              queryId: +key,
              resp: "wsclose",
            });
          } catch (error) {
            console.error("[MsgCli] error", error);
          }
        }
      }
      this.onDisconnected.invoke();
      this._reconnectTimer = setTimeout(() => {
        this._reconnectTimer = null;
        this.connect();
      }, 10000);
    };
    this.ws.onmessage = (ev) => {
      if (typeof ev.data === "string") {
        var json = JSON.parse(ev.data);
        if (json.resp && json.queryId) {
          console.debug("[MsgCli] ws query answer", json);
          if (this.queries[json.queryId]) {
            const cb = this.queries[json.queryId];
            delete this.queries[json.queryId];
            cb(json);
          }
        } else if (json.cmd === "event") {
          var evt = json.event as string;
          console.debug("[MsgCli] ws received event", json);
          const listeners = this.events.get(evt);
          if (listeners && listeners.size > 0) {
            for (const cb of [...listeners]) {
              try {
                cb(json.data);
              } catch (error) {
                console.error("[MsgCli] event listener error", evt, error);
              }
            }
          } else {
            console.debug("[MsgCli] ws unknown event", json);
          }
        } else {
          console.debug("[MsgCli] ws unknown json", json);
        }
      } else {
        console.debug("[MsgCli] ws unknown data", ev.data);
      }
    };
  }

  private login(token: string) {
    const seq = ++this._loginSeq;
    const t0 = Date.now();
    this.loginState = "sent";
    return this.sendQueryAsync({
      cmd: "login",
      token,
      name: this.clientName,
    }).then((a) => {
      if (seq !== this._loginSeq || !this.connected) return a;
      if (a.resp === "ok") {
        console.info("[MsgCli] ws login ok");
        this.updateServerTimeOffset(t0, a.serverTime);
        this.clientId = a.clientId ?? null;
        if (typeof a.name === "string" && a.name) {
          this.clientName = a.name;
        }
        this.loginState = "done";
        this.onLogin.invoke();
      } else {
        console.warn("[MsgCli] ws login result: ", a.resp);
        this.loginState = "";
        this.clientId = null;
      }
      return a;
    });
  }

  logout() {
    ++this._loginSeq;
    this.loginState = "";
    this.clientId = null;
    if (!this.connected) return Promise.resolve<QueryAnswer | null>(null);
    return this.sendQueryAsync({ cmd: "logout" });
  }

  async ping() {
    const t0 = Date.now();
    const ans = await this.sendQueryAsync({ cmd: "ping" });
    if (ans.resp === "ok") {
      this.updateServerTimeOffset(t0, ans.serverTime);
    }
    return ans;
  }

  async syncClock(samples = 5): Promise<number> {
    if (!this.connected) return this.serverTimeOffsetMs;
    const count = Math.max(1, Math.floor(samples));
    const measurements: Array<{ rtt: number; offset: number }> = [];
    for (let i = 0; i < count; i++) {
      if (!this.connected) break;
      const t0 = Date.now();
      const ans = await this.sendQueryAsync({ cmd: "ping" });
      const t1 = Date.now();
      if (
        ans.resp === "ok" &&
        typeof ans.serverTime === "number" &&
        Number.isFinite(ans.serverTime)
      ) {
        const rtt = Math.max(0, t1 - t0);
        const offset = ans.serverTime - (t0 + t1) / 2;
        measurements.push({ rtt, offset });
      }
    }
    if (measurements.length > 0) {
      measurements.sort((a, b) => a.rtt - b.rtt);
      const best = measurements.slice(0, Math.min(3, measurements.length));
      best.sort((a, b) => a.offset - b.offset);
      const mid = Math.floor(best.length / 2);
      const medianOffset =
        best.length % 2 === 1
          ? best[mid].offset
          : (best[mid - 1].offset + best[mid].offset) / 2;
      this.serverTimeOffsetMs = medianOffset;
    }
    return this.serverTimeOffsetMs;
  }

  async setClientName(name: string) {
    this.clientName = name;
    if (this.connected && this.loginState === "done") {
      const ans = await this.sendQueryAsync({ cmd: "setName", name });
      if (ans.resp === "ok" && typeof ans.name === "string") {
        this.clientName = ans.name;
      }
      return ans;
    }
    return null;
  }

  sendQuery(obj: Query, callback?: Action<QueryAnswer> | null) {
    if (!this.connected) throw new Error("not connected");
    var queryId = ++this.lastQueryId;
    const objWithId = {
      queryId,
      ...obj,
    };
    console.debug("[MsgCli] ws send", printFilter(objWithId));
    this.ws!.send(JSON.stringify(objWithId));
    if (callback) {
      this.queries[queryId] = callback;
    }
  }

  sendQueryAsync(obj: Query) {
    return new Promise<QueryAnswer>((resolve) => {
      this.sendQuery(obj, resolve);
    });
  }

  listenEvent(
    evt: string | { events?: string[]; remove?: string[] },
    callback: Action<any>,
    autoRetry?: boolean
  ): () => void {
    const eventsToAdd =
      typeof evt === "string" ? [evt] : [...(evt.events ?? [])];
    const eventsToRemove =
      typeof evt === "string" ? [] : [...(evt.remove ?? [])];

    if (!this.connected && !autoRetry && eventsToAdd.length > 0) {
      throw new Error("not connected");
    }

    const serverAdd: string[] = [];
    const serverRemove: string[] = [];

    for (const e of eventsToAdd) {
      if (autoRetry) {
        let permSet = this.permEvents.get(e);
        if (!permSet) {
          permSet = new Set();
          this.permEvents.set(e, permSet);
        }
        permSet.add(callback);
      }
      if (this.connected) {
        let activeSet = this.events.get(e);
        if (!activeSet) {
          activeSet = new Set();
          this.events.set(e, activeSet);
          serverAdd.push(e);
        }
        activeSet.add(callback);
      }
    }

    for (const e of eventsToRemove) {
      const permSet = this.permEvents.get(e);
      if (permSet) {
        if (callback) permSet.delete(callback);
        else permSet.clear();
        if (permSet.size === 0) this.permEvents.delete(e);
      }
      const activeSet = this.events.get(e);
      if (activeSet) {
        if (callback) activeSet.delete(callback);
        else activeSet.clear();
        if (activeSet.size === 0) {
          this.events.delete(e);
          serverRemove.push(e);
        }
      }
    }

    if (this.connected && (serverAdd.length > 0 || serverRemove.length > 0)) {
      const query: Query = { cmd: "listenEvent" };
      if (serverAdd.length > 0) query.events = serverAdd;
      if (serverRemove.length > 0) query.remove = serverRemove;
      this.sendQuery(query, null);
    }

    let unsubscribed = false;
    return () => {
      if (unsubscribed || eventsToAdd.length === 0) return;
      unsubscribed = true;
      const removeFromServer: string[] = [];
      for (const e of eventsToAdd) {
        const permSet = this.permEvents.get(e);
        if (permSet) {
          permSet.delete(callback);
          if (permSet.size === 0) this.permEvents.delete(e);
        }
        const activeSet = this.events.get(e);
        if (activeSet) {
          activeSet.delete(callback);
          if (activeSet.size === 0) {
            this.events.delete(e);
            removeFromServer.push(e);
          }
        }
      }
      if (this.connected && removeFromServer.length > 0) {
        this.sendQuery(
          {
            cmd: "listenEvent",
            remove: removeFromServer,
          },
          null
        );
      }
    };
  }
})();

function printFilter(obj: any) {
  if (obj.token) {
    return { ...obj, token: "***" };
  }
  return obj;
}

export interface ClientPlayingState {
  listid: number;
  position: number;
  trackid: number;
  profile: string;
  trackName: string;
  trackArtist: string;
  thumburl: string;
  length: number;
  paused: boolean;
  positionSec: number;
  playbackRate: number;
  volume: number;
  anchorServerTime: number;
}

export interface ClientInfo {
  id: string;
  name: string;
  playing: ClientPlayingState | null;
}

export type RemoteCommandAction =
  | "play"
  | "pause"
  | "togglePlay"
  | "seek"
  | "next"
  | "prev"
  | "setVolume"
  | "loadTrack";

export interface RemoteCommand {
  action: RemoteCommandAction;
  positionSec?: number;
  volume?: number;
  listid?: number;
  position?: number;
  trackid?: number;
  autoplay?: boolean;
}

export interface ClientsChangedEvent {
  clients: ClientInfo[];
  serverTime: number;
}

export interface ClientCommandEvent {
  commandId: string;
  fromClientId: string;
  fromClientName: string;
  command: RemoteCommand;
  serverTime: number;
}

export interface ClientCommandResultEvent {
  commandId: string;
  fromClientId: string;
  fromClientName: string;
  ok: boolean;
  error?: string;
}

export interface PlayingStateNowPlaying {
  listid: number;
  position: number;
  trackid: number;
  profile: string;
}

export interface PlayingStateTrackInfo {
  name: string;
  artist: string;
  thumburl: string;
  length: number;
}

export type LtControlMode = "host" | "all";

export interface LtMemberInfo {
  clientId: string;
  userId: number;
  username: string;
  clientName: string;
  isHost: boolean;
  acousticOffsetMs: number | null;
  syncDelayMs: number;
}

export interface LtPlaybackState {
  revision: number;
  listid: number;
  position: number;
  trackid: number;
  profile: string;
  trackName: string;
  trackArtist: string;
  thumburl: string;
  length: number;
  paused: boolean;
  positionSec: number;
  playbackRate: number;
  anchorServerTime: number;
  updatedByClientId: string;
}

export interface LtRoomSnapshot {
  roomId: string;
  hostClientId: string;
  controlMode: LtControlMode;
  members: LtMemberInfo[];
  state: LtPlaybackState | null;
  calibratedAt: number | null;
  activeCalibrationId: string | null;
}

export interface MusicRoundEvent {
  roomId: string;
  calibrationId: string;
  round: 1 | 2;
}

export interface MusicPrepareEvent extends MusicRoundEvent {
  revision: number;
  clients: string[]; // slot zero owns the microphone
  delays: number[] | null; // round two: proposed absolute output delays
}

export interface LtRoomUpdatedEvent {
  room: LtRoomSnapshot;
  serverTime: number;
}

export interface LtStateUpdatedEvent {
  roomId: string;
  state: LtPlaybackState | null;
  serverTime: number;
}

export interface MusicResultEvent {
  roomId: string;
  calibrationId: string;
  error: string | null;
  room: LtRoomSnapshot;
}

export interface LtInitialStatePayload {
  nowPlaying: PlayingStateNowPlaying | null;
  trackInfo?: PlayingStateTrackInfo | null;
  paused?: boolean;
  positionSec?: number;
  playbackRate?: number;
}

export interface QueryAnswer {
  resp: string;
  queryId: number;
  reason?: string;
  uid?: number;
  username?: string;
  clientId?: string;
  name?: string;
  serverTime?: number;
  clients?: ClientInfo[];
  commandId?: string;
  room?: LtRoomSnapshot | null;
  revision?: number;
}

export type Query =
  | { cmd: "login"; token: string; name?: string }
  | { cmd: "logout" }
  | { cmd: "ping" }
  | { cmd: "setName"; name: string }
  | { cmd: "listenEvent"; events?: string[]; remove?: string[] }
  | { cmd: "getClients" }
  | {
      cmd: "playingState";
      nowPlaying: PlayingStateNowPlaying | null;
      trackInfo: PlayingStateTrackInfo | null;
      paused: boolean;
      positionSec: number;
      playbackRate: number;
      volume: number;
      justStarted: false;
    }
  | {
      cmd: "clientCommand";
      targetClientId: string;
      commandId?: string;
      command: RemoteCommand;
    }
  | {
      cmd: "clientCommandResult";
      targetClientId: string;
      commandId: string;
      ok: boolean;
      error?: string;
    }
  | {
      cmd: "lt.create";
      controlMode?: LtControlMode;
      initialState?: LtInitialStatePayload;
    }
  | {
      cmd: "lt.join";
      roomId: string;
    }
  | {
      cmd: "lt.leave";
    }
  | {
      cmd: "lt.addClient";
      targetClientId: string;
      controlMode?: LtControlMode;
      initialState?: LtInitialStatePayload;
    }
  | {
      cmd: "lt.removeClient";
      targetClientId: string;
    }
  | {
      cmd: "lt.get";
    }
  | {
      cmd: "lt.updateState";
      nowPlaying: PlayingStateNowPlaying | null;
      trackInfo?: PlayingStateTrackInfo | null;
      paused?: boolean;
      positionSec?: number;
      playbackRate?: number;
    }
  | {
      cmd: "lt.setControlMode";
      controlMode: LtControlMode;
    }
  | {
      cmd: "lt.transferHost";
      targetClientId: string;
    }
  | { cmd: "lt.musicStart"; calibrationId: string; roomId: string; revision: number }
  | { cmd: "lt.musicReady"; calibrationId: string; round: number; delayMs: number }
  | { cmd: "lt.musicMeasure"; calibrationId: string; round: number; lagsMs: number[] }
  | { cmd: "lt.musicCancel"; calibrationId: string }
  | { cmd: "lt.musicReset"; roomId: string; calibratedAt: number };
