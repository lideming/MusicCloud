import type { Span } from "../Lyrics/Lyrics";
import type { Frame } from "./Frame";

type Run = { text: string; ruby: string | null; x: number; width: number };
type Line = { runs: Run[]; center: number; bottom: number };
export type RubyLayout = {
  width: number;
  size: number;
  rubySize: number;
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
): RubyLayout {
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
    if (!ruby && last && !last.ruby) {
      last.text += text;
      last.width += w;
      last.x += w / 2;
    } else runs.push({ text, ruby, x: x + w / 2, width: w });
    x += w;
  }
  c.save();
  for (const { text, ruby } of spans) {
    if (ruby) add(text, ruby);
    else {
      const words = text.match(
        /[\u2e80-\u9fff\uff00-\uffef]|[^\s\u2e80-\u9fff\uff00-\uffef]+|\s+/gu,
      );
      for (const word of words || []) add(word, null);
    }
  }
  finish();
  c.restore();
  return { width, size, rubySize, lines, height };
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
) {
  const { size, rubySize } = layout;
  const c = f.ctx;
  c.save();
  c.textAlign = "center";
  c.textBaseline = "middle";
  c.fillStyle = color;
  for (const { runs, center, bottom } of layout.lines) {
    if (bottom > available) break;
    const y = top + center;
    c.font = `${weight} ${size}px Arial, sans-serif`;
    // maxWidth only compresses an indivisible group wider than the viewport.
    for (const run of runs) c.fillText(run.text, x + run.x, y, run.width);
    c.font = `${weight} ${rubySize}px Arial, sans-serif`;
    for (const run of runs) {
      if (run.ruby)
        c.fillText(
          run.ruby,
          x + run.x,
          y - (size + rubySize) / 2 - 2,
          run.width,
        );
    }
  }
  c.restore();
}
