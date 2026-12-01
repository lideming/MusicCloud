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

function createHarness({ nowRef, audioTimeRef, sampleRate = 48000, micSamplesProvider } = {}) {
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
    state = "running";
    destination = { isDestination: true };
    sampleRate = sampleRate;
    resumes = 0;
    get currentTime() {
      return getAudioTime();
    }
    createMediaElementSource() {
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
        gain: { value: 1 },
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
      return {
        connect() {},
        disconnect() {},
      };
    }
    createScriptProcessor() {
      const proc = {
        onaudioprocess: null,
        connect() {
          if (micSamplesProvider) {
            queueMicrotask(() => {
              const buf = micSamplesProvider();
              if (proc.onaudioprocess && buf) {
                proc.onaudioprocess({
                  inputBuffer: { getChannelData: () => buf },
                });
              }
            });
          }
        },
        disconnect() {},
      };
      return proc;
    }
    addEventListener() {}
    resume() {
      this.resumes++;
      this.state = "running";
      return Promise.resolve();
    }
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

  const context = vm.createContext({
    console: { info() {}, debug() {}, warn() {}, error() {} },
    Date: CustomDate,
    WebSocket: TrackedWebSocket,
    AudioContext: MockAudioContext,
    navigator: {
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/124.0.0.0",
      mediaDevices: {
        getUserMedia: async () => ({
          getTracks: () => [
            {
              stop() {
                micStoppedCount++;
              },
            },
          ],
        }),
      },
    },
    window: {
      location: { protocol: "https:", host: "music.example.com", pathname: "/", href: "https://music.example.com/" },
      addEventListener() {},
    },
    document: { createElement: () => audio },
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

  const mocks = {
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
    scheduledSources,
    getDelayNode: () => delayNodeInstance,
    getMusicGain: () => musicGainInstance,
    getMicStoppedCount: () => micStoppedCount,
    getNow,
    setNow,
    loginSocket,
  };
}

// Deterministic PRNG (Mulberry32) for reproducible synthetic acoustic signals
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function addFractionalSignal(target, signal, fractionalIndex, gain) {
  const baseIdx = Math.floor(fractionalIndex);
  const frac = fractionalIndex - baseIdx;
  for (let i = 0; i < signal.length; i++) {
    const idx = baseIdx + i;
    const s =
      (1 - frac) * signal[i] + (i > 0 ? frac * signal[i - 1] : 0);
    if (idx >= 0 && idx < target.length) {
      target[idx] += s * gain;
    }
  }
}

// ============================================================
// 1. AcousticSync DSP Tests
// ============================================================

test("AcousticSync recovers sub-0.5ms offsets with additive noise and room reflections, and rejects silent slot", () => {
  const h = createHarness();
  const { generateChirp, analyzeCalibrationRecording } = h.acoustic;

  const sampleRate = 48000;
  const chirp = generateChirp(sampleRate, 0.04, 1800, 6200);

  // 4 slots spaced by 850 ms:
  // Slot 0: 0 ms (reference)
  // Slot 1: +183.4 ms (e.g. Bluetooth speaker)
  // Slot 2: -22.6 ms (faster DAC + inverted polarity)
  // Slot 3: missing/silent (muted device)
  const slots = [
    { clientId: "dev0", emitServerTime: 10000 },
    { clientId: "dev1", emitServerTime: 10850 },
    { clientId: "dev2", emitServerTime: 11700 },
    { clientId: "dev3", emitServerTime: 12550 },
  ];

  const totalSec = 4.2;
  const recording = new Float32Array(Math.round(totalSec * sampleRate));
  const rand = mulberry32(20261202);

  // Additive background noise
  for (let i = 0; i < recording.length; i++) {
    recording[i] = (rand() * 2 - 1) * 0.06;
  }

  // Place chirps with exact fractional sample positions + delayed room reflection (+14.2 ms at 0.35x)
  const slot0Sample = 0.25 * sampleRate; // 250 ms into recording
  const slot1Sample = slot0Sample + ((850 + 183.4) / 1000) * sampleRate;
  const slot2Sample = slot0Sample + ((1700 - 22.6) / 1000) * sampleRate;
  const reflDelaySamples = (14.2 / 1000) * sampleRate;

  // Slot 0 + reflection
  addFractionalSignal(recording, chirp, slot0Sample, 0.85);
  addFractionalSignal(recording, chirp, slot0Sample + reflDelaySamples, 0.3);

  // Slot 1 (weaker remote speaker + reflection)
  addFractionalSignal(recording, chirp, slot1Sample, 0.35);
  addFractionalSignal(recording, chirp, slot1Sample + reflDelaySamples * 1.2, 0.14);

  // Slot 2 (inverted polarity speaker + reflection)
  addFractionalSignal(recording, chirp, slot2Sample, -0.5);
  addFractionalSignal(recording, chirp, slot2Sample + reflDelaySamples * 0.8, -0.18);

  // Slot 3: intentionally silent (only background noise)

  // Test both with expectedSlot0Sample provided AND omitted
  for (const opts of [{ expectedSlot0Sample: slot0Sample + 350 }, {}]) {
    const analysis = analyzeCalibrationRecording(recording, sampleRate, slots, opts);
    assert.equal(analysis.ok, true);
    assert.equal(analysis.results.length, 4);

    assert.equal(analysis.results[0].detected, true);
    assert.equal(analysis.results[0].offsetMs, 0);

    assert.equal(analysis.results[1].detected, true);
    assert.ok(
      Math.abs(analysis.results[1].offsetMs - 183.4) < 0.5,
      `Expected dev1 offset near +183.4 ms, got ${analysis.results[1].offsetMs}`,
    );

    assert.equal(analysis.results[2].detected, true);
    assert.ok(
      Math.abs(analysis.results[2].offsetMs - -22.6) < 0.5,
      `Expected dev2 offset near -22.6 ms, got ${analysis.results[2].offsetMs}`,
    );

    assert.equal(analysis.results[3].detected, false);
  }
});

// ============================================================
// 2. computeSyncDelays Tests
// ============================================================

test("computeSyncDelays gives slowest device 0 ms and faster devices positive delay clamped 0..2000", () => {
  const h = createHarness();
  const delays = h.acoustic.computeSyncDelays([
    { clientId: "dev0", offsetMs: 0 },
    { clientId: "dev1", offsetMs: 183.4 },
    { clientId: "dev2", offsetMs: -22.6 },
  ]);

  assert.equal(delays.get("dev1"), 0);
  assert.equal(delays.get("dev0"), 183.4);
  assert.equal(delays.get("dev2"), 206);

  // Clamping test for extreme offset spread (> 2000 ms)
  const clamped = h.acoustic.computeSyncDelays([
    { clientId: "slow", offsetMs: 2500 },
    { clientId: "fast", offsetMs: 0 },
  ]);
  assert.equal(clamped.get("slow"), 0);
  assert.equal(clamped.get("fast"), 2000);
});

// ============================================================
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
// 5. Calibration Schedule, Chirp Timing, Result Delay & Reset on Leave
// ============================================================

test("ListenTogether calibration schedules chirp, applies syncDelayMs + verify chime, supports manual trim, and resets on leave", async () => {
  const nowRef = { value: 100000 };
  const audioTimeRef = { value: 20.0 };
  const h = createHarness({ nowRef, audioTimeRef });
  const ws = h.loginSocket("cli-a", "Phone");
  await flushMicrotasks();

  // Create room as host
  const createPromise = h.listenTogether.createRoom("host");
  const createMsg = ws.sent.find((m) => m.cmd === "lt.create");
  const room = {
    roomId: "SYNC01",
    hostClientId: "cli-a",
    controlMode: "host",
    members: [
      { clientId: "cli-a", userId: 1, username: "alice", clientName: "Phone", isHost: true, acousticOffsetMs: null, syncDelayMs: 0 },
      { clientId: "cli-b", userId: 1, username: "alice", clientName: "Speaker", isHost: false, acousticOffsetMs: null, syncDelayMs: 0 },
    ],
    state: null,
    calibratedAt: null,
  };
  ws.receive({ resp: "ok", queryId: createMsg.queryId, room, serverTime: 100000 });
  await createPromise;

  // WebAudio should NOT be force-initialized while syncDelayMs === 0
  assert.equal(h.playerFX.webAudioInited, false);

  // Incoming calibration schedule where cli-b is listener and cli-a emits at serverTime 101850 (+1.85s from now)
  ws.receive({
    cmd: "event",
    event: "lt-calibrate-schedule",
    data: {
      roomId: "SYNC01",
      calibrationId: "cal-1",
      listenerClientId: "cli-b",
      listenerClientName: "Speaker",
      startServerTime: 101000,
      slotSpacingMs: 850,
      slots: [
        { clientId: "cli-b", clientName: "Speaker", slotIndex: 0, emitServerTime: 101000 },
        { clientId: "cli-a", clientName: "Phone", slotIndex: 1, emitServerTime: 101850 },
      ],
      serverTime: 100000,
    },
  });
  await flushMicrotasks();

  // Music should be ducked and chirp scheduled at audioTime = 20.0 + 1.85 = 21.85s directly to destination
  assert.equal(h.playerFX.webAudioInited, true);
  assert.ok(h.getMusicGain().gain.value < 0.2);
  assert.equal(h.scheduledSources.length, 1);
  assert.ok(
    Math.abs(h.scheduledSources[0].startedAt - 21.85) < 0.005,
    `Expected chirp at 21.85s, got ${h.scheduledSources[0].startedAt}`,
  );
  assert.equal(h.listenTogether.calibrationStatus.phase, "listening");

  // Calibration result arrives: cli-a gets syncDelayMs = 183.4 ms, verifyChimeServerTime = 104000
  nowRef.value = 103400;
  audioTimeRef.value = 23.4;
  const calibratedRoom = {
    ...room,
    calibratedAt: 103400,
    members: [
      { ...room.members[0], acousticOffsetMs: 0, syncDelayMs: 183.4 },
      { ...room.members[1], acousticOffsetMs: 183.4, syncDelayMs: 0 },
    ],
  };

  ws.receive({
    cmd: "event",
    event: "lt-calibrate-result",
    data: {
      roomId: "SYNC01",
      calibrationId: "cal-1",
      reset: false,
      verifyChimeServerTime: 104000,
      room: calibratedRoom,
      serverTime: 103400,
    },
  });

  // Music unducked, syncDelayNode set to 0.1834s, confirmation chime scheduled at verifyChimeServerTime + syncDelayMs
  assert.equal(h.getMusicGain().gain.value, 1);
  assert.ok(Math.abs(h.playerFX.syncDelayMs - 183.4) < 0.01);
  assert.ok(Math.abs(h.getDelayNode().delayTime.value - 0.1834) < 0.0001);
  assert.equal(h.scheduledSources.length, 2);
  // Delta = (104000 + 183.4 - 103400) / 1000 = 0.7834s -> audioTime = 23.4 + 0.7834 = 24.1834s
  assert.ok(
    Math.abs(h.scheduledSources[1].startedAt - 24.1834) < 0.005,
    `Expected confirm chime at 24.1834s, got ${h.scheduledSources[1].startedAt}`,
  );
  assert.equal(h.listenTogether.calibrationStatus.phase, "done");

  // Manual ear fine-tune (+15 ms) updates effective delay to 198.4 ms
  h.listenTogether.setManualTrimMs(15);
  assert.ok(Math.abs(h.playerFX.syncDelayMs - 198.4) < 0.01);
  assert.ok(Math.abs(h.getDelayNode().delayTime.value - 0.1984) < 0.0001);

  // Calibrated drift check uses tight 0.025s deadband (0.08s drift nudges rate!)
  const t1 = makeTrack(77, { length: 200 });
  h.playerCore.track = t1;
  h.playerCore.state = "playing";
  h.listenTogether.room.state = {
    revision: 5,
    listid: 0,
    position: 0,
    trackid: 77,
    profile: "256k",
    trackName: "T77",
    trackArtist: "A",
    thumburl: "",
    length: 200,
    paused: false,
    positionSec: 10,
    playbackRate: 1,
    anchorServerTime: 103400,
    updatedByClientId: "cli-a",
  };
  h.audio.currentTime = 10.08;
  h.listenTogether.runDriftCheck();
  assert.ok(h.audio.playbackRate < 1, "Calibrated 80ms drift should gently slow playbackRate");

  // Leaving room automatically resets syncDelayMs to 0 and playbackRate to 1
  const leavePromise = h.listenTogether.leaveRoom();
  const leaveMsg = ws.sent.find((m) => m.cmd === "lt.leave");
  ws.receive({ resp: "ok", queryId: leaveMsg.queryId });
  await leavePromise;

  assert.equal(h.playerFX.syncDelayMs, 0);
  assert.equal(h.getDelayNode().delayTime.value, 0);
  assert.equal(h.audio.playbackRate, 1);
});

test("ListenTogether listener startAcousticCalibration records chirps, analyzes offsets, and sends lt.calibrateApply", async () => {
  const nowRef = { value: 200000 };
  const audioTimeRef = { value: 5.0 };
  const sampleRate = 48000;

  // Build synthetic mic capture matching schedule: slot 0 at +1200ms (0ms offset), slot 1 at +2050ms (+95.5ms offset)
  let syntheticRecording = null;
  const h = createHarness({
    nowRef,
    audioTimeRef,
    sampleRate,
    micSamplesProvider: () => syntheticRecording,
  });

  const chirp = h.acoustic.generateChirp(sampleRate);
  syntheticRecording = new Float32Array(Math.round(3.5 * sampleRate));
  addFractionalSignal(syntheticRecording, chirp, Math.round(1.2 * sampleRate), 0.9);
  addFractionalSignal(
    syntheticRecording,
    chirp,
    (1.2 + (850 + 95.5) / 1000) * sampleRate,
    0.5,
  );

  const ws = h.loginSocket("cli-host", "Laptop");
  await flushMicrotasks();

  // Create room with 2 members
  const createPromise = h.listenTogether.createRoom("host");
  const createMsg = ws.sent.find((m) => m.cmd === "lt.create");
  const room = {
    roomId: "CAL99",
    hostClientId: "cli-host",
    controlMode: "host",
    members: [
      { clientId: "cli-host", userId: 1, username: "alice", clientName: "Laptop", isHost: true, acousticOffsetMs: null, syncDelayMs: 0 },
      { clientId: "cli-bt", userId: 1, username: "alice", clientName: "BT Speaker", isHost: false, acousticOffsetMs: null, syncDelayMs: 0 },
    ],
    state: null,
    calibratedAt: null,
  };
  ws.receive({ resp: "ok", queryId: createMsg.queryId, room, serverTime: 200000 });
  await createPromise;

  // Answer the 5 initial syncClock pings from createRoom
  for (let i = 0; i < 5; i++) {
    await flushMicrotasks();
    const pendingPings = ws.sent.filter((m) => m.cmd === "ping");
    const lastPing = pendingPings[pendingPings.length - 1];
    if (lastPing) {
      ws.receive({ resp: "ok", queryId: lastPing.queryId, serverTime: 200000 });
    }
  }
  ws.sent.length = 0;

  // Start calibration as listener
  const startPromise = h.listenTogether.startAcousticCalibration();

  // Respond to the 5 pre-calibration syncClock pings
  for (let i = 0; i < 5; i++) {
    await flush();
    const pings = ws.sent.filter((m) => m.cmd === "ping");
    assert.equal(pings.length, i + 1);
    ws.receive({ resp: "ok", queryId: pings[i].queryId, serverTime: 200000 });
  }
  await flush();

  const calStartMsg = ws.sent.find((m) => m.cmd === "lt.calibrateStart");
  assert.ok(calStartMsg);

  const schedule = {
    roomId: "CAL99",
    calibrationId: "cal-run-1",
    listenerClientId: "cli-host",
    listenerClientName: "Laptop",
    startServerTime: 201200,
    slotSpacingMs: 850,
    slots: [
      { clientId: "cli-host", clientName: "Laptop", slotIndex: 0, emitServerTime: 201200 },
      { clientId: "cli-bt", clientName: "BT Speaker", slotIndex: 1, emitServerTime: 202050 },
    ],
    serverTime: 200000,
  };
  ws.receive({ resp: "ok", queryId: calStartMsg.queryId, schedule });
  await startPromise;
  await flush();
  await flush();

  // Verify mic stream was cleanly stopped and lt.calibrateApply was sent with recovered offset ~95.5 ms
  assert.equal(h.getMicStoppedCount(), 1);
  const applyMsg = ws.sent.find((m) => m.cmd === "lt.calibrateApply");
  assert.ok(
    applyMsg,
    `Expected lt.calibrateApply to be sent; status=${JSON.stringify(h.listenTogether.calibrationStatus)} sent=${JSON.stringify(ws.sent)}`,
  );
  assert.equal(applyMsg.calibrationId, "cal-run-1");
  assert.equal(applyMsg.offsets.length, 2);
  const btOffset = applyMsg.offsets.find((o) => o.clientId === "cli-bt");
  assert.ok(btOffset);
  assert.ok(
    Math.abs(btOffset.offsetMs - 95.5) < 0.5,
    `Expected BT offset near +95.5 ms, got ${btOffset.offsetMs}`,
  );
});
