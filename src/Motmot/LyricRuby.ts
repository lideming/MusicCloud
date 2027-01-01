import type { Span } from "../Lyrics/Lyrics";
import type { Frame } from "./Frame";
import { setCanvasLang } from "./Locale";

type Segment = { start: number; end?: number; width: number };
type Run = {
  text: string;
  ruby: string | null;
  x: number;
  width: number;
  segment?: Segment;
  advance: number;
};
export type Sweep = { time: number; next?: number; pending: string };
type Line = { runs: Run[]; center: number; bottom: number };
export type RubyLayout = {
  language: string;
  width: number;
  size: number;
  rubySize: number;
  lastStamp?: number;
  lines: Line[];
  height: number;
};

// Break ordinary text between CJK characters or words, but keep each base and
// reading together. Measure at the active weight so highlighting never reflows.
export function layoutRuby(
  c: CanvasRenderingContext2D,
  spans: readonly Span[],
  width: number,
  size: number,
  lineHeight: number,
  language: string,
  timed = false,
): RubyLayout {
  let segment: Segment | undefined;
  const rubySize = Math.max(9, Math.round(size * 0.52));
  const lines: Line[] = [];
  let height = 0;
  let runs: Run[] = [];
  let x = 0;
  function finish() {
    if (!runs.length) return;
    const above = runs.some((run) => run.ruby) ? rubySize + 1 : 0;
    const center = height + above + lineHeight / 2;
    height += above + lineHeight;
    lines.push({ runs, center, bottom: height });
    runs = [];
    x = 0;
  }
  function add(text: string, ruby: string | null) {
    c.font = `700 ${size}px Arial, sans-serif`;
    let w = c.measureText(text).width;
    if (ruby) {
      c.font = `700 ${rubySize}px Arial, sans-serif`;
      w = Math.max(w, c.measureText(ruby).width + 2);
    } else if (w > width && Array.from(text).length > 1) {
      for (const ch of text) add(ch, null);
      return;
    }
    if (x + w > width) finish();
    if (!x && !ruby && !text.trim()) return;
    w = Math.min(w, width);
    // Only break text for measurement; paint adjacent plain text as one run.
    const last = runs[runs.length - 1];
    if (!ruby && last && !last.ruby && last.segment === segment) {
      last.text += text;
      last.width += w;
      last.x += w / 2;
    } else
      runs.push({
        text,
        ruby,
        x: x + w / 2,
        width: w,
        segment,
        advance: segment?.width ?? 0,
      });
    if (segment) segment.width += w;
    x += w;
  }
  c.save();
  setCanvasLang(c, language);
  for (const { text, ruby, timeStamp } of spans) {
    // One explicit timestamp can cover plain text, several ruby pairs and
    // multiple wrapped lines. Keep one continuous advance across that group.
    if (timed && timeStamp && timeStamp.time >= 0) {
      if (segment) segment.end = timeStamp.time;
      segment = { start: timeStamp.time, width: 0 };
    }
    if (ruby) add(text, ruby);
    else {
      const words = text.match(
        /[\u2e80-\u9fff\uff00-\uffef][、。，？！：；）]?|[^\s\u2e80-\u9fff\uff00-\uffef]+|\s+/gu,
      );
      for (const word of words || []) add(word, null);
    }
  }
  finish();
  c.restore();
  return {
    language,
    width,
    size,
    rubySize,
    lines,
    height,
    lastStamp: segment?.start,
  };
}

// The preview may have room for only part of a lyric. Never draw a reading
// without its base, or let the last line run into the waveform below it.
export function drawRuby(
  f: Frame,
  layout: RubyLayout,
  x: number,
  top: number,
  color: string,
  weight: number,
  available = Infinity,
  sweep?: Sweep,
) {
  const { size, rubySize } = layout;
  const c = f.ctx;
  c.save();
  setCanvasLang(c, layout.language);
  c.textAlign = "center";
  c.textBaseline = "middle";
  c.fillStyle = color;
  for (const { runs, center, bottom } of layout.lines) {
    if (bottom > available) break;
    const y = top + center;
    c.font = `${weight} ${size}px Arial, sans-serif`;
    for (const run of runs) {
      const cx = x + run.x;
      if (sweep) c.fillStyle = segmentColor(c, run, cx, color, sweep);
      c.fillText(run.text, cx, y, run.width);
      if (run.ruby) {
        c.font = `${weight} ${rubySize}px Arial, sans-serif`;
        c.fillText(run.ruby, cx, y - (size + rubySize) / 2 - 2, run.width);
        c.font = `${weight} ${size}px Arial, sans-serif`;
      }
    }
  }
  c.restore();
}

function segmentColor(
  c: CanvasRenderingContext2D,
  run: Run,
  cx: number,
  color: string,
  { time, next, pending }: Sweep,
) {
  const s = run.segment;
  if (!s) return color;
  if (time < s.start) return pending;
  const end = s.end ?? next;
  // A final, open-ended segment has an onset but no reliable duration.
  if (end == null || time >= end) return color;
  const advance = (s.width * (time - s.start)) / (end - s.start) - run.advance;
  if (advance <= 0) return pending;
  if (advance >= run.width) return color;
  const edge = cx - run.width / 2 + advance;
  const gradient = c.createLinearGradient(edge - 4, 0, edge + 4, 0);
  gradient.addColorStop(0, color);
  gradient.addColorStop(1, pending);
  return gradient;
}
