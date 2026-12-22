import {
  channelLabel,
  formatTimeValue,
  type DatasetMeta,
} from "../scopeData";
import { t } from "nsh/i18n";
import { HIT_PIXELS } from "./constants";
import type { HoverInfo, PlotRange } from "./types";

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
  // A signal outside a hand-set range is drawn flattened onto the lane's edge.
  const traceTop = bounds.top + padY;
  const toTraceY = (value: number) =>
    Math.max(traceTop, Math.min(traceTop + traceHeight, traceTop + ((range.y1 - value) / rangeSpan) * traceHeight));
  for (const channel of lanes[lane]) {
    const value = sample(channel, time);
    if (Number.isFinite(value)) {
      const waveYPx = toTraceY(value);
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
  // A signal outside a hand-set range is drawn flattened onto the lane's edge.
  const traceTop = top + padY;
  const toTraceY = (value: number) =>
    Math.max(traceTop, Math.min(traceTop + traceHeight, traceTop + ((range.y1 - value) / rangeSpan) * traceHeight));
  let bestChannel = -1;
  let bestValue = NaN;
  let bestDistance = Infinity;
  let bestFrac = 0;
  for (const channel of lanes[lane]) {
    const value = sample(channel, time);
    if (!Number.isFinite(value)) continue;
    const waveYPx = toTraceY(value);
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

export function buildCursorLabel(
  lanes: number[][],
  hasMeta: boolean,
  x0: number,
  x1: number,
  hover: HoverInfo | null,
  markers: string,
  channels = 0,
  voltageText: (channel: number, value: number) => string = (_, value) => value.toFixed(3),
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
        value: voltageText(hover.channel, hover.value),
        time: formatTimeValue(hover.time, span),
      }),
    );
  }
  if (markers) parts.push(markers);
  return parts.join(t("common.listSeparator"));
}
