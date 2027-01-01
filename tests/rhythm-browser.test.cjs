// Run after building the app bundle. All media and API responses are local.
const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { join, resolve } = require('node:path');
const fs = require('node:fs');
const dist = resolve(process.env.MCLOUD_DIST || join(__dirname, '../dist'));
const shots = process.env.RHYTHM_SHOTS_DIR;
const markers = '[auto-lyrics]\n[src: https://example.invalid/preview-src]';
const lyrics =
  markers +
  '\n[00:00.00]晨光[间奏]\n/Morning light\n[00:06.00]晚风\n/Evening breeze\n[00:11.00]再见';

// 200 BPM synthetic bass. Equal kicks for the first 2 s, then alternating.
function makeWav(silent, tones = false) {
  const rate = 16000;
  const frequencies = [63, 300, 1000, 3000, 6500];
  const audio = Buffer.alloc(44 + rate * 20 * 2);
  audio.write('RIFF');
  audio.writeUInt32LE(audio.length - 8, 4);
  audio.write('WAVEfmt ', 8);
  audio.writeUInt32LE(16, 16);
  audio.writeUInt16LE(1, 20);
  audio.writeUInt16LE(1, 22);
  audio.writeUInt32LE(rate, 24);
  audio.writeUInt32LE(rate * 2, 28);
  audio.writeUInt16LE(2, 32);
  audio.writeUInt16LE(16, 34);
  audio.write('data', 36);
  audio.writeUInt32LE(audio.length - 44, 40);
  if (!silent)
    for (let i = 0; i < rate * 20; i++) {
      const t = i / rate;
      const age = t % 0.3;
      const amp = t > 2 && Math.floor(t / 0.3) % 2 ? 0.16 : 0.5;
      const sample = tones
        ? frequencies.reduce(
            (sum, hz, i) =>
              sum +
              (Math.floor(t) === i || t >= 5
                ? 0.15 * Math.sin(2 * Math.PI * hz * t)
                : 0),
            0,
          )
        : amp * Math.sin(2 * Math.PI * 63 * age) * Math.exp(-age / 0.05);
      audio.writeInt16LE(Math.round(sample * 32767), 44 + 2 * i);
    }
  return audio;
}
const wav = makeWav(false),
  silence = makeWav(true);
function serveAudio(route, data) {
  const range = /bytes=(\d+)-(\d*)/.exec(route.request().headers().range || '');
  const start = Number(range?.[1] || 0),
    end = Number(range?.[2] || data.length - 1);
  return route.fulfill({
    status: range ? 206 : 200,
    body: data.subarray(start, end + 1),
    contentType: 'audio/wav',
    headers: {
      'Accept-Ranges': 'bytes',
      ...(range
        ? { 'Content-Range': `bytes ${start}-${end}/${data.length}` }
        : {}),
    },
  });
}
async function setup(
  t,
  disabled = false,
  mobile = false,
  art = false,
  signal = wav,
  timedIntro = false,
) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: mobile
      ? { width: 390, height: 844 }
      : { width: 1280, height: 800 },
    isMobile: mobile,
    hasTouch: mobile,
    deviceScaleFactor: mobile ? 2 : 1,
  });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  const info = { id: 2, name: '晚间电台', owner: 1, visibility: 0, version: 1 };
  const tracks = [
    timedIntro ? '[00:07.00]第一句\n[00:09.00]间奏\n[00:14.00]下一句' : lyrics,
    markers,
  ].map((text, i) => ({
    id: i + 1,
    name: i ? '静音' : '晨光',
    artist: '星野',
    url: `/${i}.wav`,
    picurl: art ? `/art/${i}` : undefined,
    length: 20,
    owner: 1,
    lyrics: text,
  }));
  const loudnessCalls = new Map();
  t.after(() => {
    for (const n of loudnessCalls.values())
      assert.equal(n, 1, 'one shared loudness request per track');
  });
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.hostname !== 'localhost') {
      errors.push(url.href);
      return route.abort();
    }
    const path = url.pathname;
    if (path === '/' || path === '/motmot.bundle.js')
      return route.fulfill({
        path: join(dist, path === '/' ? 'index.html' : 'motmot.bundle.js'),
      });
    if (path.startsWith('/art/'))
      return route.fulfill({
        contentType: 'image/svg+xml',
        body: `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="${path.endsWith('/0') ? '#f83218' : '#1854f8'}"/></svg>`,
      });
    if (path.endsWith('.wav'))
      return serveAudio(route, path === '/0.wav' ? signal : silence);
    if (path === '/api/users/challenge')
      return route.fulfill({ json: { challenge: 'local', difficulty: 0 } });
    if (path === '/api/users/me/login')
      return route.fulfill({
        json: {
          id: 1,
          username: 'listener',
          token: 'local',
          lists: [info, { ...info, id: 7, name: '夜航' }],
        },
      });
    if (path === '/api/lists/2')
      return route.fulfill({ json: { ...info, tracks } });
    if (path.endsWith('/loudnessmap')) {
      loudnessCalls.set(path, (loudnessCalls.get(path) || 0) + 1);
      if (timedIntro && path.includes('/2/'))
        return route.fulfill({ status: 404 });
      const data = timedIntro
        ? Buffer.from(Array.from({ length: 512 }, (_, i) => (i % 120) + 25))
        : Buffer.alloc(256, 128);
      return route.fulfill({ body: data });
    }
    return route.fulfill({ json: {} });
  });
  await page.routeWebSocket('**/api/ws', () => {});
  await page.addInitScript((off) => {
    localStorage.setItem('mcloud-motmot', '1');
    localStorage.setItem('mcloud-lang', 'zh');
    if (off) localStorage.setItem('mcloud-rhythm-enabled', '0');
    window.contexts = 0;
    window.AudioContext = class extends AudioContext {
      constructor(...args) {
        super(...args);
        window.contexts++;
      }
    };
    let frame = 0;
    requestAnimationFrame(function next() {
      frame++;
      requestAnimationFrame(next);
    });
    window.resetTrace = () => {
      window.musicFrames = [];
      window.rowPaints = 0;
      window.coverFrames = [];
      window.texts = {};
    };
    window.resetTrace();
    const read = AnalyserNode.prototype.getFloatFrequencyData;
    AnalyserNode.prototype.getFloatFrequencyData = function (data) {
      window.musicFrames.push({ frame, covers: [], bars: [] });
      if (location.hash === '#nowplaying') {
        window.lastCover = { t: performance.now(), scale: 1, waves: [] };
        window.coverFrames.push(window.lastCover);
      }
      return read.call(this, data);
    };
    for (const type of [
      CanvasRenderingContext2D,
      OffscreenCanvasRenderingContext2D,
    ]) {
      const proto = type.prototype;
      const { roundRect, fillText, stroke, arc } = proto;
      proto.arc = function (x, y, radius, ...args) {
        const sample = window.musicFrames.at(-1);
        if (sample && y > innerHeight - 115 && radius >= 21 && radius <= 24)
          sample.play = radius;
        return arc.call(this, x, y, radius, ...args);
      };
      let front;
      const beginPath = proto.beginPath;
      proto.beginPath = function () {
        front = undefined;
        return beginPath.call(this);
      };
      proto.roundRect = function (x, y, w, h, ...args) {
        // At this viewport the centered cover is 381 px. Its transform tracks
        // the pulse, while the larger strokes represent the moving wave fronts.
        front = undefined;
        const sample = window.musicFrames.at(-1);
        if (sample && w === h && w >= 42 && w <= 164 && args[0] > 0) {
          const scale = this.getTransform().a / devicePixelRatio;
          if (scale > 1) sample.covers.push({ x, y, size: w, scale });
        }
        if (sample && w >= 2 && w < 3 && h >= 2 && h <= 28)
          sample.bars.push({ x, y, h });
        if (w === h && w > 381 && w < 382 && y < 100) {
          if (this.shadowBlur > 0) window.lastCover = { scale: 1, waves: [] };
          if (window.lastCover) window.lastCover.scale = this.getTransform().a;
        } else if (w === h && w > 383 && w < 425 && y < 100) front = w;
        return roundRect.call(this, x, y, w, h, ...args);
      };
      proto.stroke = function (...args) {
        if (front && this.lineWidth <= 3)
          window.lastCover?.waves.push([front, this.globalAlpha]);
        return stroke.apply(this, args);
      };
      proto.fillText = function (text, x, y, ...args) {
        if (text === '静音') window.rowPaints++;
        window.texts[text] = { x, y, font: this.font, color: this.fillStyle };
        return fillText.call(this, text, x, y, ...args);
      };
    }
  }, disabled);
  await page.goto('http://localhost/');
  const click = (x, y) =>
    mobile ? page.touchscreen.tap(x, y) : page.mouse.click(x, y);
  const center = mobile ? 195 : 640;
  const top = mobile ? 240 : 218;
  await click(center, top + 151);
  await page.keyboard.insertText('listener');
  await click(center, top + 212);
  await page.keyboard.insertText('test');
  await click(center, top + 270);
  await page.waitForFunction(
    () => mcloud.listIndex.loadedList[2]?.tracks.length === 2,
  );
  await paint(page);
  assert.equal(
    await page.evaluate(() => window.contexts),
    0,
    'login did not create an AudioContext',
  );
  await click(mobile ? 130 : 444, mobile ? 230 : 294);
  if (!mobile) await page.mouse.move(10, 5);
  await page.waitForFunction(() => mcloud.playerCore.currentTime > 0.05);
  return page;
}
async function paint(page) {
  await page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
      ),
  );
}
async function nav(page, route) {
  await page.evaluate((r) => {
    window.resetTrace();
    mcloud.router.nav([r]);
  }, route);
  await paint(page);
}
function coverCleared(page) {
  return page.evaluate(() => {
    const overlay = document.querySelector('#music-overlay');
    const data = overlay.getContext('2d').getImageData(265, 10, 426, 432).data;
    return !data.some((v, i) => i % 4 === 3 && v > 0);
  });
}
async function shot(page, name) {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, name + '.png') });
}

for (const mobile of [false, true])
  test(`${mobile ? 'touch' : 'desktop'}: shared music frames animate the playing list, mini player and active row`, async (t) => {
    const page = await setup(t, false, mobile);
    // Read visible draws rather than assuming a fixed display refresh rate.
    const observe = async () => {
      await page.evaluate(() => window.resetTrace());
      await page.waitForFunction(() => window.musicFrames.length >= 14);
      return page.evaluate(() => ({
        samples: window.musicFrames,
        rows: window.rowPaints,
      }));
    };
    // Measure the settled layer, after the list has finished entering.
    await page.waitForTimeout(350);
    const { samples, rows } = await observe();
    assert.equal(
      new Set(samples.map((x) => x.frame)).size,
      samples.length,
      'one analyser read per animation frame',
    );
    assert.ok(
      rows < samples.length / 2,
      'static rows are not redrawn with the beat',
    );
    const values = samples.filter((x) => x.covers.length);
    assert.ok(values.length > 5, 'playing row zooms');
    for (const { covers, play } of values) {
      assert.deepEqual(
        covers.map((c) => c.size),
        [42],
        'static header and bar while the row is visible',
      );
      assert.ok(play >= 21 && play <= 24);
    }
    const range = (list) => Math.max(...list) - Math.min(...list);
    assert.ok(range(values.map((x) => x.play)) > 0.15);
    if (!mobile)
      assert.ok(
        range(values.map((x) => x.bars.find((b) => b.x < 60)?.h)) > 1,
        'brand responds to audio',
      );
    const row = values.map(
      (x) => x.bars.find((b) => b.y > 180 && b.y < 320)?.h,
    );
    assert.ok(range(row) > 1, 'active row responds to audio');
    await nav(page, 'home');
    // While the shared cover is travelling it is painted just once, without
    // a second animated copy at the destination. Observe the settled card.
    await page.waitForFunction(
      () => window.musicFrames.at(-1)?.covers.length === 2,
    );
    const library = (await observe()).samples;
    assert.ok(
      library.some((x) => x.covers.length === 2),
      'active playlist and mini player',
    );
    assert.ok(
      library.every((x) => x.covers.length <= 2),
      'unrelated playlist stays still',
    );
    await nav(page, 'queue');
    const queueFrames = (await observe()).samples;
    assert.ok(
      range(
        queueFrames.map((x) => x.bars.find((b) => b.y > 160 && b.y < 270)?.h),
      ) > 1,
    );
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const reduced = (await observe()).samples;
    assert.ok(Math.max(...reduced.map((x) => x.play)) <= 21.91);
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', {
        configurable: true,
        value: true,
      });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await paint(page);
    await page.evaluate(() => window.resetTrace());
    await paint(page);
    assert.equal(await page.evaluate(() => window.musicFrames.length), 0);
    await page.evaluate(() => {
      delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForFunction(() => window.musicFrames.length > 0);
    await page.evaluate(() => mcloud.playerCore.pause());
    await paint(page);
    await page.evaluate(() => window.resetTrace());
    await paint(page);
    assert.equal(await page.evaluate(() => window.musicFrames.length), 0);
  });

for (const mobile of [false, true])
  test(`${mobile ? 'touch' : 'desktop'}: real shared covers, flowing palette and interrupted navigation`, async (t) => {
    const page = await setup(t, false, mobile, true);
    const tap = (x, y) =>
      mobile ? page.touchscreen.tap(x, y) : page.mouse.click(x, y);
    await page.evaluate(() => {
      const bg = document.querySelector('#music-flow');
      window.tone = (x, y) => {
        const [r, , b] = bg
          .getContext('2d')
          .getImageData(x * bg.width, y * bg.height, 1, 1).data;
        return r - b;
      };
      window.aligned = () => {
        const a = bg.getBoundingClientRect(),
          b = document.querySelector('#music').getBoundingClientRect();
        return (
          ['x', 'y', 'width', 'height'].every(
            (k) => Math.abs(a[k] - b[k]) < 1,
          ) && Math.max(bg.width, bg.height) <= 320
        );
      };
      window.art = [];
      for (const proto of [
        CanvasRenderingContext2D.prototype,
        OffscreenCanvasRenderingContext2D.prototype,
      ]) {
        const draw = proto.drawImage;
        proto.drawImage = function (img, ...args) {
          if (
            img.src?.endsWith('/art/0') &&
            args.length === 8 &&
            args[6] > 45
          ) {
            const m = this.getTransform();
            window.art.push({
              x: (args[4] * m.a + m.e) / devicePixelRatio,
              y: (args[5] * m.d + m.f) / devicePixelRatio,
              size: (args[6] * m.a) / devicePixelRatio,
            });
          }
          return draw.call(this, img, ...args);
        };
      }
    });
    await page.waitForFunction(
      () =>
        aligned() &&
        mcloud.playerCore.currentTime > 1.1 &&
        tone(0.12, 0.11) > 12,
    );
    const before = await page.evaluate(() => tone(0.61, 0.49));
    await page.waitForFunction(
      (n) => Math.abs(tone(0.61, 0.49) - n) > 3,
      before,
    );
    await page.evaluate(() => mcloud.playerCore.pause());
    await paint(page);
    const still = await page.evaluate(() => tone(0.36, 0.45));
    await paint(page);
    assert.equal(await page.evaluate(() => tone(0.36, 0.45)), still);
    const journey = async (go, min, max, reverse = false) => {
      await page.evaluate(() => {
        window.art = [];
      });
      await go();
      await page.waitForFunction(
        ({ min, max, reverse }) => {
          const seen = art.filter((p) => p.size > min && p.size < max);
          return (
            seen.length > 1 &&
            (reverse ? art.at(-1).size <= min : art.at(-1).size >= max)
          );
        },
        { min, max, reverse },
      );
      const moving = await page.evaluate(
        ({ min, max }) => art.filter((p) => p.size > min && p.size < max),
        { min, max },
      );
      const first = moving[0],
        last = moving.at(-1);
      assert.ok(
        reverse
          ? first.size > last.size && first.y < last.y
          : first.size < last.size && first.y > last.y,
      );
    };
    const lo = mobile ? 58 : 74,
      hi = mobile ? 104 : 161;
    await journey(() => (mobile ? tap(37, 815) : tap(84, 94)), lo, hi, true);
    await journey(() => (mobile ? tap(100, 222) : tap(410, 239)), lo, hi);
    const player = () => (mobile ? tap(44, 744) : tap(50, 752));
    await journey(player, 175, 300);
    await journey(() => page.goBack(), 175, 300, true);
    await player();
    await page.waitForFunction(() => location.hash === '#nowplaying');
    await page.goBack();
    await page.waitForFunction(() => location.hash === '#list/2');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await paint(page);
    await page.evaluate(() => {
      window.art = [];
    });
    await player();
    await page.waitForFunction(() => art.some((p) => p.size > 300));
    assert.ok(
      await page.evaluate(() => !art.some((p) => p.size > 180 && p.size < 300)),
    );
    await page.goBack();
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.waitForFunction(() => location.hash === '#list/2');
    await paint(page);
    await (mobile ? tap(350, 744) : tap(701, 738));
    await page.waitForFunction(() => mcloud.playerCore.track?.id === 2);
    await page.waitForFunction(
      () => tone(0.07, 0.92) < -10 && tone(0.85, 0.15) > 0,
    );
    await page.waitForFunction(() => tone(0.8, 0.18) < -10);
    await page.setViewportSize(
      mobile ? { width: 980, height: 610 } : { width: 390, height: 844 },
    );
    await page.waitForFunction(
      () =>
        aligned() &&
        document.querySelector('#music-flow').clientWidth === innerWidth,
    );
  });

for (const mobile of [false, true])
  test(`${mobile ? 'touch' : 'desktop'}: one pair of waves travels with the playing cover`, async (t) => {
    const page = await setup(t, false, mobile, true);
    await page.evaluate(() => {
      const p = document.querySelector('#music-overlay').getContext('2d');
      const { drawImage, roundRect, stroke, beginPath } = p;
      let art, front, layer;
      p.beginPath = function () {
        front = undefined;
        return beginPath.call(this);
      };
      p.drawImage = function (img, ...a) {
        if (img.src?.endsWith('/art/0') && a.length === 8 && a[6] >= 42) {
          const scale = this.getTransform().a / devicePixelRatio;
          layer = this;
          art = {
            cx: a[4] + a[6] / 2,
            cy: a[5] + a[6] / 2,
            size: a[6],
            scale,
            fronts: [],
          };
          if (scale > 1 && musicFrames.length)
            (musicFrames.at(-1).arts ??= []).push(art);
        }
        return drawImage.call(this, img, ...a);
      };
      p.roundRect = function (x, y, w, h, ...rest) {
        front =
          art &&
          this === layer &&
          w === h &&
          w > art.size &&
          Math.abs(x + w / 2 - art.cx) < 0.01 &&
          Math.abs(y + h / 2 - art.cy) < 0.01
            ? (w - art.size) / 2
            : null;
        return roundRect.call(this, x, y, w, h, ...rest);
      };
      p.stroke = function (...a) {
        if (front && this === layer && !a.length && this.globalAlpha > 0)
          art.fronts.push({ radius: front, opacity: this.globalAlpha });
        return stroke.apply(this, a);
      };
    });
    const tap = (x, y) =>
      mobile ? page.touchscreen.tap(x, y) : page.mouse.click(x, y);
    const wheel = async (deltaY) => {
      await page.evaluate(
        (deltaY) =>
          document.querySelector('#music').dispatchEvent(
            new WheelEvent('wheel', {
              clientX: 350,
              clientY: 420,
              deltaY,
              cancelable: true,
            }),
          ),
        deltaY,
      );
      if (deltaY) await page.waitForTimeout(Math.abs(deltaY) > 500 ? 630 : 440);
      else await paint(page);
      return page.evaluate(() => musicFrames.at(-1).arts || []);
    };
    const check = async (go, player) => {
      await page.evaluate(() => window.resetTrace());
      await go();
      // A pointer parked over the hero deliberately stops the zoom transform.
      if (!mobile) await page.mouse.move(8, 8);
      await page.waitForTimeout(520);
      const frames = await page.evaluate(() =>
        musicFrames.map((f) => f.arts || []),
      );
      const travelling = frames.flatMap((items) =>
        items.filter((a) =>
          player ? a.size > 170 && a.size < 330 : a.size > 74 && a.size < 102,
        ),
      );
      assert.ok(travelling.length >= 2, 'saw intermediate cover positions');
      let last;
      for (const items of frames) {
        // A library card can coexist with the bar. Their shared phase must
        // continue even as the playlist header's decoration fades away.
        const art = items.at(-1);
        assert.ok(art, 'no blank motion frame');
        for (const item of items) {
          assert.equal(
            item.fronts.length,
            4,
            `two soft rims plus two fine rims: ${JSON.stringify(item)}`,
          );
        }
        // The spectrum pushes both wavefronts outwards. Recover their
        // phase from relative brightness and ordering, independent of size.
        const [a, , b] = art.fronts;
        const p =
          Math.asin(Math.sqrt(a.opacity / (a.opacity + b.opacity))) / Math.PI;
        const phase = a.radius < b.radius ? p : 1 - p;
        if (last != null)
          assert.ok(
            (1 + phase - last) % 1 < 0.33,
            `phase ${last} -> ${phase} at ${art.size}`,
          );
        last = phase;
      }
      t.diagnostic(
        `${travelling.length} moving positions; ${frames.length} frames with continuous waves`,
      );
      return frames.flat().filter((a) => a.size > 57 && a.size < 144);
    };
    await check(() => page.evaluate(() => mcloud.router.nav(['home'])), false);
    await check(() => page.goBack(), false);
    // Render a long list with the same current Track at two distinct indices.
    await page.evaluate(() => {
      const tracks = mcloud.listIndex.loadedList[2].tracks;
      for (let i = 2; i < 50; i++)
        tracks.push(i === 12 || i === 15 ? tracks[0] : tracks[1]);
    });
    await page.waitForTimeout(300);
    const row = (await wheel(0))[0];
    assert.equal(row.size, 42);
    const half = await wheel(31);
    assert.deepEqual(
      half.map((a) => a.size),
      [42, mobile ? 48 : 56],
    );
    assert.ok(Math.abs(half[0].scale - half[1].scale) < 1e-5);
    assert.ok(
      Math.abs(half[0].fronts[0].opacity - half[1].fronts[0].opacity) < 1e-4,
    );
    const off = await wheel(50);
    assert.deepEqual(
      off.map((a) => a.size),
      [mobile ? 48 : 56],
    );
    assert.deepEqual(
      (await wheel(-81)).map((a) => a.size),
      [42],
    );
    const step = mobile ? 63 : 64;
    const scrolled = await wheel(step * 10);
    assert.ok(Math.abs(scrolled[0].cy - row.cy - 2 * step) < 1);
    const clicked = row.cy + 5 * step;
    const out = await check(() => tap(row.cx, clicked), true);
    assert.ok(
      out[0].cy > row.cy + 3 * step && out[0].cy < clicked + 10,
      `starts from the lower duplicate: ${out[0].cy}`,
    );
    const back = await check(() => page.goBack(), true);
    assert.ok(
      Math.abs(back.at(-1).cy - clicked) < 42,
      `returns to the clicked row: ${back.at(-1).cy}`,
    );
    await wheel(-10 * step);
    const text = await check(() => tap(row.cx + 76, row.cy), true);
    assert.ok(
      Math.abs(text[0].cy - row.cy) < 65,
      'row text and artwork share the same anchor',
    );
    await check(() => page.goBack(), true);
    const mini = await check(() => tap(42, 742), true);
    assert.ok(mini[0].cy > 610, 'bar still starts below the list');
    await check(() => page.goBack(), true);
    await page.evaluate(() => mcloud.router.nav(['list', '7']));
    await paint(page);
    assert.deepEqual(
      (await wheel(0)).map((a) => a.size),
      [mobile ? 48 : 56],
    );
  });

for (const mobile of [false, true])
  test(`${mobile ? 'touch' : 'desktop'}: kinetic rows settle, rebound and stay virtual with 20,000 songs`, async (t) => {
    const page = await setup(t, false, mobile, true);
    await page.evaluate(() => {
      const list = mcloud.listIndex.loadedList[2];
      const tracks = list.tracks;
      for (let i = 2; i < 20000; i++) {
        const tr = Object.create(tracks[1]);
        tr.infoObj = { ...tracks[1].infoObj, id: i + 1, name: 'Kinetic ' + i };
        tracks.push(tr);
      }
      window.access = 0;
      window.peakReads = 0;
      list.tracks = new Proxy(tracks, {
        get(a, key) {
          if (typeof key === 'string' && /^\d+$/.test(key)) window.access++;
          return a[key];
        },
      });
      requestAnimationFrame(function read() {
        window.peakReads = Math.max(window.peakReads, window.access);
        window.access = 0;
        requestAnimationFrame(read);
      });
      window.ys = [];
      const proto = OffscreenCanvasRenderingContext2D.prototype,
        draw = proto.fillText;
      proto.fillText = function (text, x, y, ...args) {
        if (text === '静音' && y < 700) ys.push(y);
        return draw.call(this, text, x, y, ...args);
      };
      window.wheel = (deltaY) =>
        document.querySelector('#music').dispatchEvent(
          new WheelEvent('wheel', {
            clientX: 315,
            clientY: 420,
            deltaY,
            cancelable: true,
          }),
        );
      mcloud.playerCore.pause();
    });
    await page.waitForTimeout(400);
    const base = await page.evaluate(() => {
      const y = ys.at(-1);
      ys = [];
      wheel(-170);
      return y;
    });
    await page.waitForTimeout(410);
    const bounce = await page.evaluate(() => ys);
    assert.ok(
      Math.max(...bounce) > base + 8 && bounce.at(-1) === base,
      `edge rebound ${bounce}`,
    );
    if (mobile) {
      const c = await page.context().newCDPSession(page);
      for (const [type, y] of [
        ['touchStart', 451],
        ['touchMove', 435],
        ['touchMove', 419],
        ['touchMove', 403],
        ['touchEnd', 0],
      ]) {
        await c.send('Input.dispatchTouchEvent', {
          type,
          touchPoints: y ? [{ x: 130, y }] : [],
        });
        if (y) await page.waitForTimeout(18);
      }
    } else await page.evaluate(() => wheel(105));
    await page.waitForTimeout(560);
    const data = await page.evaluate(() => ({
      positions: ys.slice(),
      reads: peakReads,
    }));
    assert.ok(data.positions.some((y) => y < base - 2 && y > base - 48));
    assert.ok(
      Math.min(...data.positions) < base - 60,
      'continued past direct drag',
    );
    assert.ok(
      data.reads > 0 && data.reads < 120,
      `per-frame indexed reads: ${data.reads}`,
    );
    t.diagnostic(
      `20,000 songs: at most ${data.reads} indexed reads in one frame, edge rebound ${Math.max(...bounce) - base}px`,
    );
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await paint(page);
    await page.evaluate(() => {
      ys = [];
      wheel(-9999);
    });
    await paint(page);
    assert.ok(
      await page.evaluate((b) => ys.length && ys.every((y) => y === b), base),
      'no glide with reduced motion',
    );
    await page.evaluate(() => {
      ys = [];
    });
    await page.waitForTimeout(200);
    assert.ok(
      await page.evaluate(
        () => ys.length === 0 && mcloud.playerCore.track.id === 1,
      ),
      'paused list is idle and dragging did not activate a row',
    );
  });

test('the actual brand bars respond to five separate tones and their mix', async (t) => {
  const page = await setup(t, false, false, true, makeWav(false, true));
  for (let i = 0; i < 6; i++) {
    await page.waitForFunction(
      (t) => mcloud.playerCore.currentTime > t,
      i + 0.7,
    );
    const levels = await page.evaluate(() =>
      musicFrames
        .at(-1)
        .bars.filter((b) => b.x < 60 && b.y < 65)
        .slice(0, 5)
        .map((b, j) => +(b.h / [10, 19, 24, 14, 8][j]).toFixed(2)),
    );
    assert.equal(levels.length, 5);
    t.diagnostic(
      `${i === 5 ? 'mix' : ['63', '300', '1000', '3000', '6500'][i] + ' Hz'}: ${levels}`,
    );
    if (i < 5)
      assert.ok(
        levels[i] > Math.max(...levels.filter((v, j) => j !== i)) + 0.15,
        `${i}: ${levels}`,
      );
    else
      assert.ok(
        levels.every((v) => v > 0.5),
        `mix: ${levels}`,
      );
  }
});

test('cover spectrum, whole-track seek envelope and on-demand lyric oscilloscope', async (t) => {
  const page = await setup(t, false, false, true, makeWav(false, true), true);
  await page.evaluate(() => {
    const proto = document.querySelector('#music-overlay').getContext('2d');
    const { beginPath, moveTo, lineTo, quadraticCurveTo, roundRect, stroke } =
      proto;
    let segments, points, rects, from, curve, side;
    const read = AnalyserNode.prototype.getFloatTimeDomainData;
    AnalyserNode.prototype.getFloatTimeDomainData = function (a) {
      const frame = musicFrames.at(-1);
      if (frame) frame.reads = (frame.reads || 0) + 1;
      return read.call(this, a);
    };
    window.maps = [];
    proto.beginPath = function () {
      segments = [];
      curve = [];
      points = [];
      rects = [];
      from = null;
      return beginPath.call(this);
    };
    proto.moveTo = function (x, y) {
      from = { x, y };
      return moveTo.call(this, x, y);
    };
    proto.lineTo = function (x, y) {
      if (from) {
        segments.push({
          x: from.x,
          y: from.y,
          length: Math.hypot(x - from.x, y - from.y),
        });
        from = null;
      }
      points?.push(y);
      return lineTo.call(this, x, y);
    };
    proto.quadraticCurveTo = function (x, y, mx, my) {
      if (side && curve) {
        const dx = Math.abs(x) - side,
          dy = Math.abs(y) - side;
        curve.push({
          x,
          y,
          dist: Math.hypot(Math.max(dx, 0), Math.max(dy, 0)),
          mx,
          my,
        });
      }
      return quadraticCurveTo.call(this, x, y, mx, my);
    };
    proto.roundRect = function (x, y, w, h, ...args) {
      if (w === h && w > 300 && this.getTransform().a > 1)
        side = w / 2 - args[0];
      return roundRect.call(this, x, y, w, h, ...args);
    };
    // The seek envelope is owned by the progress strip, not the overlay.
    const strip = OffscreenCanvasRenderingContext2D.prototype;
    const { beginPath: beginEnvelope, roundRect: bar, fill } = strip;
    strip.beginPath = function () {
      rects = [];
      return beginEnvelope.call(this);
    };
    strip.roundRect = function (x, y, w, h, ...rest) {
      rects?.push(h);
      return bar.call(this, x, y, w, h, ...rest);
    };
    strip.fill = function (...args) {
      if (rects?.length > 70)
        maps.push({
          range: Math.max(...rects) - Math.min(...rects),
          gradient: this.fillStyle instanceof CanvasGradient,
        });
      return fill.apply(this, args);
    };
    proto.stroke = function (...args) {
      const frame = musicFrames.at(-1);
      if (frame && curve?.length >= 60) {
        const peak = curve.reduce((best, p) => (p.dist > best.dist ? p : best));
        frame.peak = Math.atan2(Math.abs(peak.x), peak.y);
        frame.count = curve.length / 2;
        frame.smooth = curve.every(({ x, y, mx, my }, i) => {
          const next = curve[(i + 1) % curve.length];
          return (
            Math.hypot((x + next.x) / 2 - mx, (y + next.y) / 2 - my) < 0.01
          );
        });
      }
      if (frame && segments?.length === 1 && points.length > 160)
        frame.trace = {
          alpha: this.globalAlpha,
          height: Math.max(...points) - Math.min(...points),
        };
      return stroke.apply(this, args);
    };
  });
  await page.waitForFunction(() =>
    maps.some((m) => m.range > 10 && m.gradient),
  );
  assert.ok(await page.evaluate(() => musicFrames.every((f) => !f.reads)));
  await nav(page, 'nowplaying');
  const peaks = [];
  for (const time of [1.77, 2.77, 3.77, 4.77]) {
    await page.waitForFunction(
      (t) =>
        mcloud.playerCore.currentTime >= t && musicFrames.at(-1)?.peak != null,
      time,
    );
    const { peak, count, trace, reads, smooth } = await page.evaluate(() =>
      musicFrames.at(-1),
    );
    assert.equal(reads, 1);
    assert.ok(trace.height > 0.5);
    assert.ok(count >= 35);
    assert.ok(smooth, 'the ribbon joins smoothly, including both seams');
    peaks.push(peak);
    t.diagnostic(
      `${time}s: ${count} spectrum bands, peak ${((peak * 180) / Math.PI).toFixed()}°`,
    );
  }
  assert.ok(peaks.every((p, i) => !i || p > peaks[i - 1]));
  await nav(page, 'lyrics');
  await page.waitForFunction(() => musicFrames.at(-1)?.trace?.height > 1);
  await page.waitForFunction(
    () =>
      mcloud.playerCore.currentTime > 6.65 &&
      musicFrames.at(-1)?.trace?.alpha < 0.5,
  );
  await page.waitForFunction(
    () => mcloud.playerCore.currentTime > 7.4 && !musicFrames.at(-1)?.reads,
  );
  await page.evaluate(() => {
    mcloud.playerCore.currentTime = 10;
  });
  await page.waitForFunction(() => musicFrames.at(-1)?.trace?.height > 1);
  await nav(page, 'nowplaying');
  await page.waitForFunction(() => musicFrames.at(-1)?.trace?.height > 1);
  await page.mouse.click(850, 420);
  await page.waitForFunction(
    () =>
      mcloud.playerCore.track?.id === 2 && mcloud.playerCore.currentTime > 0.65,
  );
  await page.evaluate(() => {
    window.maps = [];
  });
  await page.waitForFunction(() => musicFrames.at(-1)?.trace?.height < 0.01);
  await page.mouse.click(553, 578);
  await page.waitForFunction(() => mcloud.playerCore.currentTime > 10);
  assert.equal(
    await page.evaluate(() => maps.length),
    0,
    'missing map uses the original seek control',
  );
});

for (const mobile of [false, true])
  test(`${mobile ? 'touch' : 'desktop'}: ruby follows its base across wrapping, preview and timed lyrics`, async (t) => {
    const page = await setup(t, false, mobile);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const source =
      '[00:00.00][東京]{とうきょう}から電車に乗り、[湖]{みずうみ}のそばの[駅]{えき}で[空]{そら}を見た。\n/从东京乘车，在湖边的车站抬头看天。\n[00:08.00][今日]{きょう}は[良]{よ}い天気です。\n/今天天气很好。';
    await page.evaluate((text) => {
      mcloud.playerCore.pause();
      mcloud.playerCore.track.infoObj.lyrics = text;
    }, source);
    const readings = async () => {
      await page.waitForFunction(() => texts['とうきょう'] && texts['そら']);
      const drawn = await page.evaluate(() => texts);
      for (const [base, ruby] of [
        ['東京', 'とうきょう'],
        ['湖', 'みずうみ'],
        ['駅', 'えき'],
        ['空', 'そら'],
      ]) {
        const a = drawn[base],
          b = drawn[ruby];
        assert.equal(a.x, b.x);
        assert.equal(a.color, b.color);
        const size = (item) => Number(item.font.match(/([\d.]+)px/)[1]);
        assert.ok(size(b) < size(a));
        assert.ok(a.y - b.y >= (size(a) + size(b)) / 2);
      }
      assert.ok(drawn['从东京乘车，在湖边的车站抬头看天。'].y > drawn['空'].y);
      return drawn;
    };
    if (!mobile) {
      await nav(page, 'nowplaying');
      await readings();
      await shot(page, 'ruby-card');
      await page.setViewportSize({ width: 1000, height: 710 });
      await page.waitForFunction(() => texts['空'].y > texts['東京'].y);
      await readings();
      await shot(page, 'ruby-card-narrow');
      await page.setViewportSize({ width: 1280, height: 800 });
    }
    await nav(page, 'lyrics');
    const drawn = await readings();
    assert.ok(drawn['0:08'].x < drawn['今日'].x);
    assert.equal(drawn['0:08'].y, drawn['今日'].y);
    if (mobile) assert.ok(drawn['空'].y > drawn['東京'].y);
    await shot(page, mobile ? 'ruby-mobile' : 'ruby-desktop');
    const { x, y } = drawn['きょう'];
    if (mobile) await page.touchscreen.tap(x, y);
    else await page.mouse.click(x, y);
    await page.waitForFunction(
      (active) =>
        mcloud.playerCore.currentTime >= 8 &&
        texts['きょう'].color === active &&
        texts['今日'].color === active,
      drawn['東京'].color,
    );
    await nav(page, 'editlyrics');
    const tab = await page.evaluate(() => texts['预览']);
    await page.mouse.click(tab.x, tab.y);
    await readings();
    assert.equal(
      await page.evaluate(() => mcloud.playerCore.track.lyrics),
      source,
    );
    await shot(page, mobile ? 'ruby-proof-mobile' : 'ruby-proof');
  });

test('Mounted progress follows media pixels without repainting settled text; paused lyrics restores the bar', async (t) => {
  const page = await setup(t, false, false, true);
  await page.evaluate(() => {
    const p = OffscreenCanvasRenderingContext2D.prototype;
    const { fillText, clearRect } = p;
    window.startCount = () => {
      window.paints = { progress: 0, static: 0, clears: 0 };
      window.startTime = mcloud.playerCore.currentTime;
    };
    startCount();
    p.fillText = function (text, x, y, ...args) {
      if (
        text === '晨光' ||
        text === '接下来播放' ||
        text === '音乐库' ||
        text === '静音'
      )
        paints.static++;
      if (/^0:\d\d$/.test(text) && text !== '0:20') paints.progress++;
      return fillText.call(this, text, x, y, ...args);
    };
    p.clearRect = function (...args) {
      paints.clears++;
      return clearRect.apply(this, args);
    };
  });
  const measure = async (name) => {
    await page.waitForTimeout(800);
    await page.evaluate(() => startCount());
    await page.waitForTimeout(1500);
    const data = await page.evaluate(() => ({
      ...paints,
      dt: mcloud.playerCore.currentTime - startTime,
    }));
    t.diagnostic(
      `${name}: ${data.dt.toFixed(2)}s, ${data.progress} progress labels, ${data.static} static labels`,
    );
    assert.ok(
      data.dt > 1 && data.progress > data.dt * 8,
      'progress follows pixels between timeupdate events',
    );
    assert.equal(data.static, 0);
  };
  await measure('bar');
  await page.mouse.click(48, 751);
  await page.waitForURL('**/#nowplaying');
  await measure('now playing');
  await page.evaluate(() => mcloud.playerCore.pause());
  await page.waitForFunction(() => mcloud.playerCore.audio.paused);
  await page.waitForTimeout(440);
  await page.mouse.click(1188, 59);
  await page.waitForURL('**/#lyrics');
  await page.waitForTimeout(1000);
  const button = () =>
    page.evaluate(() => {
      const ctx = document.querySelector('#music').getContext('2d');
      const pixel = (x, y) => Array.from(ctx.getImageData(x, y, 1, 1).data);
      return {
        center: pixel(640, 738),
        edge: pixel(640, 726),
        cover: pixel(45, 749),
      };
    });
  const paused = await button();
  assert.ok(
    paused.center[0] > 230 &&
      paused.center[3] > 240 &&
      paused.edge[0] < 80 &&
      paused.edge[3] > 240,
    'white play triangle on the dark button',
  );
  assert.ok(
    paused.cover[0] > 200 && paused.cover[1] < 110,
    'track art is present on the remounted bar',
  );
  await page.evaluate(() => startCount());
  await page.waitForTimeout(720);
  assert.deepEqual(
    await page.evaluate(() => paints),
    { progress: 0, static: 0, clears: 0 },
    'no idle repaints after the transitions finish',
  );
  await page.mouse.click(640, 738);
  await page.waitForFunction(() => mcloud.playerCore.isPlaying);
  await page.waitForTimeout(400);
  assert.ok(
    (await button()).center[0] < 80,
    'pause bars leave the center dark',
  );
  await nav(page, 'queue');
  await page.evaluate(() => {
    window.lengths = new Set();
    const p = OffscreenCanvasRenderingContext2D.prototype,
      fill = p.fillRect;
    p.fillRect = function (x, y, w, h) {
      if (this.canvas.height === 2 && w < this.canvas.width && h === 2)
        lengths.add(Math.floor(w));
      return fill.call(this, x, y, w, h);
    };
  });
  await page.waitForFunction(() => lengths.size > 10);
});

test('200 BPM: real cover frames, bilingual preview, pause, mute and track changes', async (t) => {
  const page = await setup(t);
  assert.equal(await page.evaluate(() => window.contexts), 1);
  await nav(page, 'nowplaying');
  await page.waitForFunction(() => mcloud.playerCore.currentTime > 3.8);
  const { frames, texts } = await page.evaluate(() => ({
    frames: window.coverFrames,
    texts: window.texts,
  }));
  const active = frames.filter((f) => f.t > frames[0].t + 400);
  assert.ok(active.length > 20, `actual paints: ${active.length}`);
  const fps = ((active.length - 1) * 1000) / (active.at(-1).t - active[0].t);
  const peaks = active.map((f) => f.scale);
  const brightness = active.map((f) =>
    f.waves.reduce((sum, [, a]) => sum + a, 0),
  );
  t.diagnostic(
    `${active.length} paints, ${fps.toFixed(1)} fps; wave alpha ${Math.min(...brightness).toFixed(3)}–${Math.max(...brightness).toFixed(3)}`,
  );
  assert.ok(Math.max(...peaks) > Math.min(...peaks) + 0.004);
  assert.ok(
    Math.min(...brightness) > 0 &&
      Math.max(...brightness) > Math.min(...brightness) * 1.5,
  );
  const original = texts['晨光[间奏]'],
    translation = texts['Morning light'],
    next = texts['晚风'];
  assert.doesNotMatch(
    Object.keys(texts).join(' '),
    /auto-lyrics|\[src:|example.invalid/,
  );
  assert.notEqual(original.color, next.color);
  assert.equal(translation.y - original.y, 20);
  assert.equal(next.y - translation.y, 28);
  assert.equal(texts['再见'].y - next.y, 28);
  await shot(page, 'lyrics-preview-bilingual');
  await page.mouse.click(474, 663);
  await page.waitForFunction(() => !mcloud.playerCore.isPlaying);
  await paint(page);
  assert.ok(
    await coverCleared(page),
    'the transparent cover overlay was cleared',
  );
  await page.mouse.click(474, 663);
  await page.waitForFunction(() => window.lastCover.scale > 1.003);
  await page.evaluate(() => {
    mcloud.playerCore.volume = 0;
  });
  await paint(page);
  assert.ok(
    await coverCleared(page),
    'the transparent cover overlay was cleared',
  );
  await page.evaluate(() => {
    mcloud.playerCore.volume = 1;
  });
  await page.waitForFunction(() => window.lastCover.scale > 1.003);
  await page.evaluate(() => window.resetTrace());
  await page.mouse.click(850, 420);
  await page.waitForFunction(
    () =>
      mcloud.playerCore.track?.id === 2 && mcloud.playerCore.currentTime > 0.3,
  );
  await paint(page);
  const silent = await page.evaluate(() => ({
    frame: window.coverFrames.at(-1),
    labels: Object.keys(window.texts),
  }));
  // A source switch can leave a sub-frame of samples in the audio graph.
  // By 300 ms, require a subpixel displacement and under 1% opacity.
  // By 1 s the residual must be below a single 8-bit alpha step.
  assert.ok(
    Math.abs(silent.frame.scale - 1) * 381 < 0.1,
    JSON.stringify(silent.frame),
  );
  assert.ok(
    silent.frame.waves.every(([, alpha]) => alpha < 0.01),
    JSON.stringify(silent.frame),
  );
  assert.doesNotMatch(
    silent.labels.join(' '),
    /auto-lyrics|\[src:|example.invalid/,
  );
  assert.ok(silent.labels.includes('暂无歌词'));
  await shot(page, 'lyrics-preview-metadata-only');
  await page.waitForFunction(() => mcloud.playerCore.currentTime > 1);
  assert.ok(
    await page.evaluate(() =>
      window.coverFrames.at(-1).waves.every(([, alpha]) => alpha < 1 / 255),
    ),
  );
});

test('preview and queue rows share track actions; delayed restoration retains the current song', async (t) => {
  const page = await setup(t);
  async function menu(x, y) {
    await page.evaluate(() => window.resetTrace());
    await page.mouse.click(x, y, { button: 'right' });
    await page.waitForFunction(() => window.texts['加到歌单']);
    await page.evaluate(() => window.resetTrace());
    await paint(page);
    assert.equal(
      await page.evaluate(() => window.musicFrames.length),
      0,
      'motion does not cover a menu',
    );
    assert.equal(await page.evaluate(() => mcloud.playerCore.track.id), 1);
    await page.keyboard.press('Escape');
    await paint(page);
  }
  await nav(page, 'nowplaying');
  await menu(850, 420);
  await nav(page, 'queue');
  await menu(460, 315);
  await page.mouse.click(460, 247);
  await page.waitForURL('**/#nowplaying');
  assert.ok(await page.evaluate(() => mcloud.playerCore.isPlaying));
  await nav(page, 'queue');
  await page.evaluate(() => mcloud.playerCore.pause());
  await paint(page);
  await page.mouse.click(460, 247);
  await page.waitForFunction(() => mcloud.playerCore.isPlaying);
  assert.equal(await page.evaluate(() => location.hash), '#queue');
  await page.mouse.click(460, 315);
  await page.waitForFunction(() => mcloud.playerCore.track.id === 2);

  let resolveList;
  const list = new Promise((resolve) => {
    resolveList = resolve;
  });
  await page.route('**/api/lists/3', (r) => resolveList(r));
  const track = {
    id: 3,
    name: '静候',
    artist: '星野',
    url: '/1.wav',
    length: 20,
    owner: 1,
    lyrics: markers,
  };
  await page.evaluate((track) => {
    window.restored = mcloud.user.tryRestorePlaying({
      track,
      trackid: 3,
      listid: 3,
      position: 0,
    });
  }, track);
  await page.waitForFunction(() => mcloud.user.restoringQueue);
  // We are already on the queue. A same-route navigation can be a no-op,
  // leaving the freshly cleared paint trace empty even with the right UI.
  for (const route of ['nowplaying', 'queue']) {
    await nav(page, route);
    const labels = await page.evaluate(() => Object.keys(window.texts));
    assert.ok(
      labels.includes('静候') && labels.includes('正在恢复队列…'),
      labels.join(' '),
    );
    assert.doesNotMatch(labels.join(' '), /未绑定|仅当前|单曲播放/);
  }
  await (
    await list
  ).fulfill({
    json: {
      id: 3,
      name: '夜航',
      owner: 1,
      visibility: 0,
      version: 1,
      tracks: [track],
    },
  });
  await page.evaluate(() => window.restored);
  await paint(page);
  assert.equal(
    await page.evaluate(() => mcloud.playerCore.track._bind.list.id),
    3,
  );
});

test('initially off stays native; enable during playback, disable, suspend, resume with audio', async (t) => {
  const page = await setup(t, true);
  assert.equal(await page.evaluate(() => window.contexts), 0);
  for (const enabled of [true, false]) {
    await nav(page, 'settings');
    await page.mouse.click(710, 690);
    await page.waitForFunction(
      (value) => localStorage.getItem('mcloud-rhythm-enabled') === value,
      enabled ? '1' : '0',
    );
    await nav(page, 'nowplaying');
    if (enabled)
      await page.waitForFunction(
        () => window.coverFrames.at(-1)?.scale > 1.003,
      );
    else
      assert.ok(
        await coverCleared(page),
        'the transparent cover overlay was cleared',
      );
  }
  await page.mouse.click(474, 663);
  await page.waitForFunction(() => mcloud.playerFX.ctx.state === 'suspended');
  await page.mouse.click(474, 663);
  await page.waitForFunction(
    () =>
      mcloud.playerFX.ctx.state === 'running' && mcloud.playerCore.isPlaying,
  );
  const amplitude = await page.evaluate(async () => {
    const { ctx, gainNode } = mcloud.playerFX;
    const analyser = ctx.createAnalyser();
    gainNode.connect(analyser);
    const data = new Float32Array(analyser.fftSize);
    let peak = 0;
    const start = performance.now();
    while (performance.now() - start < 450) {
      await new Promise(requestAnimationFrame);
      analyser.getFloatTimeDomainData(data);
      peak = Math.max(peak, ...data);
    }
    gainNode.disconnect(analyser);
    return peak;
  });
  assert.ok(amplitude > 0.01, `signal after resume: ${amplitude}`);
});
