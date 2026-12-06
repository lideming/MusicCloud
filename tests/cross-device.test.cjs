// Run with: node --test tests/cross-device.test.cjs
// Execute the real TypeScript modules with controlled browser/WS/API boundaries.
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
      const res = this.playResult();
      return res;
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
  constructor(action) { this.action = action; }
  timeout() { this.pending = true; }
  tryCancel() { this.pending = false; }
}

function makeTrack(id, { name = `Track ${id}`, artist = "Artist", length = 180, list = null, position = 0 } = {}) {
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

function createHarness({ userAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/124.0.0.0 Safari/537.36", nowRef } = {}) {
  const sockets = [];
  const toasts = [];
  const scheduledTimeouts = [];
  const micRequests = [];
  let nextTimerId = 1;
  let currentNow = nowRef ? nowRef.value : 1_700_000_000_000;
  const getNow = () => (nowRef ? nowRef.value : currentNow);
  const setNow = (v) => {
    if (nowRef) nowRef.value = v;
    else currentNow = v;
  };

  class TrackedWebSocket extends MockWebSocket {
    constructor(url) {
      super(url);
      sockets.push(this);
    }
  }

  const audio = new MediaElement();
  const storage = new Map();
  const apiGets = new Map();
  const playlists = new Map();

  const userMock = {
    state: "none",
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
      throw new Error("404: " + p);
    },
  };
  const listIndexMock = {
    getList(id) {
      let list = playlists.get(id);
      if (!list) {
        list = {
          id,
          tracks: [],
          fetchCount: 0,
          async fetch() {
            this.fetchCount++;
          },
          getNextTrack(track, _mode, offset = 1) {
            const idx = this.tracks.indexOf(track);
            if (idx < 0) return null;
            return this.tracks[idx + offset] ?? null;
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
    requestFileUrl() { return Promise.resolve(this.url); }
    getLoudnessMap() { return Promise.resolve(null); }
  }

  const CustomDate = class extends Date {
    static now() { return getNow(); }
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

  function runTimersMatching(predicate) {
    for (const entry of [...scheduledTimeouts]) {
      if (!entry.cancelled && !entry.ran && predicate(entry)) {
        entry.ran = true;
        entry.fn();
      }
    }
  }

  const context = vm.createContext({
    console: { info() {}, debug() {}, warn() {}, error() {} },
    Date: CustomDate,
    WebSocket: TrackedWebSocket,
    navigator: { userAgent, mediaDevices: { getUserMedia(arg) { micRequests.push(arg); throw Error("unexpected microphone request"); } } },
    window: {
      location: { protocol: "https:", host: "music.example.com", pathname: "/" },
      addEventListener() {},
    },
    document: { createElement: () => audio, addEventListener() {} },
    localStorage: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, v),
      removeItem: (k) => storage.delete(k),
    },
    HTMLMediaElement: { HAVE_METADATA: 1 },
    DOMException: globalThis.DOMException,
    URL,
    Blob,
    performance,
    queueMicrotask,
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    setInterval: fakeSetTimeout,
    clearInterval: fakeClearTimeout,
  });

  const toastApi = {
    show(text, timeout) {
      const t = new MockToast(text, timeout);
      toasts.push(t);
      return t;
    },
  };

  const mocks = {
    "./PlayerFX": { playerFX: { setSyncDelayMs() {} } },
    "../Infra/Router": { router: { addRoute() {} } },
    "@yuuza/webfx": { ...utils, Timer },
    "../Infra/viewlib": { ...utils, Timer, Dialog: class {}, View: class {}, Toast: toastApi },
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
  const cdMod = load(path.join(root, "src/Player/CrossDevice.ts"));

  coreMod.playerCore.init();

  return {
    msgcli: msgMod.msgcli,
    playerCore: coreMod.playerCore,
    crossDevice: cdMod.crossDevice,
    get listenTogether() { return load(path.join(root, "src/Player/ListenTogether.ts")).listenTogether; },
    estimatePosition: cdMod.estimatePosition,
    detectDefaultDeviceName: cdMod.detectDefaultDeviceName,
    audio,
    sockets,
    toasts,
    userMock,
    apiMock,
    apiGets,
    playlists,
    uploadsMock,
    scheduledTimeouts,
    micRequests,
    runTimersMatching,
    getNow,
    setNow,
    storage,
  };
}

// ============================================================
// MessageClient Tests
// ============================================================

test("MessageClient supports multi-listener subscriptions and removes only when last unsubscribes", () => {
  const h = createHarness();
  h.msgcli.init();
  const ws = h.sockets[0];
  ws.open();

  const received1 = [];
  const received2 = [];

  const unsub1 = h.msgcli.listenEvent("clients-changed", (d) => received1.push(d), true);
  assert.equal(ws.sent.length, 1);
  assert.deepEqual(ws.sent[0], { queryId: 1, cmd: "listenEvent", events: ["clients-changed"] });

  const unsub2 = h.msgcli.listenEvent("clients-changed", (d) => received2.push(d), true);
  // No duplicate listenEvent sent to server
  assert.equal(ws.sent.length, 1);

  ws.receive({ cmd: "event", event: "clients-changed", data: { n: 1 } });
  assert.deepEqual(plain(received1), [{ n: 1 }]);
  assert.deepEqual(plain(received2), [{ n: 1 }]);

  // Unsubscribing first listener should NOT send remove
  unsub1();
  assert.equal(ws.sent.length, 1);

  ws.receive({ cmd: "event", event: "clients-changed", data: { n: 2 } });
  assert.deepEqual(plain(received1), [{ n: 1 }]);
  assert.deepEqual(plain(received2), [{ n: 1 }, { n: 2 }]);

  // Unsubscribing last listener sends remove
  unsub2();
  assert.equal(ws.sent.length, 2);
  assert.deepEqual(ws.sent[1], { queryId: 2, cmd: "listenEvent", remove: ["clients-changed"] });

  // Idempotent second call does nothing
  unsub2();
  assert.equal(ws.sent.length, 2);
});

test("MessageClient login tracks clientId, name, midpoint RTT clock offset, logout, and reconnect", async () => {
  const nowRef = { value: 10000 };
  const h = createHarness({ nowRef });

  h.msgcli.setClientName("My Laptop");
  h.msgcli.listenEvent("clients-changed", () => {}, true);
  h.userMock.state = "logged";
  h.apiMock.defaultAuth = "Bearer tok-123";

  let loginEvents = 0;
  let disconnectEvents = 0;
  h.msgcli.onLogin.add(() => loginEvents++);
  h.msgcli.onDisconnected.add(() => disconnectEvents++);

  h.msgcli.init();
  const ws1 = h.sockets[0];
  ws1.open();

  // login and listenPermEvents sent on open
  const loginMsg = ws1.sent.find((m) => m.cmd === "login");
  assert.ok(loginMsg);
  assert.equal(loginMsg.token, "Bearer tok-123");
  assert.equal(loginMsg.name, "My Laptop");
  assert.ok(ws1.sent.some((m) => m.cmd === "listenEvent" && m.events.includes("clients-changed")));

  // Simulate 100ms RTT: t0 = 10000, t1 = 10100, midpoint = 10050, serverTime = 10550 -> offset = +500
  nowRef.value = 10100;
  ws1.receive({
    resp: "ok",
    queryId: loginMsg.queryId,
    uid: 1,
    username: "alice",
    clientId: "cli-1",
    name: "My Laptop",
    serverTime: 10550,
  });
  await flushMicrotasks();

  assert.equal(h.msgcli.loginState, "done");
  assert.equal(h.msgcli.clientId, "cli-1");
  assert.equal(h.msgcli.serverTimeOffsetMs, 500);
  assert.equal(h.msgcli.getServerNow(), 10600);
  assert.equal(loginEvents, 1);

  // ping updates clock offset
  nowRef.value = 20000;
  const pingPromise = h.msgcli.ping();
  const pingMsg = ws1.sent.find((m) => m.cmd === "ping");
  nowRef.value = 20040; // midpoint = 20020
  ws1.receive({ resp: "ok", queryId: pingMsg.queryId, serverTime: 20220 }); // offset = +200
  await pingPromise;
  assert.equal(h.msgcli.serverTimeOffsetMs, 200);

  // logout on user switch to null
  h.apiMock.defaultAuth = null;
  h.userMock.state = "none";
  h.userMock.onSwitchedUser.invoke(null);
  assert.equal(h.msgcli.loginState, "");
  assert.equal(h.msgcli.clientId, null);
  assert.ok(ws1.sent.some((m) => m.cmd === "logout"));

  // Re-login then disconnect & reconnect
  h.apiMock.defaultAuth = "Bearer tok-456";
  h.userMock.state = "logged";
  h.userMock.onSwitchedUser.invoke({ id: 1, username: "alice" });
  const loginMsg2 = ws1.sent.filter((m) => m.cmd === "login")[1];
  ws1.receive({
    resp: "ok",
    queryId: loginMsg2.queryId,
    uid: 1,
    username: "alice",
    clientId: "cli-2",
    name: "My Laptop",
    serverTime: 20240,
  });
  await flushMicrotasks();
  assert.equal(h.msgcli.clientId, "cli-2");

  // Pending query resolves with wsclose on disconnect
  const pendingClients = h.msgcli.sendQueryAsync({ cmd: "getClients" });
  ws1.close(1006, "network");
  const wsCloseRes = await pendingClients;
  assert.equal(wsCloseRes.resp, "wsclose");
  assert.equal(disconnectEvents, 1);
  assert.equal(h.msgcli.clientId, null);
  assert.equal(h.msgcli.loginState, "");

  // Trigger reconnect timer (10000ms)
  h.runTimersMatching((t) => t.delay === 10000);
  assert.equal(h.sockets.length, 2);
  const ws2 = h.sockets[1];
  ws2.open();
  assert.ok(ws2.sent.some((m) => m.cmd === "login" && m.token === "Bearer tok-456"));
  assert.ok(ws2.sent.some((m) => m.cmd === "listenEvent" && m.events.includes("clients-changed")));
});

// ============================================================
// PlayerCore Cross-Device Helpers Tests
// ============================================================

test("PlayerCore onSeeked and onRateChanged fire cleanly without recursion", async () => {
  const h = createHarness();
  let seekCount = 0;
  let rateCount = 0;
  h.playerCore.onSeeked.add(() => {
    seekCount++;
    // Even if a listener re-triggers currentTime or native seeked, guard prevents recursion
    if (seekCount === 1) h.audio.emit("seeked");
  });
  h.playerCore.onRateChanged.add(() => rateCount++);

  h.playerCore.currentTime = 30;
  assert.equal(seekCount, 1);
  h.audio.emit("seeked");
  assert.equal(seekCount, 2);
  h.audio.emit("ratechange");
  assert.equal(rateCount, 1);
});

test("PlayerCore loadTrackAt handles same-track seek, paused seek with loadedmetadata, and NotAllowedError", async () => {
  const h = createHarness();
  const t1 = makeTrack(1, { length: 200 });
  const t2 = makeTrack(2, { length: 150 });

  // 1) Paused loadTrackAt when readyState === 0 loads URL and applies seek on loadedmetadata
  const resPaused = await h.playerCore.loadTrackAt(t1, 45, false, "restore");
  assert.deepEqual(plain(resPaused), { ok: true });
  assert.equal(h.playerCore.state, "paused");
  assert.equal(h.playerCore.trackChangedReason, "restore");
  assert.equal(h.audio.loads.length, 1);
  // Simulate browser resetting currentTime until metadata loads
  h.audio.currentTime = 0;
  h.audio.readyState = 1;
  h.audio.duration = 200;
  h.audio.emit("loadedmetadata");
  assert.equal(h.audio.currentTime, 45);
  assert.equal(h.playerCore.state, "paused");

  // 2) Same-track seek with autoplay=true does NOT reload URL and starts playing
  const resSame = await h.playerCore.loadTrackAt(t1, 80, true, "restore");
  assert.deepEqual(plain(resSame), { ok: true });
  assert.equal(h.audio.loads.length, 1);
  assert.equal(h.audio.currentTime, 80);
  assert.equal(h.playerCore.state, "playing");

  // 3) Same-track seek with autoplay=false pauses and seeks
  const resSamePaused = await h.playerCore.loadTrackAt(t1, 15, false, "restore");
  assert.deepEqual(plain(resSamePaused), { ok: true });
  assert.equal(h.audio.loads.length, 1);
  assert.equal(h.audio.currentTime, 15);
  assert.equal(h.playerCore.state, "paused");

  // 4) NotAllowedError leaves state='paused' (not 'none'), keeps track/position, returns autoplay_blocked
  const notAllowed = new Error("Autoplay prevented");
  notAllowed.name = "NotAllowedError";
  h.audio.playResult = () => Promise.reject(notAllowed);

  const resBlocked = await h.playerCore.loadTrackAt(t2, 62, true, "restore");
  assert.deepEqual(plain(resBlocked), { ok: false, error: "autoplay_blocked" });
  assert.equal(h.playerCore.track, t2);
  assert.equal(h.playerCore.state, "paused");
  assert.equal(h.audio.currentTime, 62);
  assert.equal(h.playerCore.audioLoaded, true);

  // User later clicks play -> resumes without reloading from scratch
  h.audio.playResult = null;
  const resResume = await h.playerCore.playWithResult();
  assert.deepEqual(plain(resResume), { ok: true });
  assert.equal(h.playerCore.state, "playing");
  assert.equal(h.audio.currentTime, 62);

  // 5) Manual seek cancels pending loadedmetadata seek so stale position doesn't clobber it
  const t3 = makeTrack(3, { length: 180 });
  await h.playerCore.loadTrackAt(t3, 100, false, "restore");
  h.playerCore.currentTime = 12;
  h.audio.readyState = 1;
  h.audio.duration = 180;
  h.audio.emit("loadedmetadata");
  assert.equal(h.audio.currentTime, 12);
});

// ============================================================
// CrossDevice Module Tests
// ============================================================

test("estimatePosition and detectDefaultDeviceName compute accurate results", () => {
  const h = createHarness();
  assert.equal(h.estimatePosition(null, 5000), 0);
  assert.equal(
    h.estimatePosition(
      { positionSec: 30, paused: true, playbackRate: 1, length: 180, anchorServerTime: 1000 },
      11000,
    ),
    30,
  );
  assert.equal(
    h.estimatePosition(
      { positionSec: 30, paused: false, playbackRate: 1, length: 180, anchorServerTime: 1000 },
      11000,
    ),
    40,
  );
  assert.equal(
    h.estimatePosition(
      { positionSec: 30, paused: false, playbackRate: 1.5, length: 180, anchorServerTime: 1000 },
      11000,
    ),
    45,
  );
  // Clamps to length and handles negative elapsed time
  assert.equal(
    h.estimatePosition(
      { positionSec: 175, paused: false, playbackRate: 1, length: 180, anchorServerTime: 1000 },
      20000,
    ),
    180,
  );
  assert.equal(
    h.estimatePosition(
      { positionSec: 25, paused: false, playbackRate: 1, length: 180, anchorServerTime: 5000 },
      3000,
    ),
    25,
  );

  assert.equal(
    h.detectDefaultDeviceName("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/124.0"),
    "Chrome · Windows",
  );
  assert.equal(
    h.detectDefaultDeviceName("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1"),
    "Safari · iOS",
  );
});

test("CrossDevice reports local playingState with coalescing, volume debouncing, and justStarted: false", async () => {
  const h = createHarness();
  h.userMock.state = "logged";
  h.apiMock.defaultAuth = "Bearer tok";
  h.crossDevice.init(h.listenTogether);
  h.msgcli.init();

  const ws = h.sockets[0];
  ws.open();
  const loginMsg = ws.sent.find((m) => m.cmd === "login");
  ws.receive({
    resp: "ok",
    queryId: loginMsg.queryId,
    uid: 1,
    username: "alice",
    clientId: "self-1",
    name: h.crossDevice.deviceName,
    serverTime: h.getNow(),
  });
  await flushMicrotasks();

  // On login: fetches getClients and sends initial playingState
  assert.ok(ws.sent.some((m) => m.cmd === "getClients"));
  const initialStates = ws.sent.filter((m) => m.cmd === "playingState");
  assert.equal(initialStates.length, 1);
  assert.equal(initialStates[0].nowPlaying, null);
  assert.equal(initialStates[0].paused, true);
  assert.equal(initialStates[0].justStarted, false);

  ws.sent.length = 0;

  // Coalesce track + state + seek changes into a single microtask report
  const list = h.listIndexMock ? null : h.playlists;
  const t1 = makeTrack(42, { name: "Song A", artist: "Artist A", length: 240 });
  t1._bind = { list: { id: 7 }, position: 3 };
  h.playerCore.track = t1;
  h.playerCore.state = "playing";
  h.playerCore.currentTime = 12;
  h.playerCore.onTrackChanged.invoke();

  assert.equal(ws.sent.filter((m) => m.cmd === "playingState").length, 0);
  await flushMicrotasks();

  const stateMsgs = ws.sent.filter((m) => m.cmd === "playingState");
  assert.equal(stateMsgs.length, 1);
  assert.deepEqual(stateMsgs[0].nowPlaying, {
    listid: 7,
    position: 3,
    trackid: 42,
    profile: "",
  });
  assert.deepEqual(stateMsgs[0].trackInfo, {
    name: "Song A",
    artist: "Artist A",
    thumburl: "/thumbs/42.jpg",
    length: 240,
  });
  assert.equal(stateMsgs[0].paused, false);
  assert.equal(stateMsgs[0].positionSec, 12);
  assert.equal(stateMsgs[0].justStarted, false);

  // Stalled maps to paused = false
  ws.sent.length = 0;
  h.playerCore.state = "stalled";
  await flushMicrotasks();
  assert.equal(ws.sent.filter((m) => m.cmd === "playingState")[0].paused, false);

  // Volume changes debounce at ~180ms
  ws.sent.length = 0;
  h.playerCore.volume = 0.8;
  h.playerCore.volume = 0.6;
  h.playerCore.volume = 0.4;
  await flushMicrotasks();
  assert.equal(ws.sent.filter((m) => m.cmd === "playingState").length, 0);
  h.runTimersMatching((t) => t.delay === 180);
  const volMsgs = ws.sent.filter((m) => m.cmd === "playingState");
  assert.equal(volMsgs.length, 1);
  assert.equal(volMsgs[0].volume, 0.4);
  assert.equal(volMsgs[0].justStarted, false);
});

test("CrossDevice executes incoming remote commands including loadTrack, playlist resolution, and autoplay_blocked", async () => {
  const h = createHarness();
  h.userMock.state = "logged";
  h.apiMock.defaultAuth = "Bearer tok";
  h.crossDevice.init(h.listenTogether);
  h.msgcli.init();

  const ws = h.sockets[0];
  ws.open();
  const loginMsg = ws.sent.find((m) => m.cmd === "login");
  ws.receive({
    resp: "ok",
    queryId: loginMsg.queryId,
    uid: 1,
    username: "alice",
    clientId: "target-1",
    name: "Target Device",
    serverTime: h.getNow(),
  });
  await flushMicrotasks();

  // Prepare playlist 10 with 2 tracks (fetched on demand)
  const list10 = {
    id: 10,
    tracks: [],
    fetchCount: 0,
    async fetch() {
      this.fetchCount++;
      const t1 = makeTrack(101, { name: "First", artist: "Band", length: 200, list: list10, position: 0 });
      const t2 = makeTrack(102, { name: "Second", artist: "Band", length: 210, list: list10, position: 1 });
      this.tracks = [t1, t2];
    },
    getNextTrack(track, _mode, offset = 1) {
      const idx = this.tracks.indexOf(track);
      return idx >= 0 ? (this.tracks[idx + offset] ?? null) : null;
    },
  };
  h.playlists.set(10, list10);

  // Also prepare fallback track 999 via api.get
  h.apiGets.set("tracks/999", {
    id: 999,
    name: "Fallback Song",
    artist: "Solo",
    url: "/tracks/999.mp3",
    thumburl: "/thumbs/999.jpg",
    length: 150,
  });

  let ignoreObserved = null;
  let reasonObserved = null;
  h.playerCore.onTrackChanged.add(() => {
    ignoreObserved = h.userMock._ignore_track_once;
    reasonObserved = h.playerCore.trackChangedReason;
    // Simulate User.ts consuming _ignore_track_once
    if (h.userMock._ignore_track_once === h.playerCore.track) {
      h.userMock._ignore_track_once = null;
    }
  });

  // 1) loadTrack via playlist (fetches list, preserves next/prev, sets _ignore_track_once & restore)
  ws.sent.length = 0;
  ws.receive({
    cmd: "event",
    event: "client-command",
    data: {
      commandId: "c1",
      fromClientId: "sender-1",
      fromClientName: "Phone",
      command: { action: "loadTrack", listid: 10, position: 0, trackid: 101, positionSec: 33, autoplay: true },
      serverTime: h.getNow(),
    },
  });
  await flush();

  assert.equal(list10.fetchCount, 1);
  assert.equal(h.playerCore.track.id, 101);
  assert.equal(h.playerCore.track._bind.list, list10);
  assert.equal(ignoreObserved, h.playerCore.track);
  assert.equal(reasonObserved, "restore");
  assert.equal(h.audio.currentTime, 33);
  assert.equal(h.playerCore.state, "playing");

  const res1 = ws.sent.find((m) => m.cmd === "clientCommandResult" && m.commandId === "c1");
  assert.deepEqual(
    { targetClientId: res1.targetClientId, commandId: res1.commandId, ok: res1.ok },
    { targetClientId: "sender-1", commandId: "c1", ok: true },
  );
  assert.ok(ws.sent.some((m) => m.cmd === "playingState" && m.nowPlaying.trackid === 101));

  // 2) seek, setVolume, pause, play, next, prev
  ws.sent.length = 0;
  ws.receive({
    cmd: "event",
    event: "client-command",
    data: { commandId: "c2", fromClientId: "sender-1", fromClientName: "Phone", command: { action: "seek", positionSec: 90 }, serverTime: h.getNow() },
  });
  await flush();
  assert.equal(h.audio.currentTime, 90);
  assert.equal(ws.sent.find((m) => m.cmd === "clientCommandResult" && m.commandId === "c2").ok, true);

  ws.receive({
    cmd: "event",
    event: "client-command",
    data: { commandId: "c3", fromClientId: "sender-1", fromClientName: "Phone", command: { action: "setVolume", volume: 0.5 }, serverTime: h.getNow() },
  });
  await flush();
  assert.equal(h.playerCore.volume, 0.5);

  ws.receive({
    cmd: "event",
    event: "client-command",
    data: { commandId: "c4", fromClientId: "sender-1", fromClientName: "Phone", command: { action: "pause" }, serverTime: h.getNow() },
  });
  await flush();
  assert.equal(h.playerCore.state, "paused");

  ws.receive({
    cmd: "event",
    event: "client-command",
    data: { commandId: "c5", fromClientId: "sender-1", fromClientName: "Phone", command: { action: "next" }, serverTime: h.getNow() },
  });
  await flush();
  assert.equal(h.playerCore.track.id, 102);
  assert.equal(h.playerCore.state, "playing");

  ws.receive({
    cmd: "event",
    event: "client-command",
    data: { commandId: "c6", fromClientId: "sender-1", fromClientName: "Phone", command: { action: "prev" }, serverTime: h.getNow() },
  });
  await flush();
  assert.equal(h.playerCore.track.id, 101);

  // 3) loadTrack fallback to api.get + autoplay_blocked clickable toast
  const notAllowed = new Error("Autoplay blocked");
  notAllowed.name = "NotAllowedError";
  h.audio.playResult = () => Promise.reject(notAllowed);
  ws.sent.length = 0;

  ws.receive({
    cmd: "event",
    event: "client-command",
    data: {
      commandId: "c7",
      fromClientId: "sender-1",
      fromClientName: "Phone",
      command: { action: "loadTrack", listid: 99, position: 0, trackid: 999, positionSec: 50, autoplay: true },
      serverTime: h.getNow(),
    },
  });
  await flush();

  assert.equal(h.playerCore.track.id, 999);
  assert.equal(h.playerCore.state, "paused");
  assert.equal(h.audio.currentTime, 50);

  const res7 = ws.sent.find((m) => m.cmd === "clientCommandResult" && m.commandId === "c7");
  assert.equal(res7.ok, false);
  assert.equal(res7.error, "autoplay_blocked");

  assert.equal(h.toasts.length, 1);
  assert.ok(h.toasts[0].classes.has("clickable"));

  // Clicking the toast resumes playback
  h.audio.playResult = null;
  h.toasts[0].click();
  await flush();
  assert.equal(h.toasts[0].closed, true);
  assert.equal(h.playerCore.state, "playing");
  assert.equal(h.audio.currentTime, 50);
});

test("CrossDevice pullFrom and pushTo handle live handoff, remote pause, and sender autoplay_blocked toast", async () => {
  const nowRef = { value: 50000 };
  const h = createHarness({ nowRef });
  h.userMock.state = "logged";
  h.apiMock.defaultAuth = "Bearer tok";
  h.crossDevice.init(h.listenTogether);
  h.msgcli.init();

  const ws = h.sockets[0];
  ws.open();
  const loginMsg = ws.sent.find((m) => m.cmd === "login");
  ws.receive({
    resp: "ok",
    queryId: loginMsg.queryId,
    uid: 1,
    username: "alice",
    clientId: "laptop-1",
    name: "Laptop",
    serverTime: 50000,
  });
  await flushMicrotasks();

  const remoteClient = {
    id: "phone-1",
    name: "Phone",
    playing: {
      listid: 0,
      position: 0,
      trackid: 500,
      profile: "256k",
      trackName: "Remote Hit",
      trackArtist: "Singer",
      thumburl: "/thumbs/500.jpg",
      length: 200,
      paused: false,
      positionSec: 40,
      playbackRate: 1,
      volume: 0.9,
      anchorServerTime: 45000, // 5s ago -> live position should be 45s
    },
  };

  ws.receive({
    cmd: "event",
    event: "clients-changed",
    data: { clients: [{ id: "laptop-1", name: "Laptop", playing: null }, remoteClient], serverTime: 50000 },
  });
  assert.equal(h.crossDevice.otherClients.length, 1);

  h.apiGets.set("tracks/500", {
    id: 500,
    name: "Remote Hit",
    artist: "Singer",
    url: "/tracks/500.mp3",
    thumburl: "/thumbs/500.jpg",
    length: 200,
  });

  // 1) Pull from remote: plays locally at estimated live position (45s) and sends pause to remote
  ws.sent.length = 0;
  const pullOk = await h.crossDevice.pullFrom(remoteClient);
  assert.equal(pullOk, true);
  assert.equal(h.playerCore.track.id, 500);
  assert.equal(h.playerCore.state, "playing");
  assert.equal(h.audio.currentTime, 45);
  assert.equal(h.playerCore.trackChangedReason, "restore");

  const pauseCmd = ws.sent.find((m) => m.cmd === "clientCommand" && m.command.action === "pause");
  assert.ok(pauseCmd);
  assert.equal(pauseCmd.targetClientId, "phone-1");
  ws.receive({ resp: "ok", queryId: pauseCmd.queryId, commandId: pauseCmd.commandId });
  ws.receive({
    cmd: "event",
    event: "client-command-result",
    data: { commandId: pauseCmd.commandId, fromClientId: "phone-1", fromClientName: "Phone", ok: true },
  });

  // 2) Push to remote: sends loadTrack, pauses local once target loads (including autoplay_blocked)
  ws.sent.length = 0;
  h.playerCore.currentTime = 77;
  const pushPromise = h.crossDevice.pushTo(remoteClient);

  const loadCmd = ws.sent.find((m) => m.cmd === "clientCommand" && m.command.action === "loadTrack");
  assert.ok(loadCmd);
  assert.equal(loadCmd.targetClientId, "phone-1");
  assert.equal(loadCmd.command.trackid, 500);
  assert.equal(loadCmd.command.positionSec, 77);
  assert.equal(loadCmd.command.autoplay, true);

  ws.receive({ resp: "ok", queryId: loadCmd.queryId, commandId: loadCmd.commandId });
  ws.receive({
    cmd: "event",
    event: "client-command-result",
    data: {
      commandId: loadCmd.commandId,
      fromClientId: "phone-1",
      fromClientName: "Phone",
      ok: false,
      error: "autoplay_blocked",
    },
  });

  const pushOk = await pushPromise;
  assert.equal(pushOk, false);
  assert.equal(h.playerCore.state, "paused");
  assert.equal(h.toasts.length, 1);
  assert.match(h.toasts[0].text, /Phone/);

  // 2b) Push to offline client does NOT pause local playback
  await h.playerCore.play();
  assert.equal(h.playerCore.state, "playing");
  ws.sent.length = 0;
  const failedPush = h.crossDevice.pushTo({ id: "gone-1", name: "Gone", playing: null });
  const goneCmd = ws.sent.find((m) => m.cmd === "clientCommand" && m.targetClientId === "gone-1");
  ws.receive({ resp: "fail", queryId: goneCmd.queryId, reason: "client_not_found" });
  assert.equal(await failedPush, false);
  assert.equal(h.playerCore.state, "playing");

  // 3) Pending command resolves cleanly if target disconnects via clients-changed
  const cmdPromise = h.crossDevice.sendCommand("phone-1", { action: "play" });
  const playCmd = ws.sent.find((m) => m.cmd === "clientCommand" && m.command.action === "play");
  ws.receive({ resp: "ok", queryId: playCmd.queryId, commandId: playCmd.commandId });
  ws.receive({
    cmd: "event",
    event: "clients-changed",
    data: { clients: [{ id: "laptop-1", name: "Laptop", playing: null }], serverTime: 51000 },
  });
  const discRes = await cmdPromise;
  assert.deepEqual(plain(discRes), { ok: false, error: "client_disconnected" });

  // 4) Server fail (client_not_found) resolves immediately and shows toast
  const failPromise = h.crossDevice.sendCommand("ghost-1", { action: "pause" });
  const failCmd = ws.sent.find((m) => m.cmd === "clientCommand" && m.targetClientId === "ghost-1");
  ws.receive({ resp: "fail", queryId: failCmd.queryId, reason: "client_not_found" });
  const failRes = await failPromise;
  assert.deepEqual(plain(failRes), { ok: false, error: "client_not_found" });

  // 5) Pull from already-paused remote does NOT send pause command
  ws.sent.length = 0;
  const pausedRemote = {
    ...remoteClient,
    playing: { ...remoteClient.playing, paused: true, positionSec: 20 },
  };
  const pullPausedOk = await h.crossDevice.pullFrom(pausedRemote);
  assert.equal(pullPausedOk, true);
  assert.equal(h.audio.currentTime, 20);
  assert.equal(ws.sent.filter((m) => m.cmd === "clientCommand").length, 0);

  // 6) setDeviceName persists bounded name and sends setName
  const longName = "X".repeat(80);
  const renamePromise = h.crossDevice.setDeviceName(longName);
  const setNameMsg = ws.sent.find((m) => m.cmd === "setName");
  assert.ok(setNameMsg);
  assert.equal(setNameMsg.name.length, 64);
  ws.receive({ resp: "ok", queryId: setNameMsg.queryId, name: setNameMsg.name });
  await renamePromise;
  assert.equal(h.crossDevice.deviceName.length, 64);
  assert.equal(JSON.parse(h.storage.get("mcloud-device")).name.length, 64);
});

async function onlineDevice(id) {
  const h = createHarness();
  h.userMock.state = "logged";
  h.apiMock.defaultAuth = "Bearer tok";
  h.listenTogether.init();
  h.crossDevice.init(h.listenTogether);
  h.msgcli.init();
  const ws = h.sockets[0];
  ws.open();
  ws.receive({ resp: "ok", queryId: ws.sent.find(m => m.cmd === "login").queryId,
    uid: 1, username: "alice", clientId: id, name: id, serverTime: h.getNow() });
  await flush();
  ws.sent.length = 0;
  return Object.assign(h, { id, ws });
}

function emitDeviceEvent(h, event, data) {
  h.ws.receive({ cmd: "event", event, data });
}

function relayCommand(sender, receiver, action) {
  const request = sender.ws.sent.find(m => m.cmd === "clientCommand" && m.command.action === action);
  assert.equal(request.targetClientId, receiver.id);
  sender.ws.receive({ resp: "ok", queryId: request.queryId, commandId: request.commandId });
  emitDeviceEvent(receiver, "client-command", { ...request, fromClientId: sender.id });
  return request;
}

function relayResult(receiver, sender, request) {
  const result = receiver.ws.sent.find(m => m.cmd === "clientCommandResult" && m.commandId === request.commandId);
  assert.equal(result.targetClientId, sender.id);
  emitDeviceEvent(sender, "client-command-result", { ...result, fromClientId: receiver.id });
  return result;
}

function answerCreate(host) {
  const create = host.ws.sent.find(m => m.cmd === "lt.create");
  assert.equal(create.controlMode, "host");
  const initial = create.initialState;
  const room = {
    roomId: "ROOM42", hostClientId: host.id, controlMode: "host",
    members: [{ clientId: host.id, isHost: true, syncDelayMs: 0 }], calibratedAt: null,
    state: initial ? { ...initial.nowPlaying, paused: initial.paused, positionSec: initial.positionSec,
      playbackRate: initial.playbackRate, length: initial.trackInfo.length,
      revision: 1, anchorServerTime: host.getNow(), updatedByClientId: host.id } : null,
  };
  host.ws.receive({ resp: "ok", queryId: create.queryId, room });
  return room;
}

for (const reverse of [false, true]) {
  test(`Device list joins ${reverse ? "the selected device's" : "the local device's"} playback without handing off`, async () => {
    const host = await onlineDevice("host");
    const guest = await onlineDevice("guest");
    const song = makeTrack(42);
    await host.playerCore.loadTrackAt(song, 37, true, "click");
    guest.uploadsMock.tracks.push(song);
    const requester = reverse ? guest : host;
    const selected = reverse ? { id: host.id, playing: { trackid: 42, paused: false } } : { id: guest.id, playing: null };
    const listening = requester.crossDevice.listenWith(selected);
    let command;
    if (reverse) command = relayCommand(guest, host, "inviteToRoom");
    const room = answerCreate(host);
    assert.equal(room.state.positionSec, 37);
    assert.equal(room.state.paused, false);
    await flush();
    if (reverse) {
      // A result from a different logged-in device must not direct the requester into its room.
      emitDeviceEvent(guest, "client-command-result", { commandId: command.commandId, ok: true, fromClientId: "other", roomId: "OTHER" });
      await flush();
      assert.equal(guest.ws.sent.some(m => m.cmd === "lt.join"), false);
      assert.equal(relayResult(host, guest, command).roomId, room.roomId);
    } else {
      command = relayCommand(host, guest, "joinRoom");
    }
    await flush();
    const join = guest.ws.sent.find(m => m.cmd === "lt.join");
    assert.equal(join.roomId, room.roomId);
    assert.equal(join.onlyIfFree, true);
    room.members.push({ clientId: guest.id, isHost: false, syncDelayMs: 0 });
    guest.ws.receive({ resp: "ok", queryId: join.queryId, room });
    emitDeviceEvent(host, "lt-room-updated", { room });
    await flush();
    if (!reverse) assert.equal(relayResult(guest, host, command).ok, true);
    assert.equal(await listening, true);
    for (const device of [host, guest]) {
      assert.equal(device.playerCore.track.id, 42);
      assert.equal(device.playerCore.isPlaying, true);
      assert.equal(device.audio.currentTime, 37);
      assert.equal(device.micRequests.length, 0);
    }
    assert.equal(guest.listenTogether.canControl, false);
    const count = requester.ws.sent.length;
    assert.equal(await requester.crossDevice.listenWith(selected), true);
    assert.equal(requester.ws.sent.length, count);

    // Adding another device uses the existing room. A client already in a different
    // room declines the invite; it does not leave or change playback.
    const third = await onlineDevice("third");
    third.listenTogether.room = { ...room, roomId: "OTHER", members: [] };
    const adding = host.crossDevice.listenWith({ id: third.id, playing: null });
    await flush();
    const next = host.ws.sent.filter(m => m.cmd === "clientCommand" && m.targetClientId === third.id).at(-1);
    emitDeviceEvent(third, "client-command", { ...next, fromClientId: host.id });
    await flush();
    assert.equal(relayResult(third, host, next).error, "already_in_room");
    assert.equal(await adding, false);
    assert.equal(third.listenTogether.room.roomId, "OTHER");
    assert.equal(third.ws.sent.some(m => m.cmd === "lt.join"), false);
    assert.equal(host.ws.sent.filter(m => m.cmd === "lt.create").length, 1);
  });
}

test("Idle devices can be grouped; concurrent additions share one room and report unsupported/offline targets", async () => {
  const h = await onlineDevice("local");
  const one = h.crossDevice.listenWith({ id: "older", playing: null });
  const two = h.crossDevice.listenWith({ id: "offline", playing: null });
  assert.equal(h.ws.sent.filter(m => m.cmd === "lt.create").length, 1);
  assert.equal(answerCreate(h).state, null);
  await flush();
  for (const cmd of h.ws.sent.filter(m => m.cmd === "clientCommand")) {
    assert.deepEqual(cmd.command, { action: "joinRoom", roomId: "ROOM42" });
    h.ws.receive({ resp: "fail", queryId: cmd.queryId, reason: cmd.targetClientId === "older" ? "bad_arg" : "client_not_found" });
  }
  assert.deepEqual(await Promise.all([one, two]), [false, false]);
  assert.ok(h.toasts.some(t => /Update MusicCloud/.test(t.text)));
  assert.ok(h.toasts.some(t => /online/.test(t.text)));
  assert.equal(h.playerCore.track, null);
});
