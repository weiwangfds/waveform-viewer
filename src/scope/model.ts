import { skewForChannel, store, type DatasetMeta } from "../scopeData";
import { GUTTER, MIN_CHANNEL_ROW_HEIGHT, MIN_LANE_HEIGHT } from "./constants";
import { laneRangeKey, type ManualRanges } from "./rangeSettings";
import type { LaneEntry, PlotRange } from "./types";

export function measureGutterWidth(names: string[]): number {
  let widest = 0;
  for (const name of names) {
    let width = 0;
    for (const ch of name ?? "") width += ch.charCodeAt(0) > 0x2e80 ? 10 : 6;
    if (width > widest) widest = width;
  }
  return Math.min(320, Math.max(GUTTER, Math.ceil(26 + widest)));
}

export function buildLaneEntries(groups: number[][], flags: boolean[], heights: number[]): LaneEntry[] {
  const out: LaneEntry[] = [];
  for (let gi = 0; gi < groups.length; gi++) {
    const channels = groups[gi].filter((channel) => flags[channel]);
    if (channels.length) {
      const weight = heights[gi];
      out.push({ groupIndex: gi, channels, weight: Number.isFinite(weight) && weight > 0 ? weight : 1 });
    }
  }
  return out;
}

export function computeUnitPx(viewportH: number, fitUnits: number, entries: LaneEntry[]): number {
  if (!(viewportH > 0) || !(fitUnits > 0)) return 0;
  let unit = viewportH / fitUnits;
  for (const entry of entries) {
    if (!(entry.weight > 0)) continue;
    const minHeight = Math.max(MIN_LANE_HEIGHT, entry.channels.length * MIN_CHANNEL_ROW_HEIGHT);
    unit = Math.max(unit, minHeight / entry.weight);
  }
  return unit;
}

export function scaleLaneHeights(weights: number[], unit: number): number[] {
  return weights.map((weight) => weight * unit);
}

export function measureLaneBounds(heights: number[], lane: number): { top: number; height: number } {
  let top = 0;
  for (let i = 0; i < lane; i++) top += heights[i] ?? 0;
  return { top, height: heights[lane] ?? 0 };
}

export function laneAtHeight(heights: number[], y: number): number {
  const count = heights.length;
  if (!count) return -1;
  let acc = 0;
  for (let i = 0; i < count; i++) {
    acc += heights[i] ?? 0;
    if (y < acc || i === count - 1) return i;
  }
  return count - 1;
}

export function makePlotRange(min: number, max: number): PlotRange {
  if (!(max > min)) {
    const pad = Math.max(Math.abs(max || 0) * 0.05, 0.005);
    min -= pad;
    max += pad;
  }
  const rawSpan = max - min;
  return { min, max, y0: min - rawSpan * 0.08, y1: max + rawSpan * 0.08 };
}

function visibleExtent(channel: number, x0: number, x1: number, m: DatasetMeta): [number, number] {
  const len = store.length();
  if (len > 0) {
    const skew = skewForChannel(channel);
    let i0 = store.lowerBound(x0 - skew);
    let i1 = store.upperBound(x1 - skew);
    if (i0 > 0) i0--;
    if (i1 < len) i1++;
    if (i1 <= i0) {
      i0 = Math.max(0, Math.min(len - 1, i0));
      i1 = Math.min(len, i0 + 1);
    }
    const extent = store.extent(channel, i0, i1);
    if (Number.isFinite(extent[0]) && Number.isFinite(extent[1])) return [extent[0], extent[1]];
  }
  const r = m.ranges[channel];
  return [r.min, r.max];
}

// Default: each separate channel uses its own full min/max, kept fixed across
// views; a merged lane uses the combined max/min of its channels. AUTO: each
// lane fits the visible time window. A range set by hand wins over both.
export function computeLaneRanges(
  m: DatasetMeta,
  lanes: number[][],
  autoRange: boolean,
  range: [number, number],
  manual: ManualRanges = {},
): PlotRange[] {
  return autoLaneRanges(m, lanes, autoRange, range).map((plot, lane) => {
    const fixed = manual[laneRangeKey(lanes[lane])];
    return fixed ? makePlotRange(fixed.min, fixed.max) : plot;
  });
}

function autoLaneRanges(
  m: DatasetMeta,
  lanes: number[][],
  autoRange: boolean,
  range: [number, number],
): PlotRange[] {
  const out: PlotRange[] = [];
  if (autoRange) {
    const [x0, x1] = range;
    for (const channels of lanes) {
      let min = Infinity;
      let max = -Infinity;
      for (const channel of channels) {
        const [cmin, cmax] = visibleExtent(channel, x0, x1, m);
        if (Number.isFinite(cmin) && cmin < min) min = cmin;
        if (Number.isFinite(cmax) && cmax > max) max = cmax;
      }
      if (!Number.isFinite(min) || !Number.isFinite(max)) {
        min = 0;
        max = 1;
      }
      out.push(makePlotRange(min, max));
    }
    return out;
  }
  let globalMin = Infinity;
  let globalMax = -Infinity;
  for (const r of m.ranges) {
    if (Number.isFinite(r.min) && r.min < globalMin) globalMin = r.min;
    if (Number.isFinite(r.max) && r.max > globalMax) globalMax = r.max;
  }
  if (!Number.isFinite(globalMin) || !Number.isFinite(globalMax)) {
    globalMin = 0;
    globalMax = 1;
  }
  const globalRange = makePlotRange(globalMin, globalMax);
  for (const channels of lanes) {
    if (channels.length <= 1) {
      const r = m.ranges[channels[0]];
      if (r && Number.isFinite(r.min) && Number.isFinite(r.max)) out.push(makePlotRange(r.min, r.max));
      else out.push({ ...globalRange });
      continue;
    }
    let min = Infinity;
    let max = -Infinity;
    for (const channel of channels) {
      const r = m.ranges[channel];
      if (Number.isFinite(r.min) && r.min < min) min = r.min;
      if (Number.isFinite(r.max) && r.max > max) max = r.max;
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) out.push({ ...globalRange });
    else out.push(makePlotRange(min, max));
  }
  return out;
}

export function buildChannelLanes(channelCount: number, lanes: number[][]): number[] {
  const out = new Array<number>(channelCount).fill(-1);
  for (let li = 0; li < lanes.length; li++) {
    for (const channel of lanes[li]) out[channel] = li;
  }
  return out;
}

export function laneEntriesFor(entries: LaneEntry[]): number[][] {
  return entries.map((entry) => entry.channels);
}

export function laneWeightsFor(entries: LaneEntry[]): number[] {
  return entries.map((entry) => entry.weight);
}

export function totalLaneHeight(heights: number[]): number {
  return heights.reduce((a, b) => a + b, 0);
}

