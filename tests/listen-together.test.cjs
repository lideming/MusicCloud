// Run with: node --test tests/listen-together.test.cjs
// Execute the real TypeScript modules with controlled browser/WebAudio/WS/API boundaries.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const ts = require("typescript");
const webfxRequire = createRequire(require.resolve("@yuuza/webfx/package.json"));
const utils = webfxRequire("@yuuza/utils");
const root = path.resolve(__dirname, "..");

const flush = () => new Promise(setImmediate);
const flushMicrotasks = () => Promise.resolve().then(() => Promise.resolve());
const plain = (v) => JSON.parse(JSON.stringify(v));

class MockWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  constructor(url) {
    this.url = url;
    this.readyState = MockWebSocket.CONNECTING;
    this.sent = [];
    this.onopen = null;
    this.onclose = null;
    this.onmessage = null;
  }

  open() {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.({});
  }

  close(code = 1000, reason = "") {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.({ code, reason });
  }

  send(data) {
    this.sent.push(JSON.parse(data));
  }

  receive(obj) {
    this.onmessage?.({ data: JSON.stringify(obj) });
  }
}

class MediaElement {
  src = "";
  currentTime = 0;
  duration = NaN;
  readyState = 0;
  playbackRate = 1;
  paused = true;
  volume = 1;
  loads = [];
  plays = [];
  listeners = new Map();

  setAttribute() {}
  addEventListener(name, callback) {
    const list = this.listeners.get(name) ?? [];
    list.push(callback);
    this.listeners.set(name, list);
  }
  removeEventListener(name, callback) {
    const list = this.listeners.get(name);
    if (!list) return;
    const idx = list.indexOf(callback);
    if (idx >= 0) list.splice(idx, 1);
  }
  emit(name) {
    for (const fn of [...(this.listeners.get(name) ?? [])]) fn({});
  }
  load() {
    this.loads.push(this.src);
    this.currentTime = 0;
    this.readyState = 0;
  }
  play() {
    this.plays.push(this.src);
    if (this.playResult) {
      return this.playResult();
    }
    this.paused = false;
    this.emit("play");
    this.emit("playing");
    return Promise.resolve();
  }
  pause() {
    if (this.paused) return;
    this.paused = true;
    this.emit("pause");
  }
}

class MockToast {
  constructor(text, timeout) {
    this.text = text;
    this.timeout = timeout;
    this.closed = false;
    this.classes = new Set();
    this.onActive = new utils.Callbacks();
  }
  toggleClass(cls, force) {
    if (force === false) this.classes.delete(cls);
    else this.classes.add(cls);
  }
  close() {
    this.closed = true;
  }
  click() {
    this.onActive.invoke({});
  }
}

class Timer {
  constructor(action) {
    this.action = action;
  }
  timeout() {
    this.pending = true;
  }
  tryCancel() {
    this.pending = false;
  }
}

function makeTrack(
  id,
  { name = `Track ${id}`, artist = "Artist", length = 200, list = null, position = 0 } = {},
) {
  return {
    id,
    name,
    artist,
    url: `/tracks/${id}.mp3`,
    thumburl: `/thumbs/${id}.jpg`,
    length,
    files: [{ profile: "256k", bitrate: 256, format: "mp3", size: 1000 }],
    _bind: list ? { list, position } : undefined,
    infoObj: { id, name, artist, url: `/tracks/${id}.mp3`, thumburl: `/thumbs/${id}.jpg`, length },
    requestFileUrl: () => Promise.resolve(`/tracks/${id}.mp3`),
    getLoudnessMap: () => Promise.resolve(null),
  };
}

function createHarness({ nowRef, audioTimeRef, sampleRate = 48000, micSamplesProvider, getUserMedia, matches, lockedAudio, permission = { state: "granted" } } = {}) {
  const sockets = [];
  const toasts = [];
  const scheduledTimeouts = [];
  const scheduledIntervals = [];
  const scheduledSources = [];
  const routes = [];
  let nextTimerId = 1;
  let currentNow = nowRef ? nowRef.value : 1_700_000_000_000;
  let currentAudioTime = audioTimeRef ? audioTimeRef.value : 10.0;
  const getNow = () => (nowRef ? nowRef.value : currentNow);
  const setNow = (v) => {
    if (nowRef) nowRef.value = v;
    else currentNow = v;
  };
  const getAudioTime = () => (audioTimeRef ? audioTimeRef.value : currentAudioTime);

  class TrackedWebSocket extends MockWebSocket {
    constructor(url) {
      super(url);
      sockets.push(this);
    }
  }

  let delayNodeInstance = null;
  let musicGainInstance = null;
  let micStoppedCount = 0;

  class MockAudioContext {
    state = lockedAudio ? "suspended" : "running";
    audioWorklet = {addModule: async () => {}};
    destination = { isDestination: true };
    sampleRate = sampleRate;
    resumes = 0;
    get currentTime() {
      return getAudioTime();
    }
    createMediaElementSource() {
      if (lockedAudio) lockedAudio.rerouted = true;
      return {
        connections: [],
        connect(target) {
          this.connections.push(target);
        },
        disconnect() {},
      };
    }
    createDelay(maxDelay) {
      delayNodeInstance = {
        maxDelay,
        delayTime: { value: 0 },
        connections: [],
        connect(target) {
          this.connections.push(target);
        },
        disconnect() {},
      };
      return delayNodeInstance;
    }
    createGain() {
      const node = {
        gain: { value: 1, cancelScheduledValues() {}, setValueAtTime(v) {this.value = v;}, linearRampToValueAtTime(v) {this.value = v;} },
        connections: [],
        connect(target) {
          this.connections.push(target);
        },
        disconnect() {},
      };
      if (!musicGainInstance) musicGainInstance = node;
      return node;
    }
    createBuffer(channels, length, sr) {
      const data = new Float32Array(length);
      return {
        numberOfChannels: channels,
        length,
        sampleRate: sr,
        getChannelData: () => data,
      };
    }
    createBufferSource() {
      const src = {
        buffer: null,
        startedAt: null,
        connections: [],
        onended: null,
        connect(target) {
          this.connections.push(target);
        },
        disconnect() {},
        start(when = 0) {
          this.startedAt = when;
          scheduledSources.push(this);
        },
      };
      return src;
    }
    createMediaStreamSource() {
      return { connect(node) {
        if (micSamplesProvider) queueMicrotask(() => node.port.onmessage?.({data:micSamplesProvider()}));
      }, disconnect() {} };
    }
    addEventListener() {}
    resume() {
      this.resumes++;
      if (lockedAudio) return new Promise((_resolve,reject) => { this.rejectResume = reject; });
      this.state = "running";
      return Promise.resolve();
    }
    close() { this.state="closed"; this.rejectResume?.(new Error("closed")); return Promise.resolve(); }
    suspend() {
      this.state = "suspended";
      return Promise.resolve();
    }
  }

  const audio = new MediaElement();
  const storage = new Map();
  const apiGets = new Map();
  const playlists = new Map();

  const userMock = {
    state: "none",
    info: { id: 1, username: "alice" },
    onSwitchedUser: new utils.Callbacks(),
    _ignore_track_once: null,
  };
  const apiMock = {
    baseUrl: "https://music.example.com/api/",
    defaultAuth: null,
    onTrackInfoChanged: new utils.Callbacks(),
    processUrl: (u) => u,
    get: async (p) => {
      if (apiGets.has(p)) {
        const val = apiGets.get(p);
        return typeof val === "function" ? await val() : val;
      }
      throw new Error("403: " + p);
    },
  };
  const listIndexMock = {
    getList(id) {
      let list = playlists.get(id);
      if (!list) {
        list = {
          id,
          tracks: [],
          async fetch() {},
          getNextTrack(track, _mode, offset = 1) {
            const idx = this.tracks.indexOf(track);
            return idx >= 0 ? (this.tracks[idx + offset] ?? null) : null;
          },
        };
        playlists.set(id, list);
      }
      return list;
    },
  };
  const uploadsMock = { tracks: [] };

  class MockTrack {
    constructor({ infoObj, _bind }) {
      this.infoObj = infoObj;
      this.id = infoObj.id;
      this.name = infoObj.name;
      this.artist = infoObj.artist;
      this.url = infoObj.url;
      this.thumburl = infoObj.thumburl;
      this.length = infoObj.length;
      this.files = infoObj.files ?? [{ profile: "256k", bitrate: 256, format: "mp3", size: 1000 }];
      this._bind = _bind;
    }
    requestFileUrl() {
      return Promise.resolve(this.url);
    }
    getLoudnessMap() {
      return Promise.resolve(null);
    }
  }

  const CustomDate = class extends Date {
    static now() {
      return getNow();
    }
  };

  function fakeSetTimeout(fn, delay) {
    const entry = { id: nextTimerId++, fn, delay, cancelled: false, ran: false };
    scheduledTimeouts.push(entry);
    return entry.id;
  }
  function fakeClearTimeout(id) {
    const entry = scheduledTimeouts.find((e) => e.id === id);
    if (entry) entry.cancelled = true;
  }
  function fakeSetInterval(fn, delay) {
    const entry = { id: nextTimerId++, fn, delay, cancelled: false };
    scheduledIntervals.push(entry);
    return entry.id;
  }
  function fakeClearInterval(id) {
    const entry = scheduledIntervals.find((e) => e.id === id);
    if (entry) entry.cancelled = true;
  }

  const document = new EventTarget();
  document.createElement = () => audio;
  document.hidden = false;
  const context = vm.createContext({
    console: { info() {}, debug() {}, warn() {}, error() {} },
    Date: CustomDate,
    WebSocket: TrackedWebSocket,
    AudioContext: MockAudioContext,
    AudioWorkletNode: class { port = { close() {}, postMessage() {} }; disconnect() {} },
    navigator: {
      permissions: { query: async () => permission },
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/124.0.0.0",
      mediaDevices: {
        getUserMedia: getUserMedia || (async () => ({
          getTracks: () => [
            {
              addEventListener() {},
              stop() {
                micStoppedCount++;
              },
            },
          ],
        })),
      },
    },
    window: {
      location: { protocol: "https:", host: "music.example.com", pathname: "/", href: "https://music.example.com/" },
      addEventListener() {},
    },
    document,
    localStorage: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, v),
      removeItem: (k) => storage.delete(k),
    },
    HTMLMediaElement: { HAVE_METADATA: 1 },
    DOMException: globalThis.DOMException,
    AbortController, crypto: globalThis.crypto,
    URL,
    Blob,
    performance,
    queueMicrotask,
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    setInterval: fakeSetInterval,
    clearInterval: fakeClearInterval,
  });

  const toastApi = {
    show(text, timeout) {
      const t = new MockToast(text, timeout);
      toasts.push(t);
      return t;
    },
  };

  const marks = [];
  const mocks = {
    "./MusicSpectrum": {
      createMusicMarker: async (_ctx, slot, count, ref) => {
        const m = {input: {}, output: {connect() {}}, slot, count, ref, disposed: false,
          finish: () => ({sampleRate, samples: new Float32Array(8)}), dispose() {this.disposed = true;}};
        marks.push(m);
        return m;
      },
      estimateMusicOffsets: () => matches.shift(),
    },
    "@yuuza/webfx": { ...utils, Timer },
    "../Infra/viewlib": { ...utils, Timer, Dialog: class {}, View: class {}, Toast: toastApi },
    "../Infra/Router": { router: { addRoute: (r) => routes.push(r) } },
    "../I18n/I18n": {
      I: (strings, ...vals) => strings.reduce((acc, s, i) => acc + s + (vals[i] ?? ""), ""),
    },
    "../API/Api": { api: apiMock },
    "./Api": { api: apiMock },
    "../API/User": { user: userMock },
    "./User": { user: userMock },
    "../Infra/UI": { ui: { isVisible: new utils.Ref(true), notification: { isEnabledFor: () => false } } },
    "../Track/ListIndex": { listIndex: listIndexMock },
    "../Track/Uploads": { uploads: uploadsMock },
    "../Track/Track": { Track: MockTrack },
  };

  const cache = new Map();
  function load(filename) {
    if (cache.has(filename)) return cache.get(filename).exports;
    const module = { exports: {} };
    cache.set(filename, module);
    const source = ts.transpileModule(readFileSync(filename, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2017 },
    }).outputText;
    const requireModule = (id) => {
      if (id in mocks) return mocks[id];
      return load(path.resolve(path.dirname(filename), id + ".ts"));
    };
    vm.runInContext(`(function(require, module, exports) {${source}\n})`, context, { filename })(
      requireModule,
      module,
      module.exports,
    );
    return module.exports;
  }

  const msgMod = load(path.join(root, "src/API/MessageClient.ts"));
  const coreMod = load(path.join(root, "src/Player/PlayerCore.ts"));
  const fxMod = load(path.join(root, "src/Player/PlayerFX.ts"));
  const acousticMod = load(path.join(root, "src/Player/AcousticSync.ts"));
  const ltMod = load(path.join(root, "src/Player/ListenTogether.ts"));

  coreMod.playerCore.init();

  function loginSocket(clientId = "cli-1", clientName = "Device 1") {
    userMock.state = "logged";
    apiMock.defaultAuth = "Bearer tok";
    ltMod.listenTogether.init();
    msgMod.msgcli.init();
    const ws = sockets[0];
    ws.open();
    const loginMsg = ws.sent.find((m) => m.cmd === "login");
    ws.receive({
      resp: "ok",
      queryId: loginMsg.queryId,
      uid: 1,
      username: "alice",
      clientId,
      name: clientName,
      serverTime: getNow(),
    });
    return ws;
  }

  return {
    msgcli: msgMod.msgcli,
    playerCore: coreMod.playerCore,
    playerFX: fxMod.playerFX,
    acoustic: acousticMod,
    listenTogether: ltMod.listenTogether,
    parseRoomId: ltMod.parseRoomId,
    estimateLtPosition: ltMod.estimateLtPosition,
    document,
    audio,
    sockets,
    toasts,
    userMock,
    apiMock,
    apiGets,
    playlists,
    routes,
    scheduledTimeouts,
    scheduledIntervals,
    scheduledSources, marks,
    getDelayNode: () => delayNodeInstance,
    getMusicGain: () => musicGainInstance,
    getMicStoppedCount: () => micStoppedCount,
    getNow,
    setNow,
    loginSocket,
  };
}

// 3. MessageClient.syncClock Tests
// ============================================================

test("MessageClient.syncClock runs multi-sample pings and uses lowest-RTT median offset", async () => {
  const nowRef = { value: 100000 };
  const h = createHarness({ nowRef });
  h.msgcli.init();
  const ws = h.sockets[0];
  ws.open();

  // 5 samples with varying RTTs and true offset = +500 ms (noisy high-RTT samples have skewed midpoints)
  const sampleSpecs = [
    { rtt: 180, serverOffset: 620 }, // high RTT, skewed
    { rtt: 14, serverOffset: 498 },  // low RTT #1
    { rtt: 220, serverOffset: 380 }, // high RTT, skewed
    { rtt: 10, serverOffset: 502 },  // low RTT #2
    { rtt: 18, serverOffset: 500 },  // low RTT #3 -> median of [498, 500, 502] = 500
  ];

  const syncPromise = h.msgcli.syncClock(5);
  for (let i = 0; i < sampleSpecs.length; i++) {
    await flushMicrotasks();
    const pings = ws.sent.filter((m) => m.cmd === "ping");
    assert.equal(pings.length, i + 1);
    const req = pings[i];
    const t0 = nowRef.value;
    const { rtt, serverOffset } = sampleSpecs[i];
    nowRef.value = t0 + rtt;
    const midpoint = t0 + rtt / 2;
    ws.receive({
      resp: "ok",
      queryId: req.queryId,
      serverTime: midpoint + serverOffset,
    });
  }

  const offset = await syncPromise;
  assert.equal(offset, 500);
  assert.equal(h.msgcli.serverTimeOffsetMs, 500);
});

// ============================================================
// 4. ListenTogether State Machine, Anti-Echo, Private Track, Control Mode, Drift PLL
// ============================================================

test("ListenTogether create/join/leave, state sync, anti-echo, private track, controlMode, and drift PLL", async () => {
  const nowRef = { value: 50000 };
  const h = createHarness({ nowRef });
  const ws = h.loginSocket("guest-1", "Guest Laptop");
  await flushMicrotasks();

  // Route registration check
  assert.ok(h.routes.some((r) => r.path[0] === "lt"));
  assert.equal(h.parseRoomId("https://music.example.com/#lt/ABC123"), "ABC123");
  assert.equal(h.parseRoomId("  XYZ789  "), "XYZ789");

  // Prepare track 200 (public) and leave track 403 missing (simulates private 403)
  h.apiGets.set("tracks/200", {
    id: 200,
    name: "Shared Anthem",
    artist: "Band",
    url: "/tracks/200.mp3",
    thumburl: "/thumbs/200.jpg",
    length: 240,
  });

  // 1) Join room via invite URL (host-only mode, host is playing track 200 at 30s, anchored 4s ago -> 34s)
  ws.sent.length = 0;
  const joinPromise = h.listenTogether.joinRoom("https://music.example.com/#lt/ROOM42");
  const joinMsg = ws.sent.find((m) => m.cmd === "lt.join");
  assert.ok(joinMsg);
  assert.equal(joinMsg.roomId, "ROOM42");

  const initialRoom = {
    roomId: "ROOM42",
    hostClientId: "host-1",
    controlMode: "host",
    members: [
      { clientId: "host-1", userId: 2, username: "bob", clientName: "Host PC", isHost: true, acousticOffsetMs: null, syncDelayMs: 0 },
      { clientId: "guest-1", userId: 1, username: "alice", clientName: "Guest Laptop", isHost: false, acousticOffsetMs: null, syncDelayMs: 0 },
    ],
    state: {
      revision: 1,
      listid: 0,
      position: 0,
      trackid: 200,
      profile: "256k",
      trackName: "Shared Anthem",
      trackArtist: "Band",
      thumburl: "/thumbs/200.jpg",
      length: 240,
      paused: false,
      positionSec: 30,
      playbackRate: 1,
      anchorServerTime: 46000, // 4s ago -> live target = 34s
      updatedByClientId: "host-1",
    },
    calibratedAt: null,
  };

  ws.receive({ resp: "ok", queryId: joinMsg.queryId, room: initialRoom, serverTime: 50000 });
  const joinRes = await joinPromise;
  assert.equal(joinRes.ok, true);
  assert.equal(h.listenTogether.inRoom, true);
  assert.equal(h.listenTogether.isHost, false);
  assert.equal(h.listenTogether.canControl, false);
  assert.equal(h.playerCore.track.id, 200);
  assert.equal(h.playerCore.state, "playing");
  assert.equal(h.audio.currentTime, 34);
  assert.equal(h.playerCore.trackChangedReason, "restore");

  // 2) Control mode enforcement: in "host" mode, non-host local seek/pause must NOT push lt.updateState
  ws.sent.length = 0;
  h.playerCore.currentTime = 50;
  await flushMicrotasks();
  assert.equal(ws.sent.filter((m) => m.cmd === "lt.updateState").length, 0);

  // 3) Drift PLL in normal mode (1000ms interval, deadband 0.25s, seek >= 1.5s)
  const activeInterval = h.scheduledIntervals.find((i) => !i.cancelled);
  assert.ok(activeInterval);
  assert.equal(activeInterval.delay, 1000);

  // Target is 34.0s. Set local position to 34.6s (+0.6s ahead) -> slows down playbackRate < 1
  h.audio.currentTime = 34.6;
  h.listenTogether.runDriftCheck();
  assert.ok(h.audio.playbackRate < 1 && h.audio.playbackRate >= 0.94, `rate=${h.audio.playbackRate}`);

  // Set local position to 33.4s (-0.6s behind) -> speeds up playbackRate > 1
  h.audio.currentTime = 33.4;
  h.listenTogether.runDriftCheck();
  assert.ok(h.audio.playbackRate > 1 && h.audio.playbackRate <= 1.06, `rate=${h.audio.playbackRate}`);

  // Inside deadband (34.1s, drift 0.1s <= 0.25s) -> exact 1.0
  h.audio.currentTime = 34.1;
  h.listenTogether.runDriftCheck();
  assert.equal(h.audio.playbackRate, 1);

  // Large drift (>= 1.5s, e.g. 38.0s) -> direct seek back to 34.0s and rate 1.0
  h.audio.currentTime = 38.0;
  h.listenTogether.runDriftCheck();
  assert.equal(h.audio.currentTime, 34);
  assert.equal(h.audio.playbackRate, 1);

  // 4) Switch controlMode to "all" -> now non-host CAN control and pushes coalesced lt.updateState
  ws.receive({
    cmd: "event",
    event: "lt-room-updated",
    data: { room: { ...initialRoom, controlMode: "all" }, serverTime: 50000 },
  });
  assert.equal(h.listenTogether.canControl, true);

  ws.sent.length = 0;
  h.playerCore.currentTime = 60;
  await flushMicrotasks();
  const pushed = ws.sent.filter((m) => m.cmd === "lt.updateState");
  assert.equal(pushed.length, 1);
  assert.equal(pushed[0].positionSec, 60);
  assert.equal(pushed[0].nowPlaying.trackid, 200);

  // 5) Anti-echo guard: own lt-state-updated echo must NOT seek/reload local player
  h.audio.currentTime = 60.2;
  const loadsBefore = h.audio.loads.length;
  ws.receive({
    cmd: "event",
    event: "lt-state-updated",
    data: {
      roomId: "ROOM42",
      state: {
        ...initialRoom.state,
        revision: 2,
        positionSec: 59.5,
        anchorServerTime: 50000,
        updatedByClientId: "guest-1",
      },
      serverTime: 50000,
    },
  });
  await flush();
  assert.equal(h.audio.loads.length, loadsBefore);
  assert.equal(h.audio.currentTime, 60.2);

  // 6) Private / inaccessible track handling: does not crash, sets inaccessibleTrackName, pauses local playback
  ws.receive({
    cmd: "event",
    event: "lt-state-updated",
    data: {
      roomId: "ROOM42",
      state: {
        revision: 3,
        listid: 0,
        position: 0,
        trackid: 403,
        profile: "256k",
        trackName: "Secret Demo",
        trackArtist: "Bob",
        thumburl: "",
        length: 180,
        paused: false,
        positionSec: 10,
        playbackRate: 1,
        anchorServerTime: 50000,
        updatedByClientId: "host-1",
      },
      serverTime: 50000,
    },
  });
  await flush();
  assert.equal(h.listenTogether.inaccessibleTrackName, "Secret Demo");
  assert.equal(h.playerCore.state, "paused");

  // 7) Leave room resets state, stops drift loop, restores playbackRate = 1
  ws.sent.length = 0;
  const leavePromise = h.listenTogether.leaveRoom();
  const leaveMsg = ws.sent.find((m) => m.cmd === "lt.leave");
  assert.ok(leaveMsg);
  ws.receive({ resp: "ok", queryId: leaveMsg.queryId });
  await leavePromise;
  assert.equal(h.listenTogether.inRoom, false);
  assert.equal(h.listenTogether.inaccessibleTrackName, null);
  assert.equal(h.audio.playbackRate, 1);
  assert.ok(h.scheduledIntervals.every((i) => i.cancelled));
});

// ============================================================
// During these room tests only the spectral estimator and the browser boundaries
// are controlled. Samples, microphone ownership, round sequencing, normal player
// events and WebSocket commands pass through the production implementations.
async function calibrationRoom(options) {
  const h = createHarness(options);
  const ws = h.loginSocket("a");
  await flush();
  h.playerCore.track = makeTrack(7);
  h.playerCore.state = "playing";
  h.audio.paused = false;
  const room = {
    roomId: "room",
    hostClientId: "b",
    controlMode: "host",
    calibratedAt: null,
    activeCalibrationId: null,
    members: ["a", "b"].map((clientId) => ({ clientId, syncDelayMs: 0, acousticOffsetMs: null })),
    state: {
      revision: 3,
      trackid: 7,
      positionSec: 12,
      length: 180,
      anchorServerTime: h.getNow(),
      paused: false,
      playbackRate: 1,
    },
  };
  h.audio.currentTime = 12.18;
  const creating = h.listenTogether.createRoom();
  const command = (cmd) => ws.sent.filter((e) => e.cmd === cmd).at(-1);
  const answer = (req, data = {}) => ws.receive({ resp: "ok", queryId: req.queryId, ...data });
  const event = (name, data) =>
    ws.receive({ cmd: "event", event: name, data: { roomId: room.roomId, ...data } });
  answer(command("lt.create"), { room });
  await creating;
  const start = async () => {
    const p = h.listenTogether.startAcousticCalibration();
    await flush();
    const req = command("lt.musicStart");
    assert.ok(req);
    answer(req);
    assert.equal(await p, true);
    return req.calibrationId;
  };
  const prepare = async (calibrationId, round, delays, clients = ["a", "b"]) => {
    event("lt-music-prepare", { calibrationId, round, delays, clients, revision: 3 });
    await flush();
    const req = command("lt.musicReady");
    assert.equal(req.round, round);
    answer(req);
    return req;
  };
  const capture = async (calibrationId, round) => {
    event("lt-music-capture", { calibrationId, round });
    const timer = h.scheduledTimeouts.findLast((t) => !t.cancelled && !t.ran && t.delay === 2200);
    assert.ok(timer);
    timer.ran = true;
    timer.fn();
    await flush();
  };
  const result = (calibrationId, error, room) =>
    event("lt-music-result", { calibrationId, error, room });
  return { ...h, ws, room, command, answer, event, start, prepare, capture, result };
}

test("music delay is provisional until a second capture verifies actual playback; drift retains the verified media phase", async () => {
  const matches = [
    [
      { slot: 0, lagMs: -200, confidence: 12 },
      { slot: 1, lagMs: -99, confidence: 10 },
    ],
    [
      { slot: 0, lagMs: 50, confidence: 9 },
      { slot: 1, lagMs: 51, confidence: 9 },
    ],
  ];
  const h = await calibrationRoom({ micSamplesProvider: () => new Float32Array(192000), matches });
  h.listenTogether.setManualTrimMs(7);
  const id = await h.start();
  assert.equal((await h.prepare(id, 1, null)).delayMs, 7);
  h.listenTogether.runDriftCheck();
  assert.equal(h.audio.playbackRate, 1);
  await h.capture(id, 1);
  const one = h.command("lt.musicMeasure");
  assert.deepEqual(one.lagsMs, [-200, -99]);
  h.answer(one);
  assert.equal(h.getMicStoppedCount(), 0);
  assert.equal(h.listenTogether.isCalibrated, false);
  assert.equal((await h.prepare(id, 2, [108, 0])).delayMs, 108);
  assert.equal(h.marks.length, 1, "the reference tap and music filter stay attached across both passes");
  h.event("lt-room-updated", { room: { ...h.room, activeCalibrationId: id } });
  assert.equal(h.playerFX.syncDelayMs, 108, "a room metadata broadcast cannot replace a trial delay");
  await h.capture(id, 2);
  const two = h.command("lt.musicMeasure");
  assert.deepEqual(two.lagsMs, [50, 51]);
  h.answer(two);
  assert.equal(h.listenTogether.isCalibrated, false);
  const verified = {
    ...h.room,
    calibratedAt: h.getNow(),
    members: h.room.members.map((m, i) => ({
      ...m,
      syncDelayMs: i ? 0 : 108,
      acousticOffsetMs: i ? 108 : 0,
    })),
  };
  h.result(id, null, verified);
  assert.equal(h.getMicStoppedCount(), 1);
  assert.equal(h.listenTogether.manualTrimMs, 0);
  assert.equal(h.listenTogether.calibrationStatus.phase, "done");
  h.listenTogether.runDriftCheck();
  assert.equal(h.audio.playbackRate, 1, "PLL must retain the original 180ms media phase");
  // Small media-clock reporting jitter must not nudge playbackRate away from 1.0 after calibration
  h.audio.currentTime += 0.06;
  h.listenTogether.runDriftCheck();
  assert.equal(h.audio.playbackRate, 1);
  // Genuine drift beyond the calibrated deadband (150ms) still pulls playback back
  h.audio.currentTime += 0.14;
  h.listenTogether.runDriftCheck();
  assert.ok(h.audio.playbackRate < 1);
  const again = await h.start();
  assert.equal((await h.prepare(again, 1, null)).delayMs, 108);
  await h.prepare(again, 2, [80, 0]);
  h.result(again, "verification_failed", verified);
  assert.equal(h.listenTogether.calibrationStatus.phase, "error");
  assert.equal(h.playerFX.syncDelayMs, 108);
  assert.equal(h.scheduledSources.length, 0);
  assert.equal(h.getMicStoppedCount(), 2);
  h.playerCore.currentTime = 30;
  assert.ok(h.command("lt.musicReset"));
  assert.equal(h.listenTogether.isCalibrated, false);
  assert.equal(h.playerFX.syncDelayMs, 0);
});

test("a server that cannot start calibration leaves its reason and releases the microphone", async () => {
  const h = await calibrationRoom({});
  const pending = h.listenTogether.startAcousticCalibration();
  await flush();
  const req = h.command("lt.musicStart");
  h.ws.receive({ queryId: req.queryId, resp: "unknownCmd" });
  assert.equal(await pending, false);
  assert.equal(h.listenTogether.calibrationStatus.error, "unknownCmd");
  assert.equal(h.getMicStoppedCount(), 1);
  assert.equal(h.command("lt.musicCancel"), undefined);
});

test("cancel releases the mic and restores prior delay even with a capture outstanding; late success is ignored", async () => {
  const h = await calibrationRoom({});
  const id = await h.start();
  await h.prepare(id, 1, null);
  await h.capture(id, 1);
  assert.equal(h.getMicStoppedCount(), 0);
  h.playerCore.pause();
  await flush();
  assert.equal(h.getMicStoppedCount(), 1);
  assert.equal(h.command("lt.musicCancel").calibrationId, id);
  assert.equal(h.listenTogether.calibrationStatus.phase, "error");
  h.result(id, null, { ...h.room, calibratedAt: h.getNow() });
  assert.equal(h.listenTogether.isCalibrated, false);
  assert.equal(h.command("lt.musicMeasure"), undefined);
});

test("a permission grant after leaving never starts calibration or retains a track", async () => {
  let grant,
    stopped = false;
  const h = await calibrationRoom({ getUserMedia: () => new Promise((r) => (grant = r)) });
  const pending = h.listenTogether.startAcousticCalibration();
  await flush();
  const leaving = h.listenTogether.leaveRoom();
  h.answer(h.command("lt.leave"));
  await leaving;
  grant({
    getTracks: () => [
      {
        stop() {
          stopped = true;
        },
      },
    ],
  });
  assert.equal(await pending, false);
  assert.ok(stopped);
  assert.equal(h.command("lt.musicStart"), undefined);
});

test("a buffering participant waits until the requested song actually plays before acknowledging readiness", async () => {
  const h = await calibrationRoom({getUserMedia: async () => { throw Error('participant opened mic'); }});
  h.playerCore.state = "stalled";
  h.event("lt-music-prepare", {calibrationId: "buffering", round: 1, revision: 3, clients: ["b", "a"]});
  await flush();
  assert.equal(h.command("lt.musicReady"), undefined);
  assert.equal(h.command("lt.musicCancel"), undefined);
  h.playerCore.state = "playing";
  await flush();
  assert.equal(h.command("lt.musicReady").calibrationId, "buffering");
});

test("remote participants never request a microphone; membership change cancels a trial", async () => {
  let prompts = 0;
  const h = await calibrationRoom({
    getUserMedia: async () => {
      prompts++;
      throw Error("unexpected");
    },
  });
  h.event("lt-music-prepare", {
    calibrationId: "unsolicited",
    round: 1,
    revision: 3,
    clients: ["a", "b"],
    delays: null,
  });
  assert.equal(h.listenTogether.isCalibrating, false);
  await h.prepare("remote", 1, null, ["b", "a"]);
  await h.prepare("remote", 2, [0, 75], ["b", "a"]);
  assert.equal(h.playerFX.syncDelayMs, 75);
  assert.equal(prompts, 0);
  h.event("lt-room-updated", { room: { ...h.room, members: [h.room.members[0]] } });
  assert.equal(h.listenTogether.isCalibrating, false);
  assert.equal(h.playerFX.syncDelayMs, 0);
});

test("automatic calibration releases the permission probe, waits for playback and retries a weak passage only while enabled", async () => {
  const h = await calibrationRoom({});
  const l = h.listenTogether;
  h.playerCore.state = "paused";
  await l.setAutomaticCalibration(true);
  assert.equal(l.automaticCalibration, true);
  assert.equal(h.getMicStoppedCount(), 1);
  assert.equal(h.command("lt.musicStart"), undefined);
  h.playerCore.state = "playing";
  const next = () => h.scheduledTimeouts.filter(t => !t.ran && !t.cancelled);
  const settle = next().find(t => t.delay === 2500);
  assert.ok(settle); settle.ran = true; settle.fn(); await flush();
  const request = h.command("lt.musicStart"); h.answer(request);
  await h.prepare(request.calibrationId, 1);
  h.result(request.calibrationId, "insufficient_detections", h.room);
  assert.equal(h.getMicStoppedCount(), 2);
  const retry = next().find(t => t.delay === 25000);
  assert.ok(retry);
  await l.setAutomaticCalibration(false);
  assert.equal(retry.cancelled, true);
  retry.fn(); await flush(); // even a queued callback cannot acquire the mic after switch-off
  assert.equal(h.ws.sent.filter(q => q.cmd === "lt.musicStart").length, 1);
  assert.equal(l.automaticCalibration, false);
});

test("automatic calibration does not prompt again on a timer after a microphone grant is revoked", async () => {
  const h = await calibrationRoom({permission: {state: "prompt"}});
  h.playerCore.state = "paused";
  await h.listenTogether.setAutomaticCalibration(true);
  h.playerCore.state = "playing";
  const timer = h.scheduledTimeouts.find(t => !t.cancelled && t.delay === 2500);
  assert.ok(timer); timer.fn(); await flush();
  assert.equal(h.listenTogether.automaticCalibration, false);
  assert.equal(h.listenTogether.calibrationStatus.error, "mic_reauthorize");
  assert.equal(h.getMicStoppedCount(), 1);
  assert.equal(h.command("lt.musicStart"), undefined);
});

test("an unactivated remote WebAudio context does not take over the playing media element", async () => {
  const lockedAudio = { rerouted: false };
  const h = await calibrationRoom({ lockedAudio });
  h.event("lt-music-prepare", {
    calibrationId: "blocked",
    round: 1,
    clients: ["b", "a"],
    revision: 3,
    delays: null,
  });
  await flush();
  assert.equal(lockedAudio.rerouted, false);
  h.listenTogether.cancelAcousticCalibration();
  await flush();
  assert.equal(h.command("lt.musicReady"), undefined);
  assert.equal(h.playerCore.state, "playing");
  assert.equal(h.playerFX.webAudioInited, false);
});
