import { api } from '../API/Api';
import { user } from '../API/User';
import { router } from '../Infra/Router';
import { parse as parseLrc, Span } from '../Lyrics/Lyrics';
import { drawRuby, layoutRuby, RubyLayout } from './LyricRuby';
import {
  playerCore as player,
  playingLoopModes,
  PlayingLoopMode,
} from '../Player/PlayerCore';
import { resetRhythm } from '../Player/Rhythm';
import {
  coverMotion,
  meter,
  playHalo,
  playGlyph,
  rowGlow,
  rowCover,
  lyricWave,
} from './MusicMotion';
import { trackProgress } from './TrackProgress';
import { Carousel } from './Carousel';
import { motion } from './Motion';
import { Track } from '../Track/Track';
import type { TrackList } from '../Track/TrackList';
import { lang, tr } from './Locale';
import { activateTrack, openTrackMenu } from './TrackActions';
import { regions } from './Inspector';
import {
  Box,
  Frame,
  Page,
  colors as C,
  clock,
  nav,
  path,
  refresh,
  scrollTo,
} from './Frame';

const ICON = {
  back: 'M15 5L8 12L15 19',
  play: 'M8 5L19 12L8 19Z',
  pause: 'M6.5 5H10V19H6.5ZM14 5H17.5V19H14Z',
  prev: 'M5 5H7.5V19H5ZM19 5L8.5 12L19 19Z',
  next: 'M19 5H16.5V19H19ZM5 5L15.5 12L5 19Z',
  queue: 'M4 6H20M4 12H13M4 18H10M16 12L21 16.5L16 21Z',
  lyrics: 'M4 5H20V17H11L6 21V17H4ZM8 9H16M8 13H13',
  details: 'M12 3A9 9 0 1 0 12 21A9 9 0 1 0 12 3M12 11V16M12 7.5V8.2',
  music:
    'M9 18V5L20 3V16M9 18A3 3 0 1 1 3 18A3 3 0 1 1 9 18M20 16A3 3 0 1 1 14 16A3 3 0 1 1 20 16',
  volume:
    'M3 9.5H7L11 6V18L7 14.5H3ZM15.5 9.5Q18 12 15.5 14.5M18.5 6.5Q23 12 18.5 17.5',
  mute: 'M3 9.5H7L11 6V18L7 14.5H3ZM15.5 9.5L20.5 14.5M20.5 9.5L15.5 14.5',
  modeSeq: 'M3 7H16M13 4L16 7L13 10M21 17H8M11 14L8 17L11 20',
  modeLoop:
    'M4 12V9A3 3 0 0 1 7 6H19M16 3L19 6L16 9M20 12V15A3 3 0 0 1 17 18H5M8 21L5 18L8 15',
  modeShuffle: 'M16 3H21V8M4 20L21 3M21 16V21H16M15 15L21 21M4 4L9 9',
  modeOne:
    'M4 12V9A3 3 0 0 1 7 6H19M16 3L19 6L16 9M20 12V15A3 3 0 0 1 17 18H5M8 21L5 18L8 15M10.5 10.5L12.5 9.5V14.5M10.8 14.5H14.2',
};

const LOOP_ICON: Record<PlayingLoopMode, string> = {
  'list-seq': ICON.modeSeq,
  'list-loop': ICON.modeLoop,
  'list-shuffle': ICON.modeShuffle,
  'track-loop': ICON.modeOne,
};

function loopShort(mode: PlayingLoopMode): string {
  switch (mode) {
    case 'list-seq':
      return tr('顺序', 'Seq', '順番');
    case 'list-shuffle':
      return tr('随机', 'Shuffle', 'ランダム');
    case 'track-loop':
      return tr('单曲', 'One', '1曲');
    default:
      return tr('循环', 'Loop', 'ループ');
  }
}

const PROG_H = 48;
const SEC_H = 38;
const FETCH_PREVIEW = 34;

function clamp(v: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, v));
}

let sessionEpoch = 0;
type LyricLine = {
  time: number;
  text: string;
  translation: string;
  language?: string;
  translationLang?: string;
  annotated?: Span[];
  ruby?: RubyLayout;
};
type LyricState = {
  status: 'loading' | 'ready' | 'error';
  lines: LyricLine[];
  timed: boolean;
  raw?: string;
};
const lyricCache = new Map<number, LyricState>();

function parseLyrics(raw: string): { lines: LyricLine[]; timed: boolean } {
  const parsed = parseLrc(raw);
  const lines: LyricLine[] = [];
  let timed = false;
  for (const line of parsed.lines) {
    if (!line.spans?.length) continue;
    const text = line.spans
      .map((s) => s.text)
      .join('')
      .trim();
    const translation = (line.translation || '').trim();
    if (!text && !translation) continue;
    const time =
      typeof line.startTime === 'number' && line.startTime >= 0
        ? line.startTime
        : -1;
    if (time >= 0) timed = true;
    lines.push({
      time,
      text: text || translation,
      translation: text ? translation : '',
      language: text ? parsed.lang : parsed.translationLang || parsed.lang,
      translationLang: parsed.translationLang || parsed.lang,
      annotated: line.spans.some((s) => s.ruby) ? line.spans : undefined,
    });
  }
  return { lines, timed };
}

function ensureLyrics(track: Track | null): LyricState | null {
  if (!track) return null;
  const raw = track.lyrics;
  const cached = lyricCache.get(track.id);
  if (typeof raw === 'string') {
    if (cached && cached.raw === raw) return cached;
    try {
      const parsed = parseLyrics(raw);
      const state: LyricState = { status: 'ready', ...parsed, raw };
      lyricCache.set(track.id, state);
      return state;
    } catch {
      const state: LyricState = {
        status: 'error',
        lines: [],
        timed: false,
        raw,
      };
      lyricCache.set(track.id, state);
      return state;
    }
  }
  if (cached) return cached;
  const state: LyricState = { status: 'loading', lines: [], timed: false };
  lyricCache.set(track.id, state);
  const epoch = sessionEpoch;
  let request: Promise<string>;
  try {
    request = track.getLyrics();
  } catch {
    lyricCache.set(track.id, { status: 'error', lines: [], timed: false });
    return lyricCache.get(track.id)!;
  }
  request
    .then((rawLyrics) => {
      if (epoch !== sessionEpoch) return;
      if (lyricCache.get(track.id) !== state) return;
      try {
        const actual =
          typeof rawLyrics === 'string' ? rawLyrics : track.lyrics || '';
        const parsed = parseLyrics(actual);
        lyricCache.set(track.id, { status: 'ready', ...parsed, raw: actual });
      } catch {
        lyricCache.set(track.id, { status: 'error', lines: [], timed: false });
      }
      refresh();
    })
    .catch(() => {
      if (epoch !== sessionEpoch) return;
      if (lyricCache.get(track.id) !== state) return;
      lyricCache.set(track.id, { status: 'error', lines: [], timed: false });
      refresh();
    });
  return state;
}

function lyricIndex(state: LyricState, time: number): number {
  if (state.status !== 'ready' || !state.timed) return -1;
  let index = -1;
  for (let i = 0; i < state.lines.length; i++) {
    const t = state.lines[i].time;
    if (t >= 0 && t <= time + 0.12) index = i;
  }
  return index;
}

type QueueModel = { list: TrackList | null; tracks: Track[]; index: number };

let lastQueueIndex = 0;
function queueView(): QueueModel {
  const current = player.track;
  if (!current) return { list: null, tracks: [], index: -1 };
  const list = current._bind?.list ?? null;
  if (!list) return { list: null, tracks: [current], index: 0 };
  let tracks = list.tracks;
  if (
    player.loopMode === 'list-shuffle' &&
    list.tracksSuffled &&
    list.tracksSuffled.length
  ) {
    tracks = list.tracksSuffled;
  }
  // Normal lists keep a binding position. Reuse the last verified position
  // in a shuffled order instead of searching the full queue on every scroll.
  let index = current._bind?.position ?? -1;
  if (tracks[index] !== current) index = lastQueueIndex;
  if (tracks[index] !== current)
    index = tracks.findIndex((x) => x === current || x.id === current.id);
  lastQueueIndex = index;
  if (index < 0) {
    tracks = [current];
    index = 0;
  }
  return { list, tracks, index };
}

function upcomingTracks(q: QueueModel, count: number): Track[] {
  const { list, tracks, index } = q;
  if (!player.track || !list || index < 0 || index >= tracks.length) return [];
  if (player.loopMode === 'track-loop') return [];
  const out: Track[] = [];
  for (let step = 1; step <= count; step++) {
    let j = index + step;
    if (j >= tracks.length) {
      if (player.loopMode !== 'list-loop' && player.loopMode !== 'list-shuffle')
        break;
      if (tracks.length <= 1) break;
      j %= tracks.length;
      if (j === index) break;
    }
    const tr = tracks[j];
    if (tr) out.push(tr);
  }
  return out;
}

function playToggle() {
  if (!player.track) return;
  if (player.isPlaying) player.pause();
  else player.play();
}

function goBack() {
  if (router.currentIdx > 1) window.history.back();
  else nav('home');
}

function cycleLoopMode() {
  const index = playingLoopModes.indexOf(player.loopMode);
  player.loopMode = playingLoopModes[(index + 1) % playingLoopModes.length];
}

function isFull(f: Frame, b: Box) {
  return b.x <= 2 && b.y <= 2 && b.w >= f.w - 4 && b.h >= f.h - 4;
}

function textWidth(f: Frame, text: string, size: number, weight: number) {
  const c = f.ctx;
  c.save();
  c.font = `${weight} ${size}px Arial, sans-serif`;
  const w = c.measureText(text).width;
  c.restore();
  return w;
}

function unknownSong() {
  return tr('未知歌曲', 'Unknown track', '不明な曲');
}
function unknownArtist() {
  return tr('未知艺人', 'Unknown artist', '不明なアーティスト');
}
function restoringLabel() {
  return tr('正在恢复队列…', 'Restoring queue…', 'キューを復元中…');
}
function singlePlayLabel() {
  if (user.restoringQueue) return restoringLabel();
  return tr('单曲播放', 'Single track', '単曲再生');
}
function playlistMeta(name: string) {
  return `${tr('歌单', 'Playlist', 'プレイリスト')} · ${name}`;
}
function albumMeta(name: string) {
  return `${tr('专辑', 'Album', 'アルバム')} · ${name}`;
}

function softCard(
  f: Frame,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  fill = C.paper,
  border = 'rgba(232,230,223,0.95)',
  shadowAlpha = 0.075,
) {
  const c = f.ctx;
  if (shadowAlpha > 0) {
    c.save();
    c.shadowColor = `rgba(62,42,22,${shadowAlpha})`;
    c.shadowBlur = 26;
    c.shadowOffsetY = 10;
    f.rect(x, y, w, h, r, fill);
    c.restore();
  } else {
    f.rect(x, y, w, h, r, fill);
  }
  if (border) {
    c.save();
    c.strokeStyle = border;
    c.lineWidth = 1;
    c.beginPath();
    c.roundRect(x + 0.5, y + 0.5, w - 1, h - 1, r);
    c.stroke();
    c.restore();
  }
}

type CircleOpts = {
  bg?: string;
  hoverBg?: string;
  iconColor?: string;
  iconSize?: number;
  fillIcon?: boolean;
  disabled?: boolean;
  action?: () => unknown;
  shadow?: string;
};

function circleControl(
  f: Frame,
  cx: number,
  cy: number,
  d: number,
  icon: string,
  opts: CircleOpts,
) {
  regions?.add(
    icon === ICON.prev
      ? 'Previous track'
      : icon === ICON.next
        ? 'Next track'
        : icon === ICON.queue
          ? 'Show queue'
          : 'Play/pause',
    cx - d / 2,
    cy - d / 2,
    d,
    d,
  );
  const enabled = !opts.disabled && !!opts.action;
  const hover = enabled
    ? f.hit(cx - d / 2, cy - d / 2, d, d, opts.action!)
    : false;
  const c = f.ctx;
  const pressed = enabled && f.pressed(cx, cy, d / 2);
  if (pressed) d *= 0.92;
  const bg = hover ? opts.hoverBg || opts.bg : opts.bg;
  if (opts.shadow) {
    c.save();
    c.shadowColor = opts.shadow;
    c.shadowBlur = d * 0.36;
    c.shadowOffsetY = d * 0.12;
    f.rect(cx - d / 2, cy - d / 2, d, d, d / 2, bg || opts.bg || C.accent);
    c.restore();
  }
  if (bg) f.rect(cx - d / 2, cy - d / 2, d, d, d / 2, bg);
  const size = opts.iconSize ? opts.iconSize * (pressed ? 0.92 : 1) : d * 0.44;
  const color = opts.disabled ? C.faint : opts.iconColor || C.ink;
  if (icon === ICON.play || icon === ICON.pause)
    playGlyph(f, cx, cy, size, icon === ICON.pause, 'main');
  else f.icon(icon, cx, cy, size, color, !!opts.fillIcon);
  return hover;
}

function drawModePill(
  f: Frame,
  x: number,
  cy: number,
  w: number,
  h: number,
  compact: boolean,
) {
  const mode = player.loopMode;
  const icon = LOOP_ICON[mode] || LOOP_ICON['list-loop'];
  const short = loopShort(mode);
  regions?.add('Playback mode', x, cy - h / 2, w, h);
  const hover = f.hit(x, cy - h / 2, w, h, cycleLoopMode);
  f.rect(
    x,
    cy - h / 2,
    w,
    h,
    h / 2,
    hover ? '#f0ebe2' : 'rgba(255,255,255,0.78)',
  );
  const c = f.ctx;
  c.save();
  c.strokeStyle = 'rgba(220,216,206,0.95)';
  c.lineWidth = 1;
  c.beginPath();
  c.roundRect(x + 0.5, cy - h / 2 + 0.5, w - 1, h - 1, (h - 1) / 2);
  c.stroke();
  c.restore();
  let fs = compact ? 11 : 12;
  let iconSize = compact ? 14 : 16;
  const innerW = w - 10;
  let tw = textWidth(f, short, fs, 600);
  if (iconSize + 4 + tw > innerW) {
    const scale = innerW / (iconSize + 4 + tw);
    iconSize = Math.max(10, iconSize * scale);
    fs = Math.max(9, fs * scale);
    tw = textWidth(f, short, fs, 600);
  }
  const total = iconSize + 4 + tw;
  const start = x + (w - total) / 2;
  const modeIndex = playingLoopModes.indexOf(mode);
  const turn = Math.tanh(
    modeIndex - motion.to('transport:mode', modeIndex, undefined, 285),
  );
  c.save();
  c.translate(start + iconSize / 2, cy);
  c.rotate(turn * 1.25);
  f.icon(icon, 0, 0, iconSize * (1 + Math.abs(turn) * 0.26), C.accent);
  c.restore();
  f.text(short, start + iconSize + 4, cy + 0.5, fs, C.ink, 600, w - 6, 'left');
}

function textButton(
  f: Frame,
  x: number,
  y: number,
  w: number,
  h: number,
  label: string,
  action: () => unknown,
  opts: { solid?: boolean; disabled?: boolean } = {},
) {
  const enabled = !opts.disabled;
  const hover = enabled ? f.hit(x, y, w, h, action) : false;
  const c = f.ctx;
  const r = Math.min(12, h * 0.32);
  if (opts.solid) {
    if (enabled) {
      c.save();
      c.shadowColor = 'rgba(201,71,38,0.24)';
      c.shadowBlur = 12;
      c.shadowOffsetY = 4;
      f.rect(x, y, w, h, r, hover ? '#b23d20' : C.accent);
      c.restore();
    } else {
      f.rect(x, y, w, h, r, 'rgba(201,71,38,0.42)');
    }
  } else {
    f.rect(x, y, w, h, r, hover ? C.soft : 'rgba(255,255,255,0.88)');
    c.save();
    c.strokeStyle = 'rgba(220,216,206,0.95)';
    c.lineWidth = 1;
    c.beginPath();
    c.roundRect(x + 0.5, y + 0.5, w - 1, h - 1, r);
    c.stroke();
    c.restore();
  }
  const fs = Math.max(12, Math.min(14, h * 0.38));
  const color = opts.solid ? '#ffffff' : enabled ? C.ink : C.faint;
  f.text(
    label,
    x + w / 2,
    y + h / 2 + 0.5,
    fs,
    color,
    opts.solid ? 600 : 500,
    w - 8,
    'center',
  );
}

type TransportCfg = {
  cy: number;
  playCx: number;
  playD: number;
  sideD: number;
  gapT: number;
  compact: boolean;
  modeX: number;
  modeW: number;
  modeH: number;
  queueCx: number;
  queueD: number;
};

function drawTransport(f: Frame, cfg: TransportCfg) {
  const { cy, playCx, playD, sideD, gapT, compact, queueCx, queueD } = cfg;
  drawModePill(f, cfg.modeX, cy, cfg.modeW, cfg.modeH, compact);

  const prevCx = playCx - playD / 2 - gapT - sideD / 2;
  const nextCx = playCx + playD / 2 + gapT + sideD / 2;
  const prevTrack = player.track ? player.getNextTrack(-1) : null;
  const nextTrack = player.track ? player.getNextTrack(1) : null;
  const sideIcon = sideD * 0.52;

  circleControl(f, prevCx, cy, sideD, ICON.prev, {
    hoverBg: C.soft,
    fillIcon: true,
    iconSize: sideIcon,
    disabled: !prevTrack,
    action: prevTrack ? () => player.prev() : undefined,
  });
  const playing = player.isPlaying;
  playHalo(f, playCx, cy, playD / 2);
  circleControl(f, playCx, cy, playD, playing ? ICON.pause : ICON.play, {
    bg: C.accent,
    hoverBg: '#b23d20',
    iconColor: '#ffffff',
    fillIcon: true,
    iconSize: playD * 0.44,
    shadow: 'rgba(201,71,38,0.30)',
    action: playToggle,
  });
  circleControl(f, nextCx, cy, sideD, ICON.next, {
    hoverBg: C.soft,
    fillIcon: true,
    iconSize: sideIcon,
    disabled: !nextTrack,
    action: nextTrack ? () => player.next() : undefined,
  });
  circleControl(f, queueCx, cy, queueD, ICON.queue, {
    hoverBg: C.soft,
    iconSize: queueD * 0.5,
    action: () => nav('queue'),
  });
}

function drawProgress(
  f: Frame,
  x: number,
  y: number,
  w: number,
  t: Track | null,
) {
  const rawDuration = player.duration || 0;
  const dur = isFinite(rawDuration) && rawDuration > 0 ? rawDuration : 0;
  let time = player.currentTime || 0;
  if (!isFinite(time) || time < 0) time = 0;
  if (dur && time > dur) time = dur;
  trackProgress(f, 'np:seek', x, y, w, time, dur);
  const ty = y + 30 + 4 + 7;
  f.text(clock(time), x, ty, 11, C.muted, 500, w * 0.4, 'left');
  f.text(
    dur > 0 ? clock(dur) : '–:––',
    x + w,
    ty,
    11,
    C.muted,
    500,
    w * 0.4,
    'right',
  );
  void t;
  return PROG_H;
}

function drawSecondary(
  f: Frame,
  x: number,
  y: number,
  w: number,
  compact: boolean,
  t: Track,
) {
  const btnW = compact ? 56 : 68;
  const btnGap = compact ? 6 : 8;
  const btnH = 36;
  const detailsX = x + w - btnW;
  const lyricsX = detailsX - btnGap - btnW;
  const sliderX = x + 24;
  const volW = Math.max(34, lyricsX - 6 - sliderX);
  const vol = clamp(player.volume, 0, 1);
  f.icon(vol <= 0.001 ? ICON.mute : ICON.volume, x + 9, y + 19, 18, C.muted);
  f.slider(
    'np:volume',
    sliderX,
    y + 4,
    volW,
    vol,
    1,
    (v) => {
      player.volume = Math.round(clamp(v, 0, 1) * 100) / 100;
    },
    0.01,
  );
  textButton(f, lyricsX, y, btnW, btnH, tr('歌词', 'Lyrics', '歌詞'), () =>
    nav('lyrics'),
  );
  textButton(
    f,
    detailsX,
    y,
    btnW,
    btnH,
    tr('详情', 'Details', '詳細'),
    () => nav('details', t.id),
    {
      disabled: !t,
    },
  );
}

function drawCoverHero(
  f: Frame,
  t: Track,
  x: number,
  y: number,
  size: number,
  r: number,
  onPlay: () => unknown,
) {
  const c = f.ctx;
  const isVideo = t.type === 'video';
  const hover = f.hit(x, y, size, size, onPlay);
  if (
    coverMotion(
      f,
      isVideo ? null : `song:${t.id}`,
      t,
      x,
      y,
      size,
      r,
      1,
      !hover && !isVideo,
    )
  )
    return;
  c.save();
  c.shadowColor = 'rgba(58,36,16,0.22)';
  c.shadowBlur = clamp(size * 0.11, 18, 44);
  c.shadowOffsetY = clamp(size * 0.045, 8, 18);
  f.rect(x, y, size, size, r, C.paper);
  c.restore();

  let videoReady = false;
  if (isVideo) {
    c.save();
    c.beginPath();
    c.roundRect(x, y, size, size, r);
    c.clip();
    c.fillStyle = '#171614';
    c.fillRect(x, y, size, size);
    f.cover(t, x, y, size, 0);
    c.fillStyle = 'rgba(22,19,16,0.54)';
    c.fillRect(x, y, size, size);
    const video = player.audio as HTMLVideoElement | undefined;
    if (video && video.readyState >= 2 && video.videoWidth > 0) {
      try {
        const scale = Math.min(
          size / video.videoWidth,
          size / video.videoHeight,
        );
        const dw = video.videoWidth * scale;
        const dh = video.videoHeight * scale;
        c.drawImage(video, x + (size - dw) / 2, y + (size - dh) / 2, dw, dh);
        videoReady = true;
      } catch {
        videoReady = false;
      }
    }
    if (!videoReady) {
      const d = clamp(size * 0.2, 44, 72);
      f.rect(
        x + size / 2 - d / 2,
        y + size / 2 - d / 2,
        d,
        d,
        d / 2,
        'rgba(255,255,255,0.2)',
      );
      f.icon(
        ICON.play,
        x + size / 2 - d * 0.06,
        y + size / 2,
        d * 0.42,
        '#ffffff',
        true,
      );
    }
    c.restore();
    f.rect(x + 12, y + 12, 46, 24, 12, 'rgba(20,20,18,0.62)');
    f.text(
      tr('视频', 'Video', '動画'),
      x + 35,
      y + 25,
      11,
      '#ffffff',
      600,
      36,
      'center',
    );
  } else {
    f.cover(t, x, y, size, r);
  }

  c.save();
  c.strokeStyle = 'rgba(255,255,255,0.55)';
  c.lineWidth = 1;
  c.beginPath();
  c.roundRect(x + 0.5, y + 0.5, size - 1, size - 1, r);
  c.stroke();
  c.restore();

  if (hover) {
    c.save();
    c.beginPath();
    c.roundRect(x, y, size, size, r);
    c.clip();
    f.rect(x, y, size, size, 0, 'rgba(20,19,17,0.16)');
    c.restore();
    const d = clamp(size * 0.22, 48, 76);
    f.rect(
      x + size / 2 - d / 2,
      y + size / 2 - d / 2,
      d,
      d,
      d / 2,
      'rgba(255,255,255,0.90)',
    );
    const playing = player.isPlaying;
    f.icon(
      playing ? ICON.pause : ICON.play,
      x + size / 2 + (playing ? 0 : -d * 0.42 * 0.06),
      y + size / 2,
      d * 0.42,
      C.ink,
      true,
    );
  }
}

function drawLyricsCard(
  f: Frame,
  x: number,
  y: number,
  w: number,
  h: number,
  t: Track,
) {
  const state = ensureLyrics(t);
  const time = player.currentTime || 0;
  const retry = !state || state.status === 'error';
  const hover = f.hit(x, y, w, h, () => {
    if (retry) {
      lyricCache.delete(t.id);
      ensureLyrics(t);
      refresh();
    } else {
      nav('lyrics');
    }
  });
  softCard(
    f,
    x,
    y,
    w,
    h,
    22,
    hover ? '#fffefc' : C.paper,
    'rgba(232,230,223,0.95)',
    0.075,
  );
  const pad = 22;
  const top = y + 26;
  f.icon(ICON.lyrics, x + pad + 9, top, 18, C.accent);
  f.text(
    tr('歌词', 'Lyrics', '歌詞'),
    x + pad + 24,
    top,
    15,
    C.ink,
    700,
    w - pad * 2 - 106,
  );
  f.text(
    retry
      ? tr('点击重试', 'Tap to retry', 'タップして再試行')
      : tr('查看全文', 'View all', 'すべて表示'),
    x + w - pad,
    top,
    12,
    C.accent,
    500,
    96,
    'right',
  );

  const bodyTop = y + 52;
  const bodyBottom = y + h - 18;
  const maxW = w - pad * 2;
  if (!state || state.status === 'loading') {
    f.text(
      tr('正在加载歌词…', 'Loading lyrics…', '歌詞を読み込み中…'),
      x + pad,
      bodyTop + 12,
      14,
      C.muted,
      400,
      maxW,
    );
    return;
  }
  if (state.status === 'error') {
    f.text(
      tr('歌词加载失败', 'Failed to load lyrics', '歌詞を読み込めませんでした'),
      x + pad,
      bodyTop + 12,
      15,
      C.ink,
      500,
      maxW,
    );
    f.text(
      tr(
        '点击卡片重试，或前往歌词页查看',
        'Tap the card to retry, or open the lyrics page',
        'カードをタップして再試行、または歌詞ページで確認してください',
      ),
      x + pad,
      bodyTop + 36,
      12,
      C.muted,
      400,
      maxW,
    );
    return;
  }
  if (!state.lines.length) {
    if (bodyBottom - bodyTop > 80)
      lyricWave(
        f,
        x + pad,
        (bodyBottom + bodyTop + 54) / 2,
        maxW,
        Math.min(66, bodyBottom - bodyTop - 62),
      );
    f.text(
      tr('暂无歌词', 'No lyrics yet', '歌詞はありません'),
      x + pad,
      bodyTop + 12,
      15,
      C.muted,
      400,
      maxW,
    );
    f.text(
      tr(
        '这首歌还没有歌词',
        'This song has no lyrics yet',
        'この曲にはまだ歌詞がありません',
      ),
      x + pad,
      bodyTop + 36,
      12,
      C.faint,
      400,
      maxW,
    );
    return;
  }
  const cur = lyricIndex(state, time);
  let start = Math.max(0, cur - 1);
  const wave =
    bodyBottom - bodyTop > 78 &&
    lyricWave(
      f,
      x + pad,
      bodyBottom - 17,
      maxW,
      34,
      state.lines[state.timed ? cur : 0],
      state.timed ? state.lines[cur + 1] : undefined,
    );
  const textBottom = wave ? bodyBottom - 38 : bodyBottom;
  const { lines } = state;
  function rubyFor(index: number) {
    const line = lines[index];
    if (!line.annotated) return;
    const size = index === cur ? 18 : 14;
    const language = line.language || lang();
    if (
      line.ruby?.width !== maxW ||
      line.ruby.size !== size ||
      line.ruby.language !== language
    )
      line.ruby = layoutRuby(f.ctx, line.annotated, maxW, size, 26, language);
    return line.ruby;
  }
  // Drop the previous line first if it would obscure the current cue.
  if (cur > 0) {
    const previous = (rubyFor(start)?.height ?? 26) + 2;
    const current =
      (rubyFor(cur)?.height ?? 26) + (lines[cur].translation ? 18 : 0);
    if (previous + current > textBottom - bodyTop) start = cur;
  }
  let topY = bodyTop;
  for (let i = start; i < lines.length; i++) {
    const line = lines[i];
    const isCur = i === cur;
    const ruby = rubyFor(i);
    const available = textBottom - topY;
    if (available < (ruby?.lines[0].bottom ?? 23)) break;
    const color = isCur ? C.accent : C.muted;
    const weight = isCur ? 700 : 400;
    if (isCur)
      f.rect(
        x + pad - 12,
        topY + 1,
        3,
        Math.min(available, ruby?.height ?? 26) - 2,
        2,
        C.accent,
      );
    if (ruby) drawRuby(f, ruby, x + pad, topY, color, weight, available);
    else
      f.text(
        line.text,
        x + pad,
        topY + 13,
        isCur ? 18 : 14,
        color,
        weight,
        maxW,
        'left',
        line.language || lang(),
      );
    topY += (ruby?.height ?? 26) + 2;
    if (isCur && line.translation && topY + 11 <= textBottom) {
      f.text(
        line.translation,
        x + pad,
        topY + 5,
        12,
        C.muted,
        400,
        maxW,
        'left',
        line.translationLang || lang(),
      );
      topY += 20;
    }
  }
}

function drawQueueCard(
  f: Frame,
  x: number,
  y: number,
  w: number,
  h: number,
  t: Track,
) {
  const q = queueView();
  const { list, tracks, index } = q;
  const headerH = 54;
  regions?.add('Up next', x, y, w, headerH);
  const headerHover = f.hit(x, y, w, headerH, () => nav('queue'));
  softCard(
    f,
    x,
    y,
    w,
    h,
    22,
    headerHover ? '#fffefc' : C.paper,
    'rgba(232,230,223,0.95)',
    0.075,
  );
  const pad = 22;
  f.icon(ICON.queue, x + pad + 9, y + 26, 18, C.accent);
  f.text(
    tr('接下来播放', 'Up next', '次の再生'),
    x + pad + 24,
    y + 26,
    15,
    C.ink,
    700,
    w - pad * 2 - 96,
  );
  const restoring = !list && user.restoringQueue;
  const rightLabel = restoring
    ? ''
    : player.loopMode === 'track-loop'
      ? tr('单曲循环', 'Repeat one', 'リピート1')
      : list
        ? `${tr('队列', 'Queue', 'キュー')} ${tracks.length}`
        : tr('仅当前', 'Current only', '現在の曲のみ');
  f.text(rightLabel, x + w - pad, y + 26, 12, C.accent, 500, 86, 'right');
  f.rect(x + pad, y + headerH - 1, w - pad * 2, 1, 0, 'rgba(232,230,223,0.7)');

  const bodyTop = y + headerH + 2;
  if (restoring) {
    f.text(
      restoringLabel(),
      x + pad,
      bodyTop + 26,
      14,
      C.muted,
      400,
      w - pad * 2,
    );
    return;
  }
  const rowH = 56;
  const maxRows = Math.max(1, Math.floor((y + h - bodyTop - 8) / rowH));
  const up = upcomingTracks(q, Math.max(maxRows, 3));
  if (!up.length) {
    let msg = tr('暂无更多歌曲', 'No more songs', 'これ以上ありません');
    if (!list)
      msg = tr(
        '当前歌曲未绑定播放列表',
        'This song is not in a playlist',
        'この曲はプレイリストにありません',
      );
    else if (player.loopMode === 'track-loop')
      msg = tr(
        '单曲循环中，将重复当前歌曲',
        'Repeat one will play this song again',
        'リピート1でこの曲を繰り返します',
      );
    else if (player.loopMode === 'list-seq' && index >= tracks.length - 1)
      msg = tr('已是歌单最后一首', 'End of playlist', 'プレイリストの最後です');
    else if (tracks.length <= 1)
      msg = tr(
        '歌单中仅有一首歌曲',
        'Only one song in this playlist',
        'このプレイリストは1曲だけです',
      );
    f.text(msg, x + pad, bodyTop + 26, 14, C.muted, 400, w - pad * 2);
    if (!list)
      f.text(
        tr(
          '在播放队列页可查看当前歌曲',
          'See it on the Queue page',
          '再生キューで現在の曲を確認できます',
        ),
        x + pad,
        bodyTop + 50,
        12,
        C.faint,
        400,
        w - pad * 2,
      );
    return;
  }
  for (let i = 0; i < up.length && i < maxRows; i++) {
    const tr = up[i];
    const rowY = bodyTop + 4 + i * rowH;
    const rowHInner = rowH - 4;
    if (rowY + rowHInner > y + h - 6) break;
    const rowX = x + 10;
    const rowW = w - 20;
    regions?.add(`Up next ${i + 1}`, rowX, rowY, rowW, rowHInner);
    const hover = f.hit(
      rowX,
      rowY,
      rowW,
      rowHInner,
      () => activateTrack(tr),
      () => openTrackMenu(tr),
    );
    if (hover) f.rect(rowX, rowY, rowW, rowHInner, 12, C.soft);
    const coverS = 42;
    f.cover(tr, rowX + 8, rowY + (rowHInner - coverS) / 2, coverS, 9);
    const tx = rowX + 8 + coverS + 11;
    const right = rowX + rowW - 10;
    const durW = 40;
    const max = Math.max(20, right - durW - tx);
    const mid = rowY + rowHInner / 2;
    f.text(tr.name || unknownSong(), tx, mid - 9, 14, C.ink, 600, max);
    f.text(tr.artist || unknownArtist(), tx, mid + 9, 12, C.muted, 400, max);
    f.text(clock(tr.length || 0), right, mid, 11, C.muted, 400, durW, 'right');
  }
  void t;
}

function infoMeta(t: Track): string {
  const list = t._bind?.list;
  const parts: string[] = [];
  if (t.album) parts.push(albumMeta(t.album));
  parts.push(list?.name ? playlistMeta(list.name) : singlePlayLabel());
  return parts.join('   ·   ');
}

function drawTopBar(f: Frame, bx: number, bw: number, t: Track | null) {
  const cy = 28;
  const hover = f.hit(bx, 6, 44, 44, goBack);
  if (hover) f.rect(bx, 6, 44, 44, 22, C.soft);
  f.icon(ICON.back, bx + 22, cy, 23, C.ink);
  const cx = bx + bw / 2;
  const max = Math.max(80, bw - 100);
  const list = t?._bind?.list;
  const sub = t
    ? list?.name
      ? playlistMeta(list.name)
      : singlePlayLabel()
    : user.restoringQueue
      ? ''
      : tr('还没有歌曲', 'No song', '曲はありません');
  f.text(
    tr('正在播放', 'Now Playing', '再生中'),
    cx,
    cy - 1,
    16,
    C.ink,
    700,
    max,
    'center',
  );
  f.text(sub, cx, cy + 17, 11, C.muted, 400, max, 'center');
}

function drawEmpty(f: Frame, b: Box, full: boolean) {
  const pad = b.w < 350 ? 16 : Math.max(20, Math.min(30, b.w * 0.055));
  const bx = full ? b.x + pad : b.x;
  const bw = full ? b.w - 2 * pad : b.w;
  const headerH = full ? 58 : 0;
  if (full) drawTopBar(f, bx, bw, null);
  const avail = b.h - headerH;
  const cx = b.x + b.w / 2;
  const tile = Math.max(72, Math.min(150, Math.min(bw * 0.42, avail * 0.24)));
  const blockH = tile + 136;
  const top = b.y + headerH + Math.max(8, (avail - blockH) * 0.46);
  softCard(
    f,
    cx - tile / 2,
    top,
    tile,
    tile,
    tile * 0.28,
    C.paper,
    'rgba(232,230,223,0.95)',
    0.08,
  );
  f.rect(
    cx - tile * 0.31,
    top + tile * 0.19,
    tile * 0.62,
    tile * 0.62,
    tile * 0.31,
    C.tint,
  );
  f.icon(ICON.music, cx, top + tile / 2, tile * 0.34, C.accent);
  const titleSize = Math.min(24, Math.max(19, bw * 0.055));
  f.text(
    tr(
      '还没有正在播放的歌曲',
      'Nothing is playing yet',
      '再生中の曲はありません',
    ),
    cx,
    top + tile + 34,
    titleSize,
    C.ink,
    700,
    bw,
    'center',
  );
  f.text(
    tr(
      '从音乐库选择一首歌，或打开歌单开始播放',
      'Pick a song in your library, or open a playlist to start',
      'ライブラリで曲を選ぶか、プレイリストを開いて再生を始めてください',
    ),
    cx,
    top + tile + 64,
    13,
    C.muted,
    400,
    bw,
    'center',
  );
  textButton(
    f,
    cx - 68,
    top + tile + 86,
    136,
    42,
    tr('去音乐库', 'Open Library', 'ライブラリへ'),
    () => nav('home'),
    {
      solid: true,
    },
  );
}

function drawWide(f: Frame, b: Box, t: Track) {
  const leftW = Math.min(440, Math.max(300, b.w * 0.4));
  const gapCol = Math.max(26, Math.min(44, b.w * 0.036));
  const rx = b.x + leftW + gapCol;
  const rw = b.x + b.w - rx;
  const lx = b.x;
  const cx = lx + leftW / 2;

  const titleSize = leftW < 340 ? 23 : 26;
  const titleH = titleSize + 6;
  const infoH = titleH + 6 + 20 + 4 + 16;
  const infoGap = 18;
  const g2 = 14;
  const playD = 66;
  const sideD = 46;
  const ctrlH = playD;
  const g3 = 16;
  const g4 = 14;
  const fixed = infoGap + infoH + g2 + PROG_H + g3 + ctrlH + g4 + SEC_H;
  const coverS = Math.max(120, Math.min(leftW, b.h - fixed - 22));
  const totalH = coverS + fixed;
  let y = b.y + Math.max(0, (b.h - totalH) * 0.44);

  drawCoverHero(
    f,
    t,
    cx - coverS / 2,
    y - 9,
    coverS,
    Math.round(clamp(coverS * 0.065, 18, 28)),
    playToggle,
  );
  y += coverS + infoGap;

  f.text(
    t.name || unknownSong(),
    cx,
    y + titleH / 2,
    titleSize,
    C.ink,
    700,
    leftW,
    'center',
  );
  y += titleH + 6;
  f.text(
    t.artist || unknownArtist(),
    cx,
    y + 10,
    15,
    C.muted,
    500,
    leftW,
    'center',
  );
  y += 20 + 4;
  f.text(infoMeta(t), cx, y + 8, 12, C.faint, 400, leftW, 'center');
  y += 16 + g2;

  y += drawProgress(f, lx, y, leftW, t) + g3;
  drawTransport(f, {
    cy: y + ctrlH / 2,
    playCx: cx,
    playD,
    sideD,
    gapT: 14,
    compact: false,
    modeX: lx,
    modeW: 70,
    modeH: 32,
    queueCx: lx + leftW - sideD / 2,
    queueD: sideD,
  });
  y += ctrlH + g4;
  drawSecondary(f, lx, y, leftW, false, t);

  const cardGap = 18;
  const cardsH = Math.max(220, b.h - 16);
  let lyH = Math.min(280, Math.max(170, cardsH * 0.38));
  let qcH = cardsH - lyH - cardGap;
  if (qcH < 170) {
    lyH = Math.max(140, cardsH - 170 - cardGap);
    qcH = cardsH - lyH - cardGap;
  }
  drawLyricsCard(f, rx, b.y, rw, lyH, t);
  drawQueueCard(f, rx, b.y + lyH + cardGap, rw, qcH, t);
}

function drawSingle(f: Frame, b: Box, t: Track, full: boolean) {
  const pad = b.w < 350 ? 16 : Math.max(20, Math.min(30, b.w * 0.055));
  const contentW = full ? b.w - 2 * pad : Math.min(b.w, 560);
  const bx = full ? b.x + pad : b.x + (b.w - contentW) / 2;
  const bw = contentW;
  const cx = bx + bw / 2;
  const headerH = full ? 58 : 0;
  if (full) drawTopBar(f, bx, bw, t);

  const avail = b.h - headerH;
  const compact = b.w < 350 || avail < 600;
  const veryTight = avail < 390;
  const titleSize = compact ? 22 : 25;
  const titleH = titleSize + 4;
  const showAlbum = !veryTight;
  const infoH = titleH + 5 + 19 + (showAlbum ? 4 + 15 : 0);
  const infoGap = veryTight ? 8 : compact ? 14 : 20;
  const g2 = veryTight ? 8 : compact ? 14 : 20;
  const g3 = veryTight ? 8 : compact ? 12 : 18;
  const g4 = veryTight ? 8 : compact ? 12 : 18;
  const playD = veryTight ? 54 : compact ? 58 : 66;
  const sideD = veryTight ? 40 : compact ? 44 : 46;
  const ctrlH = playD;
  const fixed = infoGap + infoH + g2 + PROG_H + g3 + ctrlH + g4 + SEC_H;
  const vTop = full ? (compact ? 8 : 16) : 12;
  const vBottom = full ? (compact ? 8 : 16) : 12;
  const coverS = Math.max(
    48,
    Math.min(Math.min(bw, 360), avail - fixed - vTop - vBottom),
  );
  const total = coverS + fixed;
  const extra = avail - total - vTop - vBottom;
  const overflow = extra < -0.5;
  const baseTop = b.y + headerH + (overflow ? 4 : vTop + extra * 0.4);

  const body = (startY: number) => {
    drawCoverHero(
      f,
      t,
      cx - coverS / 2,
      startY - (overflow ? 0 : compact ? 4 : 7),
      coverS,
      Math.round(clamp(coverS * 0.065, 16, 28)),
      playToggle,
    );
    let y = startY + coverS + infoGap;
    f.text(
      t.name || unknownSong(),
      cx,
      y + titleH / 2,
      titleSize,
      C.ink,
      700,
      bw,
      'center',
    );
    y += titleH + 5;
    f.text(
      t.artist || unknownArtist(),
      cx,
      y + 9.5,
      14,
      C.muted,
      500,
      bw,
      'center',
    );
    y += 19;
    if (showAlbum) {
      y += 4;
      f.text(infoMeta(t), cx, y + 7.5, 12, C.faint, 400, bw, 'center');
      y += 15;
    }
    y += g2;
    y += drawProgress(f, bx, y, bw, t);
    y += g3;
    drawTransport(f, {
      cy: y + ctrlH / 2,
      playCx: cx,
      playD,
      sideD,
      gapT: compact ? 8 : 12,
      compact,
      modeX: bx,
      modeW: compact ? 58 : 68,
      modeH: compact ? 30 : 32,
      queueCx: bx + bw - sideD / 2,
      queueD: sideD,
    });
    y += ctrlH + g4;
    drawSecondary(f, bx, y, bw, compact, t);
  };

  if (!overflow) body(baseTop);
  else {
    f.scroll(
      'np:scroll',
      { x: b.x, y: b.y + headerH, w: b.w, h: avail },
      total + 12,
      (sTop) => body(sTop + 6),
    );
  }
}

function drawLandscape(f: Frame, b: Box, t: Track, full: boolean) {
  const pad = 16;
  const headerH = full ? 44 : 0;
  const bx = full ? b.x + pad : b.x;
  const bw = full ? b.w - 2 * pad : b.w;
  let topY = b.y;
  if (full) {
    const cy = b.y + 22;
    const hover = f.hit(bx, b.y + 2, 40, 40, goBack);
    if (hover) f.rect(bx, b.y + 2, 40, 40, 20, C.soft);
    f.icon(ICON.back, bx + 20, cy, 21, C.ink);
    f.text(
      tr('正在播放', 'Now Playing', '再生中'),
      bx + 46,
      cy,
      15,
      C.ink,
      700,
      bw - 120,
    );
    f.text(
      t._bind?.list?.name ? playlistMeta(t._bind.list.name) : singlePlayLabel(),
      bx + bw,
      cy,
      11,
      C.muted,
      400,
      130,
      'right',
    );
    topY += headerH;
  }
  const bodyH = b.h - headerH;
  const gap = 18;
  const coverS = Math.max(72, Math.min(bodyH - 14, bw * 0.36, 240));
  const coverX = bx;
  const coverY = topY + (bodyH - coverS) / 2;
  drawCoverHero(
    f,
    t,
    coverX,
    coverY,
    coverS,
    Math.round(clamp(coverS * 0.065, 14, 22)),
    playToggle,
  );

  const lx = coverX + coverS + gap;
  const lw = bx + bw - lx;
  const compact = bw < 620 || bodyH < 280;
  const titleSize = lw < 340 ? 20 : 23;
  const titleH = titleSize + 4;
  const showAlbum = bodyH > 235 && !!t.album;
  const infoH = titleH + 4 + 18 + (showAlbum ? 3 + 15 : 0);
  const g1 = compact ? 8 : 12;
  const g2 = compact ? 8 : 12;
  const g3 = compact ? 8 : 12;
  const playD = clamp(bodyH * 0.2, 44, 56);
  const sideD = compact ? 40 : 42;
  const ctrlH = playD;
  const fixed = infoH + g1 + PROG_H + g2 + ctrlH + g3 + SEC_H;
  let y = topY + Math.max(4, (bodyH - fixed) * 0.5);
  if (y + fixed > topY + bodyH) y = Math.max(topY, topY + bodyH - fixed);

  f.text(
    t.name || unknownSong(),
    lx,
    y + titleH / 2,
    titleSize,
    C.ink,
    700,
    lw,
  );
  y += titleH + 4;
  f.text(t.artist || unknownArtist(), lx, y + 9, 13, C.muted, 500, lw);
  y += 18;
  if (showAlbum) {
    y += 3;
    f.text(infoMeta(t), lx, y + 7.5, 11, C.faint, 400, lw);
    y += 15;
  }
  y += g1;
  y += drawProgress(f, lx, y, lw, t);
  y += g2;
  const modeW = compact ? 58 : 68;
  const base = modeW + sideD + playD + sideD + sideD;
  const gapCtrl = clamp((lw - base) / 4, 6, 16);
  const rowPlayCx = lx + modeW + gapCtrl + sideD + gapCtrl + playD / 2;
  const queueCx = rowPlayCx + playD / 2 + gapCtrl + sideD + gapCtrl + sideD / 2;
  drawTransport(f, {
    cy: y + ctrlH / 2,
    playCx: rowPlayCx,
    playD,
    sideD,
    gapT: gapCtrl,
    compact,
    modeX: lx,
    modeW,
    modeH: compact ? 28 : 30,
    queueCx,
    queueD: sideD,
  });
  y += ctrlH + g3;
  drawSecondary(f, lx, y, Math.min(lw, 420), true, t);
}

export const nowplaying: Page = (f, b) => {
  const t = player.track;
  const full = isFull(f, b) || (f.mobile && b.w > f.w - 20 && b.h > f.h - 100);
  if (!t) {
    if (user.restoringQueue) {
      if (full) drawTopBar(f, 16, b.w - 32, null);
      f.text(
        restoringLabel(),
        b.x + b.w / 2,
        b.y + b.h / 2,
        15,
        C.muted,
        500,
        b.w,
        'center',
      );
      return;
    }
    drawEmpty(f, b, full);
    return;
  }
  const wide = !full && b.w >= 690 && b.h >= 600;
  const landscape = !wide && b.w >= 500 && b.h < 600 && b.w > b.h * 1.35;
  if (wide) drawWide(f, b, t);
  else if (landscape) drawLandscape(f, b, t, full);
  else drawSingle(f, b, t, full);
  if (t.type === 'video') ensureVideoLoop();
};

function queueSubtitle(q: QueueModel): string {
  if (!q.list && user.restoringQueue) return restoringLabel();
  const t = player.track;
  if (!t)
    return tr(
      '还没有正在播放的歌曲',
      'No song is playing right now',
      '再生中の曲はありません',
    );
  const list = q.list;
  if (!list)
    return tr(
      '当前歌曲未绑定播放列表',
      'This song is not in a playlist',
      'この曲はプレイリストにありません',
    );
  const name = list.name || tr('我的歌单', 'My playlist', 'マイプレイリスト');
  const total = list.tracks.length;
  const current = q.index >= 0 ? q.index + 1 : 0;
  const language = lang();
  let text =
    language === 'en'
      ? `From "${name}" · ${total} ${total === 1 ? 'track' : 'tracks'}`
      : language === 'ja'
        ? `「${name}」より · 全${total}曲`
        : `来自「${name}」 · 共 ${total} 首`;
  if (current)
    text +=
      language === 'en'
        ? ` · Currently #${current}`
        : language === 'ja'
          ? ` · 現在 ${current} 曲目`
          : ` · 当前第 ${current} 首`;
  return text;
}

function drawEmptyQueue(f: Frame, x: number, y: number, w: number, h: number) {
  const cx = x + w / 2;
  const tile = Math.max(56, Math.min(96, Math.min(w * 0.28, h * 0.22)));
  const blockH = tile + 118;
  const top = y + Math.max(8, (h - blockH) * 0.46);
  softCard(
    f,
    cx - tile / 2,
    top,
    tile,
    tile,
    tile * 0.3,
    C.paper,
    'rgba(232,230,223,0.95)',
    0.07,
  );
  f.rect(
    cx - tile * 0.31,
    top + tile * 0.19,
    tile * 0.62,
    tile * 0.62,
    tile * 0.31,
    C.tint,
  );
  f.icon(ICON.queue, cx, top + tile / 2, tile * 0.36, C.accent);
  f.text(
    tr('播放队列为空', 'The queue is empty', '再生キューは空です'),
    cx,
    top + tile + 30,
    21,
    C.ink,
    700,
    w - 20,
    'center',
  );
  f.text(
    tr(
      '从音乐库选择一首歌曲开始播放',
      'Choose a song in your library to start playing',
      'ライブラリで曲を選んで再生を始めてください',
    ),
    cx,
    top + tile + 57,
    13,
    C.muted,
    400,
    w - 20,
    'center',
  );
  textButton(
    f,
    cx - 66,
    top + tile + 80,
    132,
    40,
    tr('去音乐库', 'Open Library', 'ライブラリへ'),
    () => nav('home'),
    {
      solid: true,
    },
  );
}

export const queue: Page = (f, b) => {
  const t = player.track;
  const full = isFull(f, b) || (f.mobile && b.w > f.w - 20 && b.h > f.h - 100);
  const pad = b.w < 360 ? 14 : 20;
  const qx = full ? b.x + pad : b.x;
  const qw = full ? b.w - 2 * pad : b.w;
  const qTop = full ? b.y + 10 : b.y;
  const bottom = full ? b.y + b.h - 14 : b.y + b.h - 10;
  const mobile = f.mobile || qw < 600;
  const q = queueView();

  let hx = qx;
  let headerH: number;
  if (full || f.mobile) {
    const hover = f.hit(qx, qTop + 1, 40, 40, goBack);
    if (hover) f.rect(qx + 1, qTop + 2, 38, 38, 19, C.soft);
    f.icon(ICON.back, qx + 20, qTop + 21, 22, C.ink);
    hx = qx + 44;
  }
  if (mobile) {
    f.text(
      tr('播放队列', 'Play Queue', '再生キュー'),
      hx,
      qTop + 21,
      22,
      C.ink,
      700,
      Math.max(60, qw - (hx - qx) - 100),
    );
    textButton(
      f,
      qx + qw - 92,
      qTop + 2,
      92,
      34,
      tr('正在播放', 'Now Playing', '再生中'),
      () => nav('nowplaying'),
    );
    f.text(queueSubtitle(q), qx, qTop + 58, 12, C.muted, 400, qw);
    headerH = 78;
  } else {
    f.text(
      tr('PLAY QUEUE', 'PLAY QUEUE', '再生キュー'),
      hx,
      qTop + 10,
      11,
      C.accent,
      700,
    );
    f.text(
      tr('播放队列', 'Play Queue', '再生キュー'),
      hx,
      qTop + 40,
      28,
      C.ink,
      700,
      Math.max(120, qw - (hx - qx) - 142),
    );
    textButton(
      f,
      qx + qw - 116,
      qTop + 22,
      116,
      38,
      tr('正在播放', 'Now Playing', '再生中'),
      () => nav('nowplaying'),
    );
    f.text(
      queueSubtitle(q),
      hx,
      qTop + 66,
      13,
      C.muted,
      400,
      Math.max(120, qw - (hx - qx) - 134),
    );
    headerH = 88;
  }

  if (!t) {
    if (!user.restoringQueue)
      drawEmptyQueue(f, qx, qTop + headerH, qw, bottom - (qTop + headerH));
    return;
  }

  const stripH = mobile ? 64 : 72;
  const sy = qTop + headerH;
  regions?.add('Queue: now playing', qx, sy, qw, stripH);
  const stripHover = f.hit(qx, sy, qw, stripH, () => nav('nowplaying'));
  softCard(
    f,
    qx,
    sy,
    qw,
    stripH,
    mobile ? 18 : 20,
    stripHover ? '#fffefb' : C.paper,
    'rgba(232,230,223,0.95)',
    0.065,
  );
  const coverS = mobile ? 48 : 52;
  const artX = qx + 12;
  f.cover(t, artX, sy + (stripH - coverS) / 2, coverS, mobile ? 11 : 12);

  let ctrlW: number;
  let playD = mobile ? 38 : 42;
  let playCx: number;
  let prevCx = 0,
    nextCx = 0,
    sideD = 34;
  if (mobile) {
    playCx = qx + qw - 12 - playD / 2;
    ctrlW = playD + 12;
  } else {
    const clusterW = sideD + 6 + playD + 6 + sideD;
    const start = qx + qw - 10 - clusterW;
    prevCx = start + sideD / 2;
    playCx = start + sideD + 6 + playD / 2;
    nextCx = start + sideD + 6 + playD + 6 + sideD / 2;
    ctrlW = clusterW + 10;
  }
  const tx = artX + coverS + 12;
  const mid = sy + stripH / 2;
  const maxText = Math.max(40, qx + qw - 12 - ctrlW - tx);
  f.text(t.name || unknownSong(), tx, mid - 10, 15, C.ink, 700, maxText);
  f.text(t.artist || unknownArtist(), tx, mid + 10, 12, C.muted, 400, maxText);

  const rawD = player.duration || 0;
  const dur = isFinite(rawD) && rawD > 0 ? rawD : 0;
  if (dur > 0) {
    const time = clamp(player.currentTime || 0, 0, dur);
    const barW = qw - 28;
    f.rect(qx + 14, sy + stripH - 5, barW, 2, 1, 'rgba(232,230,223,0.95)');
    f.rect(
      qx + 14,
      sy + stripH - 5,
      Math.max(2, barW * (time / dur)),
      2,
      1,
      C.accent,
    );
  }

  const playing = player.isPlaying;
  playHalo(f, playCx, mid, playD / 2);
  const playIcon = playing ? ICON.pause : ICON.play;
  const playOpts: CircleOpts = {
    bg: C.accent,
    hoverBg: '#b23d20',
    iconColor: '#ffffff',
    fillIcon: true,
    iconSize: playD * 0.44,
    shadow: 'rgba(201,71,38,0.26)',
    action: playToggle,
  };
  if (!mobile) {
    const loop = player.loopMode !== 'list-seq';
    const prevTrack = q.list && (loop || q.index > 0);
    const nextTrack = q.list && (loop || q.index + 1 < q.tracks.length);
    circleControl(f, prevCx, mid, sideD, ICON.prev, {
      hoverBg: C.soft,
      fillIcon: true,
      iconSize: sideD * 0.52,
      disabled: !prevTrack,
      action: prevTrack ? () => player.prev() : undefined,
    });
    circleControl(f, playCx, mid, playD, playIcon, playOpts);
    circleControl(f, nextCx, mid, sideD, ICON.next, {
      hoverBg: C.soft,
      fillIcon: true,
      iconSize: sideD * 0.52,
      disabled: !nextTrack,
      action: nextTrack ? () => player.next() : undefined,
    });
  } else {
    circleControl(f, playCx, mid, playD, playIcon, playOpts);
  }

  const list = q.list;
  const tracks = q.tracks;
  const rowH = mobile ? 68 : 72;
  const noteH = list ? 0 : 40;
  const listTop = sy + stripH + (mobile ? 12 : 16);
  const listH = Math.max(56, bottom - listTop);
  const listBox: Box = { x: qx, y: listTop, w: qw, h: listH };
  const total = tracks.length * rowH + 8 + noteH;
  const key = `queue:${list?.id ?? 'single'}`;
  const focusKey = `${key}:${player.track?.id ?? 0}:${tracks.length}`;

  if (path()[0] === 'queue' && lastRoute !== 'queue') queueFocus = true;
  lastRoute = path()[0] || '';
  if (queueFocus || lastQueueFocusKey !== focusKey) {
    queueFocus = false;
    lastQueueFocusKey = focusKey;
    lastScrollKey = key;
    if (q.index >= 0 && tracks.length) {
      const max = Math.max(0, total - listBox.h);
      const target = clamp(q.index * rowH + 4 - (listBox.h - rowH) / 2, 0, max);
      scrollTo(key, target);
    }
  }

  f.scroll(
    key,
    listBox,
    total,
    (top, offset, speed) => {
      const carousel = new Carousel(f, key, top, speed);
      const first = Math.max(0, Math.floor(Math.max(0, offset - 4) / rowH));
      const last = Math.min(
        tracks.length,
        Math.ceil((offset + listH) / rowH) + 1,
      );
      if (q.index >= first && q.index < last)
        carousel.selection(qx, top + 4 + q.index * rowH, qw - 4, rowH - 8, 16);
      for (let i = first; i < last; i++) {
        const tr = tracks[i];
        const isCur = player.track === tr || tr.id === player.track?.id;
        const cardX = qx;
        const cardY = carousel.position(tr.id, i, 4 + i * rowH).y;
        const cardW = Math.max(10, qw - 4);
        const cardH = rowH - 8;
        const rowKey = `row:${key}:${i}:${tr.id}`;
        regions?.add(`Queue row ${i + 1}`, cardX, cardY, cardW, cardH);
        const hover = f.hit(
          cardX,
          cardY,
          cardW,
          cardH,
          () => activateTrack(tr, f, rowKey),
          () => openTrackMenu(tr),
        );
        const shift = carousel.panel(
          rowKey,
          { x: cardX, y: cardY, w: cardW, h: cardH },
          hover,
          isCur,
          16,
        );
        if (isCur) f.rect(cardX, cardY + 14, 3, cardH - 28, 2, C.accent);
        const rowMid = cardY + cardH / 2;
        const indX = cardX + (mobile ? 18 : 24);
        if (isCur) {
          rowGlow(f, cardX, cardY, cardW, cardH);
          meter(f, indX, rowMid, 'row');
        } else {
          f.text(
            String(i + 1).padStart(2, '0'),
            indX,
            rowMid,
            12,
            C.faint,
            500,
            34,
            'center',
          );
        }
        const cs = mobile ? 44 : 48;
        const artX = cardX + (mobile ? 40 : 46);
        rowCover(
          f,
          rowKey,
          tr,
          artX + shift,
          rowMid - cs / 2,
          cs,
          mobile ? 10 : 11,
        );
        const textX = artX + cs + 12;
        const rightEdge = cardX + cardW - 14;
        const durW = mobile ? 42 : 52;
        const titleMax = mobile
          ? rightEdge - durW - textX
          : cardX + cardW * 0.56 - textX;
        const title = tr.name || unknownSong();
        const artist = tr.artist || unknownArtist();
        f.text(
          title,
          textX,
          rowMid - 9,
          mobile ? 15 : 16,
          isCur ? C.accent : C.ink,
          600,
          Math.max(20, titleMax),
        );
        f.text(
          artist,
          textX,
          rowMid + 11,
          12,
          C.muted,
          400,
          Math.max(20, titleMax),
        );
        if (!mobile) {
          const albumX = cardX + cardW * 0.58;
          const albumMax = rightEdge - durW - albumX;
          f.text(
            tr.album || '—',
            albumX,
            rowMid,
            13,
            C.muted,
            400,
            Math.max(10, albumMax),
          );
        }
        f.text(
          clock(tr.length || 0),
          rightEdge,
          rowMid,
          12,
          C.muted,
          400,
          durW,
          'right',
        );
      }
      if (!list && !user.restoringQueue) {
        const noteY = top + 4 + tracks.length * rowH + 18;
        if (noteY > listBox.y - 12 && noteY < listBox.y + listH + 12) {
          f.text(
            tr(
              '当前歌曲未绑定播放列表，队列中仅显示当前歌曲。',
              'This song is not in a playlist; the queue shows only this song.',
              'この曲はプレイリストにないため、キューにはこの曲のみ表示されます。',
            ),
            qx + 8,
            noteY,
            12,
            C.muted,
            400,
            qw - 24,
          );
        }
      }
    },
    true,
  );
};

let videoRaf = 0;
let videoFrameTime = 0;
function videoActive() {
  return (
    user.state === 'logged' &&
    path()[0] === 'nowplaying' &&
    !!player.track &&
    player.track.type === 'video' &&
    player.isPlaying
  );
}
function videoStep(time: number) {
  if (!videoActive()) {
    videoRaf = 0;
    return;
  }
  videoRaf = requestAnimationFrame(videoStep);
  if (time - videoFrameTime >= 33) {
    videoFrameTime = time;
    refresh();
  }
}
function ensureVideoLoop() {
  if (videoRaf || !videoActive()) return;
  videoFrameTime = performance.now();
  videoRaf = requestAnimationFrame(videoStep);
}

let started = false;
let queueFocus = true;
let lastQueueFocusKey = '';
let lastRoute = '';
let lastScrollKey = '';

export function setup() {
  if (started) return;
  started = true;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) resetRhythm();
    else refresh();
  });
  player.onTrackChanged.add(() => {
    ensureLyrics(player.track);
    queueFocus = true;
    resetRhythm();
    refresh();
  });
  player.onStateChanged.add(refresh);
  player.onProgressChanged.add(refresh);
  player.onVolumeChanged.add(refresh);
  player.onSeeked.add(() => {
    resetRhythm();
    refresh();
  });
  player.onLoopModeChanged.add(() => {
    refresh();
  });
  api.onTrackInfoChanged.add(() => {
    if (player.track) ensureLyrics(player.track);
    refresh();
  });
  router.onNavCompleted.add(({ path: nextPath }) => {
    const page = nextPath[0];
    if (page === 'nowplaying') ensureLyrics(player.track);
    if (page === 'queue') queueFocus = true;
    refresh();
  });
  user.onSwitchedUser.add(() => {
    sessionEpoch++;
    lyricCache.clear();
    queueFocus = true;
    lastQueueFocusKey = '';
    lastRoute = '';
    if (lastScrollKey) scrollTo(lastScrollKey, 0);
    scrollTo('np:scroll', 0);
    resetRhythm();
    refresh();
  });
}
