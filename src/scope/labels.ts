import {
  channelLabel,
  formatFrequency,
  formatTimeValue,
  type AnnotationState,
  type CursorLine,
  type DatasetMeta,
  type MeasureState,
} from "../scopeData";
import { t } from "nsh/i18n";
import { annotationShapeLabel } from "./annotations";
import { HIT_PIXELS } from "./constants";
import type { HoverInfo, PlotHit, PlotRange } from "./types";

export interface HoverInput {
  frac: { fx: number; fy: number } | null;
  meta: DatasetMeta | null;
  dataLength: number;
  plotWidth: number;
  plotHeight: number;
  lanes: number[][];
  laneAtY: (y: number) => number;
  laneRanges: PlotRange[];
  lanePixelBounds: (lane: number) => { top: number; height: number };
  x0: number;
  x1: number;
  sample: (channel: number, time: number) => number;
}

export interface WaveformHitInput {
  frac: { fx: number; fy: number } | null;
  meta: DatasetMeta | null;
  plotWidth: number;
  plotHeight: number;
  lanes: number[][];
  laneAtY: (y: number) => number;
  laneRanges: PlotRange[];
  lanePixelBounds: (lane: number) => { top: number; height: number };
  x0: number;
  x1: number;
  sample: (channel: number, time: number) => number;
  extent: (channel: number, time: number, halfSpan: number) => [number, number];
}

export function hitsWaveformEnvelope(input: WaveformHitInput): boolean {
  const {
    frac,
    meta,
    plotWidth,
    plotHeight,
    lanes,
    laneAtY,
    laneRanges,
    lanePixelBounds,
    x0,
    x1,
    sample,
    extent,
  } = input;
  if (!frac || !meta || !(plotWidth > 0) || !(plotHeight > 0) || !lanes.length) return false;
  const pointerY = frac.fy * plotHeight;
  const lane = laneAtY(pointerY);
  if (lane < 0 || lane >= lanes.length) return false;
  const range = laneRanges[lane];
  if (!range) return false;
  const bounds = lanePixelBounds(lane);
  const laneHeight = bounds.height;
  const padY = Math.min(7, laneHeight * 0.08);
  const traceHeight = Math.max(1, laneHeight - padY * 2);
  const span = x1 - x0;
  if (!(span > 0)) return false;
  const time = x0 + frac.fx * span;
  const halfSpan = span / plotWidth / 2;
  const rangeSpan = range.y1 - range.y0;
  if (!(rangeSpan > 0)) return false;
  for (const channel of lanes[lane]) {
    const value = sample(channel, time);
    if (Number.isFinite(value)) {
      const waveYPx = bounds.top + padY + ((range.y1 - value) / rangeSpan) * traceHeight;
      if (Math.abs(waveYPx - pointerY) <= HIT_PIXELS) return true;
    }
    const [lo, hi] = extent(channel, time, halfSpan);
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) continue;
    const yA = bounds.top + padY + ((range.y1 - hi) / rangeSpan) * traceHeight;
    const yB = bounds.top + padY + ((range.y1 - lo) / rangeSpan) * traceHeight;
    const topEdge = Math.min(yA, yB) - HIT_PIXELS;
    const bottomEdge = Math.max(yA, yB) + HIT_PIXELS;
    if (pointerY >= topEdge && pointerY <= bottomEdge) return true;
  }
  return false;
}

export function buildHoverInfo(input: HoverInput): HoverInfo | null {
  const { frac, meta, dataLength, plotWidth, plotHeight, lanes, laneAtY, laneRanges, lanePixelBounds, x0, x1, sample } = input;
  if (!frac || !meta || !dataLength || !(plotWidth > 0) || !(plotHeight > 0)) return null;
  if (!lanes.length) return null;
  const y = frac.fy * plotHeight;
  const lane = laneAtY(y);
  if (lane < 0 || lane >= lanes.length) return null;
  const range = laneRanges[lane];
  if (!range) return null;
  const bounds = lanePixelBounds(lane);
  const top = bounds.top;
  const laneHeight = bounds.height;
  const padY = Math.min(7, laneHeight * 0.08);
  const traceHeight = Math.max(1, laneHeight - padY * 2);
  const span = x1 - x0;
  if (!(span > 0)) return null;
  const time = x0 + frac.fx * span;
  const pointerY = frac.fy * plotHeight;
  const halfSpan = span / plotWidth / 2;
  const rangeSpan = range.y1 - range.y0;
  if (!(rangeSpan > 0)) return null;
  let bestChannel = -1;
  let bestValue = NaN;
  let bestDistance = Infinity;
  let bestFrac = 0;
  for (const channel of lanes[lane]) {
    const value = sample(channel, time);
    if (!Number.isFinite(value)) continue;
    const waveYPx = top + padY + ((range.y1 - value) / rangeSpan) * traceHeight;
    const waveFrac = waveYPx / plotHeight;
    const distance = Math.abs(waveYPx - pointerY);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestChannel = channel;
      bestValue = value;
      bestFrac = waveFrac;
    }
  }
  if (bestChannel < 0 || bestDistance > HIT_PIXELS) return null;
  return { channel: bestChannel, time, value: bestValue, fx: frac.fx, fy: frac.fy, pyFrac: bestFrac, x0, x1 };
}

export function buildMarkerLabel(state: MeasureState, laneOf: number[], x0: number, x1: number): string {
  if (!state.lines.length) return "";
  const span = x1 - x0;
  const parts: string[] = [];
  const xLines = state.lines.filter((line) => line.mode === "x").slice().sort((a, b) => a.id - b.id);
  const yLines = state.lines
    .filter((line) => line.mode === "y" && line.channel >= 0 && laneOf[line.channel] >= 0)
    .slice()
    .sort((a, b) => a.id - b.id);
  for (const line of xLines) parts.push(`${line.label} ${formatTimeValue(line.time, span)}`);
  const xSorted = xLines.slice().sort((a, b) => a.time - b.time);
  if (xSorted.length >= 2) {
    for (let i = 0; i < xSorted.length - 1; i++) {
      const a = xSorted[i];
      const b = xSorted[i + 1];
      const dt = Math.abs(b.time - a.time);
      parts.push(
        t("scope.marker.dt", {
          a: a.label,
          b: b.label,
          dt: formatTimeValue(dt, span),
          freq: formatFrequency(dt),
        }),
      );
    }
    if (xSorted.length >= 3) {
      const a = xSorted[0];
      const b = xSorted[xSorted.length - 1];
      const dt = Math.abs(b.time - a.time);
      parts.push(
        t("scope.marker.totalDt", {
          a: a.label,
          b: b.label,
          dt: formatTimeValue(dt, span),
          freq: formatFrequency(dt),
        }),
      );
    }
  }
  for (const line of yLines) parts.push(`${line.label} ${line.value.toFixed(3)}`);
  const effectiveLane = (line: CursorLine) => laneOf[line.channel];
  const laneKeys: number[] = [];
  for (const line of yLines) {
    const key = effectiveLane(line);
    if (!laneKeys.includes(key)) laneKeys.push(key);
  }
  for (const key of laneKeys) {
    const group = yLines.filter((line) => effectiveLane(line) === key).slice().sort((a, b) => a.value - b.value);
    if (group.length < 2) continue;
    for (let i = 0; i < group.length - 1; i++) {
      const a = group[i];
      const b = group[i + 1];
      parts.push(t("scope.marker.dv", { a: a.label, b: b.label, dv: Math.abs(b.value - a.value).toFixed(3) }));
    }
    if (group.length >= 3) {
      const a = group[0];
      const b = group[group.length - 1];
      parts.push(
        t("scope.marker.totalDv", { a: a.label, b: b.label, dv: Math.abs(b.value - a.value).toFixed(3) }),
      );
    }
  }
  return parts.join(t("common.listSeparator"));
}

export function buildAnnotationLabel(state: AnnotationState, x0: number, x1: number): string {
  if (!state.items.length || !(x1 > x0)) return "";
  const span = x1 - x0;
  const visible = state.items
    .filter((annotation) => {
      const end =
        annotation.endTime !== null && annotation.endTime > annotation.time
          ? annotation.endTime
          : annotation.time;
      return end >= x0 && annotation.time <= x1;
    })
    .slice()
    .sort((a, b) => a.time - b.time || a.id - b.id);
  if (!visible.length) return "";
  const parts = visible.map((annotation) => {
    const end = annotation.endTime;
    const name = annotation.text.trim() || annotationShapeLabel(annotation.shape);
    if (end !== null && end > annotation.time) {
      return t("scope.annotationItemRange", {
        name,
        start: formatTimeValue(annotation.time, span),
        end: formatTimeValue(end, span),
      });
    }
    return t("scope.annotationItem", { name, time: formatTimeValue(annotation.time, span) });
  });
  return `${t("scope.annotationPrefix")}${parts.join(t("common.listSeparator"))}`;
}

export function buildCursorLabel(
  lanes: number[][],
  hasMeta: boolean,
  x0: number,
  x1: number,
  hover: HoverInfo | null,
  markers: string,
  annotations = "",
  channels = 0,
): string {
  const base =
    lanes.length > 1
      ? t("scope.view.split")
      : lanes.length === 1 && lanes[0].length > 1
        ? t("scope.view.merged")
        : t("scope.view.single");
  if (!hasMeta) return base;
  const span = x1 - x0;
  const parts = [
    t("scope.view.withRange", {
      base,
      start: formatTimeValue(x0, span),
      end: formatTimeValue(x1, span),
    }),
  ];
  if (hover) {
    parts.push(
      t("scope.view.hover", {
        channel: channelLabel(hover.channel, channels),
        value: hover.value.toFixed(3),
        time: formatTimeValue(hover.time, span),
      }),
    );
  }
  if (markers) parts.push(markers);
  if (annotations) parts.push(annotations);
  return parts.join(t("common.listSeparator"));
}

export interface HitTestInput {
  x: number;
  y: number;
  plotWidth: number;
  plotHeight: number;
  state: MeasureState;
  laneOf: number[];
  timeToX: (time: number, width: number) => number;
  voltToY: (channel: number, value: number, height: number) => number;
}

export function hitTestMeasurement(input: HitTestInput): PlotHit | null {
  const { x, y, plotWidth, plotHeight, state, laneOf, timeToX, voltToY } = input;
  if (!(plotWidth > 0) || !(plotHeight > 0)) return null;
  let hit: PlotHit | null = null;
  const lineVisible = (line: CursorLine) =>
    line.mode === "x" || line.channel < 0 || laneOf[line.channel] >= 0;
  let best = 8.5;
  for (let i = state.lines.length - 1; i >= 0; i--) {
    const line = state.lines[i];
    if (!lineVisible(line)) continue;
    const distance =
      line.mode === "x"
        ? Math.abs(x - timeToX(line.time, plotWidth))
        : Math.abs(y - voltToY(line.channel, line.value, plotHeight));
    if (distance < best) {
      best = distance;
      hit = { kind: line.mode === "x" ? "xLine" : "yLine", lineId: line.id };
    }
  }
  const xPts: number[] = [];
  const yLanes: number[] = [];
  for (const line of state.lines) {
    if (!lineVisible(line)) continue;
    if (line.mode === "x") xPts.push(timeToX(line.time, plotWidth));
    else {
      const key = laneOf[line.channel];
      if (key >= 0 && !yLanes.includes(key)) yLanes.push(key);
    }
  }
  if (xPts.length >= 2) {
    let minX = Infinity;
    let maxX = -Infinity;
    for (const v of xPts) {
      if (v < minX) minX = v;
      if (v > maxX) maxX = v;
    }
    const arrowAnchor = state.arrowAnchor;
    const arrowY =
      arrowAnchor && laneOf[arrowAnchor.channel] >= 0
        ? voltToY(arrowAnchor.channel, arrowAnchor.value, plotHeight)
        : state.arrowY * plotHeight;
    const distance = Math.abs(y - arrowY);
    if (x >= minX - 10 && x <= maxX + 10 && distance <= 8 && distance <= best) {
      best = distance;
      hit = { kind: "xArrow" };
    }
  }
  const arrowX = state.arrowTime !== null ? timeToX(state.arrowTime, plotWidth) : state.arrowX * plotWidth;
  for (const laneKey of yLanes) {
    const ys: number[] = [];
    for (const line of state.lines) {
      if (!lineVisible(line)) continue;
      const key = laneOf[line.channel];
      if (line.mode === "y" && key === laneKey) ys.push(voltToY(line.channel, line.value, plotHeight));
    }
    if (ys.length < 2) continue;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const v of ys) {
      if (v < minY) minY = v;
      if (v > maxY) maxY = v;
    }
    const distance = Math.abs(x - arrowX);
    if (y >= minY - 10 && y <= maxY + 10 && distance <= 8 && distance <= best) {
      best = distance;
      hit = { kind: "yArrow" };
    }
  }
  return hit;
}
