import { Path2D, pixelRatio, type CanvasRenderingContext2D } from "nsh";
import { isDark, type ChartTheme } from "nsh-o11y";
import {
  channelColor,
  channelLabel,
  formatTimeValue,
  store,
  timeAxis,
  type DatasetMeta,
} from "../scopeData";
import { drawGuides, type FrameOverlay, type GuideRegion } from "./drawGuides";
import type { GuideState } from "./guides";
import { Y_AXIS } from "./constants";
import type { BoxRect, HoverInfo, LaneAnimState, PlotRange, TriggerMarker } from "./types";

export interface WaveLanesContext {
  theme: () => ChartTheme;
  meta: () => DatasetMeta | null;
  lanes: () => number[][];
  laneRanges: () => PlotRange[];
  laneHeightsPx: () => number[];
  laneAnim: () => LaneAnimState | null;
  displayRange: () => [number, number] | null;
  currentRange: () => [number, number];
  interactive: () => boolean;
  smooth: () => boolean;
}

export function drawWaveLanes(cx: CanvasRenderingContext2D, width: number, height: number, ctx: WaveLanesContext): void {
  const { theme, meta, lanes, laneRanges, laneHeightsPx, laneAnim, displayRange, currentRange, interactive, smooth } = ctx;
  if (!(width > 0) || !(height > 0)) return;
              const t = theme();
              const dark = isDark(t);
              const m = meta();
              if (!m) return;
              const ls = lanes();
              const ranges = laneRanges();
              const laneHs = laneHeightsPx();
              const anim = laneAnim();
              const animProgress = anim?.progress ?? 0;
              const liveTops: number[] = [];
              let liveTop = 0;
              for (let i = 0; i < ls.length; i++) {
                liveTops.push(liveTop);
                liveTop += laneHs[i] ?? 0;
              }
              const [x0, x1] = displayRange() ?? currentRange();
              const ticks = timeAxis(x0, x1, width).ticks;

              cx.lineWidth = 1;
              cx.strokeStyle = t.grid;
              cx.beginPath();
              cx.moveTo(0.5, 0);
              cx.lineTo(0.5, height);
              cx.stroke();
              for (const tick of ticks) {
                const x = Math.round(((tick.value - x0) / (x1 - x0)) * width) + 0.5;
                cx.beginPath();
                cx.moveTo(x, 0);
                cx.lineTo(x, height);
                cx.stroke();
              }

              cx.lineJoin = "round";
              cx.lineCap = "butt";

              for (let lane = 0; lane < ls.length; lane++) {
                const laneChannels = ls[lane];
                const range = ranges[lane];
                const newTop = liveTops[lane] ?? 0;
                const newHeight = laneHs[lane] ?? 0;
                const old = anim?.from[laneChannels.join(",")];
                const laneTop = old ? old.top * (1 - animProgress) + newTop * animProgress : newTop;
                const laneHeight = old ? old.height * (1 - animProgress) + newHeight * animProgress : newHeight;
                cx.strokeStyle = t.grid;
                cx.lineWidth = 1;
                if (lane > 0) {
                  const y = Math.round(laneTop) + 0.5;
                  cx.beginPath();
                  cx.moveTo(0, y);
                  cx.lineTo(width, y);
                  cx.stroke();
                }
                if (!range || !(laneHeight > 0) || !laneChannels.length) continue;
                const y0 = range.y0;
                const y1 = range.y1;
                const padY = Math.min(7, laneHeight * 0.08);
                const traceHeight = Math.max(1, laneHeight - padY * 2);
                if (y0 < 0 && y1 > 0) {
                  const zero = laneTop + padY + ((y1 - 0) / (y1 - y0)) * traceHeight;
                  cx.strokeStyle = t.grid;
                  cx.lineWidth = 1;
                  cx.setLineDash([2, 3]);
                  cx.beginPath();
                  cx.moveTo(0, Math.round(zero) + 0.5);
                  cx.lineTo(width, Math.round(zero) + 0.5);
                  cx.stroke();
                  cx.setLineDash([]);
                }
                // A range set by hand may be narrower than the signal; keep its trace inside the lane.
                cx.save();
                cx.beginPath();
                cx.rect(0, laneTop, width, laneHeight);
                cx.clip();
                for (const channel of laneChannels) {
                  const d = store.trace(channel, {
                    x0,
                    x1,
                    y0,
                    y1,
                    left: 0,
                    top: laneTop + padY,
                    width,
                    height: traceHeight,
                    density: pixelRatio() * (interactive() ? 0.25 : 1),
                    smooth: smooth(),
                  });
                  if (!d) continue;
                  cx.strokeStyle = channelColor(channel, dark);
                  // Slightly thicker traces when channels overlay so merged waveforms stay distinct.
                  cx.lineWidth = laneChannels.length > 1 ? 1.8 : 1.5;
                  cx.stroke(new Path2D(d));
                }
                cx.restore();
              }
}

/** Live two-click pairing preview: a rubber band from the source guide to the
 * cursor with a running Δ readout and the highlighted target guide. */
export interface PairPreview {
  axis: "x" | "y";
  fromValue: number;
  fromChannel: number;
  x: number;
  y: number;
  targetId: number | null;
  readout: string;
}

export interface ScopeOverlayContext {
  width: number;
  height: number;
  theme: () => ChartTheme;
  meta: () => DatasetMeta | null;
  guides: () => GuideState;
  frameOverlay: () => FrameOverlay;
  pinHint: () => string | null;
  guideY: (channel: number, value: number) => number | null;
  activeGuide: () => number | null;
  onGuideRegions: (regions: GuideRegion[]) => void;
  pair: () => PairPreview | null;
  displayRange: () => [number, number] | null;
  currentRange: () => [number, number];
  channelLanes: () => number[];
  voltToY: (channel: number, value: number, height: number) => number;
  /** A voltage as the channel's lane reads it, unit included. */
  voltageText: (channel: number, value: number) => string;
  sample: (channel: number, time: number) => number;
  triggerMarker: () => TriggerMarker | null;
  boxSelection: () => BoxRect | null;
  hoverInfo: () => HoverInfo | null;
}

export function drawScopeOverlay(cx: CanvasRenderingContext2D, ctx: ScopeOverlayContext): void {
  const {
    width,
    height,
    theme,
    meta,
    displayRange,
    currentRange,
    channelLanes,
    voltToY,
    voltageText,
    sample,
    triggerMarker,
    boxSelection,
    hoverInfo,
  } = ctx;
  if (!(width > 0) || !(height > 0)) return;
  const t = theme();
  const dark = isDark(t);
  const m = meta();
  if (!m) return;
  const [x0, x1] = displayRange() ?? currentRange();
              const span0 = x1 - x0;
              const font = `${t.fontSize}px ${t.fontFamily}`;

              const chipAt = (text: string, desiredLeft: number, desiredTop: number, color: string) => {
                cx.font = font;
                const w = cx.measureText(text).width + 12;
                const h = 18;
                const left = Math.max(3, Math.min(width - w - 3, desiredLeft));
                const top = Math.max(3, Math.min(height - h - 3, desiredTop));
                cx.beginPath();
                cx.roundRect(left, top, w, h, 4);
                cx.globalAlpha = 0.95;
                cx.fillStyle = t.surface;
                cx.fill();
                cx.globalAlpha = 1;
                cx.strokeStyle = t.grid;
                cx.lineWidth = 1;
                cx.stroke();
                cx.fillStyle = color;
                cx.textAlign = "left";
                cx.textBaseline = "middle";
                cx.fillText(text, left + 6, top + h / 2);
              };

              const box = boxSelection();
              if (box) {
                const left = Math.min(box.x0, box.x1);
                const right = Math.max(box.x0, box.x1);
                const top = Math.min(box.y0, box.y1);
                const bottom = Math.max(box.y0, box.y1);
                const [x0, x1] = displayRange() ?? currentRange();
                const span = x1 - x0;
                cx.fillStyle = "rgba(59,130,246,0.14)";
                cx.fillRect(left, top, right - left, bottom - top);
                cx.strokeStyle = "#3b82f6";
                cx.lineWidth = 1.25;
                cx.setLineDash([5, 4]);
                cx.beginPath();
                cx.moveTo(Math.round(left) + 0.5, Math.round(top) + 0.5);
                cx.lineTo(Math.round(right) + 0.5, Math.round(top) + 0.5);
                cx.lineTo(Math.round(right) + 0.5, Math.round(bottom) + 0.5);
                cx.lineTo(Math.round(left) + 0.5, Math.round(bottom) + 0.5);
                cx.closePath();
                cx.stroke();
                cx.setLineDash([]);
                if (!ctx.pinHint() && span > 0 && width > 0) {
                  const t1 = x0 + (left / width) * span;
                  const t2 = x0 + (right / width) * span;
                  chipAt(
                    `${formatTimeValue(t1, span)} – ${formatTimeValue(t2, span)}`,
                    Math.min(left + 6, width - 120),
                    Math.max(top + 5, 4),
                    "#3b82f6"
                  );
                }
              }

              const info = hoverInfo();
              if (info) {
              const px = info.fx * width;
              const py = info.pyFrac * height;
              const span = info.x1 - info.x0;

              cx.strokeStyle = t.cursor;
              cx.lineWidth = 1;
              cx.setLineDash([3, 3]);
              cx.beginPath();
              cx.moveTo(Math.round(px) + 0.5, 0);
              cx.lineTo(Math.round(px) + 0.5, height);
              cx.stroke();
              cx.setLineDash([]);

              cx.beginPath();
              cx.arc(px, py, 4, 0, Math.PI * 2);
              cx.fillStyle = t.surface;
              cx.fill();
              cx.beginPath();
              cx.arc(px, py, 2.6, 0, Math.PI * 2);
              cx.fillStyle = channelColor(info.channel, dark);
              cx.fill();

              cx.font = font;
              const lines: { text: string; color: string }[] = [
                { text: `t = ${formatTimeValue(info.time, span)}`, color: t.text },
                {
                  text: `${channelLabel(info.channel, m.channels)}  ${voltageText(info.channel, info.value)}`,
                  color: channelColor(info.channel, dark),
                },
              ];
              let boxW = 0;
              for (const line of lines) boxW = Math.max(boxW, cx.measureText(line.text).width);
              boxW += 18;
              const lineH = 16;
              const boxH = lines.length * lineH + 10;
              let bx = px + 12;
              if (bx + boxW > width - 4) bx = px - 12 - boxW;
              bx = Math.max(4, Math.min(width - boxW - 4, bx));
              const by = Math.max(4, Math.min(height - boxH - 4, info.fy * height - boxH / 2));

              cx.beginPath();
              cx.roundRect(bx, by, boxW, boxH, 6);
              cx.globalAlpha = 0.96;
              cx.fillStyle = t.surface;
              cx.fill();
              cx.globalAlpha = 1;
              cx.strokeStyle = t.grid;
              cx.lineWidth = 1;
              cx.stroke();

              cx.textAlign = "left";
              cx.textBaseline = "middle";
              for (let i = 0; i < lines.length; i++) {
                cx.fillStyle = lines[i].color;
                cx.fillText(lines[i].text, bx + 9, by + 10 + i * lineH);
              }
              }
              const trigger = triggerMarker();
              if (span0 > 0 && trigger && Number.isFinite(trigger.time)) {
                const triggerX = ((trigger.time - x0) / span0) * width;
                if (triggerX >= -1 && triggerX <= width + 1) {
                  const px = Math.round(Math.max(0, Math.min(width, triggerX))) + 0.5;
                  cx.save();
                  cx.strokeStyle = "#f59e0b";
                  cx.lineWidth = 1.4;
                  cx.setLineDash([5, 4]);
                  cx.beginPath();
                  cx.moveTo(px, 0);
                  cx.lineTo(px, height);
                  cx.stroke();
                  cx.setLineDash([]);
                  const channelToLane = channelLanes();
                  for (const channel of trigger.channels) {
                    const lane = channelToLane[channel];
                    if (lane === undefined || lane < 0) continue;
                    const value = sample(channel, trigger.time);
                    if (!Number.isFinite(value)) continue;
                    const py = voltToY(channel, value, height);
                    if (!(py >= 0 && py <= height)) continue;
                    cx.beginPath();
                    cx.arc(px, py, 4, 0, Math.PI * 2);
                    cx.fillStyle = "#f59e0b";
                    cx.fill();
                    cx.lineWidth = 1.6;
                    cx.strokeStyle = t.surface;
                    cx.stroke();
                  }
                  cx.restore();
                }
              }
  ctx.onGuideRegions(drawGuides(cx, {
    state: ctx.guides(), width, height, theme: t, range: [x0, x1], fullSpan: m.span,
    voltageText, yAt: ctx.guideY, active: ctx.activeGuide(),
    pair: ctx.pair(), overlay: ctx.frameOverlay(),
  }));
  const hint = ctx.pinHint();
  if (hint) chipAt(hint, 8, 8, dark ? "#93c5fd" : "#1d4ed8");
}

export interface XAxisContext {
  width: number;
  theme: () => ChartTheme;
  meta: () => DatasetMeta | null;
  gutterWidth: () => number;
  displayRange: () => [number, number] | null;
  currentRange: () => [number, number];
}

export function drawSharedXAxis(cx: CanvasRenderingContext2D, ctx: XAxisContext): void {
  const { width, theme, meta, gutterWidth, displayRange, currentRange } = ctx;
          const t = theme();
          const m = meta();
          const plotLeft = gutterWidth() + Y_AXIS;
          if (!m || !(width > plotLeft)) return;
          const [x0, x1] = displayRange() ?? currentRange();
          const plotWidthAxis = width - plotLeft;
          const ticks = timeAxis(x0, x1, plotWidthAxis).ticks;

          cx.strokeStyle = t.grid;
          cx.lineWidth = 1;
          cx.beginPath();
          cx.moveTo(plotLeft, 0.5);
          cx.lineTo(width, 0.5);
          cx.stroke();

          cx.font = `${t.fontSize}px ${t.fontFamily}`;
          cx.fillStyle = t.muted;
          cx.textAlign = "center";
          cx.textBaseline = "top";
          for (const tick of ticks) {
            const x = plotLeft + ((tick.value - x0) / (x1 - x0)) * plotWidthAxis;
            const w = cx.measureText(tick.label).width;
            const labelX = Math.max(plotLeft + w / 2, Math.min(width - w / 2 - 2, x));
            cx.beginPath();
            cx.moveTo(Math.round(x) + 0.5, 0);
            cx.lineTo(Math.round(x) + 0.5, 4);
            cx.stroke();
            cx.fillText(tick.label, labelX, 7);
          }
}
