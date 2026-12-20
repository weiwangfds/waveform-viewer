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
    if (!activeWave) return [];
    try {
      return activeWave.valuesAt(time);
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
  ): string {
    dataRevision();
    if (!activeWave) return "";
    try {
      return activeWave.trace(channel, traceOptions(options));
    } catch {
      return "";
    }
  },
};

export async function computeChannelStats(channels: number[], x0: number, x1: number): Promise<number[][]> {
  const wave = activeWave;
  if (!wave || !channels.length) return [];
  try {
    const flat = await wave.stats(channels, x0, x1);
    return channels.map((_, index) => flat.slice(index * 20, index * 20 + 20));
  } catch {
    return channels.map(() => Array.from({ length: 20 }, () => NaN));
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
  try {
    return await wave.spectrum(channel, x0, x1, window);
  } catch {
    return [];
  }
}

export async function computeTriggerEvents(
  conditions: number[],
  logic: number,
  x0: number,
  x1: number,
): Promise<number[]> {
  const wave = activeWave;
  if (!wave || !conditions.length) return [];
  try {
    return await wave.triggerSearch(conditions, logic, x0, x1);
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
  try {
    return await wave.histogram(channel, x0, x1, bins);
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
  return `${(us * unit.perUs).toFixed(2)} ${unit.name}`;
}

/** Formats a single time value with an automatically chosen s/ms/µs/ns/ps unit and readable precision. */
export function formatTimeAdaptive(us: number): string {
  if (!Number.isFinite(us)) return "—";
  const abs = Math.abs(us);
  if (abs === 0) return "0 µs";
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
  const magnitude = Math.abs(value);
  const decimals = magnitude >= 1000 ? 0 : magnitude >= 100 ? 1 : magnitude >= 10 ? 2 : magnitude >= 1 ? 3 : 4;
  return `${value.toFixed(decimals)} ${unit}`;
}

export function formatFrequencyHz(hz: number): string {
  if (!Number.isFinite(hz) || !(hz > 0)) return "—";
  if (hz >= 1e9) return `${(hz / 1e9).toFixed(3)} GHz`;
  if (hz >= 1e6) return `${(hz / 1e6).toFixed(3)} MHz`;
  if (hz >= 1e3) return `${(hz / 1e3).toFixed(3)} kHz`;
  return `${hz.toFixed(3)} Hz`;
}

export function formatFrequency(dtUs: number): string {
  if (!(dtUs > 0)) return "—";
  return formatFrequencyHz(1e6 / dtUs);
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
  let decimals = 0;
  let scaled = step;
  while (scaled < 1 && decimals < 5) {
    scaled *= 10;
    decimals++;
  }
  const ticks: TimeTick[] = [];
  const start = Math.ceil(d0 / step - 1e-9) * step;
  for (let i = 0; i < 200; i++) {
    const displayValue = start + i * step;
    if (displayValue > d1 + step * 1e-6) break;
    const shown = Math.abs(displayValue) < step * 1e-9 ? 0 : displayValue;
    ticks.push({ value: shown / unit.perUs, label: `${shown.toFixed(decimals)} ${unit.name}` });
  }
  return { unit: unit.name, ticks };
}

export interface CursorLine {
  id: number;
  label: string; // X1, X2 … / Y1, Y2 …
  mode: "x" | "y";
  time: number; // X line position (µs)
  channel: number; // Y line lane channel (-1: merged global scale)
  value: number; // Y line voltage
}

export interface MeasureState {
  lines: CursorLine[];
  nextId: number;
  arrowX: number; // fraction: vertical arrow x for Y intervals
  arrowY: number; // fraction: horizontal arrow y for X intervals
  arrowTime: number | null; // data time for the vertical interval arrow
  arrowAnchor: AnnotationAnchor | null; // data voltage anchor for the horizontal interval arrow
}

export function emptyMeasureState(): MeasureState {
  return { lines: [], nextId: 1, arrowX: 0.5, arrowY: 0.5, arrowTime: null, arrowAnchor: null };
}

export interface AnnotationAnchor {
  channel: number;
  value: number;
}

export interface AnnotationBox {
  y0: number;
  y1: number;
  topAnchor?: AnnotationAnchor | null;
  bottomAnchor?: AnnotationAnchor | null;
}

export interface AnnotationPoint {
  time: number;
  fy: number;
  anchor?: AnnotationAnchor | null;
}

export type AnnotationShape = "text" | "range" | "rect" | "ellipse" | "arrow" | "pen";
export type AnnotationDrawTool = "range" | "rect" | "ellipse" | "arrow" | "pen";

export interface AnnotationShapeDraft {
  shape: AnnotationShape;
  time: number;
  endTime: number | null;
  box: AnnotationBox | null;
  points: AnnotationPoint[] | null;
}

export interface WaveAnnotation {
  id: number;
  text: string;
  shape: AnnotationShape;
  time: number; // anchor time in microseconds
  endTime: number | null; // range end in microseconds; null for a point annotation
  labelFy: number | null; // normalized cursor height for text annotations
  labelAnchor?: AnnotationAnchor | null; // data-space voltage anchor for text annotations
  box: AnnotationBox | null; // normalized plot height range for rect/ellipse annotations
  points: AnnotationPoint[] | null; // normalized points for arrow/pen annotations
  color: string;
}

export interface AnnotationState {
  items: WaveAnnotation[];
  nextId: number;
}

export function sampleChannel(channel: number, time: number): number {
  dataRevision();
  if (!activeWave) return NaN;
  try {
    return activeWave.sample(channel, time);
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
