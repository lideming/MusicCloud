const { test } = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { join } = require("node:path");
const dist = join(__dirname, "../dist");

// A seekable silent WAV. This exercises Chromium's media element, including Range loads.
function audio(route) {
  const data = Buffer.alloc(44 + 8000 * 60, 128);
  data.write("RIFF");
  data.writeUInt32LE(data.length - 8, 4);
  data.write("WAVEfmt ", 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22);
  data.writeUInt32LE(8000, 24);
  data.writeUInt32LE(8000, 28);
  data.writeUInt16LE(1, 32);
  data.writeUInt16LE(8, 34);
  data.write("data", 36);
  data.writeUInt32LE(data.length - 44, 40);
  const range = /bytes=(\d+)-(\d*)/.exec(route.request().headers().range || "");
  const start = Number(range?.[1] || 0),
    end = Number(range?.[2] || data.length - 1);
  return route.fulfill({
    status: range ? 206 : 200,
    body: data.subarray(start, end + 1),
    contentType: "audio/wav",
    headers: {
      "Accept-Ranges": "bytes",
      ...(range
        ? { "Content-Range": `bytes ${start}-${end}/${data.length}` }
        : {}),
    },
  });
}
async function fixture(page, { motmot = true } = {}) {
  if (motmot)
    await page.addInitScript(() => {
      localStorage.setItem("mcloud-motmot", "1");
      if (localStorage.getItem("mcloud-lang") === null)
        localStorage.setItem("mcloud-lang", "zh");
    });
  const info = { id: 2, name: "晚间电台", owner: 1, visibility: 0, version: 1 };
  const tracks = Array.from({ length: 100 }, (_, i) => ({
    id: i + 1,
    name: `光线 ${i + 1}`,
    artist: "星野",
    url: `/${i}.wav`,
    length: 60,
    owner: 1,
  }));
  await page.route("**/*", (route) => {
    const path = new URL(route.request().url()).pathname.replace(
      /^\/music\//,
      "/",
    );
    if (path === "/") return route.fulfill({ path: join(dist, "index.html") });
    if (path === "/bundle.js")
      return route.fulfill({ path: join(dist, "bundle.js") });
    if (path === "/api/my/store/plugins")
      return route.fulfill({
        json: { plugins: [] },
        headers: { "x-mcloud-store-fields": "revision=0&visibility=0" },
      });
    if (path === "/motmot.bundle.js")
      return route.fulfill({ path: join(dist, "motmot.bundle.js") });
    if (path.endsWith(".wav")) return audio(route);
    if (path === "/api/users/challenge")
      return route.fulfill({ json: { challenge: "local", difficulty: 0 } });
    if (path === "/api/users/me/login") {
      const obj = route.request().postDataJSON();
      if (obj.username !== "listener" || obj.password !== "test")
        return route.fulfill({ status: 401 });
      return route.fulfill({
        json: { id: 1, username: "listener", token: "local", lists: [info] },
      });
    }
    if (path === "/api/users/me")
      return route.fulfill({
        json: { id: 1, username: "listener", lists: [info] },
      });
    if (path === "/api/lists/2")
      return route.fulfill({ json: { ...info, tracks } });
    if (path.endsWith("/lyrics"))
      return route.fulfill({ json: { lyrics: "" } });
    if (path.endsWith("/loudnessmap"))
      return route.fulfill({ body: Buffer.alloc(256, 128) });
    return route.fulfill({ json: {} });
  });
  await page.routeWebSocket("**/api/ws", () => {});
  return { info, tracks };
}
for (const mobile of [false, true])
  test(`Motmot ${mobile ? "touch" : "desktop"}: login, select, skip and keep playing across routes`, async (t) => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const width = mobile ? 390 : 1280,
      height = mobile ? 844 : 800;
    const page = await browser.newPage({
      viewport: { width, height },
      isMobile: mobile,
      hasTouch: mobile,
      deviceScaleFactor: mobile ? 2 : 1.25,
    });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await fixture(page);
    await page.goto("http://localhost/");
    const click = (x, y) =>
      mobile ? page.touchscreen.tap(x, y) : page.mouse.click(x, y);
    const until = (fn) => page.waitForFunction(fn, null, { timeout: 4000 });
    const top = (height - 364) / 2;
    await click(width / 2, top + 151);
    await page.keyboard.insertText("listener");
    await click(width / 2, top + 212);
    await page.keyboard.insertText("test");
    await click(width / 2, top + 270);
    await until(() => mcloud.listIndex.loadedList[2]?.tracks.length === 100);
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    await click(mobile ? 130 : 444, mobile ? 230 : 294);
    await until(
      () =>
        mcloud.playerCore.track?.id === 1 && mcloud.playerCore.currentTime > 0,
    );
    await click(mobile ? 352 : 700, mobile ? 748 : 738);
    await until(
      () =>
        mcloud.playerCore.track?.id === 2 && mcloud.playerCore.currentTime > 0,
    );
    if (!mobile) {
      await page.mouse.move(500, 776);
      await page.mouse.down();
      await page.mouse.move(723, 776, { steps: 6 });
      await page.mouse.up();
      await until(() => mcloud.playerCore.currentTime > 35);
    }
    await click(mobile ? 40 : 85, mobile ? 815 : 98);
    await until(() => location.hash === "#home");
    await page.goBack();
    await until(() => location.hash === "#list/2");
    assert.equal(await page.evaluate(() => mcloud.playerCore.isPlaying), true);
    assert.deepEqual(errors, []);
  });

async function scene(t, options = {}, fixtureOptions) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    hasTouch: true,
    ...options,
  });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.stack));
  page.on("dialog", async (dialog) => {
    errors.push(dialog.type());
    await dialog.dismiss();
  });
  t.after(() => assert.deepEqual(errors, []));
  // Record even a single transient frame, including controls painted off-screen.
  await page.addInitScript(() => {
    window.drawn = new Set();
    for (const type of [
      CanvasRenderingContext2D,
      OffscreenCanvasRenderingContext2D,
    ]) {
      const fillText = type.prototype.fillText;
      type.prototype.fillText = function (text, ...args) {
        window.drawn.add(text);
        return fillText.call(this, text, ...args);
      };
    }
  });
  const { info, tracks } = await fixture(page, fixtureOptions);
  const account = {
    id: 1,
    username: "listener",
    token: "local",
    lists: [info],
  };
  const click = (x, y) => page.mouse.click(x, y);
  const enter = async (x, y, value) => {
    await click(x, y);
    await page.keyboard.insertText(value);
    await frames(page);
  };
  const signIn = async () => {
    await enter(640, 369, "listener");
    await enter(640, 430, "test");
    await click(640, 488);
  };
  return { page, info, tracks, account, click, enter, signIn };
}
const frames = (page) =>
  page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
      ),
  );
const url = "http://localhost/";
function pendingRequest(page, pattern) {
  let accept;
  const request = new Promise((resolve) => {
    accept = resolve;
  });
  const ready = page.route(pattern, (route) => accept(route));
  return { ready, request };
}
const stored = (page, key) =>
  page.evaluate((key) => localStorage.getItem(key), key);
function seedLogin(page, base = "api/") {
  return page.addInitScript((base) => {
    if (sessionStorage.seeded) return;
    sessionStorage.seeded = "1";
    localStorage.setItem(
      "mcloud-login",
      JSON.stringify({
        id: 1,
        username: "listener",
        token: "old",
        lastBaseUrl: base,
      }),
    );
    if (base !== "api/") localStorage.setItem("mcloud-server", base);
  }, base);
}

test("Mode: the regular entry excludes the Motmot UI, framework, inspector and spectrum analysis", () => {
  const sources = (name) =>
    JSON.parse(
      require("node:fs").readFileSync(join(dist, name + ".js.map"), "utf8"),
    ).sources;
  const experimental = /\/(?:Motmot|\.motmot)\/|\/Player\/Rhythm\.ts$/;
  assert.deepEqual(
    sources("bundle").filter((path) => experimental.test(path)),
    [],
  );
  assert.ok(
    sources("motmot.bundle").some((path) => path.endsWith("/Motmot/App.ts")),
  );
});

test("Mode: webfx and Motmot load mutually exclusive entries across real settings clicks", async (t) => {
  const { page, click } = await scene(t, {}, { motmot: false });
  await seedLogin(page);
  await page.addInitScript(() => {
    localStorage.setItem("mcloud-renderer", "dom");
    localStorage.setItem("mcloud-lang", "en");
    window.audioContexts = 0;
    window.AudioContext = class extends AudioContext {
      constructor(...args) {
        super(...args);
        window.audioContexts++;
      }
    };
  });
  const entries = [];
  page.on("request", (req) => {
    if (req.resourceType() === "script") entries.push(new URL(req.url()));
  });
  await page.goto(url + "music/#list/2");
  await page.waitForFunction(
    () =>
      window.mcloud?.user.state === "logged" &&
      mcloud.listIndex.loadedList[2]?.tracks.length === 100,
  );
  await page.locator("#preload-overlay").waitFor({ state: "hidden" });
  const publicAPI = await page.evaluate(() => Object.keys(mcloud).sort());
  assert.deepEqual(
    entries.map((e) => e.pathname),
    ["/music/bundle.js"],
  );
  assert.equal(await page.locator("#music").count(), 0);
  assert.equal(await page.evaluate(() => window.audioContexts), 0);
  await page.getByText("光线 1", { exact: true }).first().click();
  await page.waitForFunction(() => mcloud.playerCore.currentTime > 0);
  assert.equal(await page.evaluate(() => window.audioContexts), 0);
  await page.locator("#settings-btn").click();
  await Promise.all([
    page.waitForEvent("load"),
    page.getByText("Enable & reload", { exact: true }).click(),
  ]);
  await page.waitForFunction(
    () =>
      window.mcloud?.user.state === "logged" &&
      mcloud.listIndex.loadedList[2]?.tracks.length === 100,
  );
  await page.locator("#preload-overlay").waitFor({ state: "detached" });
  assert.deepEqual(
    entries.map((e) => e.pathname),
    ["/music/bundle.js", "/music/motmot.bundle.js"],
  );
  assert.ok(entries[0].searchParams.get("v"));
  assert.equal(entries[0].search, entries[1].search);
  assert.equal(await page.evaluate(() => location.hash), "#list/2");
  assert.equal(await stored(page, "mcloud-motmot"), "1");
  assert.equal(await page.locator("#main-container").count(), 0);
  assert.deepEqual(
    await page.evaluate(() => Object.keys(mcloud).sort()),
    publicAPI,
  );
  await click(444, 294);
  await page.waitForFunction(() => mcloud.playerCore.currentTime > 0);
  await click(190, 673);
  await page.waitForFunction(() => location.hash === "#settings");
  await frames(page);
  await page.mouse.move(500, 480);
  await page.mouse.wheel(0, 550);
  await page.waitForFunction(() => window.drawn.has("Motmot (experimental)"));
  await frames(page);
  await Promise.all([page.waitForEvent("load"), click(710, 657)]);
  await page.waitForFunction(() => window.mcloud?.user.state === "logged");
  assert.equal(await stored(page, "mcloud-motmot"), null);
  assert.equal(await stored(page, "mcloud-renderer"), "dom");
  assert.equal(
    await page.evaluate(() => mcloud.user.info.username),
    "listener",
  );
  assert.deepEqual(
    entries.map((e) => e.pathname),
    ["/music/bundle.js", "/music/motmot.bundle.js", "/music/bundle.js"],
  );
});

test("Mode: return to webfx from the Motmot sign-in screen and recover from a missing chunk", async (t) => {
  const { page, click } = await scene(t, {}, { motmot: false });
  const scripts = [];
  page.on("request", (req) => {
    if (req.resourceType() === "script")
      scripts.push(new URL(req.url()).pathname);
  });
  await page.goto(url);
  await page
    .locator(".dialog-title")
    .getByText("Settings", { exact: true })
    .click();
  await Promise.all([
    page.waitForEvent("load"),
    page.getByText("Enable & reload", { exact: true }).click(),
  ]);
  await page.waitForSelector("#music");
  await frames(page);
  await click(1215, 78);
  await frames(page);
  await Promise.all([page.waitForEvent("load"), click(861, 587)]);
  await page
    .locator(".dialog-title")
    .getByText("Settings", { exact: true })
    .waitFor();
  assert.equal(await stored(page, "mcloud-motmot"), null);
  await page.route("**/motmot.bundle.js*", (r) => r.fulfill({ status: 404 }));
  await page.evaluate(() => {
    localStorage.setItem(
      "mcloud-login",
      JSON.stringify({
        id: 1,
        username: "listener",
        token: "local",
        lastBaseUrl: "api/",
      }),
    );
    localStorage.setItem("mcloud-motmot", "1");
  });
  await page.reload();
  await page.waitForFunction(() => window.mcloud?.user.state === "logged");
  assert.equal(await stored(page, "mcloud-motmot"), null);
  assert.equal(JSON.parse(await stored(page, "mcloud-login")).token, "local");
  assert.deepEqual(scripts, [
    "/bundle.js",
    "/motmot.bundle.js",
    "/bundle.js",
    "/motmot.bundle.js",
    "/bundle.js",
  ]);
});

test("Motmot: scroll edges fade the scene without painting over the flowing background", async (t) => {
  const { page, tracks, click } = await scene(t, {
    deviceScaleFactor: 1.25,
    reducedMotion: "reduce",
  });
  tracks[0].lyrics = Array.from(
    { length: 30 },
    (_, i) => `[${i}]打开窗户，看看远处。`,
  ).join("\n");
  await seedLogin(page);
  await page.goto(url);
  await page.waitForFunction(
    () => mcloud.listIndex.loadedList[2]?.tracks.length === 100,
  );
  await frames(page);
  await click(444, 294);
  await page.waitForFunction(() => mcloud.playerCore.isPlaying);
  await page.evaluate(() => mcloud.router.nav(["lyrics"]));
  await page.waitForFunction(() => drawn.has("打开窗户，看看远处。"));
  const sample = async (x, ys) => {
    await frames(page);
    return page.evaluate(
      ([x, ys]) => {
        const ctx = document.querySelector("#music").getContext("2d");
        const d = devicePixelRatio;
        return ys.map(
          (y) =>
            ctx.getImageData(Math.floor(x * d), Math.floor(y * d), 1, 1)
              .data[3],
        );
      },
      [x, ys],
    );
  };
  const scroll = (deltaY) =>
    page.locator("#music").dispatchEvent("wheel", {
      clientX: 420,
      clientY: 202,
      deltaY,
    });
  // Clear areas to the right of the lyrics must reveal the wallpaper fully.
  await scroll(374);
  assert.deepEqual(await sample(820, [168, 177, 696, 703]), [0, 0, 0, 0]);
  await scroll(3000);
  const [thumb] = await sample(1233.5, [700]);
  assert.ok(thumb > 50);

  // An opaque card in the shorter devices viewport makes the actual alpha
  // profile observable, including the first few pixels of scroll travel.
  await page.setViewportSize({ width: 1280, height: 410 });
  await page.evaluate(() => mcloud.router.nav(["devices"]));
  await page.waitForFunction(() => drawn.has("加入房间"));
  const [first, bottom] = await sample(410, [101, 315]);
  assert.equal(first, 255);
  assert.ok(bottom < 25);
  await scroll(6);
  const [partial] = await sample(410, [101]);
  assert.ok(partial > 100 && partial < 245);
  await scroll(25);
  const [edge, middle, inside] = await sample(410, [101, 111, 124]);
  assert.ok(edge < 25 && middle > 90 && middle < 170 && inside === 255);
  await scroll(3000);
  assert.deepEqual(await sample(410, [309]), [255]);
});

for (const mobile of [false, true])
  test(`Motmot lyrics: ${mobile ? "touch" : "desktop"} follow, timed sweep and manual interruption`, async (t) => {
    const { page, tracks } = await scene(t, {
      viewport: mobile
        ? { width: 390, height: 844 }
        : { width: 1280, height: 800 },
      isMobile: mobile,
      deviceScaleFactor: mobile ? 2 : 1.25,
    });
    tracks[0].lyrics = [
      "[0][東京]{とうきょう}[1.8]へ行きます。",
      "/去东京。",
      "[3]请打开书本。",
      "/Open your book.",
      "[6]朝の[空]{そら}です。",
      "/早晨的天空。",
      ...Array.from(
        { length: 20 },
        (_, i) => `[${9 + i * 2}]这是第 ${i + 1} 道练习。`,
      ),
    ].join("\n");
    await seedLogin(page);
    await page.addInitScript(() => {
      window.lines = {};
      for (const { prototype: proto } of [
        CanvasRenderingContext2D,
        OffscreenCanvasRenderingContext2D,
      ]) {
        const draw = proto.fillText;
        proto.fillText = function (text, x, y, ...args) {
          const m = this.getTransform(),
            d = devicePixelRatio;
          lines[text] = {
            y: (m.d * y + m.f) / d,
            size: m.a / d,
            sweep: this.fillStyle instanceof CanvasGradient,
            alpha: this.globalAlpha,
          };
          return draw.call(this, text, x, y, ...args);
        };
      }
    });
    const tap = (x, y) =>
      mobile ? page.touchscreen.tap(x, y) : page.mouse.click(x, y);
    await page.goto(url);
    await page.waitForFunction(
      () => mcloud.listIndex.loadedList[2]?.tracks.length === 100,
    );
    await frames(page);
    await tap(mobile ? 130 : 444, mobile ? 230 : 294);
    await page.waitForFunction(() => mcloud.playerCore.isPlaying);
    await page.evaluate(() => mcloud.router.nav(["lyrics"]));
    await page.waitForFunction(
      () => lines["とうきょう"]?.sweep && lines["東京"]?.sweep,
    );
    const phrase = "请打开书本。";
    const position = () => page.evaluate((s) => lines[s], phrase);
    const initial = await position();
    await page.evaluate(() => {
      mcloud.playerCore.currentTime = 3.2;
    });
    await page.waitForFunction(
      (size) =>
        lines["请打开书本。"].size > size + 0.01 &&
        lines["请打开书本。"].size < 0.99,
      initial.size,
    );
    const moving = await position();
    await page.waitForFunction(() => lines["Open your book."].alpha > 0.99);
    const centered = await position();
    assert.ok(initial.y > moving.y && moving.y > centered.y);
    assert.equal(centered.sweep, false);
    const centerY = mobile ? 430 : 436,
      x = mobile ? 130 : 444;
    assert.ok(Math.abs(centered.y - centerY) < 26);
    // Interrupt the next transition, then change the playback cue while browsing.
    await page.evaluate(() => {
      mcloud.playerCore.currentTime = 6.2;
    });
    await frames(page);
    if (mobile) {
      const cdp = await page.context().newCDPSession(page);
      for (const [type, y] of [
        ["touchStart", 465],
        ["touchMove", 370],
        ["touchEnd", 0],
      ]) {
        // Hold the line before lifting: this test checks manual browsing
        // while the cue changes, separately from the flick test below.
        if (type === "touchEnd") await page.waitForTimeout(130);
        await cdp.send("Input.dispatchTouchEvent", {
          type,
          touchPoints: y ? [{ x, y }] : [],
        });
      }
    } else {
      await page.mouse.move(x, centerY);
      await page.mouse.wheel(0, 125);
    }
    await page.waitForFunction(() => drawn.has("回到当前"));
    const browsing = await page.evaluate(() => lines["这是第 3 道练习。"].y);
    await page.evaluate(() => {
      mcloud.playerCore.currentTime = 13.1;
    });
    await page.waitForFunction(() => lines["这是第 3 道练习。"].size >= 0.99);
    assert.ok(
      Math.abs(
        (await page.evaluate(() => lines["这是第 3 道练习。"].y)) - browsing,
      ) < 0.5,
    );
    await tap(mobile ? 307 : 1167, mobile ? 679 : 677);
    await page.waitForFunction(
      (y) => Math.abs(lines["这是第 3 道练习。"].y - y) < 2,
      centerY,
    );
    await page.evaluate(() => mcloud.playerCore.pause());
    await frames(page);
    const previous = await page.evaluate(() => lines["这是第 2 道练习。"].y);
    await tap(x, previous);
    await page.waitForFunction(
      () => Math.abs(mcloud.playerCore.currentTime - 11) < 0.1,
    );
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.evaluate(() => {
      mcloud.playerCore.currentTime = 0.6;
    });
    await frames(page);
    assert.equal(await page.evaluate(() => lines["とうきょう"].sweep), false);
  });

test("Motmot touch: hand off to inertia, brake without activating, and resume lyrics with rhythm off", async (t) => {
  const { page, tracks } = await scene(t, {
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
  });
  tracks[0].lyrics = Array.from(
    { length: 60 },
    (_, i) => `[${i}]示例行 ${i + 1}`,
  ).join("\n");
  await seedLogin(page);
  await page.addInitScript(() => {
    localStorage.setItem("mcloud-rhythm-enabled", "0");
    const p = OffscreenCanvasRenderingContext2D.prototype,
      draw = p.fillText;
    window.pos = {};
    p.fillText = function (text, x, y, ...rest) {
      const m = this.getTransform();
      const top = (m.d * y + m.f) / devicePixelRatio;
      const item = /^光线 (\d+)$/.exec(text);
      if (item && top < 704) pos.list = top - 63 * (Number(item[1]) - 1);
      if (text === "播放音量") pos.settings = top;
      if (text === "节奏动效") pos.toggle = top;
      if (text === "示例行 6") pos.lyrics = top;
      if (text === "回到当前") pos.back = top;
      return draw.call(this, text, x, y, ...rest);
    };
  });
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, x, y) =>
    cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: y ? [{ x, y }] : [],
    });
  const swipe = async (x, start, step, ms, hold = 0, end = "touchEnd") => {
    await touch("touchStart", x, start);
    for (let i = 1; i <= 5; i++) {
      await page.waitForTimeout(ms);
      await touch("touchMove", x, start - i * step);
    }
    if (hold) await page.waitForTimeout(hold);
    await touch(end);
  };
  const pos = (key) => page.evaluate((k) => window.pos[k], key);
  await page.goto(url);
  await page.waitForFunction(() => Number.isFinite(pos.list));
  const start = await pos("list");
  await swipe(145, 355, -26, 19);
  await page.waitForTimeout(450);
  assert.equal(await pos("list"), start, "spring back at the top");
  await swipe(145, 566, 34, 16);
  const release = await pos("list");
  await page.waitForTimeout(1600);
  const stop = await pos("list");
  t.diagnostic(
    `fast swipe: ${start - release}px at release, ${start - stop}px at rest`,
  );
  assert.ok(release - stop > 120);
  await swipe(145, 566, 9, 65, 150);
  const held = await pos("list");
  await page.waitForTimeout(350);
  assert.ok(
    Math.abs(stop - held - 45) < 2 && Math.abs(held - (await pos("list"))) < 2,
    "slow drag, hold, then lift",
  );
  await swipe(145, 566, 25, 16, 0, "touchCancel");
  await frames(page);
  const cancelled = await pos("list");
  await page.waitForTimeout(230);
  assert.ok(Math.abs(cancelled - (await pos("list"))) < 2);
  // A fast gesture may be coalesced to a single move between down and up.
  await touch("touchStart", 145, 566);
  await page.waitForTimeout(32);
  await touch("touchMove", 145, 494);
  await touch("touchEnd");
  await page.waitForTimeout(100);
  assert.ok(
    cancelled - (await pos("list")) > 100,
    "two-point flick glides past 72px",
  );
  await page.touchscreen.tap(350, 424);
  await frames(page);
  assert.equal(
    await page.evaluate(() => drawn.has("歌曲详情")),
    false,
    "braking on the more button does not open the sheet",
  );
  await swipe(145, 566, 27, 16);
  await page.waitForTimeout(90);
  await page.touchscreen.tap(134, 424);
  await frames(page);
  const brake = await pos("list");
  await page.waitForTimeout(280);
  assert.equal(await pos("list"), brake);
  assert.equal(
    await page.evaluate(() => mcloud.playerCore.track),
    null,
    "first tap only brakes",
  );
  await page.touchscreen.tap(134, 424);
  await page.waitForFunction(() => mcloud.playerCore.isPlaying);
  await page.evaluate(() => mcloud.router.nav("settings"));
  await page.waitForFunction(() => Number.isFinite(pos.settings));
  const initial = await pos("settings");
  await swipe(25, 598, 29, 20);
  const lifted = await pos("settings");
  await page.waitForTimeout(1500);
  const settled = await pos("settings");
  t.diagnostic(
    `settings: ${initial - lifted}px at release, ${initial - settled}px after glide`,
  );
  assert.ok(lifted - settled > 55);
  await swipe(25, 610, 17, 25);
  await page.waitForTimeout(60);
  await page.touchscreen.tap(326, (await pos("toggle")) + 6);
  await frames(page);
  const stoppedToggle = await pos("toggle");
  assert.ok(stoppedToggle > 70 && stoppedToggle < 640);
  assert.equal(
    await page.evaluate(() => localStorage.getItem("mcloud-rhythm-enabled")),
    "0",
  );
  await page.touchscreen.tap(326, stoppedToggle + 6);
  await page.waitForFunction(
    () => localStorage.getItem("mcloud-rhythm-enabled") === "1",
  );
  await page.touchscreen.tap(326, stoppedToggle + 6);
  await page.waitForFunction(
    () => localStorage.getItem("mcloud-rhythm-enabled") === "0",
  );
  // Swipe clear of the inputs, then adjust the slider along a diagonal.
  await swipe(25, 610, 24, 35, 150);
  await frames(page);
  const volumeLabel = await pos("settings");
  assert.ok(volumeLabel > 65 && volumeLabel < 640);
  await touch("touchStart", 245, volumeLabel + 25);
  await touch("touchMove", 110, volumeLabel + 44);
  await touch("touchEnd");
  await frames(page);
  assert.ok(await page.evaluate(() => mcloud.playerCore.volume < 0.5));
  assert.equal(await pos("settings"), volumeLabel, "slider owns its touch");
  await page.evaluate(async () => {
    await mcloud.playerCore.playTrack(mcloud.listIndex.loadedList[2].tracks[0]);
    mcloud.router.nav("lyrics");
  });
  await page.waitForFunction(() => Number.isFinite(pos.lyrics));
  await page.waitForTimeout(200);
  await swipe(148, 565, 21, 25);
  const released = await pos("lyrics");
  await page.waitForTimeout(150);
  assert.ok(released - (await pos("lyrics")) > 20, "manual lyrics glide");
  await page.touchscreen.tap(309, await pos("back"));
  await page.waitForFunction((y) => pos.lyrics > y + 40, released);
  await page.evaluate(() => mcloud.router.nav("list/2"));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await frames(page);
  await swipe(130, 570, 22, 20);
  await frames(page);
  const reduced = await pos("list");
  await page.waitForTimeout(250);
  assert.equal(await pos("list"), reduced, "no momentum under reduced motion");
});

test("Motmot lyrics: measure and draw ruby, plain lyrics and translations in their own languages", async (t) => {
  const { page, click, tracks } = await scene(t);
  const text = "[0][骨直令海返道花神]{かんじ}[5]。\n/对照译文\n[10]漢字練習";
  tracks[0].lyrics = "[lang:ja/zh]\n" + text;
  await seedLogin(page);
  await page.addInitScript(() => {
    window.languages = {};
    for (const { prototype } of [
      CanvasRenderingContext2D,
      OffscreenCanvasRenderingContext2D,
    ]) {
      for (const method of ["measureText", "fillText"]) {
        const original = prototype[method];
        prototype[method] = function (str, ...args) {
          const seen = (languages[method + str] ??= []);
          if (!seen.includes(this.lang)) seen.push(this.lang);
          return original.call(this, str, ...args);
        };
      }
    }
  });
  await page.goto(url);
  await page.waitForFunction(
    () => mcloud.listIndex.loadedList[2]?.tracks.length === 100,
  );
  await frames(page);
  await click(444, 294);
  await page.waitForFunction(() => mcloud.playerCore.isPlaying);
  await page.evaluate(() => {
    mcloud.playerCore.pause();
    mcloud.playerCore.currentTime = 1.6;
  });
  const nav = async (name) => {
    await page.evaluate((name) => {
      window.languages = {};
      mcloud.router.nav([name]);
    }, name);
    await frames(page);
  };
  const check = async (source, translation) => {
    const observed = await page.evaluate(() => languages);
    for (const method of ["measureText", "fillText"]) {
      for (const str of ["骨直令海返道花神", "かんじ", "漢字練習"]) {
        assert.deepEqual(observed[method + str], [source], method + str);
      }
      assert.deepEqual(observed[method + "对照译文"], [translation]);
    }
    // Prefix measurements come from line breaking, before Frame.text runs.
    if (observed["fillText0:10"]) {
      assert.deepEqual(observed["measureText漢字"], [source]);
      assert.deepEqual(observed["measureText对照"], [translation]);
    }
    // A following timestamp, navigation label or native button must not inherit a lyric override.
    for (const str of ["0:10", "音乐库", "编辑歌词"]) {
      if (observed["fillText" + str])
        assert.deepEqual(observed["fillText" + str], ["inherit"]);
    }
  };
  await nav("nowplaying");
  await check("ja", "zh");
  await nav("lyrics");
  await check("ja", "zh");
  await nav("editlyrics");
  await click(380, 108);
  await frames(page);
  await check("ja", "zh");
  await page.evaluate((source) => {
    mcloud.playerCore.track.infoObj.lyrics = source;
  }, "[lang:zh/ja]\n" + text);
  await nav("lyrics");
  await check("zh", "ja");
  await page.evaluate((source) => {
    mcloud.playerCore.track.infoObj.lyrics = source;
  }, "[lang:ja]\n" + text);
  await nav("nowplaying");
  await check("ja", "ja");
  // The route is already nowplaying: publish the same data change as a save.
  // Navigating to the current URL alone produces no router event.
  await page.evaluate((lyrics) => {
    window.languages = {};
    mcloud.api.onTrackInfoChanged.invoke({
      ...mcloud.playerCore.track.infoObj,
      lyrics,
    });
  }, text);
  await frames(page);
  await check("zh", "zh");
  // Keep the same track, raw text and viewport to exercise the cached card.
  await nav("settings");
  await click(596, 628);
  await page.waitForFunction(() => document.body.lang === "ja");
  await nav("nowplaying");
  await check("ja", "ja");
});

test("Motmot Inspector: pick visible canvas rows and native controls without triggering actions", async (t) => {
  const { page, click, enter } = await scene(t, { deviceScaleFactor: 1.25 });
  await page.goto(url);
  const panel = page.locator("[data-motmot-inspector]");
  const toggle = () => page.keyboard.press("Control+Shift+F8");
  assert.equal(await panel.count(), 0);
  if (process.env.MOTMOT_INSPECTOR === "0") {
    await toggle();
    await frames(page);
    assert.equal(await panel.count(), 0);
    const read = (name) =>
      require("node:fs").readFileSync(join(dist, name), "utf8");
    assert.doesNotMatch(
      read("motmot.bundle.js"),
      /data-motmot-inspector|installInspector|Flash paints|Track row |["']F8["']/,
    );
    const { sources } = JSON.parse(read("motmot.bundle.js.map"));
    assert.deepEqual(
      sources.filter((path) => /\/inspector[./]/i.test(path)),
      [],
    );
    return;
  }

  const tree = panel.getByRole("tree");
  const pick = panel.getByTitle("Pick element");
  const empty = async () => {
    assert.equal(await pick.getAttribute("aria-pressed"), "false");
    assert.equal(await tree.locator('[aria-selected="true"]').count(), 0);
    assert.equal(await panel.locator(".highlight, .tag").count(), 0);
    await panel.locator("#overview tbody tr").first().waitFor();
  };
  const selected = (text) =>
    tree
      .locator('[role="treeitem"][aria-selected="true"]')
      .filter({ hasText: text })
      .waitFor();
  await enter(640, 430, "sensitive-test-value");
  await toggle();
  await pick.waitFor();
  await empty();
  await pick.click();
  await click(640, 430);
  await selected("Input");
  assert.doesNotMatch(
    await panel.locator("section").innerText(),
    /sensitive-test-value/,
  );
  await toggle();
  await panel.waitFor({ state: "detached" });
  await seedLogin(page);
  await page.reload();
  await page.waitForFunction(
    () => mcloud.listIndex.loadedList[2]?.tracks.length === 100,
  );
  await toggle();
  await tree.getByText("Track row 1", { exact: true }).waitFor();
  await empty();
  await click(85, 98);
  await page.waitForURL("**/#home");
  await page.goBack();
  await page.waitForURL("**/#list/2");
  await frames(page);
  for (const action of ["Float", "Dock"]) {
    await panel.getByTitle(action).click();
    await frames(page);
    assert.ok(
      await page.evaluate(() => {
        const art = document.querySelector("#music-flow");
        const scene = document.querySelector("#music");
        const a = art.getBoundingClientRect(),
          b = scene.getBoundingClientRect();
        return (
          getComputedStyle(art).pointerEvents === "none" &&
          ["x", "y", "width", "height"].every((k) => Math.abs(a[k] - b[k]) < 1)
        );
      }),
    );
  }
  await pick.click();
  await page.touchscreen.tap(444, 294);
  await selected("Track row 1");
  assert.equal(
    await page.evaluate(() => mcloud.playerCore.track?.id ?? null),
    null,
  );
  assert.doesNotMatch(await tree.innerText(), /光线|星野|listener|晚间电台/);
  await panel.getByTitle("Clear selection").click();
  await empty();
  await page.mouse.move(444, 294);
  await page.mouse.wheel(0, 640);
  await tree
    .getByText("Track row 1", { exact: true })
    .waitFor({ state: "detached" });
  // Chromium scales wheel deltas by density. Read the visible row after the
  // glide, so the chosen row stays under the pointer through both picks.
  await page.waitForTimeout(650);
  const rows = tree.getByText(/^Track row \d+$/);
  const first = await rows.first().textContent();
  assert.notEqual(first, "Track row 1");
  await pick.click();
  await click(444, 294);
  await selected(first);
  await pick.click();
  await click(351, 294);
  await selected("Cover art");
  assert.ok((await panel.locator("#path").innerText()).includes(first));
  await pick.click();
  await page.keyboard.press("Escape");
  await selected("Cover art");
  assert.equal(await pick.getAttribute("aria-pressed"), "false");
  await page.keyboard.press("Escape");
  await empty();
  await click(85, 98);
  await tree.getByText("Playlist card 1", { exact: true }).waitFor();
  assert.equal(await rows.count(), 0);
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "detached" });
  await page.goBack();
  await frames(page);
  await click(444, 294);
  await page.waitForFunction(() => mcloud.playerCore.isPlaying);
});

test("Motmot: language and rhythm preferences work before login and survive reload", async (t) => {
  const { page } = await scene(t, {
    viewport: { width: 390, height: 844 },
    isMobile: true,
    deviceScaleFactor: 2,
    locale: "ja-JP",
  });
  const tap = async (x, y) => {
    await page.touchscreen.tap(x, y);
    await frames(page);
  };
  await page.goto(url);
  await tap(325, 78);
  for (const [x, language, pref] of [
    [151, "en", "en"],
    [325, "ja", ""],
    [65, "zh", "zh"],
  ]) {
    await tap(x, 474);
    assert.equal(await stored(page, "mcloud-lang"), pref);
    assert.deepEqual(
      await page.evaluate(() => [
        document.documentElement.lang,
        document.body.lang,
        mcloud.ui.lang.curLang,
      ]),
      [language, language, language],
    );
  }
  await tap(339, 537);
  assert.equal(await stored(page, "mcloud-rhythm-enabled"), "0");
  await tap(344, 221);
  await page.reload();
  await tap(325, 78);
  await tap(339, 537);
  assert.equal(await stored(page, "mcloud-rhythm-enabled"), "1");
});

test("Motmot: restore default after failed prefetch, switch REST and WebSocket without forwarding old credentials", async (t) => {
  const { page, click, enter, signIn, account } = await scene(t);
  await seedLogin(page, "offline/");
  await page.route("**/offline/**", (r) => r.abort());
  await page.routeWebSocket("**/offline/ws", () => {});
  const requests = [];
  const socketLog = [];
  await page.routeWebSocket("**/new/ws", (ws) =>
    ws.onMessage((msg) => {
      const data = JSON.parse(String(msg));
      if (data.cmd === "login") socketLog.push(data.token);
    }),
  );
  await page.route("**/new/**", (r) => {
    const req = r.request();
    requests.push(req);
    if (req.url().endsWith("users/challenge"))
      return r.fulfill({ json: { challenge: "local", difficulty: 0 } });
    if (req.url().endsWith("users/me/login"))
      return r.fulfill({ json: { ...account, lists: [] } });
    return r.fulfill({ json: {} });
  });
  await page.goto(url);
  await page.waitForFunction(() => mcloud.user.state === "error");
  await frames(page);
  const switchAndWait = async (x) => {
    await Promise.all([page.waitForEvent("load"), click(x, 364)]);
    await frames(page);
    assert.equal(await stored(page, "mcloud-login"), null);
  };
  await click(1215, 78);
  await frames(page);
  await switchAndWait(584);
  assert.equal(await stored(page, "mcloud-server"), null);
  // Hold the old login challenge until the user has chosen the new server.
  const challenge = pendingRequest(page, "**/api/users/challenge");
  await challenge.ready;
  await signIn();
  const pending = await challenge.request;
  await click(1215, 78);
  await frames(page);
  await enter(640, 274, "http://localhost/new/");
  const reloaded = page.waitForEvent("load");
  await click(458, 364);
  // Complete the old challenge in the interval between saving and navigation.
  await pending.fulfill({ json: { challenge: "local", difficulty: 0 } });
  await reloaded;
  await frames(page);
  assert.equal(await stored(page, "mcloud-login"), null);
  assert.equal(await stored(page, "mcloud-server"), url + "new/");
  assert.ok(!requests.some((r) => r.url().endsWith("users/me/login")));
  await signIn();
  await page.waitForFunction(() => mcloud.user.state === "logged");
  await frames(page);
  assert.deepEqual(socketLog, ["Bearer local"]);
  assert.ok(requests.some((r) => r.url().endsWith("users/me/login")));
  assert.ok(requests.every((r) => !r.headers().authorization?.includes("old")));

  await click(190, 673);
  await page.waitForFunction(() => location.hash === "#settings");
  await frames(page);
  await click(972, 620); // Restore default while signed in: requires confirmation.
  await frames(page);
  assert.equal(await stored(page, "mcloud-server"), url + "new/");
  await Promise.all([page.waitForEvent("load"), click(840, 620)]);
  assert.ok(requests.some((r) => r.url().endsWith("users/me/logout")));
  assert.equal(await stored(page, "mcloud-server"), null);
  assert.equal(await stored(page, "mcloud-login"), null);
});

test("Motmot: a slow automatic login can be cancelled from the splash without losing settings", async (t) => {
  const { page, account, click, signIn } = await scene(t);
  await seedLogin(page);
  const pending = pendingRequest(page, "**/api/users/me");
  await pending.ready;
  await page.goto(url);
  await page.locator("#preload-settings").click();
  await frames(page);
  await (await pending.request).fulfill({ json: account });
  await frames(page);
  assert.equal(await page.evaluate(() => mcloud.user.state), "none");
  await click(640, 274);
  assert.equal(
    await page.evaluate(() =>
      document.activeElement.getAttribute("aria-label"),
    ),
    "api/",
  );
  await click(866, 199);
  await frames(page);
  await signIn();
  await page.waitForFunction(() => mcloud.user.state === "logged");
});

test("Motmot: restoration never draws the sign-in form, and late queue binding preserves lyrics and playback", async (t) => {
  const { page, info, tracks, account, click } = await scene(t);
  await seedLogin(page);
  const login = pendingRequest(page, "**/api/users/me"),
    list = pendingRequest(page, "**/api/lists/2");
  await Promise.all([login.ready, list.ready]);
  let lyrics = 0,
    posts = 0;
  await page.route("**/api/tracks/1/lyrics", (r) => {
    lyrics++;
    return r.fulfill({ json: { lyrics: "[00:00]Test" } });
  });
  await page.route("**/api/my/playing", (r) => {
    posts++;
    return r.fulfill({ json: {} });
  });
  await page.goto(url + "#lyrics");
  await page.locator("#preload-manual").waitFor();
  await frames(page);
  await (
    await login.request
  ).fulfill({
    json: {
      ...account,
      playing: {
        listid: 2,
        position: 1,
        trackid: 1,
        track: { ...tracks[0], name: "Old title" },
      },
    },
  });
  await page.waitForFunction(
    () => mcloud.playerCore.track?.lyrics && mcloud.user.restoringQueue,
  );
  await page.locator("#preload-overlay").waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => location.hash), "#lyrics");
  assert.deepEqual(
    await page.evaluate(() =>
      [...window.drawn].filter((s) =>
        ["欢迎回来", "用户名", "密码", "登录"].includes(s),
      ),
    ),
    [],
  );
  await page.evaluate(() => {
    window.originalTrack = mcloud.playerCore.track;
  });
  await click(640, 738);
  await page.waitForFunction(() => mcloud.playerCore.currentTime > 0);
  await (await list.request).fulfill({ json: { ...info, tracks } });
  await page.waitForFunction(() => !mcloud.user.restoringQueue);
  await frames(page);
  assert.equal(
    await page.evaluate(() => {
      const p = mcloud.playerCore,
        track = p.track;
      return (
        p.isPlaying &&
        track === window.originalTrack &&
        track === track._bind.list.tracks[0] &&
        track._bind.position === 0 &&
        track.name === "光线 1" &&
        track.lyrics === "[00:00]Test"
      );
    }),
    true,
  );
  assert.equal(lyrics, 1);
  assert.equal(posts, 0);
});

test("Motmot: token login falls back to the single track after a failed queue fetch, expired sessions can sign in again", async (t) => {
  const { page, tracks, account, signIn } = await scene(t);
  await seedLogin(page);
  const tokens = [];
  await page.route("**/api/users/me", (r) => {
    tokens.push(r.request().headers().authorization);
    if (tokens.length > 1) return r.fulfill({ status: 401 });
    return r.fulfill({
      json: {
        ...account,
        playing: { listid: 2, position: 0, trackid: 1, track: tracks[0] },
      },
    });
  });
  await page.route("**/api/lists/2", (r) => r.fulfill({ status: 500 }));
  await page.goto(url + "#token=input");
  await page.waitForFunction(
    () => mcloud.playerCore.track?.id === 1 && !mcloud.user.restoringQueue,
  );
  assert.deepEqual(tokens, ["Bearer input"]);
  await page.reload();
  await page.waitForFunction(
    () =>
      window.drawn.has("登录已过期，请重新登录") &&
      window.drawn.has("欢迎回来"),
  );
  await signIn();
  await page.waitForFunction(() => mcloud.user.state === "logged");
});

test("Motmot: change languages during playback without losing the session, form or live navigation", async (t) => {
  const { page, click, enter, signIn } = await scene(t);
  await page.goto(url);
  await signIn();
  await page.waitForFunction(
    () => mcloud.listIndex.loadedList[2]?.tracks.length === 100,
  );
  await frames(page);
  await click(444, 294);
  await page.waitForFunction(() => mcloud.playerCore.currentTime > 0);
  await click(190, 673);
  await page.waitForFunction(() => location.hash === "#settings");
  await frames(page);
  await enter(468, 355, "my draft");
  for (const [x, language, label] of [
    [503, "en", "Library"],
    [596, "ja", "ライブラリ"],
    [410, "zh", "音乐库"],
  ]) {
    await page.evaluate(() => window.drawn.clear());
    await click(x, 628);
    await page.waitForFunction((label) => window.drawn.has(label), label);
    assert.equal(await page.evaluate(() => mcloud.ui.lang.curLang), language);
    assert.equal(await page.evaluate(() => mcloud.playerCore.isPlaying), true);
  }
  await click(468, 355);
  assert.equal(
    await page.evaluate(() => document.activeElement.value),
    "my draft",
  );
  await page.evaluate(() => mcloud.playerCore.pause());
  await click(503, 628);
  await frames(page);
  await page.reload();
  await page.waitForFunction(() => mcloud.user.state === "logged");
  assert.equal(await page.evaluate(() => document.body.lang), "en");
  assert.equal(await page.evaluate(() => location.hash), "#settings");
});

test("Motmot: live resize and DPR changes preserve the scene, playback and input coordinates", async (t) => {
  const { page, click } = await scene(t);
  await page.goto(url);
  await page.evaluate(() => (window.samePage = true));
  const resize = async (width, height, scale = 1) => {
    if (scale === 1) await page.setViewportSize({ width, height });
    else {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width,
        height,
        deviceScaleFactor: scale,
        mobile: false,
      });
      // CDP changes devicePixelRatio without invalidating CSS media queries.
      // Have Chromium reevaluate them without changing the viewport size.
      await page.emulateMedia({ colorScheme: scale === 2 ? "dark" : "light" });
    }
    await page.waitForFunction(
      ([w, h, s]) => {
        const c = document.querySelector("#music");
        return (
          c.clientWidth === w &&
          c.clientHeight === h &&
          c.width === Math.round(w * s) &&
          c.height === Math.round(h * s)
        );
      },
      [width, height, scale],
    );
    await frames(page);
    assert.equal(await page.evaluate(() => window.samePage), true);
  };
  await resize(390, 844);
  await resize(844, 390);
  await resize(1280, 800);
  await resize(390, 844);
  const tap = (x, y) => page.touchscreen.tap(x, y);
  await tap(195, 391);
  await page.keyboard.insertText("listener");
  await tap(195, 452);
  await page.keyboard.insertText("test");
  await tap(195, 510);
  await page.waitForFunction(
    () => mcloud.listIndex.loadedList[2]?.tracks.length === 100,
  );
  await frames(page);
  await tap(130, 230);
  await page.waitForFunction(() => mcloud.playerCore.currentTime > 0);
  for (const [width, height] of [
    [1280, 800],
    [390, 844],
    [844, 390],
  ]) {
    await resize(width, height);
    assert.equal(await page.evaluate(() => location.hash), "#list/2");
  }
  await click(85, 185);
  await page.waitForFunction(() => location.hash === "#nowplaying");
  await resize(390, 844);
  await resize(390, 844, 2);
  await tap(43, 28);
  await page.waitForFunction(() => location.hash === "#list/2");
  await resize(1440, 900, 1.25);
  assert.equal(
    await page.evaluate(
      () => mcloud.playerCore.isPlaying && mcloud.playerCore.track.id === 1,
    ),
    true,
  );
});
