// Build the Motmot bundle first, then run node --test tests/track-actions.test.cjs.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { join } = require("node:path");
const { chromium } = require("playwright");

async function fixture(t, mobile = false, count = 2) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: mobile
      ? { width: 320, height: 568 }
      : { width: 1280, height: 800 },
    deviceScaleFactor: mobile ? 2 : 1.25,
    hasTouch: mobile,
    isMobile: mobile,
    reducedMotion: mobile ? "reduce" : "no-preference",
  });
  page.setDefaultTimeout(4500);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  const lists = Array.from({ length: count }, (_, i) => i + 2).map((id) => ({
    id,
    name: `List ${id}`,
    owner: 1,
    visibility: 0,
    version: 1,
  }));
  const tracks = Array.from({ length: 12 }, (_, i) => ({
    id: i + 1,
    name: `Item ${i + 1}`,
    artist: "Artist",
    owner: i === 1 ? 2 : 1,
    visibility: i === 1 ? 0 : 1,
    url: `/${i}.webm`,
    length: 12,
    type: i === 2 ? "video" : "audio",
    files: [{ profile: "", format: "webm", size: 7924 }],
  }));
  await page.addInitScript(() => {
    localStorage.setItem("mcloud-motmot", "1");
    localStorage.setItem("mcloud-lang", "en");
    localStorage.setItem(
      "mcloud-login",
      JSON.stringify({
        id: 1,
        username: "listener",
        token: "local",
        lastBaseUrl: "api/",
      }),
    );
    // Canvas has no DOM row locators. Read the painted labels in CSS pixels;
    // all interactions still run through the browser's mouse, touch and keyboard.
    window.labels = new Map();
    for (const type of [
      CanvasRenderingContext2D,
      OffscreenCanvasRenderingContext2D,
    ]) {
      const ctx = type.prototype;
      const fillText = ctx.fillText;
      ctx.fillText = function (text, x, y, ...rest) {
        // Exclude repeated labels in the desktop sidebar and player bar.
        if (innerWidth < 760 || x >= 240) window.labels.set(text, { x, y });
        else if (text === "List 2") window.sidebarListY = y;
        return fillText.call(this, text, x, y, ...rest);
      };
    }
  });
  const calls = { queries: [] };
  let unblock;
  const slow = new Promise((resolve) => {
    unblock = resolve;
  });
  t.after(unblock);
  await page.routeWebSocket("**/*", () => {});
  await page.route("**/*", async (route) => {
    const req = route.request();
    const { pathname: path, searchParams } = new URL(req.url());
    if (path === "/" || path === "/motmot.bundle.js")
      return route.fulfill({
        path: join(
          __dirname,
          "../dist",
          path === "/" ? "index.html" : "motmot.bundle.js",
        ),
      });
    if (path.endsWith(".webm"))
      return route.fulfill({
        path: join(__dirname, "fixtures/video.webm"),
        contentType: "video/webm",
      });
    if (path === "/api/users/me")
      return route.fulfill({
        json: { id: 1, username: "listener", token: "local", lists },
      });
    if (path === "/api/lists/2")
      return route.fulfill({ json: { ...lists[0], tracks } });
    if (path.startsWith("/api/lists/")) {
      return route.fulfill({
        json: { ...lists[Number(path.split("/").pop()) - 2], tracks: [] },
      });
    }
    if (path === "/api/tracks") {
      const q = searchParams.get("query");
      calls.queries.push(q);
      if (q === "slow") await slow;
      return route.fulfill({ json: { tracks: [{ ...tracks[0], name: q }] } });
    }
    if (path === "/api/my/recentplays")
      return route.fulfill({ json: { tracks: tracks.slice(0, 2) } });
    if (path.endsWith("/loudnessmap"))
      return route.fulfill({ body: Buffer.alloc(256, 128) });
    return route.fulfill({ json: {} });
  });
  await page.goto("http://localhost/#list/2");
  const label = async (name) =>
    (
      await page.waitForFunction((name) => window.labels.get(name), name)
    ).jsonValue();
  const clear = () =>
    page.evaluate(() => {
      window.labels.clear();
    });
  const click = (x, y) =>
    mobile ? page.touchscreen.tap(x, y) : page.mouse.click(x, y);
  const pick = async (name) => {
    const { x, y } = await label(name);
    await clear();
    await click(x + 5, y);
  };
  await label("Item 1");
  await page.waitForSelector("#preload-overlay", { state: "detached" });
  return { page, label, clear, click, pick, calls, unblock };
}

test("Row identity controls navigation, resume, queue changes and video", async (t) => {
  const { page, pick, clear, label, calls, unblock } = await fixture(t);
  await pick("Item 1");
  await page.waitForFunction(() => mcloud.playerCore.currentTime > 0.1);
  const time = await page.evaluate(() => mcloud.playerCore.currentTime);
  await pick("Item 1");
  await page.waitForURL("**/#nowplaying");
  assert.ok(
    await page.evaluate(
      (t) => mcloud.playerCore.isPlaying && mcloud.playerCore.currentTime >= t,
      time,
    ),
  );
  await clear();
  await page.goBack();
  await label("Track / Artist");
  await page.keyboard.press("Space");
  await page.waitForFunction(() => mcloud.playerCore.state === "paused");
  const paused = await page.evaluate(() => mcloud.playerCore.currentTime);
  await pick("Item 1");
  await page.waitForFunction(() => mcloud.playerCore.isPlaying);
  assert.ok(
    await page.evaluate(
      (t) => location.hash === "#list/2" && mcloud.playerCore.currentTime >= t,
      paused,
    ),
  );
  await page.evaluate(() => mcloud.router.nav("search"));
  await label("Start searching");
  await page.mouse.click(410, 135);
  await page.keyboard.insertText("slow");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Control+a");
  await page.keyboard.insertText("fast");
  await page.keyboard.press("Enter");
  await label("1 track");
  unblock();
  assert.deepEqual(calls.queries, ["slow", "fast"]);
  await pick("fast");
  await page.waitForFunction(() => mcloud.playerCore.track?.name === "fast");
  assert.ok(
    await page.evaluate(
      () =>
        mcloud.playerCore.track._bind.list !== mcloud.listIndex.loadedList[2] &&
        location.hash === "#search/fast",
    ),
  );
  await page.evaluate(() => mcloud.router.nav("history"));
  await pick("Item 2");
  await page.waitForFunction(
    () =>
      mcloud.playerCore.track?.id === 2 &&
      mcloud.playerCore.state === "playing",
  );
  await page.waitForFunction(
    () => labels.get("Item 2")?.y < labels.get("Item 1")?.y,
  );
  await pick("Item 2");
  await page.waitForURL("**/#nowplaying");
  await clear();
  await page.evaluate(() => mcloud.router.nav("list/2"));
  await label("Track / Artist");
  await pick("Item 3");
  await page.waitForURL("**/#nowplaying");
  await page.waitForFunction(
    () =>
      mcloud.playerCore.track?.id === 3 &&
      mcloud.playerCore.state === "playing",
  );
  // Let the route transition settle, then observe distinct decoded video times.
  await page.waitForTimeout(600);
  await page.evaluate(() => {
    window.videoTimes = new Set();
    const ctx = OffscreenCanvasRenderingContext2D.prototype;
    const draw = ctx.drawImage;
    ctx.drawImage = function (image, ...args) {
      if (image === mcloud.playerCore.audio) videoTimes.add(image.currentTime);
      return draw.call(this, image, ...args);
    };
  });
  await page.waitForFunction(() => videoTimes.size >= 8);
});

test("Right-click, menu capture, keyboard, details modal and add to playlist", async (t) => {
  const { page, label, clear, pick } = await fixture(t);
  const right = (x, y) => page.mouse.click(x, y, { button: "right" });
  const { y } = await label("Item 1");
  await right(465, y);
  const copy = await label("Copy public link");
  assert.ok(copy.x > 465 && copy.x < 550);
  assert.ok(
    await page.evaluate(
      () => location.hash === "#list/2" && !mcloud.playerCore.track,
    ),
  );
  await page.mouse.wheel(0, 350);
  await clear();
  // Click the underlying Motmot Play all button. This only dismisses the menu.
  await page.mouse.click(474, 175);
  // Avoid the duplicated “Item 1” menu heading while its close is pending.
  assert.equal((await label("Item 2")).y, y + 64);
  assert.equal(
    await page.evaluate(() => mcloud.playerCore.track?.id ?? null),
    null,
  );
  await clear();
  await right(1180, 660);
  const end = await label("Edit lyrics");
  assert.ok(end.x < 1180 && end.y < 800);
  await page.keyboard.press("Escape");
  await page.waitForURL("**/#list/2");
  await clear();
  await page.mouse.click(1210, y + 64);
  await label("Track details");
  assert.equal(
    await page.evaluate(
      () => labels.has("Copy public link") || labels.has("Edit lyrics"),
    ),
    false,
  );
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.waitForURL("**/#details/2");
  await clear();
  await page.goBack();
  await pick("Item 1");
  await page.waitForFunction(() => mcloud.playerCore.state === "playing");
  await right(465, y);
  await pick("Track details");
  await page.waitForURL("**/#details/1");
  await pick("Edit tags");
  const heading = await label("Edit track info");
  await page.keyboard.press("Space");
  assert.equal(
    await page.evaluate(() => mcloud.playerCore.audio.paused),
    false,
  );
  await page.mouse.click(heading.x + 25, heading.y + 55);
  await page.keyboard.insertText("Sample");
  await page.keyboard.press("Space");
  assert.match(
    await page.evaluate(() => document.activeElement.value),
    /Sample /,
  );
  await clear();
  await page.keyboard.press("Escape");
  await label("Edit tags");
  await page.waitForURL("**/#details/1");
  await clear();
  await page.goBack();
  await label("Item 1");
  await right(465, y);
  await pick("Add to playlist");
  await label("Choose a playlist for “Item 1”");
  const added = page.waitForRequest(
    (r) => r.method() === "PUT" && r.url().endsWith("/lists/3"),
  );
  await pick("List 3");
  assert.deepEqual((await added).postDataJSON().trackids, [1]);
  await label("Added to “List 3”");
});

test("Details advances the current time while the track plays", async (t) => {
  const { page, pick, label } = await fixture(t);
  await pick("Item 1");
  await page.waitForFunction(() => mcloud.playerCore.isPlaying);
  await page.mouse.click(465, (await label("Item 1")).y, { button: "right" });
  await pick("Track details");
  await page.waitForURL("**/#details/1");
  await page.waitForFunction(
    () =>
      Array.from(labels.keys()).filter((k) => k.startsWith("Now 0:")).length >=
      2,
  );
});

test("Scrolling a long Add to playlist picker reaches the last destination without moving the page underneath", async (t) => {
  const { page, label, pick, clear } = await fixture(t, false, 24);
  await page.mouse.click(447, (await label("Item 1")).y, { button: "right" });
  await pick("Add to playlist");
  await label("Choose a playlist for “Item 1”");
  const first = await label("List 2");
  const before = await page.evaluate(() => sidebarListY);
  await page.mouse.move(93, 451);
  await page.mouse.wheel(0, 150);
  await page.waitForTimeout(240);
  assert.equal(await page.evaluate(() => sidebarListY), before);
  await page.mouse.move(first.x + 20, first.y + 75);
  await page.waitForTimeout(220);
  await clear();
  await page.mouse.wheel(0, 1800);
  const last = await label("List 25");
  assert.ok(last.y > first.y && last.y < 700);
  assert.equal(await page.evaluate(() => labels.has("List 2")), false);
  const added = page.waitForRequest(
    (r) => r.method() === "PUT" && r.url().endsWith("/lists/25"),
  );
  await pick("List 25");
  assert.deepEqual((await added).postDataJSON().trackids, [1]);
});

test("Menu links and downloads use the targeted track; resize dismisses the menu", async (t) => {
  const { page, label, pick, clear } = await fixture(t);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const { y } = await label("Item 1");
  await page.mouse.click(440, y, { button: "right" });
  await pick("Copy public link");
  await label("Track link copied");
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    "http://localhost/#track/1",
  );
  await page.mouse.click(440, y, { button: "right" });
  await pick("Download");
  await label("Download & convert");
  const saved = page.waitForEvent("download");
  await pick("WEBM");
  assert.equal((await saved).suggestedFilename(), "Artist - Item 1.webm");
  await clear();
  await page.goBack();
  await label("Track / Artist");
  await page.mouse.click(440, y, { button: "right" });
  await label("Track details");
  await page.setViewportSize({ width: 1100, height: 700 });
  await clear();
  await page.mouse.move(550, 500);
  await pick("Item 1");
  await page.waitForFunction(() => mcloud.playerCore.isPlaying);
});

test("Touch more opens a bottom sheet; taps do not reach underlying controls", async (t) => {
  const { page, label, click, clear, pick } = await fixture(t, true);
  const { y } = await label("Item 1");
  await click(281, y);
  const end = await label("Edit lyrics");
  assert.ok(end.y > 500 && end.y < 568);
  assert.ok(
    await page.evaluate(
      () => !mcloud.playerCore.track && location.hash === "#list/2",
    ),
  );
  await clear();
  await click(72, 157);
  await label("Item 1");
  assert.ok(await page.evaluate(() => !mcloud.playerCore.track));
  await click(281, y);
  await label("Track details");
  await pick("Play");
  await page.waitForFunction(
    () => mcloud.playerCore.track?.id === 1 && mcloud.playerCore.isPlaying,
  );
  await click(281, y);
  await pick("Track details");
  await page.waitForURL("**/#details/1");
  assert.equal(await page.evaluate(() => mcloud.playerCore.track?.id), 1);
});
