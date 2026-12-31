const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const ts = require('typescript');
const source = readFileSync(require.resolve('../src/Player/Rhythm.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2020,
  },
});
const rhythm = {};
new Function('exports', outputText)(rhythm);

// For the kick fixtures compute the low bins of a Web Audio Blackman-windowed
// spectrum directly. Browser tests below exercise the real full-band analyser.
const bins = new Float32Array(1024).fill(-Infinity);
const basis = Array.from({ length: 7 }, (_, k) => {
  const table = new Float32Array(4096);
  for (let n = 0; n < 2048; n++) {
    const a = (2 * Math.PI * n) / 2048;
    const window = (0.42 - 0.5 * Math.cos(a) + 0.08 * Math.cos(2 * a)) / 2048;
    table[2 * n] = Math.cos(k * a) * window;
    table[2 * n + 1] = Math.sin(k * a) * window;
  }
  return table;
});
function bass(data) {
  for (let k = 1; k < basis.length; k++) {
    let re = 0,
      im = 0;
    const table = basis[k];
    for (let i = 0; i < 2048; i++) {
      re += data[i] * table[2 * i];
      im += data[i] * table[2 * i + 1];
    }
    bins[k] = 10 * Math.log10(re * re + im * im);
  }
  return bins;
}

// Non-aligned kick onsets, a rolling ~43 ms analyser window and jittering paint times.
for (const bpm of [180, 200, 220]) {
  for (const alternating of [false, true]) {
    test(`${bpm} BPM: ${alternating ? 'alternating' : 'equal'} kicks keep flowing outwards`, () => {
      const period = 60000 / bpm;
      const envelope = new rhythm.RhythmEnvelope(48000, 2048);
      const data = new Float32Array(2048);
      const peaks = Array(16).fill(0);
      const troughs = Array(16).fill(1);
      let lastPhase = 0;
      for (
        let frame = 0, t = 4.7;
        t < period * 16;
        t += 1000 / 60 + 4 * Math.sin(++frame)
      ) {
        for (let i = 0; i < data.length; i++) {
          const time = t - (data.length - i) / 48;
          const age = time % period;
          const amplitude =
            alternating && Math.floor(time / period) % 2 ? 0.16 : 0.5;
          data[i] =
            time < 0
              ? 0
              : amplitude *
                Math.sin((2 * Math.PI * 63 * age) / 1000) *
                Math.exp(-age / 50);
        }
        const { phase, pulse, ambient } = envelope.sample(bass(data), t);
        assert.ok(
          (1 + phase - lastPhase) % 1 < 0.1,
          'no inward or abrupt phase jump',
        );
        lastPhase = phase;
        const n = Math.floor(t / period);
        peaks[n] = Math.max(peaks[n], pulse);
        troughs[n] = Math.min(troughs[n], pulse);
        if (n > 1)
          assert.ok(ambient > 0.05, 'wave remains visible between kicks');
      }
      for (let n = 2; n < peaks.length; n++) {
        assert.ok(
          peaks[n] > troughs[n] + 0.15,
          `kick ${n} has a clear response`,
        );
        if (!(n % 2)) {
          const delta = peaks[n] - peaks[n + 1];
          assert.ok(
            alternating ? delta > 0.1 : Math.abs(delta) < 0.08,
            `peak contrast ${delta}`,
          );
        }
      }
    });
  }
}

test('frequency groups follow sample rate, stop at Nyquist and mix independently', () => {
  for (const rate of [16000, 44100, 48000, 96000]) {
    const fftSize = rate < 20000 ? 1024 : rate > 50000 ? 4096 : 2048;
    const frequencies = [63, 320, 1000, 3200, 7100];
    for (const group of [[0], [1], [2], [3], [4], [0, 2, 4]]) {
      const envelope = new rhythm.RhythmEnvelope(rate, fftSize);
      const db = new Float32Array(fftSize / 2).fill(-Infinity);
      for (const i of group)
        db[Math.round((frequencies[i] * fftSize) / rate)] = -22;
      let m;
      for (let t = 0; t < 700; t += 17) m = envelope.sample(db, t);
      m.bands.forEach((v, i) =>
        assert.ok(
          group.includes(i) ? v > 0.6 : v === 0,
          `${rate}Hz ${group}: ${m.bands}`,
        ),
      );
    }
  }
});

test('steady tone sustains a stable glow and silence fades it out', () => {
  const envelope = new rhythm.RhythmEnvelope(48000, 2048);
  const data = new Float32Array(2048);
  assert.equal(envelope.sample(bass(data), 0).pulse, 0);
  for (let t = 16; t <= 2000; t += 16) {
    for (let i = 0; i < data.length; i++)
      data[i] = 0.14 * Math.sin((2 * Math.PI * 60 * (t + i / 48)) / 1000);
    const visual = envelope.sample(bass(data), t);
    if (t > 1200) assert.ok(Math.abs(visual.pulse - visual.ambient) < 0.02);
  }
  data.fill(0);
  let last = 1;
  for (let t = 2016; t <= 4000; t += 16) {
    const { ambient } = envelope.sample(bass(data), t);
    if (t > 2050) assert.ok(ambient <= last);
    last = ambient;
  }
  assert.ok(last < 0.001);
});
