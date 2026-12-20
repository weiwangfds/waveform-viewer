import { Path2D, pixelRatio, type CanvasRenderingContext2D } from "nsh";
import { isDark, type ChartTheme } from "nsh-o11y";
import {
  channelColor,
  channelLabel,
  formatFrequency,
  formatTimeValue,
  store,
  timeAxis,
  type AnnotationState,
  type CursorLine,
  type DatasetMeta,
  type MeasureState,
} from "../scopeData";
import { t as tr } from "nsh/i18n";
import { Y_AXIS } from "./constants";
import type { AnnotationPreview, BoxRect, HoverInfo, LaneAnimState, PlotRange, TriggerMarker } from "./types";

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
              }
}

export interface ScopeOverlayContext {
  width: number;
  height: number;
  theme: () => ChartTheme;
  meta: () => DatasetMeta | null;
  measurement: () => MeasureState;
  annotations: () => AnnotationState;
  annotationPreview: () => AnnotationPreview | null;
  displayRange: () => [number, number] | null;
  currentRange: () => [number, number];
  channelLanes: () => number[];
  voltToY: (channel: number, value: number, height: number) => number;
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
    measurement,
    annotations,
    annotationPreview,
    displayRange,
    currentRange,
    channelLanes,
    voltToY,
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
  const meas = measurement();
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

              const drawMeasurements = () => {
                if (!(span0 > 0 && meas.lines.length > 0)) return;
                const palette = ["#f97316", "#8b5cf6", "#10b981", "#e11d48", "#eab308", "#06b6d4"];
                const measureColor = "#0ea5e9";
                const xOf = (time: number) => ((time - x0) / span0) * width;
                const laneOf = channelLanes();
                const xLines = meas.lines.filter((line) => line.mode === "x").slice().sort((a, b) => a.id - b.id);
                const yLines = meas.lines
                  .filter((line) => line.mode === "y" && line.channel >= 0 && laneOf[line.channel] >= 0)
                  .slice()
                  .sort((a, b) => a.id - b.id);
                const xColor = new Map<number, string>();
                const yColor = new Map<number, string>();
                xLines.forEach((line, i) => xColor.set(line.id, palette[i % palette.length]));
                yLines.forEach((line, i) => yColor.set(line.id, palette[i % palette.length]));

                for (const line of xLines) {
                  const color = xColor.get(line.id) ?? palette[0];
                  const x = xOf(line.time);
                  cx.strokeStyle = color;
                  cx.lineWidth = 1.2;
                  cx.setLineDash([4, 3]);
                  cx.beginPath();
                  cx.moveTo(Math.round(x) + 0.5, 0);
                  cx.lineTo(Math.round(x) + 0.5, height);
                  cx.stroke();
                  cx.setLineDash([]);
                  chipAt(`${line.label} ${formatTimeValue(line.time, span0)}`, x + 6, 4, color);
                }

                const drawHArrow = (leftX: number, rightX: number, y: number, text: string, below = false) => {
                  cx.strokeStyle = measureColor;
                  cx.fillStyle = measureColor;
                  cx.lineWidth = 1.4;
                  cx.setLineDash([]);
                  cx.beginPath();
                  cx.moveTo(leftX, y);
                  cx.lineTo(rightX, y);
                  cx.stroke();
                  cx.beginPath();
                  cx.moveTo(leftX, y);
                  cx.lineTo(leftX + 8, y - 4);
                  cx.lineTo(leftX + 8, y + 4);
                  cx.closePath();
                  cx.fill();
                  cx.beginPath();
                  cx.moveTo(rightX, y);
                  cx.lineTo(rightX - 8, y - 4);
                  cx.lineTo(rightX - 8, y + 4);
                  cx.closePath();
                  cx.fill();
                  cx.font = font;
                  const w = cx.measureText(text).width + 12;
                  chipAt(text, (leftX + rightX) / 2 - w / 2, below || y < 34 ? y + 6 : y - 24, measureColor);
                };

                const xSorted = xLines.slice().sort((a, b) => a.time - b.time);
                const arrowAnchor = meas.arrowAnchor;
                const arrowY =
                  arrowAnchor && laneOf[arrowAnchor.channel] >= 0
                    ? voltToY(arrowAnchor.channel, arrowAnchor.value, height)
                    : meas.arrowY * height;
                if (xSorted.length >= 2) {
                  for (let i = 0; i < xSorted.length - 1; i++) {
                    const a = xSorted[i];
                    const b = xSorted[i + 1];
                    const xa = xOf(a.time);
                    const xb = xOf(b.time);
                    drawHArrow(
                      Math.min(xa, xb),
                      Math.max(xa, xb),
                      arrowY,
                      `${a.label}–${b.label} Δt ${formatTimeValue(Math.abs(b.time - a.time), span0)}，f ${formatFrequency(Math.abs(b.time - a.time))}`,
                      i % 2 === 1
                    );
                  }
                  if (xSorted.length >= 3) {
                    const a = xSorted[0];
                    const b = xSorted[xSorted.length - 1];
                    const xa = xOf(a.time);
                    const xb = xOf(b.time);
                    const totalY = arrowY < height * 0.6 ? Math.min(height - 12, arrowY + 32) : Math.max(12, arrowY - 32);
                    drawHArrow(
                      Math.min(xa, xb),
                      Math.max(xa, xb),
                      totalY,
                      tr("scope.marker.totalDt", {
                        a: a.label,
                        b: b.label,
                        dt: formatTimeValue(Math.abs(b.time - a.time), span0),
                        freq: formatFrequency(Math.abs(b.time - a.time)),
                      })
                    );
                  }
                }

                for (const line of yLines) {
                  const color = yColor.get(line.id) ?? palette[0];
                  const y = voltToY(line.channel, line.value, height);
                  cx.strokeStyle = color;
                  cx.lineWidth = 1.2;
                  cx.setLineDash([4, 3]);
                  cx.beginPath();
                  cx.moveTo(0, Math.round(y) + 0.5);
                  cx.lineTo(width, Math.round(y) + 0.5);
                  cx.stroke();
                  cx.setLineDash([]);
                  chipAt(`${line.label} ${line.value.toFixed(3)}`, 4, y - 24, color);
                }

                const drawVArrow = (topY: number, bottomY: number, x: number, text: string, leftSide = false) => {
                  cx.strokeStyle = measureColor;
                  cx.fillStyle = measureColor;
                  cx.lineWidth = 1.4;
                  cx.setLineDash([]);
                  cx.beginPath();
                  cx.moveTo(x, topY);
                  cx.lineTo(x, bottomY);
                  cx.stroke();
                  cx.beginPath();
                  cx.moveTo(x, topY);
                  cx.lineTo(x - 4, topY + 8);
                  cx.lineTo(x + 4, topY + 8);
                  cx.closePath();
                  cx.fill();
                  cx.beginPath();
                  cx.moveTo(x, bottomY);
                  cx.lineTo(x - 4, bottomY - 8);
                  cx.lineTo(x + 4, bottomY - 8);
                  cx.closePath();
                  cx.fill();
                  cx.font = font;
                  const w = cx.measureText(text).width + 12;
                  let left = leftSide ? x - 10 - w : x + 10;
                  if (left < 3) left = x + 10;
                  if (left + w > width - 3) left = x - 10 - w;
                  chipAt(text, left, (topY + bottomY) / 2 - 9, measureColor);
                };

                const arrowX = meas.arrowTime !== null ? xOf(meas.arrowTime) : meas.arrowX * width;
                const laneKeys: number[] = [];
                const effectiveLane = (line: CursorLine) => laneOf[line.channel];
                for (const line of yLines) {
                  const key = effectiveLane(line);
                  if (!laneKeys.includes(key)) laneKeys.push(key);
                }
                for (const key of laneKeys) {
                  const group = yLines
                    .filter((line) => effectiveLane(line) === key)
                    .slice()
                    .sort((a, b) => a.value - b.value);
                  if (group.length < 2) continue;
                  for (let i = 0; i < group.length - 1; i++) {
                    const a = group[i];
                    const b = group[i + 1];
                    const ya = voltToY(a.channel, a.value, height);
                    const yb = voltToY(b.channel, b.value, height);
                    drawVArrow(
                      Math.min(ya, yb),
                      Math.max(ya, yb),
                      arrowX,
                      `${a.label}–${b.label} ΔV ${Math.abs(b.value - a.value).toFixed(3)}`,
                      i % 2 === 1
                    );
                  }
                  if (group.length >= 3) {
                    const a = group[0];
                    const b = group[group.length - 1];
                    const ya = voltToY(a.channel, a.value, height);
                    const yb = voltToY(b.channel, b.value, height);
                    const totalX = arrowX < width * 0.6 ? Math.min(width - 110, arrowX + 32) : Math.max(110, arrowX - 32);
                    drawVArrow(
                      Math.min(ya, yb),
                      Math.max(ya, yb),
                      totalX,
                      tr("scope.marker.totalDv", {
                        a: a.label,
                        b: b.label,
                        dv: Math.abs(b.value - a.value).toFixed(3),
                      })
                    );
                  }
                }
              }

              const annState = annotations();
              if (span0 > 0 && annState.items.length > 0) {
                const xOfAnn = (time: number) => ((time - x0) / span0) * width;
                const laneOfChannel = channelLanes();
                const yOfAnchor = (
                  anchor: { channel: number; value: number } | null | undefined,
                  fallbackY: number,
                ): number => {
                  if (!anchor) return fallbackY;
                  if ((laneOfChannel[anchor.channel] ?? -1) < 0) return fallbackY;
                  const mapped = voltToY(anchor.channel, anchor.value, height);
                  return Number.isFinite(mapped) ? mapped : fallbackY;
                };
                const visible = annState.items
                  .filter((annotation) => {
                    const end =
                      annotation.endTime !== null && annotation.endTime > annotation.time
                        ? annotation.endTime
                        : annotation.time;
                    return end >= x0 && annotation.time <= x1;
                  })
                  .slice()
                  .sort((a, b) => a.time - b.time || a.id - b.id);

                for (const annotation of visible) {
                  if (annotation.shape !== "range") continue;
                  if (annotation.endTime === null || !(annotation.endTime > annotation.time)) continue;
                  const left = Math.max(0, xOfAnn(annotation.time));
                  const right = Math.min(width, xOfAnn(annotation.endTime));
                  if (!(right > left)) continue;
                  cx.save();
                  cx.globalAlpha = 0.12;
                  cx.fillStyle = annotation.color;
                  cx.fillRect(left, 0, right - left, height);
                  cx.restore();
                }

                for (const annotation of visible) {
                  if (annotation.shape !== "rect" && annotation.shape !== "ellipse") continue;
                  if (!annotation.box) continue;
                  if (annotation.endTime === null || !(annotation.endTime > annotation.time)) continue;
                  const left = Math.max(0, xOfAnn(annotation.time));
                  const right = Math.min(width, xOfAnn(annotation.endTime));
                  const rawTop = yOfAnchor(annotation.box.topAnchor, annotation.box.y0 * height);
                  const rawBottom = yOfAnchor(annotation.box.bottomAnchor, annotation.box.y1 * height);
                  const top = Math.max(0, Math.min(rawTop, rawBottom));
                  const bottom = Math.min(height, Math.max(rawTop, rawBottom));
                  if (!(right > left) || !(bottom > top)) continue;
                  cx.save();
                  cx.globalAlpha = 0.1;
                  cx.fillStyle = annotation.color;
                  if (annotation.shape === "ellipse") {
                    cx.beginPath();
                    cx.ellipse(
                      (left + right) / 2,
                      (top + bottom) / 2,
                      (right - left) / 2,
                      (bottom - top) / 2,
                      0,
                      0,
                      Math.PI * 2,
                    );
                    cx.fill();
                  } else {
                    cx.fillRect(left, top, right - left, bottom - top);
                  }
                  cx.restore();
                  cx.strokeStyle = annotation.color;
                  cx.lineWidth = 1.5;
                  cx.setLineDash([]);
                  cx.beginPath();
                  if (annotation.shape === "ellipse") {
                    cx.ellipse(
                      (left + right) / 2,
                      (top + bottom) / 2,
                      (right - left) / 2,
                      (bottom - top) / 2,
                      0,
                      0,
                      Math.PI * 2,
                    );
                  } else {
                    cx.rect(left + 0.5, top + 0.5, Math.max(0, right - left - 1), Math.max(0, bottom - top - 1));
                  }
                  cx.stroke();
                }

                for (const annotation of visible) {
                  if (annotation.shape !== "arrow" && annotation.shape !== "pen") continue;
                  const source = annotation.points;
                  if (!source || source.length < 2) continue;
                  const pts = source.map((point) => ({
                    x: xOfAnn(point.time),
                    y: yOfAnchor(point.anchor, point.fy * height),
                  }));
                  cx.strokeStyle = annotation.color;
                  cx.fillStyle = annotation.color;
                  cx.lineWidth = 1.7;
                  cx.lineJoin = "round";
                  cx.lineCap = "round";
                  cx.setLineDash([]);
                  if (annotation.shape === "arrow") {
                    const a = pts[0];
                    const b = pts[pts.length - 1];
                    cx.beginPath();
                    cx.moveTo(a.x, a.y);
                    cx.lineTo(b.x, b.y);
                    cx.stroke();
                    const angle = Math.atan2(b.y - a.y, b.x - a.x);
                    const size = 11;
                    cx.beginPath();
                    cx.moveTo(b.x, b.y);
                    cx.lineTo(b.x - Math.cos(angle - 0.45) * size, b.y - Math.sin(angle - 0.45) * size);
                    cx.lineTo(b.x - Math.cos(angle + 0.45) * size, b.y - Math.sin(angle + 0.45) * size);
                    cx.closePath();
                    cx.fill();
                  } else {
                    cx.beginPath();
                    cx.moveTo(pts[0].x, pts[0].y);
                    for (let i = 1; i < pts.length; i++) cx.lineTo(pts[i].x, pts[i].y);
                    cx.stroke();
                  }
                }

                for (const annotation of visible) {
                  if (annotation.shape !== "text" && annotation.shape !== "range") continue;
                  const isRange = annotation.shape === "range" && annotation.endTime !== null && annotation.endTime > annotation.time;
                  const startX = xOfAnn(annotation.time);
                  const endX = isRange ? xOfAnn(annotation.endTime as number) : startX;
                  cx.strokeStyle = annotation.color;
                  cx.lineWidth = 1.3;
                  cx.setLineDash([4, 3]);
                  for (const lineX of isRange ? [startX, endX] : [startX]) {
                    if (lineX < 0 || lineX > width) continue;
                    const px = Math.round(lineX) + 0.5;
                    cx.beginPath();
                    cx.moveTo(px, 0);
                    cx.lineTo(px, height);
                    cx.stroke();
                  }
                  cx.setLineDash([]);
                }

                cx.font = font;
                const fitLabel = (text: string, maxWidth: number) => {
                  const clean = text.replace(/\s+/g, " ").trim();
                  if (cx.measureText(clean).width <= maxWidth) return clean;
                  let out = clean;
                  while (out.length > 1 && cx.measureText(`${out}…`).width > maxWidth) out = out.slice(0, -1);
                  return `${out}…`;
                };
                const occupied: { left: number; right: number; top: number; bottom: number }[] = [];
                for (const annotation of visible) {
                  const labelFyY =
                    annotation.labelFy !== null
                      ? yOfAnchor(annotation.labelAnchor, annotation.labelFy * height)
                      : null;
                  if (annotation.shape === "text" && labelFyY !== null) {
                    const ax = xOfAnn(annotation.time);
                    const ay = labelFyY;
                    if (ax >= -6 && ax <= width + 6 && ay >= 0 && ay <= height) {
                      cx.beginPath();
                      cx.arc(Math.max(0, Math.min(width, ax)), Math.max(0, Math.min(height, ay)), 4, 0, Math.PI * 2);
                      cx.fillStyle = annotation.color;
                      cx.fill();
                      cx.strokeStyle = t.surface;
                      cx.lineWidth = 2;
                      cx.stroke();
                    }
                  }
                  if (!annotation.text.trim()) continue;
                  const isRange = annotation.endTime !== null && annotation.endTime > annotation.time;
                  const startX = xOfAnn(annotation.time);
                  const endX = isRange ? xOfAnn(annotation.endTime as number) : startX;
                  const leftX = Math.min(startX, endX);
                  const rightX = Math.max(startX, endX);
                  const points = annotation.points;
                  const anchorTime =
                    annotation.shape === "arrow" || annotation.shape === "pen"
                      ? points && points.length
                        ? Math.min(...points.map((point) => point.time))
                        : annotation.time
                      : annotation.time;
                  const anchorX = Math.max(0, Math.min(width, xOfAnn(anchorTime)));
                  const label = fitLabel(annotation.text, 220);
                  const chipW = cx.measureText(label).width + 12;
                  const isCursorText = annotation.shape === "text" && labelFyY !== null;
                  const cursorY = labelFyY !== null ? labelFyY : 4;
                  const cursorX = Math.max(0, Math.min(width, xOfAnn(annotation.time)));
                  const desiredLeft = isCursorText
                    ? cursorX + 10 + chipW <= width - 3
                      ? cursorX + 10
                      : Math.max(3, cursorX - 10 - chipW)
                    : Math.max(
                        3,
                        Math.min(
                          width - chipW - 3,
                          annotation.shape === "text" || annotation.shape === "range" ? anchorX + 6 : anchorX + 4,
                        ),
                      );
                  const shapeTop =
                    annotation.box !== null
                      ? Math.min(
                          yOfAnchor(annotation.box.topAnchor, annotation.box.y0 * height),
                          yOfAnchor(annotation.box.bottomAnchor, annotation.box.y1 * height),
                        )
                      : points && points.length
                        ? Math.min(...points.map((point) => yOfAnchor(point.anchor, point.fy * height)))
                        : 0;
                  let top = isCursorText
                    ? Math.max(3, Math.min(height - 21, cursorY - 22))
                    : annotation.shape === "text" || annotation.shape === "range"
                      ? 4
                      : Math.max(3, Math.min(height - 21, shapeTop + 4));
                  for (let row = 0; row < 14; row++) {
                    if (top + 18 > height - 3) {
                      top = Math.max(3, height - 21);
                      break;
                    }
                    const overlaps = occupied.some(
                      (o) =>
                        !(
                          desiredLeft + chipW < o.left - 2 ||
                          desiredLeft > o.right + 2 ||
                          top + 18 < o.top - 2 ||
                          top > o.bottom + 2
                        ),
                    );
                    if (!overlaps) break;
                    top += 21;
                  }
                  occupied.push({ left: desiredLeft, right: desiredLeft + chipW, top, bottom: top + 18 });
                  chipAt(label, desiredLeft, top, annotation.color);
                }
              }

              const preview = annotationPreview();
              if (preview) {
                const left = Math.max(0, Math.min(width, Math.min(preview.x0, preview.x1)));
                const right = Math.max(0, Math.min(width, Math.max(preview.x0, preview.x1)));
                const top = Math.max(0, Math.min(height, Math.min(preview.y0, preview.y1)));
                const bottom = Math.max(0, Math.min(height, Math.max(preview.y0, preview.y1)));
                const previewColor = "#3b82f6";
                cx.strokeStyle = previewColor;
                cx.fillStyle = previewColor;
                cx.lineWidth = 1.5;
                cx.setLineDash([5, 4]);
                cx.lineJoin = "round";
                cx.lineCap = "round";
                if (preview.tool === "range") {
                  cx.save();
                  cx.globalAlpha = 0.12;
                  cx.fillRect(left, 0, right - left, height);
                  cx.restore();
                  cx.beginPath();
                  cx.moveTo(Math.round(left) + 0.5, 0);
                  cx.lineTo(Math.round(left) + 0.5, height);
                  cx.moveTo(Math.round(right) + 0.5, 0);
                  cx.lineTo(Math.round(right) + 0.5, height);
                  cx.stroke();
                } else if (preview.tool === "rect") {
                  cx.save();
                  cx.globalAlpha = 0.12;
                  cx.fillRect(left, top, right - left, bottom - top);
                  cx.restore();
                  cx.strokeRect(left + 0.5, top + 0.5, Math.max(0, right - left - 1), Math.max(0, bottom - top - 1));
                } else if (preview.tool === "ellipse") {
                  cx.save();
                  cx.globalAlpha = 0.12;
                  cx.beginPath();
                  cx.ellipse(
                    (left + right) / 2,
                    (top + bottom) / 2,
                    Math.max(0.5, (right - left) / 2),
                    Math.max(0.5, (bottom - top) / 2),
                    0,
                    0,
                    Math.PI * 2,
                  );
                  cx.fill();
                  cx.restore();
                  cx.beginPath();
                  cx.ellipse(
                    (left + right) / 2,
                    (top + bottom) / 2,
                    Math.max(0.5, (right - left) / 2),
                    Math.max(0.5, (bottom - top) / 2),
                    0,
                    0,
                    Math.PI * 2,
                  );
                  cx.stroke();
                } else if (preview.tool === "arrow") {
                  cx.beginPath();
                  cx.moveTo(preview.x0, preview.y0);
                  cx.lineTo(preview.x1, preview.y1);
                  cx.stroke();
                  const angle = Math.atan2(preview.y1 - preview.y0, preview.x1 - preview.x0);
                  const size = 11;
                  cx.setLineDash([]);
                  cx.beginPath();
                  cx.moveTo(preview.x1, preview.y1);
                  cx.lineTo(
                    preview.x1 - Math.cos(angle - 0.45) * size,
                    preview.y1 - Math.sin(angle - 0.45) * size,
                  );
                  cx.lineTo(
                    preview.x1 - Math.cos(angle + 0.45) * size,
                    preview.y1 - Math.sin(angle + 0.45) * size,
                  );
                  cx.closePath();
                  cx.fill();
                } else if (preview.tool === "pen" && preview.points.length > 1) {
                  cx.beginPath();
                  cx.moveTo(preview.points[0].x, preview.points[0].y);
                  for (let i = 1; i < preview.points.length; i++) {
                    cx.lineTo(preview.points[i].x, preview.points[i].y);
                  }
                  cx.stroke();
                }
                cx.setLineDash([]);
              }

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
                if (span > 0 && width > 0) {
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
                  text: `${channelLabel(info.channel, m.channels)}  ${info.value.toFixed(3)}`,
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
              drawMeasurements();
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
