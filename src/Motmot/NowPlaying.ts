import { playerCore as player } from "../Player/PlayerCore";
import { tr } from "./Locale";
import { Frame, colors as C } from "./Frame";
import { regions } from "./Inspector";
import {
  ICON,
  PROG_H,
  SEC_H,
  drawCoverHero,
  drawTransport,
  type TransportCfg,
  drawSecondary,
  drawProgress,
  drawLyricsCard,
  drawQueueCard,
  drawTopBar,
  drawEmpty,
  infoMeta,
  unknownSong,
  unknownArtist,
  singlePlayLabel,
  playlistMeta,
  restoringLabel,
  ensureLyrics,
  lyricIndex,
  playToggle,
  goBack,
} from "./Playing";
import {
  Container,
  Module,
  ProgressModule,
  placeChild,
  type ModuleProps,
} from "./Components";
import { watchClock } from "./PlaybackClock";

const gf = (v: number, pr: number) => Math.floor(v * pr + 1e-6) / pr;
const gc = (v: number, pr: number) => Math.ceil(v * pr - 1e-6) / pr;
const clamp = (v: number, lo: number, hi: number) =>
  Math.max(lo, Math.min(hi, v));

type NowPlayingHeaderProps = ModuleProps & {
  variant: "single" | "landscape";
  bx: number;
  by: number;
  bw: number;
  full: boolean;
  lang: string;
  trackId: number;
};
export class NowPlayingHeader extends Module<NowPlayingHeaderProps> {
  protected paint(f: Frame, p: NowPlayingHeaderProps) {
    const t = player.track;
    if (p.variant === "single") {
      if (p.full) drawTopBar(f, p.bx, p.bw, t);
      return;
    }
    if (!p.full) return;
    const cy = p.by + 22;
    const hover = f.hit(p.bx, p.by + 2, 40, 40, goBack);
    if (hover) f.rect(p.bx, p.by + 2, 40, 40, 20, C.soft);
    f.icon(ICON.back, p.bx + 20, cy, 21, C.ink);
    f.text(
      tr("正在播放", "Now Playing", "再生中"),
      p.bx + 46,
      cy,
      15,
      C.ink,
      700,
      p.bw - 120,
    );
    f.text(
      t?._bind?.list?.name
        ? playlistMeta(t._bind.list.name)
        : singlePlayLabel(),
      p.bx + p.bw,
      cy,
      11,
      C.muted,
      400,
      130,
      "right",
    );
  }
}

type CoverInfoProps = ModuleProps & {
  variant: "wide" | "single" | "landscape";
  trackId: number;
  lang: string;
  imageRev: number;
  meta: string;
  showCover: boolean;
  coverX: number;
  coverY: number;
  coverSize: number;
  coverRadius: number;
  playing: boolean;
  titleX: number;
  titleY: number;
  titleSize: number;
  titleMax: number;
  titleAlign: CanvasTextAlign;
  artistY: number;
  metaY: number;
  showMeta: boolean;
};
abstract class VideoCover<P extends ModuleProps> extends Module<P> {
  private unwatch?: () => void;
  private videoTime = -1;
  protected video(visible: boolean) {
    if (visible && player.track?.type === "video") {
      this.videoTime = player.currentTime;
      this.unwatch ??= watchClock(() => {
        if (Math.abs(player.currentTime - this.videoTime) >= 1 / 32)
          this.repaint();
      });
    } else {
      this.unwatch?.();
      this.unwatch = undefined;
    }
  }
  protected onDestroy() {
    this.unwatch?.();
  }
}
export class CoverInfo extends VideoCover<CoverInfoProps> {
  protected paint(f: Frame, p: CoverInfoProps) {
    this.video(p.showCover);
    const t = player.track;
    if (!t) return;
    if (p.showCover)
      drawCoverHero(
        f,
        t,
        p.coverX,
        p.coverY,
        p.coverSize,
        p.coverRadius,
        playToggle,
      );
    f.text(
      t.name || unknownSong(),
      p.titleX,
      p.titleY,
      p.titleSize,
      C.ink,
      700,
      p.titleMax,
      p.titleAlign,
    );
    f.text(
      t.artist || unknownArtist(),
      p.titleX,
      p.artistY,
      p.variant === "single" ? 14 : p.variant === "wide" ? 15 : 13,
      C.muted,
      500,
      p.titleMax,
      p.titleAlign,
    );
    if (p.showMeta)
      f.text(
        infoMeta(t),
        p.titleX,
        p.metaY,
        p.variant === "landscape" ? 11 : 12,
        C.faint,
        400,
        p.titleMax,
        p.titleAlign,
      );
  }
}

type CoverArtProps = ModuleProps & {
  trackId: number;
  lang: string;
  imageRev: number;
  coverX: number;
  coverY: number;
  coverSize: number;
  coverRadius: number;
  playing: boolean;
};
export class CoverArt extends VideoCover<CoverArtProps> {
  protected paint(f: Frame, p: CoverArtProps) {
    this.video(true);
    const t = player.track;
    if (!t) return;
    drawCoverHero(
      f,
      t,
      p.coverX,
      p.coverY,
      p.coverSize,
      p.coverRadius,
      playToggle,
    );
  }
}

type PlaybackProgressProps = ModuleProps & {
  trackId: number;
  drawX: number;
  drawY: number;
  drawW: number;
  rev: number;
};
export class PlaybackProgress extends ProgressModule<PlaybackProgressProps> {
  protected pixels(p: PlaybackProgressProps) {
    return p.drawW - 20;
  }
  protected draw(f: Frame, p: PlaybackProgressProps) {
    drawProgress(f, p.drawX, p.drawY, p.drawW);
  }
}

type TransportControlsProps = ModuleProps &
  TransportCfg & {
    lang: string;
    trackId: number;
    playing: boolean;
    loopMode: string;
  };
export class TransportControls extends Module<TransportControlsProps> {
  protected paint(f: Frame, p: TransportControlsProps) {
    drawTransport(f, p);
  }
}
type SecondaryControlsProps = ModuleProps & {
  lang: string;
  trackId: number;
  drawX: number;
  drawY: number;
  drawW: number;
  compact: boolean;
};
export class SecondaryControls extends Module<SecondaryControlsProps> {
  protected onCreate() {
    player.onVolumeChanged.add(this.repaint);
  }
  protected onDestroy() {
    player.onVolumeChanged.remove(this.repaint);
  }
  protected paint(f: Frame, p: SecondaryControlsProps) {
    if (player.track)
      drawSecondary(f, p.drawX, p.drawY, p.drawW, p.compact, player.track);
  }
}

type LyricsCardProps = ModuleProps & {
  rev: number;
  lang: string;
  trackId: number;
  drawX: number;
  drawY: number;
  drawW: number;
  drawH: number;
};
export class LyricsCard extends Module<LyricsCardProps> {
  private last = "";
  private key() {
    const state = player.track && ensureLyrics(player.track);
    const time = player.currentTime || 0;
    const index = state ? lyricIndex(state, time) : -1;
    const start = state?.lines[index]?.time;
    // A long instrumental tail may begin five seconds into the same cue.
    return `${index}:${start != null && time >= start + 5}:${player.isPlaying && !!player.volume && !player.audio.muted}`;
  }
  private update = () => {
    if (this.key() !== this.last) this.repaint();
  };
  protected onCreate() {
    player.onProgressChanged.add(this.update);
    player.onVolumeChanged.add(this.update);
  }
  protected onDestroy() {
    player.onProgressChanged.remove(this.update);
    player.onVolumeChanged.remove(this.update);
  }
  protected paint(f: Frame, p: LyricsCardProps) {
    const t = player.track;
    if (t) {
      this.last = this.key();
      drawLyricsCard(f, p.drawX, p.drawY, p.drawW, p.drawH, t);
    }
  }
}

type QueueListProps = ModuleProps & {
  rev: number;
  lang: string;
  trackId: number;
  drawX: number;
  drawY: number;
  drawW: number;
  drawH: number;
};
export class QueueList extends Module<QueueListProps> {
  protected paint(f: Frame, p: QueueListProps) {
    const t = player.track;
    if (t) drawQueueCard(f, p.drawX, p.drawY, p.drawW, p.drawH, t);
  }
}

type EmptyProps = ModuleProps & {
  lang: string;
  restoring: boolean;
  full: boolean;
  lx: number;
  ly: number;
  lw: number;
  lh: number;
  drawX: number;
  drawY: number;
  drawW: number;
  drawH: number;
};
export class NowPlayingEmpty extends Module<EmptyProps> {
  protected paint(f: Frame, p: EmptyProps) {
    const t = player.track;
    if (t) return;
    const b = { x: p.lx, y: p.ly, w: p.lw, h: p.lh };
    regions?.add("Now playing empty", p.drawX, p.drawY, p.drawW, p.drawH);
    if (p.restoring) {
      if (p.full) drawTopBar(f, 16, p.drawW - 32, null);
      f.text(
        restoringLabel(),
        p.lx + p.lw / 2,
        p.ly + p.lh / 2,
        15,
        C.muted,
        500,
        p.lw,
        "center",
      );
      return;
    }
    drawEmpty(f, b, p.full);
  }
}

type SidePanelProps = ModuleProps & {
  rev: number;
  lang: string;
  trackId: number;
  split: number;
  lyX: number;
  lyY: number;
  lyW: number;
  lyH: number;
  qX: number;
  qY: number;
  qW: number;
  qH: number;
};
export class SidePanel extends Container<SidePanelProps> {
  protected compose(p: SidePanelProps) {
    const top = p.y;
    const bottom = p.y + p.h;
    placeChild(
      this,
      LyricsCard,
      "lyrics-card",
      { x: p.x, y: top, w: p.w, h: Math.max(1, p.split - top) },
      {
        rev: p.rev,
        lang: p.lang,
        trackId: p.trackId,
        drawX: p.lyX,
        drawY: p.lyY,
        drawW: p.lyW,
        drawH: p.lyH,
      },
    );
    placeChild(
      this,
      QueueList,
      "queue-list",
      { x: p.x, y: p.split, w: p.w, h: Math.max(1, bottom - p.split) },
      {
        lang: p.lang,
        trackId: p.trackId,
        rev: p.rev,
        drawX: p.qX,
        drawY: p.qY,
        drawW: p.qW,
        drawH: p.qH,
      },
    );
  }
}

type NowPlayingPageProps = ModuleProps & {
  rev: number;
  lang: string;
  imageRev: number;
  mode: "wide" | "landscape" | "single";
  full: boolean;
  lx: number;
  ly: number;
  lw: number;
  lh: number;
  trackId: number;
  hasTrack: boolean;
  restoring: boolean;
};

export class NowPlayingPage extends Container<NowPlayingPageProps> {
  protected compose(p: NowPlayingPageProps) {
    const pr = this.PR;
    const t = player.track;
    const pageBox = {
      x: p.x,
      y: p.y,
      w: p.w,
      h: p.h,
      r: p.x + p.w,
      b: p.y + p.h,
    };
    if (!t) {
      placeChild(
        this,
        NowPlayingEmpty,
        "empty",
        { x: p.x, y: p.y, w: p.w, h: p.h },
        {
          lang: p.lang,
          restoring: p.restoring,
          full: p.full,
          lx: p.lx,
          ly: p.ly,
          lw: p.lw,
          lh: p.lh,
          drawX: p.lx,
          drawY: p.ly,
          drawW: p.lw,
          drawH: p.lh,
        },
      );
      return;
    }
    const langVal = p.lang;
    if (p.mode === "wide") {
      const leftW = Math.min(440, Math.max(300, p.lw * 0.4));
      const gapCol = Math.max(26, Math.min(44, p.lw * 0.036));
      const rx = p.lx + leftW + gapCol;
      const rw = p.lx + p.lw - rx;
      const cx = p.lx + leftW / 2;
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
      const coverS = Math.max(120, Math.min(leftW, p.lh - fixed - 22));
      const totalH = coverS + fixed;
      let y = p.ly + Math.max(0, (p.lh - totalH) * 0.44);
      const coverY = y - 9;
      const coverRadius = Math.round(clamp(coverS * 0.065, 18, 28));
      y += coverS + infoGap;
      const titleY = y + titleH / 2;
      y += titleH + 6;
      const artistY = y + 10;
      y += 20 + 4;
      const metaY = y + 8;
      y += 16 + g2;
      const progressY = y;
      y += PROG_H + g3;
      const transportY = y;
      y += ctrlH + g4;
      const secondaryY = y;
      const splitCP = gf(progressY, pr);
      const leftRight = gc(p.lx + leftW, pr);
      placeChild(
        this,
        CoverInfo,
        "cover-info",
        {
          x: p.x,
          y: p.y,
          w: leftRight - p.x,
          h: Math.max(1, splitCP - p.y),
        },
        {
          variant: "wide",
          trackId: t.id,
          meta: `${t.name}:${t.artist}:${infoMeta(t)}`,
          showCover: true,
          lang: langVal,
          imageRev: p.imageRev,
          playing: player.isPlaying,
          coverX: cx - coverS / 2,
          coverY,
          coverSize: coverS,
          coverRadius,
          titleX: cx,
          titleY,
          titleSize,
          titleMax: leftW,
          titleAlign: "center",
          artistY,
          metaY,
          showMeta: true,
        },
      );
      this.controls(p, p.lx, leftW, progressY, transportY, secondaryY, {
        playD,
        sideD,
        playCx: cx,
        gapT: 14,
        compact: false,
        modeW: 70,
        modeH: 32,
        queueCx: p.lx + leftW - sideD / 2,
      });
      const cardGap = 18;
      const cardsH = Math.max(220, p.lh - 16);
      let lyH = Math.min(280, Math.max(170, cardsH * 0.38));
      let qcH = cardsH - lyH - cardGap;
      if (qcH < 170) {
        lyH = Math.max(140, cardsH - 170 - cardGap);
        qcH = cardsH - lyH - cardGap;
      }
      const lyY = p.ly;
      const qY = lyY + lyH + cardGap;
      const panelLeft = gf(Math.max(leftRight + 1, rx - 16), pr);
      const split = gf(lyY + lyH + cardGap / 2, pr);
      placeChild(
        this,
        SidePanel,
        "side-panel",
        {
          x: panelLeft,
          y: p.y,
          w: Math.max(1, pageBox.r - panelLeft),
          h: Math.max(1, pageBox.b - p.y),
        },
        {
          rev: p.rev,
          lang: langVal,
          trackId: t.id,
          split,
          lyX: rx,
          lyY,
          lyW: rw,
          lyH,
          qX: rx,
          qY,
          qW: rw,
          qH: qcH,
        },
      );
      return;
    }
    if (p.mode === "landscape") {
      const pad = 16;
      const headerH = p.full ? 44 : 0;
      const bx = p.full ? p.lx + pad : p.lx;
      const bw = p.full ? p.lw - 2 * pad : p.lw;
      const topY = p.ly + headerH;
      const bodyH = p.lh - headerH;
      const gap = 18;
      const coverS = Math.max(72, Math.min(bodyH - 14, bw * 0.36, 240));
      const coverX = bx;
      const coverY = topY + (bodyH - coverS) / 2;
      const coverRadius = Math.round(clamp(coverS * 0.065, 14, 22));
      const lx0 = coverX + coverS + gap;
      const lw0 = bx + bw - lx0;
      const compact = bw < 620 || bodyH < 280;
      const titleSize = lw0 < 340 ? 20 : 23;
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
      const titleY = y + titleH / 2;
      y += titleH + 4;
      const artistY = y + 9;
      y += 18;
      let metaY = 0;
      if (showAlbum) {
        y += 3;
        metaY = y + 7.5;
        y += 15;
      }
      y += g1;
      const progressY = y;
      y += PROG_H + g2;
      const transportY = y;
      const modeW = compact ? 58 : 68;
      const base = modeW + sideD + playD + sideD + sideD;
      const gapCtrl = clamp((lw0 - base) / 4, 6, 16);
      const rowPlayCx = lx0 + modeW + gapCtrl + sideD + gapCtrl + playD / 2;
      const queueCx =
        rowPlayCx + playD / 2 + gapCtrl + sideD + gapCtrl + sideD / 2;
      const secondaryY = transportY + ctrlH + g3;
      const splitCover = gf(coverX + coverS + gap / 2, pr);
      const topBoundary = p.full ? gc(p.y + headerH, pr) : p.y;
      const splitCP = gf(progressY, pr);
      if (p.full)
        placeChild(
          this,
          NowPlayingHeader,
          "np-header",
          {
            x: p.x,
            y: p.y,
            w: p.w,
            h: Math.max(1, gc(p.y + headerH, pr) - p.y),
          },
          {
            variant: "landscape",
            bx,
            by: p.ly,
            bw,
            full: p.full,
            lang: langVal,
            trackId: t.id,
          },
        );
      placeChild(
        this,
        CoverArt,
        "cover",
        {
          x: p.x,
          y: topBoundary,
          w: Math.max(1, splitCover - p.x),
          h: Math.max(1, pageBox.b - topBoundary),
        },
        {
          trackId: t.id,
          lang: langVal,
          imageRev: p.imageRev,
          playing: player.isPlaying,
          coverX,
          coverY,
          coverSize: coverS,
          coverRadius,
        },
      );
      placeChild(
        this,
        CoverInfo,
        "info",
        {
          x: splitCover,
          y: topBoundary,
          w: Math.max(1, pageBox.r - splitCover),
          h: Math.max(1, splitCP - topBoundary),
        },
        {
          variant: "landscape",
          trackId: t.id,
          meta: `${t.name}:${t.artist}:${infoMeta(t)}`,
          showCover: false,
          lang: langVal,
          imageRev: p.imageRev,
          playing: player.isPlaying,
          coverX,
          coverY,
          coverSize: 0,
          coverRadius,
          titleX: lx0,
          titleY,
          titleSize,
          titleMax: lw0,
          titleAlign: "left",
          artistY,
          metaY,
          showMeta: showAlbum,
        },
      );
      this.controls(
        p,
        lx0,
        lw0,
        progressY,
        transportY,
        secondaryY,
        {
          playD,
          sideD,
          playCx: rowPlayCx,
          gapT: gapCtrl,
          compact,
          modeW,
          modeH: compact ? 28 : 30,
          queueCx,
        },
        splitCover,
      );
      return;
    }
    // single
    const pad = p.lw < 350 ? 16 : Math.max(20, Math.min(30, p.lw * 0.055));
    const contentW = p.full ? p.lw - 2 * pad : Math.min(p.lw, 560);
    const bx = p.full ? p.lx + pad : p.lx + (p.lw - contentW) / 2;
    const bw = contentW;
    const cx = bx + bw / 2;
    const headerH = p.full ? 58 : 0;
    const avail = p.lh - headerH;
    const compact = p.lw < 350 || avail < 600;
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
    const vTop = p.full ? (compact ? 8 : 16) : 12;
    const vBottom = p.full ? (compact ? 8 : 16) : 12;
    const coverS = Math.max(
      48,
      Math.min(Math.min(bw, 360), avail - fixed - vTop - vBottom),
    );
    const total = coverS + fixed;
    const extra = avail - total - vTop - vBottom;
    const overflow = extra < -0.5;
    const baseTop = p.ly + headerH + (overflow ? 4 : vTop + extra * 0.4);
    const startY = baseTop;
    const coverY = startY - (compact ? 4 : 7);
    const coverRadius = Math.round(clamp(coverS * 0.065, 16, 28));
    let y = startY + coverS + infoGap;
    const titleY = y + titleH / 2;
    y += titleH + 5;
    const artistY = y + 9.5;
    y += 19;
    let metaY = 0;
    if (showAlbum) {
      y += 4;
      metaY = y + 7.5;
      y += 15;
    }
    y += g2;
    const progressY = y;
    y += PROG_H + g3;
    const transportY = y;
    y += ctrlH + g4;
    const secondaryY = y;
    const topBoundary = p.full
      ? gc(p.y + headerH, pr)
      : Math.min(p.y, gf(coverY, pr));
    const splitCP = gf(progressY, pr);
    if (p.full)
      placeChild(
        this,
        NowPlayingHeader,
        "np-header",
        {
          x: p.x,
          y: p.y,
          w: p.w,
          h: Math.max(1, gc(p.y + headerH, pr) - p.y),
        },
        {
          variant: "single",
          bx,
          by: p.ly,
          bw,
          full: p.full,
          lang: langVal,
          trackId: t.id,
        },
      );
    placeChild(
      this,
      CoverInfo,
      "cover-info",
      {
        x: p.x,
        y: topBoundary,
        w: p.w,
        h: Math.max(1, splitCP - topBoundary),
      },
      {
        variant: "single",
        trackId: t.id,
        meta: `${t.name}:${t.artist}:${infoMeta(t)}`,
        showCover: true,
        lang: langVal,
        imageRev: p.imageRev,
        playing: player.isPlaying,
        coverX: cx - coverS / 2,
        coverY,
        coverSize: coverS,
        coverRadius,
        titleX: cx,
        titleY,
        titleSize,
        titleMax: bw,
        titleAlign: "center",
        artistY,
        metaY,
        showMeta: showAlbum,
      },
    );
    this.controls(p, bx, bw, progressY, transportY, secondaryY, {
      playD,
      sideD,
      playCx: cx,
      gapT: compact ? 8 : 12,
      compact,
      modeW: compact ? 58 : 68,
      modeH: compact ? 30 : 32,
      queueCx: bx + bw - sideD / 2,
    });
  }
  private controls(
    p: NowPlayingPageProps,
    x: number,
    w: number,
    progress: number,
    transport: number,
    secondary: number,
    layout: Omit<TransportCfg, "cy" | "modeX" | "queueD">,
    left = x,
  ) {
    const band = (y: number, end: number) => ({
      x: left,
      y: gf(y, this.PR),
      w: left === x ? w : p.x + p.w - left,
      h: Math.max(1, gf(end, this.PR) - gf(y, this.PR)),
    });
    const { trackId, lang } = p;
    placeChild(
      this,
      PlaybackProgress,
      "playback-progress",
      band(progress, transport),
      { trackId, drawX: x, drawY: progress, drawW: w, rev: p.rev },
    );
    placeChild(
      this,
      TransportControls,
      "transport-controls",
      band(transport, secondary),
      {
        trackId,
        lang,
        ...layout,
        cy: transport + layout.playD / 2,
        modeX: x,
        queueD: layout.sideD,
        playing: player.isPlaying,
        loopMode: player.loopMode,
      },
    );
    const landscape = p.mode === "landscape";
    placeChild(
      this,
      SecondaryControls,
      "secondary-controls",
      band(secondary, p.y + p.h),
      {
        trackId,
        lang,
        drawX: x,
        drawY: secondary,
        drawW: landscape ? Math.min(w, 420) : w,
        compact: landscape || layout.compact,
      },
    );
  }
}
