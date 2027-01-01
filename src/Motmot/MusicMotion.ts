import type { RhythmVisual } from "../Player/Rhythm";
import { type Box, Frame, colors as C, reducedMotion } from "./Frame";
import { playerCore as player } from "../Player/PlayerCore";
import { playerFX } from "../Player/PlayerFX";
import { rhythmEnabled } from "../Player/Rhythm";

import { paintCover, type Cover } from "./Flow";
import { motion } from "./Motion";

// Returns true when the overlay owns the art and the scene should leave its
// resting place empty. Non-playing library cards travel without decoration.
export function coverMotion(
  f: Frame,
  key: string | null,
  art: Cover["art"],
  x: number,
  y: number,
  size: number,
  radius: number,
  strength = 1,
  zoom = true,
) {
  if (strength > (f.lightSource?.strength ?? 0))
    f.lightSource = { x: x + size / 2, y: y + size / 2, strength };
  const hero = size > 180;
  const cover = {
    art,
    x,
    y,
    size,
    radius,
    strength,
    reach: Math.min(
      hero ? 18 : 12,
      size * (hero ? 0.05 : 0.1),
      x - 3,
      f.w - x - size - 3,
    ),
    zoom: zoom ? (hero ? 0.022 : 0.052) : 0,
  };
  const clip = f.clip;
  if (
    key &&
    (!clip ||
      key.startsWith("row:") ||
      (y >= clip.y && y + size <= clip.y + clip.h)) &&
    f.flow?.flight.place(key, cover)
  )
    return true;
  if (strength) {
    const color = f.flow?.ring ?? C.accent;
    f.effect((layer, m) => paintCover(layer, cover, m, color, false));
  }
  return false;
}

// The scene draws visible virtual rows before the bar. Split the feedback
// according to the visible part of this artwork, not the whole row's height.
export function rowCover(
  f: Frame,
  key: string,
  track: NonNullable<Cover["art"]>,
  x: number,
  y: number,
  size: number,
  radius: number,
) {
  if (player.track === track) {
    const clip = f.clip;
    const visible = clip
      ? Math.max(0, Math.min(clip.y + clip.h, y + size) - Math.max(clip.y, y)) /
        size
      : 1;
    if (visible > 0) {
      const strength = Math.min(1 - f.rowStrength, visible);
      f.addRowStrength(strength);
      if (coverMotion(f, key, track, x, y, size, radius, strength)) return;
    }
  }
  f.cover(track, x, y, size, radius);
}

type LyricCue = { time: number | null; text: string };

// An ordinary timestamp starts a sung line but doesn't specify its end. Leave
// room for reading it, and only use the tail of a long gap. Explicit breaks
// and the lead-in before the first line have the whole interval available.
export function lyricWave(
  f: Frame,
  x: number,
  cy: number,
  w: number,
  h: number,
  current?: LyricCue,
  next?: LyricCue,
) {
  if (
    !rhythmEnabled() ||
    reducedMotion.matches ||
    playerFX.isNativeAudioBypass ||
    playerFX.ctx?.state !== "running" ||
    !player.isPlaying ||
    !player.volume ||
    player.audio.muted
  )
    return false;
  const text = current?.text.trim() || "";
  const instrumental =
    !text ||
    /^[【[(（]?\s*(?:纯音乐(?:，?请欣赏)?|前奏|间奏|尾奏|instrumental|intro|interlude|outro)\s*[】\])）]?$/i.test(
      text,
    );
  const start = current?.time ?? 0;
  const end = next?.time ?? player.duration ?? Infinity;
  const from = instrumental ? start : start + 5;
  const time = player.currentTime;
  if (
    !instrumental &&
    (!current || current.time == null || current.time < 0 || end - from < 2)
  )
    return false;
  if (time < from || (next && time >= end)) return false;
  f.needWaveform = true;
  const color = f.flow?.ring ?? C.accent;
  f.effect(({ ctx: c }, visual) => {
    const data = visual.waveform;
    if (!data) return;
    const now = player.currentTime;
    const opacity = Math.max(
      0,
      Math.min(1, (now - from) / 0.36, next ? (end - now) / 0.68 : 1),
    );
    const count = Math.min(data.length, Math.ceil(w));
    c.beginPath();
    for (let i = 0; i < count; i++) {
      const progress = i / (count - 1);
      const sample = data[Math.floor(progress * (data.length - 1))];
      const y =
        cy - Math.tanh(sample * 7) * h * 0.47 * Math.sin(Math.PI * progress);
      if (i) c.lineTo(x + progress * w, y);
      else c.moveTo(x, y);
    }
    c.lineJoin = "round";
    c.lineWidth = 1.8;
    c.strokeStyle = color;
    c.globalAlpha = opacity * 0.86;
    c.stroke();
  });
  return true;
}

export function reflection(f: Frame, box: Box, radius: number) {
  const { x, y, w, h } = box,
    flow = f.flow;
  if (!flow || reducedMotion.matches || !rhythmEnabled()) return;
  f.effect((layer) => {
    const strength = flow.reflectedAt(x + Math.min(90, w / 2), y + h / 2);
    if (!strength) return;
    const c = layer.ctx;
    c.globalAlpha = strength * 0.105;
    layer.rect(x, y, w, h, radius, flow.ring);
    c.globalAlpha = strength * 0.34;
    layer.rect(
      x + radius,
      y + h - 3,
      Math.max(0, w - 2 * radius),
      2,
      1,
      flow.ring,
    );
  });
}

export function rowGlow(f: Frame, x: number, y: number, w: number, h: number) {
  const color = f.flow?.ring ?? C.accent;
  f.effect(({ ctx: c }, m) => {
    const energy = m.pulse * m.pulse;
    c.globalAlpha = energy * 0.75;
    c.strokeStyle = color;
    c.lineWidth = 1 + energy * 2;
    c.beginPath();
    c.roundRect(x + 1.5, y + 1.5, w - 3, h - 3, 12);
    c.stroke();
    // The reflected light hugs the bottom of the card, clear of the type.
    const g = c.createLinearGradient(x, 0, x + w, 0);
    g.addColorStop(0, "transparent");
    g.addColorStop(0.12 + 0.65 * m.phase, "#fff");
    g.addColorStop(1, "transparent");
    c.globalAlpha =
      Math.min(1, m.pulse + 0.6 * m.bands[4]) *
      Math.sin(Math.PI * m.phase) ** 2;
    c.fillStyle = g;
    c.fillRect(x + 12, y + h - 6, w - 24, 4);
  });
}

// Split the play triangle into two quadrilaterals. The join opens into the
// gap between the pause bars without ever drawing two overlapping icons.
export function playGlyph(
  f: Frame,
  x: number,
  y: number,
  size: number,
  playing: boolean,
  key: string,
) {
  const t = motion.to("transport:" + key, playing ? 1 : 0, undefined, 195);
  const mix = (a: number, b: number) => a + (b - a) * t;
  const c = f.ctx;
  c.save();
  c.translate(x, y);
  c.scale(size / 24, size / 24);
  c.fillStyle = "white";
  c.beginPath();
  const left = mix(-6, -7),
    right = mix(9, 7),
    inner = mix(1.5, -2),
    outer = mix(1.5, 2);
  c.moveTo(left, mix(-9, -8));
  c.lineTo(inner, mix(-4.5, -8));
  c.lineTo(inner, mix(4.5, 8));
  c.lineTo(left, mix(9, 8));
  c.closePath();
  c.moveTo(outer, mix(-4.5, -8));
  c.lineTo(right, -8 * t);
  c.lineTo(right, 8 * t);
  c.lineTo(outer, mix(4.5, 8));
  c.closePath();
  c.fill();
  c.restore();
}

export function playHalo(f: Frame, cx: number, cy: number, radius = 20) {
  f.effect((layer, m) => {
    const c = layer.ctx;
    c.globalAlpha = m.pulse * 0.78;
    c.strokeStyle = f.flow?.ring ?? C.accent;
    c.lineWidth = 2 + m.pulse * 7;
    c.beginPath();
    c.arc(cx, cy, radius + 1 + m.pulse * 3, 0, Math.PI * 2);
    c.stroke();
    c.globalAlpha = m.pulse ** 2 * 0.32;
    c.lineWidth = 7;
    c.beginPath();
    c.arc(cx, cy, radius + 4 + m.pulse * 5, 0, Math.PI * 2);
    c.stroke();
  });
}

// Low to high from left to right. Four-bar rows combine the top two ranges.
// Draw the idle shape on the scene too, for disabled effects and open menus.
export function meter(
  f: Frame,
  cx: number,
  cy: number,
  kind: "logo" | "row" | "badge",
) {
  const logo = kind === "logo",
    badge = kind === "badge";
  const heights = logo ? [10, 19, 24, 14, 8] : [9, 17, 12, 7];
  const step = logo ? 4.7 : badge ? 3 : 4;
  function draw(layer: Frame, m?: RhythmVisual) {
    if (logo && m) layer.rect(cx - 13, cy - 15, 26, 30, 6, C.accent);
    else if (badge) layer.rect(cx - 9, cy - 9, 18, 18, 6, C.accent);
    else if (m) layer.rect(cx - 9, cy - 12, 18, 24, 0, C.tint);
    heights.forEach((h, i) => {
      const level = m
        ? !logo && i === 3
          ? Math.max(m.bands[3], m.bands[4])
          : m.bands[i]
        : 0;
      const amplitude = m ? 0.35 + 1.4 * level : 1;
      const height =
        Math.min(logo ? 28 : 22, h * amplitude) * (badge ? 0.63 : 1);
      const x = cx + (i - (heights.length - 1) / 2) * step;
      const width = badge ? 2 : logo ? 2.8 : 2.5;
      layer.rect(
        x - width / 2,
        cy - height / 2,
        width,
        height,
        width / 2,
        logo || badge ? "white" : C.accent,
      );
    });
  }
  draw(f);
  f.effect(draw);
}
