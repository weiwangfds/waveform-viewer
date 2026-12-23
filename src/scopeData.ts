import { signal } from "nsh";
import {
  activeBackend,
  dataRevision,
  type OpenedWave,
  type WaveBackend,
  type WaveEngine,
  installWaveBackend,
  waveCachePath,
  waveDisplayPath,
  waveSourcePath,
} from "./waveEngine";

export const MATH_CHANNELS = 2;

// Tektronix 2/3/4/5/6 Series default channel order: yellow, cyan, red, green, orange, blue, magenta.
// Dark-surface variants follow bright scope phosphor tones; light variants keep the same hue order darker for contrast on white.
const CHANNEL_COLORS_DARK = [
  "#f6c90e",
  "#22d3ee",
  "#ff5a65",
  "#32d583",
  "#ff9f43",
  "#5b9dff",
  "#e879f9",
  "#c4b5fd",
  "#f472b6",
  "#94a3b8",
];
const CHANNEL_COLORS_LIGHT = [
  "#b98200",
  "#0891b2",
  "#dc2626",
  "#15803d",
  "#c2410c",
  "#2563eb",
  "#c026d3",
  "#6d28d9",
  "#be185d",
  "#64748b",
];
export function totalChannelCount(channels: number): number {
  return channels + MATH_CHANNELS + 1;
}

export function mathChannelIndex(channels: number, slot = 0): number {
  return channels + slot;
}

export function refChannelIndex(channels: number): number {
  return channels + MATH_CHANNELS;
}

export function channelLabel(index: number, channels: number): string {
  if (index === channels) return "MATH";
  if (index === channels + 1) return "M2";
  if (index === channels + 2) return "REF";
  return `CH${index}`;
}

export function channelIds(channels: number): number[] {
  return Array.from({ length: totalChannelCount(channels) }, (_, index) => index);
}

export const mathRevision = signal(0);

/** Per-channel skews in microseconds (index = physical channel; missing = 0).
 * Positive shifts that channel right (later), negative left (earlier). */
export const channelSkews = signal<number[]>([]);

/** The active skew for `channel`, in microseconds; virtual channels have none. */
export function skewForChannel(channel: number): number {
  const value = channelSkews()[channel];
  return Number.isFinite(value) && value !== 0 ? value : 0;
}

/** Replaces the active skews, pushes them to the engine (math channels
 * resample their operands by them) and bumps the analysis revision so panels
 * rerun. */
export function applyChannelSkews(next: number[]): void {
  channelSkews.set(next);
  mathRevision.update((value) => value + 1);
  try {
    activeWave?.setSkews(next);
  } catch {
    // The wave file may be between loads.
  }
}

export interface MathConfig {
  enabled: boolean;
  op: number;
  a: number;
  b: number;
}

export interface ReferenceState {
  enabled: boolean;
  path: string;
  channel: number;
  name?: string;
}

export const referenceState = signal<ReferenceState>({
  enabled: false,
  path: "",
  channel: 0,
});


export function applyMathChannel(enabled: boolean, op: number, a: number, b: number): void {
  applyMathSlot(0, { enabled, op, a, b });
}

export function applyMathSlot(slot: number, config: MathConfig): void {
  const wave = activeWave;
  if (!wave) return;
  try {
    wave.setMathChannel(slot, config.enabled ? 1 : 0, config.op, config.a, config.b);
    mathRevision.update((value) => value + 1);
  } catch {
    // The wave file may be between loads.
  }
}

export function applyReference(next: ReferenceState): void {
  const wave = activeWave;
  if (!wave) return;
  try {
    wave.setReference(next.enabled ? 1 : 0, next.enabled ? next.path : "", next.channel);
    mathRevision.update((value) => value + 1);
  } catch {
    // The wave file may be between loads.
  }
}

export async function refreshVirtualRanges(channels: number[]): Promise<void> {
  const wave = activeWave;
  const current = meta();
  if (!wave || !current || !(current.span > 0) || !channels.length) return;
  const first = current.channels;
  const total = totalChannelCount(first);
  const valid = channels.filter(
    (channel) => Number.isInteger(channel) && channel >= first && channel < total,
  );
  if (!valid.length) return;
  try {
    const flat = await wave.stats(valid, 0, current.span);
    if (activeWave !== wave) return;
    const latest = meta();
    if (!latest) return;
    const ranges = latest.ranges.slice();
    while (ranges.length < total) ranges.push({ min: 0, max: 1 });
    valid.forEach((channel, index) => {
      const min = flat[index * 20];
      const max = flat[index * 20 + 1];
      if (Number.isFinite(min) && Number.isFinite(max)) {
        ranges[channel] = { min, max };
      }
    });
    meta.set({ ...latest, ranges });
  } catch {
    // Keep the previous ranges if a virtual channel is invalid.
  }
}

export async function refreshMathRange(): Promise<void> {
  const current = meta();
  if (!current) return;
  await refreshVirtualRanges([mathChannelIndex(current.channels)]);
}

export function channelColor(index: number, dark = true): string {
  const palette = dark ? CHANNEL_COLORS_DARK : CHANNEL_COLORS_LIGHT;
  return palette[index % palette.length] ?? palette[0];
}

export interface ChannelRange {
  min: number;
  max: number;
}

export interface DatasetMeta {
  path: string;
  rows: number;
  channels: number;
  span: number; // microseconds
  step: number; // microseconds
  invalid: number;
  ranges: ChannelRange[];
}

export const meta = signal<DatasetMeta | null>(null);
export const loadError = signal<string | null>(null);

export { waveCachePath, waveDisplayPath, waveSourcePath };

export function decodeWaveMeta(displayPath: string, values: number[]): DatasetMeta {
  const rows = Math.max(0, Math.floor(values[0] ?? 0));
  const channels = Math.max(1, Math.floor(values[1] ?? 1));
  const span = Number.isFinite(values[2]) ? values[2] : 0;
  const step = Number.isFinite(values[3]) ? values[3] : 0;
  const invalid = Math.max(0, Math.floor(values[4] ?? 0));
  const ranges: ChannelRange[] = Array.from({ length: totalChannelCount(channels) }, (_, index) => {
    const min = values[5 + index * 2];
    const max = values[6 + index * 2];
    return {
      min: Number.isFinite(min) ? min : 0,
      max: Number.isFinite(max) ? max : 1,
    };
  });
  return { path: displayPath, rows, channels, span, step, invalid, ranges };
}

let activeWave: WaveEngine | null = null;

const traceOptions = (o: {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  left: number;
  top: number;
  width: number;
  height: number;
  density?: number;
  smooth?: boolean;
}) => [o.x0, o.x1, o.y0, o.y1, o.left, o.top, o.width, o.height, o.density ?? 1, o.smooth ? 1 : 0];

// Compatibility view over the Rust-backed .wfm reader used by ScopeChart.
export const store = {
  length(): number {
    const m = meta();
    return m ? m.rows : 0;
  },
  lowerBound(x: number): number {
    dataRevision();
    if (!activeWave) return 0;
    try {
      return activeWave.lowerBound(x);
    } catch {
      return 0;
    }
  },
  upperBound(x: number): number {
    dataRevision();
    if (!activeWave) return 0;
    try {
      return activeWave.upperBound(x);
    } catch {
      return store.length();
    }
  },
  nearest(x: number): number {
    dataRevision();
    if (!activeWave) return -1;
    try {
      return activeWave.nearest(x);
    } catch {
      return -1;
    }
  },
  extent(channel: number, i0: number, i1: number): [number, number] {
    dataRevision();
    if (!activeWave) return [Infinity, -Infinity];
    try {
      const range = activeWave.extent(channel, i0, i1);
      return range.length >= 2 ? [range[0], range[1]] : [Infinity, -Infinity];
    } catch {
      return [Infinity, -Infinity];
    }
  },
  y(channel: number, index: number): number {
    dataRevision();
    if (!activeWave) return NaN;
    try {
      return activeWave.y(channel, index);
    } catch {
      return NaN;
    }
  },
  valuesAt(time: number): number[] {
    dataRevision();
    const wave = activeWave;
    if (!wave) return [];
    try {
      const values = wave.valuesAt(time);
      if (!channelSkews().some((value) => Number.isFinite(value) && value !== 0)) return values;
      return values.map((value, channel) => {
        const skew = skewForChannel(channel);
        return skew === 0 ? value : wave.sample(channel, time - skew);
      });
    } catch {
      return [];
    }
  },
  trace(
    channel: number,
    options: {
      x0: number;
      x1: number;
      y0: number;
      y1: number;
      left: number;
      top: number;
      width: number;
      height: number;
      density?: number;
      smooth?: boolean;
    },
    requireCurrent = false,
  ): string {
    dataRevision();
    if (!activeWave) return "";
    // Shift the requested source window by the channel's skew: the trace
    // renderer maps source time to pixels against this window, so the path
    // lands shifted by the skew on the shared display axis.
    const skew = skewForChannel(channel);
    const shifted = skew === 0 ? options : { ...options, x0: options.x0 - skew, x1: options.x1 - skew };
    if (requireCurrent) return activeWave.trace(channel, traceOptions(shifted), true);
    try {
      return activeWave.trace(channel, traceOptions(shifted));
    } catch {
      return "";
    }
  },
};

export interface MeasurementSettings {
  exact: boolean;
  absolute: boolean;
  levels: [number, number, number];
  hysteresis: number;
}

export const initialMeasurementSettings: MeasurementSettings = {
  exact: false, absolute: false, levels: [10, 50, 90], hysteresis: 0,
};

export interface MeasurementResult {
  rows: number[][];
  total: number;
  used: number;
}

// Matches measure::DETAIL_FIELDS. The first 20 fields retain the original metric order.
const DETAIL_FIELDS = 59;

// Time-valued fields inside one detailed stats record: each timing block ends
// with the time its minimum and maximum occurred (2 fields at +5/+6), and the
// last two fields are the first rising/falling edge times.
const STATS_TIME_FIELDS: number[] = [
  ...[0, 1, 2, 3, 4].flatMap((block) => [22 + block * 7 + 5, 22 + block * 7 + 6]),
  DETAIL_FIELDS - 2,
  DETAIL_FIELDS - 1,
];

export async function computeChannelStats(channels: number[], x0: number, x1: number, settings: MeasurementSettings): Promise<MeasurementResult> {
  const wave = activeWave;
  const failed = { rows: [], total: 0, used: 0 };
  if (!wave || !channels.length) return failed;
  try {
    const options = [Number(settings.exact), Number(settings.absolute), ...settings.levels, settings.hysteresis];
    // Channels with different skews cover different source ranges, so stats
    // run once per skew group over the shifted window; the time-valued fields
    // of each row move back onto the shared display axis.
    const groups = new Map<number, number[]>();
    for (const channel of channels) {
      const skew = skewForChannel(channel);
      const group = groups.get(skew);
      if (group) group.push(channel);
      else groups.set(skew, [channel]);
    }
    const rowByChannel = new Map<number, number[]>();
    let total = 0;
    let used = 0;
    let headerSet = false;
    for (const [skew, group] of groups) {
      const flat = await wave.stats(group, x0 - skew, x1 - skew, options);
      if (wave !== activeWave || flat.length !== 2 + group.length * DETAIL_FIELDS) return failed;
      if (!headerSet) {
        total = flat[0];
        used = flat[1];
        headerSet = true;
      }
      for (let i = 0; i < group.length; i += 1) {
        const row = flat.slice(2 + i * DETAIL_FIELDS, 2 + (i + 1) * DETAIL_FIELDS)
          .map(value => Number.isFinite(value) ? value : NaN);
        if (skew !== 0) {
          for (const field of STATS_TIME_FIELDS) {
            if (Number.isFinite(row[field])) row[field] += skew;
          }
        }
        rowByChannel.set(group[i], row);
      }
    }
    const rows = channels.map((channel) => rowByChannel.get(channel) ?? new Array<number>(DETAIL_FIELDS).fill(NaN));
    return { rows, total, used };
  } catch {
    return failed;
  }
}

export async function computeChannelSpectrum(
  channel: number,
  x0: number,
  x1: number,
  window: number,
): Promise<number[]> {
  const wave = activeWave;
  const current = meta();
  if (
    !wave ||
    !current ||
    !Number.isInteger(channel) ||
    channel < 0 ||
    channel >= totalChannelCount(current.channels)
  ) {
    return [];
  }
  // Sample the window the channel's skew places on the display axis.
  const skew = skewForChannel(channel);
  try {
    return await wave.spectrum(channel, x0 - skew, x1 - skew, window);
  } catch {
    return [];
  }
}

export async function computeTriggerEvents(
  conditions: number[],
  logic: number,
  x0: number,
  x1: number,
  page: number,
): Promise<number[]> {
  const wave = activeWave;
  if (!wave || !conditions.length) return [];
  try {
    // Condition records start with the channel index; trigger search samples
    // every condition on the shared row grid, so a skew shift is exact when
    // all condition channels carry the same skew. Mixed skews search the raw
    // grid (their cross-channel alignment is not expressible scan-wide).
    const width = conditions.length % 10 === 0 ? 10 : conditions.length % 6 === 0 ? 6 : 0;
    let common = 0;
    let mixed = width === 0;
    if (!mixed) {
      common = skewForChannel(conditions[0]);
      for (let i = width; i < conditions.length; i += width) {
        if (skewForChannel(conditions[i]) !== common) {
          mixed = true;
          break;
        }
      }
    }
    if (mixed || common === 0) return await wave.triggerSearch(conditions, logic, x0, x1, page);
    const values = await wave.triggerSearch(conditions, logic, x0 - common, x1 - common, page);
    // First value is the total event count; the rest are display-axis times.
    return values.map((value, index) => (index === 0 ? value : value + common));
  } catch {
    return [];
  }
}

export async function computeChannelHistogram(
  channel: number,
  x0: number,
  x1: number,
  bins: number,
): Promise<number[]> {
  const wave = activeWave;
  const current = meta();
  if (
    !wave ||
    !current ||
    !Number.isInteger(channel) ||
    channel < 0 ||
    channel >= totalChannelCount(current.channels)
  ) {
    return [];
  }
  const skew = skewForChannel(channel);
  try {
    return await wave.histogram(channel, x0 - skew, x1 - skew, bins);
  } catch {
    return [];
  }
}

export function minViewSpan(fullSpan: number, step = 0): number {
  const floor = Math.min(fullSpan, 0.0005);
  const byStep = step > 0 && Number.isFinite(step) ? step * 4 : fullSpan / 20000;
  return Math.min(fullSpan, Math.max(byStep, floor));
}

export function clampView(a: number, b: number, fullSpan: number, step = 0): [number, number] {
  const minSpan = minViewSpan(fullSpan, step);
  let width = Math.max(minSpan, Math.min(fullSpan, b - a));
  let x0 = a;
  if (x0 < 0) x0 = 0;
  if (x0 + width > fullSpan) x0 = fullSpan - width;
  return [x0, x0 + width];
}

export function zoomRange(
  range: [number, number],
  fullSpan: number,
  factor: number,
  pivotFraction: number,
  step = 0,
): [number, number] {
  const x0 = range[0];
  const x1 = range[1];
  const oldSpan = x1 - x0;
  const pivot = x0 + oldSpan * Math.min(1, Math.max(0, pivotFraction));
  const newSpan = Math.max(minViewSpan(fullSpan, step), Math.min(fullSpan, oldSpan / factor));
  const n0 = pivot - (pivot - x0) * (newSpan / oldSpan);
  return clampView(n0, n0 + newSpan, fullSpan, step);
}

export interface TimeTick {
  value: number;
  label: string;
}

export interface TimeAxis {
  unit: string;
  ticks: TimeTick[];
}

function timeUnitForSpan(spanUs: number): { name: string; perUs: number } {
  if (spanUs >= 1000) return { name: "ms", perUs: 0.001 };
  if (spanUs >= 1) return { name: "µs", perUs: 1 };
  if (spanUs >= 0.001) return { name: "ns", perUs: 1000 };
  return { name: "ps", perUs: 1e6 };
}

export function formatTimeValue(us: number, spanUs: number): string {
  const unit = timeUnitForSpan(spanUs);
  return `${(us * unit.perUs).toFixed(3)} ${unit.name}`;
}

/** Formats a single time value with an automatically chosen s/ms/µs/ns/ps unit, fixed to three decimals. */
export function formatTimeAdaptive(us: number, _significantDigits?: number): string {
  if (!Number.isFinite(us)) return "—";
  const abs = Math.abs(us);
  if (abs === 0) return "0.000 µs";
  let value = us;
  let unit = "µs";
  if (abs >= 1e6) {
    value = us / 1e6;
    unit = "s";
  } else if (abs >= 1e3) {
    value = us / 1e3;
    unit = "ms";
  } else if (abs < 1e-3) {
    value = us * 1e6;
    unit = "ps";
  } else if (abs < 1) {
    value = us * 1e3;
    unit = "ns";
  }
  return `${value.toFixed(3)} ${unit}`;
}

export function formatFrequencyHz(hz: number): string {
  if (!Number.isFinite(hz) || !(hz > 0)) return "—";
  if (hz >= 1e9) return `${(hz / 1e9).toFixed(3)} GHz`;
  if (hz >= 1e6) return `${(hz / 1e6).toFixed(3)} MHz`;
  if (hz >= 1e3) return `${(hz / 1e3).toFixed(3)} kHz`;
  return `${hz.toFixed(3)} Hz`;
}

export function timeAxis(x0: number, x1: number, width: number): TimeAxis {
  const span = x1 - x0;
  if (!(span > 0) || !(width > 0)) return { unit: "µs", ticks: [] };
  const unit = timeUnitForSpan(span);
  const d0 = x0 * unit.perUs;
  const d1 = x1 * unit.perUs;
  const dspan = span * unit.perUs;
  const target = Math.max(3, Math.floor(width / 110));
  const raw = dspan / target;
  const power = Math.pow(10, Math.floor(Math.log10(raw)));
  const fraction = raw / power;
  const step = (fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10) * power;
  const ticks: TimeTick[] = [];
  const start = Math.ceil(d0 / step - 1e-9) * step;
  for (let i = 0; i < 200; i++) {
    const displayValue = start + i * step;
    if (displayValue > d1 + step * 1e-6) break;
    const shown = Math.abs(displayValue) < step * 1e-9 ? 0 : displayValue;
    ticks.push({ value: shown / unit.perUs, label: `${shown.toFixed(3)} ${unit.name}` });
  }
  return { unit: unit.name, ticks };
}

export async function snapGuide(time: number, range: [number, number], targets: number[]): Promise<number[]> {
  const wave = activeWave;
  if (!wave) return [];
  const pairs = Math.floor(targets.length / 2);
  if (pairs === 0) return wave.snapGuide(time, range[0], range[1], targets);
  // Targets carry [channel, voltage] pairs; channels with different skews
  // search shifted source windows, so group them and keep their pair indices.
  const groups = new Map<number, { pairs: number[]; values: number[] }>();
  for (let i = 0; i < pairs; i += 1) {
    const skew = skewForChannel(targets[i * 2]);
    let group = groups.get(skew);
    if (!group) {
      group = { pairs: [], values: [] };
      groups.set(skew, group);
    }
    group.pairs.push(i);
    group.values.push(targets[i * 2], targets[i * 2 + 1]);
  }
  if (groups.size === 1) {
    const [skew, group] = [...groups.entries()][0];
    if (skew === 0) return wave.snapGuide(time, range[0], range[1], targets);
    const result = await wave.snapGuide(time - skew, range[0] - skew, range[1] - skew, group.values);
    if (result.length < 2) return result;
    const pair = result[1] >= 0 ? group.pairs[result[1]] : -1;
    return [result[0] + skew, pair];
  }
  let best: number[] = [];
  let distance = Infinity;
  for (const [skew, group] of groups) {
    const result = await wave.snapGuide(time - skew, range[0] - skew, range[1] - skew, group.values);
    if (result.length < 2 || result[1] < 0) continue;
    const candidate = [result[0] + skew, group.pairs[result[1]]];
    const gap = Math.abs(candidate[0] - time);
    if (gap < distance) {
      distance = gap;
      best = candidate;
    }
  }
  if (best.length) return best;
  // No crossing reachable: fall back to the shared-axis sample snap.
  return wave.snapGuide(time, range[0], range[1], []);
}

export async function bookmarkSample(channel: number, time: number): Promise<number> {
  const wave = activeWave;
  if (!wave) return NaN;
  const shifted = time - skewForChannel(channel);
  const value = wave.sampleAt ? await wave.sampleAt(channel, shifted) : wave.sample(channel, shifted);
  return wave === activeWave ? value : NaN;
}

export function sampleChannel(channel: number, time: number): number {
  dataRevision();
  if (!activeWave) return NaN;
  try {
    return activeWave.sample(channel, time - skewForChannel(channel));
  } catch {
    return NaN;
  }
}

let loadSeq = 0;
let prefetchBusy = false;
let prefetchNext: { wave: WaveEngine; opts: number[] } | null = null;

export function prefetchView(x0: number, x1: number, width: number, density: number, center: number): void {
  const wave = activeWave;
  if (!wave || !(x1 > x0) || !(width > 0) || ![x0, x1, width, density, center].every(Number.isFinite)) return;
  // Skewed channels query shifted windows the shared prefetch cannot warm.
  if (channelSkews().some((value) => Number.isFinite(value) && value !== 0)) return;
  prefetchNext = { wave, opts: [x0, x1, width, density, center] };
  if (!prefetchBusy) void runPrefetch();
}

async function runPrefetch(): Promise<void> {
  prefetchBusy = true;
  try {
    while (prefetchNext) {
      const job = prefetchNext;
      prefetchNext = null;
      if (job.wave !== activeWave) continue;
      try {
        await job.wave.prefetch(job.opts);
      } catch {
        // Prefetch is best-effort; the synchronous readers still work on a miss.
      }
    }
  } finally {
    prefetchBusy = false;
    if (prefetchNext) void runPrefetch();
  }
}

export function ensureLoaded(path: string): Promise<void> {
  const seq = ++loadSeq;
  const previous = activeWave;
  activeWave = null;
  prefetchNext = null;
  try {
    previous?.dispose();
  } catch {
    // Already disposed.
  }
  meta.set(null);
  loadError.set(null);
  channelSkews.set([]);
  return (async () => {
    try {
      const currentBackend = activeBackend();
      if (!currentBackend) throw new Error("No waveform backend installed");
      const opened: OpenedWave = await currentBackend.open(path);
      if (seq !== loadSeq) {
        try {
          opened.engine.dispose();
        } catch {
          // Already disposed.
        }
        return;
      }
      const wave = opened.engine;
      activeWave = wave;
      const ref = referenceState();
      if (ref.enabled && ref.path) {
        try {
          wave.setReference(1, ref.path, ref.channel);
          mathRevision.update((value) => value + 1);
        } catch {
          // Ignore a stale reference path; the user can pick another one.
        }
      }
      meta.set(decodeWaveMeta(opened.displayPath, opened.values));
      const currentRef = referenceState();
      const currentMeta = meta();
      if (currentRef.enabled && currentRef.path && currentMeta) {
        void refreshVirtualRanges([refChannelIndex(currentMeta.channels)]);
      }
    } catch (error) {
      if (seq !== loadSeq) return;
      loadError.set(error instanceof Error ? error.message : String(error));
    }
  })();
}

export { dataRevision, installWaveBackend };
export type { OpenedWave, WaveBackend, WaveEngine };
