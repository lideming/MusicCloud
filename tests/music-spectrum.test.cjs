// node --test tests/music-spectrum.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (mod, filename) => mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2017 },
}).outputText, filename);
const { fft, nextPow2 } = require('../src/Player/AcousticSync.ts');
const { musicMarkerImpulse, estimateMusicOffsets } = require('../src/Player/MusicSpectrum.ts');

function spectrum(data, n) {
  const re = new Float64Array(n), im = new Float64Array(n);
  re.set(data); fft(re, im); return {re, im};
}
function convolve(input, impulse) {
  const n = nextPow2(input.length + impulse.length - 1), signal = spectrum(input, n), filter = spectrum(impulse, n);
  for (let k = 0; k < n; k++) {
    const re = signal.re[k] * filter.re[k] - signal.im[k] * filter.im[k];
    signal.im[k] = signal.im[k] * filter.re[k] + signal.re[k] * filter.im[k]; signal.re[k] = re;
  }
  fft(signal.re, signal.im, true); return signal.re;
}
function random(seed) {
  let state = seed;
  return () => { state = (Math.imul(1664525, state) + 1013904223) >>> 0; return state / 0x80000000 - 1; };
}

// A bass line + strings with a changing pitch and decay + transient, unpitched
// percussion. No timing pilot. Source is generated only once, like a media file.
const rate = 48000;
function music() {
  const samples = new Float32Array(rate * 7), rand = random(43490);
  let last = 0, phase = 0, accent = 1, beatAt = 0, nextBeat = 0, pitch = 220;
  for (let i = 0; i < samples.length; i++) {
    const t = i / rate;
    if (i >= nextBeat) {
      beatAt = i; nextBeat += Math.round((0.2 + 0.08 * rand()) * rate);
      accent = 0.6 + 0.3 * rand(); pitch = 210 * 2 ** (Math.round(rand() * 7) / 12);
    }
    phase += 2 * Math.PI * pitch / rate;
    const env = Math.exp(-(i - beatAt) / rate * 13), white = rand();
    samples[i] = 0.19 * Math.sin(2 * Math.PI * 110 * t) + 0.1 * Math.sin(phase) + 0.09 * Math.sin(phase * 3) * env + 0.17 * accent * (white - last) * env;
    last = white;
  }
  return samples;
}
const song = music();
const refAt = Math.round(0.42 * rate), micAt = Math.round(1.14 * rate);
function pcm(samples, sampleRate = rate) { return {samples, sampleRate}; }
const ref = pcm(song.slice(refAt, refAt + 5.8 * rate));
function mixed(delays, gains, noise = 0.001, source = song) {
  const samples = new Float32Array(rate * 4), rand = random(54112);
  for (let slot = 0; slot < delays.length; slot++) {
    if (gains[slot] === 0) continue;
    const rendered = convolve(source, musicMarkerImpulse(rate, slot, delays.length));
    const d = Math.round(delays[slot] / 1000 * rate);
    for (let j = 0; j < samples.length; j++) {
      const i = j + micAt - d;
      samples[j] += gains[slot] * (rendered[i] + 0.25 * rendered[i - 361] - 0.11 * rendered[i - 799]);
    }
  }
  for (let i = 0; i < samples.length; i++) samples[i] += rand() * noise;
  return pcm(samples);
}

function checkLags(arrivals, delays, tolerance) {
  assert.ok(arrivals.every(Boolean), 'missing slots: ' + JSON.stringify(arrivals));
  for (let slot = 1; slot < delays.length; slot++) {
    const measured = arrivals[slot].lagMs - arrivals[0].lagMs;
    assert.ok(Math.abs(measured - (delays[slot] - delays[0])) < tolerance, `slot ${slot}: measured ${measured} ms`);
  }
}

test('all playback filters preserve bass/mids, with the same linear phase, and assign sparse treble islands', () => {
  for (const rate of [44100,48000,96000]) for (const count of [2,3,4]) for (let slot = 0; slot < count; slot++) {
    const h = musicMarkerImpulse(rate, slot, count), half = Math.floor(h.length / 2);
    assert.ok(Math.abs(half / rate - 0.02) <= 0.5 / rate);
    const response = hz => h.reduce((sum, x, i) => sum + x * Math.cos(2 * Math.PI * hz * (i - half) / rate), 0);
    for (const hz of [40, 130, 750, 1800, 4400, 6200, 11300, 13300]) assert.ok(Math.abs(response(hz) - 1) < 0.0001, `passband ${hz} Hz`);
    for (let i = 0; i < 8; i++) {
      const wanted = i % count === slot ? 1 : 0;
      assert.ok(Math.abs(response(6620 + i * 510) - wanted) < 0.0002);
    }
    assert.ok(h.every((x, i) => h[2 * half - i] === x));
  }
});

test('four unequal speakers matched to one arbitrarily cropped reference through reflections and noise', () => {
  const delays = [78, 16, 174, 42], gains = [0.65, 0.25, 0.95, 0.14];
  const mic = mixed(delays, gains);
  checkLags(estimateMusicOffsets(ref, mic, 4), delays, 1);
});

test('an uncorrelated start to the acquisition can be discarded when two disjoint later sections agree', () => {
  const delays = [47, 112];
  const mic = mixed(delays, [0.7, 0.35]);
  const rand = random(719);
  for (let i = 0; i < 1.5 * rate; i++) mic.samples[i] = rand() * 0.1 - 0.05;
  checkLags(estimateMusicOffsets(ref, mic, 2), delays, 1);
});

test('a second capture sees the residual after compensation; 44.1 kHz microphone, 48 kHz reference', () => {
  const delays = [91, 92.5], mic = mixed(delays, [0.9, 0.25]);
  const samples = Float32Array.from({length: 44100 * 4}, (_, i) => {
    const t = i * rate / 44100, j = Math.floor(t);
    return mic.samples[j] + (t - j) * (mic.samples[j + 1] - mic.samples[j]);
  });
  checkLags(estimateMusicOffsets(ref, pcm(samples, 44100), 2), delays, 0.5);
});

test('a missing speaker is not reported at the lag of its much louder neighbor', () => {
  let diagnostic;
  const lags = estimateMusicOffsets(ref, mixed([14, 92, 48], [0.9, 0, 0.35], 0), 3, d => { diagnostic = d; });
  assert.ok(lags[0] && lags[2]); assert.equal(lags[1], null);
  assert.equal(diagnostic.slots[1].outcome, 'insufficient_bands');
  assert.equal(diagnostic.slots[0].outcome, 'matched');
  assert.equal(diagnostic.slots[0].windows.length, 2);
  assert.ok(diagnostic.slots[0].windows.every(w => w.accepted && w.lagMs !== null && w.runnerLagMs !== null));
  assert.ok(diagnostic.mic.rmsDbFS > -60 && diagnostic.mic.durationMs === 4000);
});

test('two matching windows resolve a strong competing reflection confined to one snippet', () => {
  const delays = [122, 54], mic = mixed(delays, [0.6, 0.4]);
  const echo = Math.round(0.09 * rate);
  for (let i = 2 * rate; i >= echo; i--) mic.samples[i] += 0.76 * mic.samples[i - echo];
  checkLags(estimateMusicOffsets(ref, mic, 2), delays, 1);
  // Two equally strong paths throughout both snippets are ambiguous.
  const tied = mixed(delays, [0.6, 0.4]);
  for (let i = tied.samples.length - 1; i >= echo; i--) tied.samples[i] += tied.samples[i - echo];
  assert.deepEqual(estimateMusicOffsets(ref, tied, 2), [null, null]);
});

test('sparse percussion outside the two former 650 ms windows still identifies both speakers', () => {
  const samples = Float32Array.from(song, (x, i) => {
    const t = (i - micAt) / rate;
    const attack = (t > 0.27 && t < 0.73) || (t > 3.15 && t < 3.58);
    return attack ? x : 0.14 * Math.sin(2 * Math.PI * 220 * i / rate);
  });
  const delays = [73, 121], reference = pcm(samples.slice(refAt, refAt + ref.samples.length));
  checkLags(estimateMusicOffsets(reference, mixed(delays, [0.9, 0.32], 0.001, samples), 2), delays, 1);
});

test('unrelated loud treble in the missing slot cannot stand in for that speaker', () => {
  const mic = mixed([44, 90], [0.6, 0], 0.001);
  for (let i = 0; i < mic.samples.length; i++) {
    mic.samples[i] += 0.12 * Math.sin(i * 2 * Math.PI * 7130 / rate) + 0.1 * Math.sin(i * 2 * Math.PI * 9170 / rate);
  }
  const arrivals = estimateMusicOffsets(ref, mic, 2);
  assert.ok(arrivals[0]); assert.equal(arrivals[1], null);
});

test('a repeated full-band drum loop cannot resolve which repetition each phone is playing', () => {
  const period = rate / 2;
  const loop = Float32Array.from({length: song.length}, (_, i) => song[rate + i % period]);
  const mic = mixed([10, 46], [0.75, 0.45], 0.0001, loop);
  assert.deepEqual(estimateMusicOffsets(pcm(loop.slice(refAt, refAt + ref.samples.length)), mic, 2), [null, null]);
});

test('silence, band-limited or repeating music and unrelated recordings give no reliable match', () => {
  const silent = pcm(new Float32Array(rate * 2));
  const tones = hz => pcm(Float32Array.from({length: rate * 3}, (_, i) => 0.1 * Math.sin(2 * Math.PI * hz * i / rate)));
  const bass = tones(330), treble = tones(6620);
  const rand = random(452), noise = pcm(Float32Array.from({length: rate * 3}, () => rand() * 0.1));
  for (const [r, m] of [[ref, silent], [bass, bass], [treble, treble], [ref, noise]])
    assert.deepEqual(estimateMusicOffsets(r, m, 2), [null, null]);
});
