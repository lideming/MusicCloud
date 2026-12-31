const { test } = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { join } = require("node:path");
const { mkdtempSync, writeFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const zlib = require("node:zlib");

const dist = join(__dirname, "../dist");
const COLORS_A = [
  [255, 208, 0],
  [40, 110, 255],
  [30, 190, 100],
  [225, 40, 145],
];
const COLORS_B = [
  [0, 215, 220],
  [255, 70, 60],
  [255, 190, 40],
  [105, 50, 200],
];

function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}
function chunk(type, data) {
  const t = Buffer.from(type);
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  t.copy(out, 4);
  data.copy(out, 8);
  out.writeUInt32BE(crc32(Buffer.concat([t, data])), 8 + data.length);
  return out;
}
// Local distinctive 128px PNG fixture (four saturated quadrants).
function makeAvatarPng(colors) {
  const w = 128,
    h = 128;
  const raw = Buffer.alloc(h * (1 + w * 4));
  for (let y = 0; y < h; y++) {
    const off = y * (1 + w * 4);
    raw[off] = 0;
    for (let x = 0; x < w; x++) {
      const i = off + 1 + x * 4;
      const c = colors[(y < 64 ? 0 : 2) + (x < 64 ? 0 : 1)];
      raw[i] = c[0];
      raw[i + 1] = c[1];
      raw[i + 2] = c[2];
      raw[i + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
const PNG_A = makeAvatarPng(COLORS_A);
const PNG_B = makeAvatarPng(COLORS_B);
const AVATAR_A = "storage/pic/avatar-fixture.avatar.128.jpg";
const AVATAR_B = "storage/pic/updated-fixture.avatar.128.jpg";
const UPDATED = "storage/pic/updated.avatar.128.jpg";

const frames = (page) =>
  page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
      ),
  );

async function waitNode(fn, timeout = 4000) {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeout) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 40));
  }
}

async function canvasPixel(page, x, y) {
  return await page.evaluate(
    ({ x, y }) => {
      const c = document.querySelector("#music");
      const sx = c.width / c.clientWidth,
        sy = c.height / c.clientHeight;
      const d = c
        .getContext("2d")
        .getImageData(Math.floor(x * sx), Math.floor(y * sy), 1, 1).data;
      return [d[0], d[1], d[2], d[3]];
    },
    { x, y },
  );
}
function rgbNear(actual, expected, tol = 12, label = "") {
  assert.ok(
    Math.abs(actual[0] - expected[0]) <= tol &&
      Math.abs(actual[1] - expected[1]) <= tol &&
      Math.abs(actual[2] - expected[2]) <= tol,
    `${label} expected ~${expected}, got ${actual}`,
  );
}
async function waitPixel(page, x, y, rgb, tol = 16, label = "") {
  const start = Date.now();
  let last;
  while (Date.now() - start < 4000) {
    last = await canvasPixel(page, x, y);
    if (
      Math.abs(last[0] - rgb[0]) <= tol &&
      Math.abs(last[1] - rgb[1]) <= tol &&
      Math.abs(last[2] - rgb[2]) <= tol
    )
      return last;
    await page.waitForTimeout(50);
  }
  assert.fail(`${label} pixel did not reach ~${rgb}; last ${last}`);
}

async function openPage(t, account, options = {}) {
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1.25,
    hasTouch: true,
  });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.setItem("mcloud-motmot", "1");
    localStorage.setItem("mcloud-lang", "zh");
    window.drawn = new Set();
    for (const type of [
      CanvasRenderingContext2D,
      typeof OffscreenCanvasRenderingContext2D !== "undefined"
        ? OffscreenCanvasRenderingContext2D
        : null,
    ]) {
      if (!type) continue;
      const fillText = type.prototype.fillText;
      type.prototype.fillText = function (text, ...args) {
        window.drawn.add(String(text));
        return fillText.call(this, text, ...args);
      };
    }
    // Seed only once so logout + reload stays on the sign-in screen.
    if (!sessionStorage.getItem("motmot-avatar-seeded")) {
      sessionStorage.setItem("motmot-avatar-seeded", "1");
      localStorage.setItem(
        "mcloud-login",
        JSON.stringify({
          id: 1,
          username: "listener",
          token: "local",
          lastBaseUrl: "api/",
        }),
      );
    }
  });
  let current = { ...account };
  let pendingAvatar = null;
  const avatarFiles = options.avatars || new Map();
  const avatarRequests = [];
  await page.route("**/*", (route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname;
    if (p === "/") return route.fulfill({ path: join(dist, "index.html") });
    if (p === "/motmot.bundle.js")
      return route.fulfill({ path: join(dist, "motmot.bundle.js") });
    if (p.includes("/storage/pic/")) {
      avatarRequests.push(p);
      const key = p.replace(/^\/api\//, "");
      const body = avatarFiles.get(key) || avatarFiles.get(p);
      if (body) return route.fulfill({ body, contentType: "image/png" });
      return route.fulfill({ status: 404, body: "" });
    }
    if (p === "/api/users/me" && req.method() === "GET") {
      if (pendingAvatar) current = { ...current, avatar: pendingAvatar };
      return route.fulfill({ json: current });
    }
    if (p === "/api/users/me/avatar" && req.method() === "PUT") {
      pendingAvatar = options.uploadedAvatar || UPDATED;
      return route.fulfill({ json: {} });
    }
    if (p === "/api/users/me/logout" && req.method() === "POST")
      return route.fulfill({ json: {} });
    if (p === "/api/users/challenge")
      return route.fulfill({ json: { challenge: "local", difficulty: 0 } });
    if (p === "/api/users/me/login" && req.method() === "POST")
      return route.fulfill({ json: options.nextAccount || current });
    if (p === "/api/lists/index") return route.fulfill({ json: { lists: [] } });
    if (p.startsWith("/api/")) return route.fulfill({ json: {} });
    return route.fulfill({ status: 404, body: "" });
  });
  await page.routeWebSocket("**/api/ws", () => {});
  await page.goto("http://localhost/");
  await page.waitForFunction(
    () => window.mcloud && mcloud.user.state === "logged",
  );
  await frames(page);
  return { page, errors, avatarRequests };
}

const baseAccount = {
  id: 1,
  username: "listener",
  token: "local",
  avatar: AVATAR_A,
  lists: [],
};

test(
  "Motmot sidebar avatar: real circular avatar, DPR scaling and settings hit",
  { timeout: 60000 },
  async (t) => {
    const { page, errors, avatarRequests } = await openPage(t, baseAccount, {
      avatars: new Map([[AVATAR_A, PNG_A]]),
    });
    await waitPixel(page, 33, 668, COLORS_A[0], 12, "sidebar avatar TL");
    assert.ok(
      avatarRequests.some((p) =>
        p.endsWith("/storage/pic/avatar-fixture.avatar.128.jpg"),
      ),
      "avatar URL resolved through api.processUrl: " +
        JSON.stringify(avatarRequests),
    );
    rgbNear(await canvasPixel(page, 33, 668), COLORS_A[0], 12, "TL");
    rgbNear(await canvasPixel(page, 45, 668), COLORS_A[1], 12, "TR");
    rgbNear(await canvasPixel(page, 33, 680), COLORS_A[2], 12, "BL");
    rgbNear(await canvasPixel(page, 45, 680), COLORS_A[3], 12, "BR");
    // Corner outside the 32px circle remains sidebar surface, not a square image.
    rgbNear(
      await canvasPixel(page, 24, 659),
      [241, 239, 233],
      4,
      "circle clip",
    );

    if (process.env.AVATAR_SCREENSHOT)
      await page.screenshot({
        path: process.env.AVATAR_SCREENSHOT,
        clip: { x: 0, y: 622, width: 240, height: 84 },
      });

    // Live DPR change preserves the image and logical coordinates.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 800,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.waitForFunction(() => {
      const c = document.querySelector("#music");
      return c.width === 2560 && c.height === 1600;
    });
    await frames(page);
    await waitPixel(page, 33, 668, COLORS_A[0], 12, "DPR2 TL");
    rgbNear(await canvasPixel(page, 45, 680), COLORS_A[3], 12, "DPR2 BR");

    // The existing settings hit area still covers the avatar.
    await page.mouse.click(39, 674);
    await page.waitForFunction(() => location.hash === "#settings");
    assert.deepEqual(errors, []);
  },
);

test(
  "Motmot sidebar avatar: missing or failed image falls back to initial",
  { timeout: 60000 },
  async (t) => {
    for (const [name, avatar, shouldRequest] of [
      ["missing", undefined, false],
      ["broken", "storage/pic/missing.avatar.128.jpg", true],
    ]) {
      const { page, errors, avatarRequests } = await openPage(
        t,
        { ...baseAccount, avatar },
        { avatars: new Map() },
      );
      if (shouldRequest) {
        await waitNode(() =>
          avatarRequests.some((p) => p.includes("missing.avatar.128.jpg")),
        );
        await page.waitForTimeout(160);
      } else {
        await page.waitForTimeout(120);
      }
      await frames(page);
      rgbNear(
        await canvasPixel(page, 29, 674),
        [32, 38, 35],
        6,
        name + " fallback fill",
      );
      rgbNear(
        await canvasPixel(page, 24, 659),
        [241, 239, 233],
        4,
        name + " circle edge",
      );
      assert.equal(
        await page.evaluate(() => window.drawn.has("L")),
        true,
        name + " fallback initial",
      );
      if (!shouldRequest)
        assert.equal(
          avatarRequests.length,
          0,
          "no image fetched without avatar",
        );
      await page.mouse.click(39, 674);
      await page.waitForFunction(() => location.hash === "#settings");
      assert.deepEqual(errors, []);
    }
  },
);

test(
  "Motmot sidebar avatar: upload in settings refreshes sidebar immediately",
  { timeout: 60000 },
  async (t) => {
    const { page, errors, avatarRequests } = await openPage(
      t,
      { ...baseAccount, avatar: undefined },
      {
        avatars: new Map([[UPDATED, PNG_B]]),
        uploadedAvatar: UPDATED,
      },
    );
    await frames(page);
    rgbNear(
      await canvasPixel(page, 29, 674),
      [32, 38, 35],
      6,
      "before upload fallback",
    );
    assert.equal(await page.evaluate(() => window.drawn.has("L")), true);

    await page.mouse.click(39, 674); // sidebar avatar/settings hit area
    await page.waitForFunction(() => location.hash === "#settings");
    await page.waitForFunction(() => window.drawn.has("个人资料"));
    await frames(page);
    const dir = mkdtempSync(join(tmpdir(), "motmot-avatar-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, "fixture-upload.png");
    writeFileSync(file, PNG_B);
    const chooser = page.waitForEvent("filechooser");
    await page.mouse.click(426, 225); // profile "Change avatar" button at 1280x800
    await (await chooser).setFiles(file);

    await waitNode(() =>
      avatarRequests.some((p) => p.includes("updated.avatar.128.jpg")),
    );
    await waitPixel(page, 33, 668, COLORS_B[0], 12, "updated sidebar TL");
    rgbNear(await canvasPixel(page, 45, 668), COLORS_B[1], 12, "updated TR");
    rgbNear(await canvasPixel(page, 33, 680), COLORS_B[2], 12, "updated BL");
    rgbNear(await canvasPixel(page, 45, 680), COLORS_B[3], 12, "updated BR");
    rgbNear(
      await canvasPixel(page, 24, 659),
      [241, 239, 233],
      4,
      "updated circle edge",
    );
    assert.equal(
      await page.evaluate(() => mcloud.user.info.avatar),
      UPDATED,
      "user.info.avatar updated after upload",
    );
    assert.deepEqual(errors, []);
  },
);

test(
  "Motmot sidebar avatar: switching accounts replaces avatar and name",
  { timeout: 60000 },
  async (t) => {
    const nextAccount = {
      id: 2,
      username: "other",
      token: "local2",
      avatar: AVATAR_B,
      lists: [],
    };
    const { page, errors, avatarRequests } = await openPage(t, baseAccount, {
      avatars: new Map([
        [AVATAR_A, PNG_A],
        [AVATAR_B, PNG_B],
      ]),
      nextAccount,
    });
    await waitPixel(page, 33, 668, COLORS_A[0], 12, "account A avatar");
    await page.mouse.click(39, 674);
    await page.waitForFunction(() => location.hash === "#settings");
    await page.waitForFunction(() => window.drawn.has("个人资料"));
    await frames(page);
    // Sign out uses the real profile action, then reload lands on login.
    await page.mouse.click(554, 225); // "Sign out" button
    await page.waitForFunction(() => window.drawn.has("确认退出登录"));
    await frames(page);
    const reloaded = page.waitForEvent("load");
    await page.mouse.click(432, 225); // confirm sign out
    await reloaded;
    await page.waitForFunction(
      () => window.mcloud && window.drawn.has("欢迎回来"),
    );
    // Sign in as another account with a different avatar fixture.
    await page.mouse.click(640, 369);
    await page.keyboard.insertText("other");
    await page.mouse.click(640, 430);
    await page.keyboard.insertText("test");
    await page.mouse.click(640, 488);
    await page.waitForFunction(
      () =>
        window.mcloud &&
        mcloud.user.state === "logged" &&
        mcloud.user.info.username === "other",
    );
    await waitNode(() =>
      avatarRequests.some((p) =>
        p.endsWith("/storage/pic/updated-fixture.avatar.128.jpg"),
      ),
    );
    await waitPixel(page, 33, 668, COLORS_B[0], 12, "account B avatar TL");
    rgbNear(await canvasPixel(page, 45, 668), COLORS_B[1], 12, "account B TR");
    rgbNear(await canvasPixel(page, 33, 680), COLORS_B[2], 12, "account B BL");
    rgbNear(await canvasPixel(page, 45, 680), COLORS_B[3], 12, "account B BR");
    rgbNear(
      await canvasPixel(page, 24, 659),
      [241, 239, 233],
      4,
      "account B clip",
    );
    assert.deepEqual(errors, []);
  },
);
