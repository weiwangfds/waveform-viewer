import {
  dataRevision,
  installWaveBackend,
  type OpenedWave,
  type WaveBackend,
  type WaveEngine,
} from "./waveEngine";
import { totalChannelCount } from "./scopeData";
import { parseCatalogResponse, type CatalogCommand, type CatalogState } from "./libraryFolders";

/** Browser XHR, used for chunk uploads: fetch() reports no upload progress.
 * Structurally declared because the app compiles without the DOM lib; the
 * web build runs inside a browser, which provides the global. */
declare const XMLHttpRequest: {
  new (): {
    open(method: string, url: string): void;
    send(body: Blob): void;
    status: number;
    responseText: string;
    upload: {
      onprogress: ((event: { lengthComputable: boolean; loaded: number }) => void) | null;
    };
    onload: (() => void) | null;
    onerror: (() => void) | null;
    onabort: (() => void) | null;
  };
};

export type MathSlotConfig = {
  enabled: boolean;
  op: number;
  a: number;
  b: number;
};

export type ReferenceConfig = {
  enabled: boolean;
  path: string;
  channel: number;
};

export interface WebBackendOptions {
  /** API base URL, `/api` by default (same origin deployment). */
  apiBase?: string;
}

const TRACE_CACHE_LIMIT = 192;
const VALUES_CACHE_LIMIT = 96;
const SAMPLE_CACHE_LIMIT = 512;
const EXTENT_CACHE_LIMIT = 128;

function errorFromBody(body: string, status: number): string {
  if (!body) return `HTTP ${status}`;
  try {
    const parsed = JSON.parse(body) as { error?: unknown };
    if (parsed && typeof parsed.error === "string" && parsed.error) return parsed.error;
  } catch {
    // Use the raw body below.
  }
  return body.trim() || `HTTP ${status}`;
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(errorFromBody(text, response.status));
  }
  return (await response.json()) as T;
}

function putOldest<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > limit) {
    const first = map.keys().next();
    if (first.done) break;
    map.delete(first.value);
  }
}

type TraceEntry = { trace: string; opts: number[] };
type TraceRequest = { channel: number; options: number[]; key: string };

// Maximum interval between trace refreshes while dragging/zooming. Leading
// fetches are throttled rather than purely trailing-debounced, so newly
// exposed time ranges during a long pan fill in while the drag is active.
const TRACE_DEBOUNCE_MS = 90;
const TRACE_FOLLOWUP_MS = 80;

function formatPathCoord(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? "0" : String(rounded);
}

/**
 * Re-projects an already-fetched screen-space trace path onto a new viewport
 * while the exact trace request is in flight (stale-while-revalidate). This is
 * what keeps zoom/pan continuous instead of blinking the waveform out.
 */
export function transformTracePath(trace: string, from: number[], to: number[]): string {
  if (!trace || from.length < 8 || to.length < 8) return "";
  const [ox0, ox1, oy0, oy1, oleft, otop, owidth, oheight] = from;
  const [nx0, nx1, ny0, ny1, nleft, ntop, nwidth, nheight] = to;
  if (
    ![
      ox0, ox1, oy0, oy1, oleft, otop, owidth, oheight,
      nx0, nx1, ny0, ny1, nleft, ntop, nwidth, nheight,
    ].every(Number.isFinite) ||
    !(ox1 > ox0) || !(nx1 > nx0) ||
    !(owidth > 0) || !(oheight > 0) || !(nwidth > 0) || !(nheight > 0)
  ) {
    return "";
  }
  const oldSpan = ox1 - ox0;
  const newSpan = nx1 - nx0;
  const sx = (oldSpan * nwidth) / (owidth * newSpan);
  const tx = nleft + ((ox0 - nx0) * nwidth) / newSpan - oleft * sx;
  let sy = 1;
  let ty = ntop - otop + (nheight - oheight) / 2;
  const oldYSpan = oy1 - oy0;
  const newYSpan = ny1 - ny0;
  if (Math.abs(oldYSpan) > 1e-12 && Math.abs(newYSpan) > 1e-12) {
    sy = (oldYSpan * nheight) / (oheight * newYSpan);
    ty = ntop + nheight - ((oy0 - ny0) * nheight) / newYSpan - (otop + oheight) * sy;
  }
  if (Math.abs(sx - 1) < 1e-9 && Math.abs(tx) < 1e-9 && Math.abs(sy - 1) < 1e-9 && Math.abs(ty) < 1e-9) {
    return trace;
  }
  // The transformed path is a stand-in redrawn per frame while the exact view
  // loads. Cap how many vertices it carries: reparsing and rebuilding an
  // over-wide full-range path per wheel frame starves the event loop and
  // makes zooming trail the hand (the exact trace replaces it shortly).
  let vertexCount = 0;
  for (let i = 0; i < trace.length; i += 1) {
    const code = trace.charCodeAt(i);
    if (code === 77 || code === 76) vertexCount += 1; // "M", "L"
  }
  const stride = vertexCount > 6000 ? Math.ceil(vertexCount / 6000) : 1;
  let out = "";
  let index = 0;
  let emitted = 0;
  const length = trace.length;
  const skipSpace = () => {
    while (index < length && trace.charCodeAt(index) <= 32) index += 1;
  };
  const readNumber = (): number => {
    skipSpace();
    const start = index;
    while (index < length) {
      const code = trace.charCodeAt(index);
      if (
        (code >= 48 && code <= 57) ||
        code === 45 || code === 43 || code === 46 || code === 101 || code === 69
      ) {
        index += 1;
      } else {
        break;
      }
    }
    return Number(trace.slice(start, index));
  };
  const keep = () => {
    const keepThis = stride <= 1 || emitted % stride === 0;
    emitted += 1;
    return keepThis;
  };
  while (index < length) {
    const cmd = trace[index];
    if (cmd === "M" || cmd === "L") {
      index += 1;
      const x = readNumber();
      const y = readNumber();
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        if (index < length) index += 1;
        continue;
      }
      if (keep()) out += `${cmd}${formatPathCoord(x * sx + tx)} ${formatPathCoord(y * sy + ty)}`;
    } else if (cmd === "C") {
      index += 1;
      const x1 = readNumber();
      const y1 = readNumber();
      const x2 = readNumber();
      const y2 = readNumber();
      const x = readNumber();
      const y = readNumber();
      if (![x1, y1, x2, y2, x, y].every(Number.isFinite)) {
        if (index < length) index += 1;
        continue;
      }
      if (keep())
        out += `C${formatPathCoord(x1 * sx + tx)} ${formatPathCoord(y1 * sy + ty)} ${formatPathCoord(x2 * sx + tx)} ${formatPathCoord(y2 * sy + ty)} ${formatPathCoord(x * sx + tx)} ${formatPathCoord(y * sy + ty)}`;
    } else if (cmd === "V") {
      index += 1;
      const y = readNumber();
      if (!Number.isFinite(y)) {
        if (index < length) index += 1;
        continue;
      }
      if (keep()) out += `V${formatPathCoord(y * sy + ty)}`;
    } else {
      index += 1;
    }
  }
  return out;
}

class WebWaveEngine implements WaveEngine {
  private readonly id: string;
  private readonly apiBase: string;
  private readonly rows: number;
  private readonly channels: number;
  private readonly totalChannels: number;
  private readonly step: number;
  private readonly span: number;
  private readonly initialRanges: Array<[number, number]>;
  private readonly mathSlots: MathSlotConfig[];
  private referenceConfig: ReferenceConfig;
  private skews: number[] = [];
  private configVersion = 0;
  private disposed = false;
  private readonly traceCache = new Map<string, TraceEntry>();
  private readonly traceLatest = new Map<string, TraceEntry>();
  private readonly traceDesired = new Map<string, TraceRequest>();
  private readonly traceTimers = new Map<string, number>();
  private readonly traceBusy = new Set<string>();
  private readonly valuesCache = new Map<string, number[]>();
  private readonly valuesLatest = new Map<string, number[]>();
  private readonly valuesDesired = new Map<string, { time: number; key: string }>();
  private readonly valuesTimers = new Map<string, number>();
  private readonly valuesBusy = new Set<string>();
  private readonly sampleCache = new Map<string, number>();
  private readonly sampleLatest = new Map<string, number>();
  private readonly sampleDesired = new Map<string, { channel: number; time: number; key: string }>();
  private readonly sampleTimers = new Map<string, number>();
  private readonly sampleBusy = new Set<string>();
  private readonly extentCache = new Map<string, [number, number]>();
  private readonly extentDesired = new Map<string, { channel: number; i0: number; i1: number; key: string }>();
  private readonly extentTimers = new Map<string, number>();
  private readonly extentBusy = new Set<string>();

  constructor(id: string, apiBase: string, values: number[]) {
    this.id = id;
    this.apiBase = apiBase;
    this.rows = Math.max(0, Math.floor(values[0] ?? 0));
    this.channels = Math.max(1, Math.floor(values[1] ?? 1));
    this.totalChannels = totalChannelCount(this.channels);
    this.step = Number.isFinite(values[3]) && (values[3] ?? 0) > 0 ? values[3] : 0;
    this.span = Number.isFinite(values[2]) ? values[2] : 0;
    this.initialRanges = Array.from({ length: this.totalChannels }, (_, index) => {
      const min = values[5 + index * 2];
      const max = values[6 + index * 2];
      return [
        Number.isFinite(min) ? min : 0,
        Number.isFinite(max) ? max : 1,
      ] as [number, number];
    });
    this.mathSlots = [
      { enabled: false, op: 0, a: 0, b: 1 },
      { enabled: false, op: 0, a: 0, b: 1 },
    ];
    this.referenceConfig = { enabled: false, path: "", channel: 0 };
  }

  private url(path: string): string {
    return `${this.apiBase}/files/${encodeURIComponent(this.id)}/${path}`;
  }

  private configPayload(): { math: MathSlotConfig[]; reference: ReferenceConfig; skews: number[] } {
    return {
      math: this.mathSlots.map((slot) => ({ ...slot })),
      reference: { ...this.referenceConfig },
      skews: [...this.skews],
    };
  }

  private configKey(): string {
    return `${this.configVersion}`;
  }

  private bump(): void {
    if (!this.disposed) dataRevision.update((value) => value + 1);
  }

  private indexForTime(x: number): number {
    if (!(this.rows > 0) || !(this.step > 0) || !Number.isFinite(x)) return 0;
    return Math.max(0, Math.min(this.rows, x / this.step));
  }

  length(): number {
    return this.rows;
  }

  lowerBound(x: number): number {
    if (!(this.rows > 0) || !(this.step > 0) || !Number.isFinite(x)) return 0;
    return Math.max(0, Math.min(this.rows, Math.ceil(x / this.step - 1e-9)));
  }

  upperBound(x: number): number {
    if (!(this.rows > 0) || !(this.step > 0) || !Number.isFinite(x)) return this.rows;
    return Math.max(0, Math.min(this.rows, Math.floor(x / this.step + 1e-9) + 1));
  }

  nearest(x: number): number {
    if (!(this.rows > 0)) return -1;
    if (!(this.step > 0) || !Number.isFinite(x)) return 0;
    return Math.max(0, Math.min(this.rows - 1, Math.round(x / this.step)));
  }

  extent(channel: number, i0: number, i1: number): number[] {
    const base = this.initialRanges[channel] ?? [0, 1];
    const key = `${channel}|${i0}|${i1}|${this.configKey()}`;
    const cached = this.extentCache.get(key);
    if (cached) return cached;
    // Avoid flooding the API with per-hover-pixel extent checks; coalesce to
    // the latest requested range per channel and refresh after interaction.
    const count = Math.abs(i1 - i0);
    const minSamples = Math.max(1, Math.floor(this.rows / 2000));
    if (!this.disposed && count >= minSamples) {
      const group = `${channel}|${this.configKey()}`;
      const previous = this.extentDesired.get(group);
      if (!previous || previous.key !== key) {
        this.extentDesired.set(group, { channel, i0, i1, key });
        const existingTimer = this.extentTimers.get(group);
        if (existingTimer !== undefined) {
          clearTimeout(existingTimer);
          this.extentTimers.delete(group);
        }
        if (!this.extentBusy.has(group)) {
          const timer = setTimeout(() => {
            this.extentTimers.delete(group);
            this.flushExtent(group);
          }, 80);
          this.extentTimers.set(group, timer);
        }
      }
    }
    return base;
  }

  private flushExtent(group: string): void {
    if (this.disposed || this.extentBusy.has(group)) return;
    const desired = this.extentDesired.get(group);
    if (!desired) return;
    this.extentDesired.delete(group);
    if (this.extentCache.has(desired.key)) return;
    this.extentBusy.add(group);
    const version = this.configVersion;
    void postJson<{ values: number[] }>(this.url("extent"), {
      channel: desired.channel,
      i0: desired.i0,
      i1: desired.i1,
      ...this.configPayload(),
    })
      .then((response) => {
        if (this.disposed || version !== this.configVersion) return;
        const lo = response.values[0];
        const hi = response.values[1];
        if (Number.isFinite(lo) && Number.isFinite(hi)) {
          putOldest(this.extentCache, desired.key, [lo, hi], EXTENT_CACHE_LIMIT);
          this.bump();
        }
      })
      .catch(() => {})
      .finally(() => {
        this.extentBusy.delete(group);
        if (this.disposed || version !== this.configVersion) return;
        if (this.extentDesired.has(group) && !this.extentTimers.has(group)) {
          const timer = setTimeout(() => {
            this.extentTimers.delete(group);
            this.flushExtent(group);
          }, 20);
          this.extentTimers.set(group, timer);
        }
      });
  }

  y(): number {
    return NaN;
  }

  valuesAt(time: number): number[] {
    const key = `${time}|${this.configKey()}`;
    const cached = this.valuesCache.get(key);
    if (cached) return cached;
    const group = this.configKey();
    const fallback = this.valuesLatest.get(group);
    if (!this.disposed) {
      const previous = this.valuesDesired.get(group);
      if (!previous || previous.key !== key) {
        this.valuesDesired.set(group, { time, key });
        const existingTimer = this.valuesTimers.get(group);
        if (existingTimer !== undefined) {
          clearTimeout(existingTimer);
          this.valuesTimers.delete(group);
        }
        if (!fallback) {
          this.flushValues(group);
        } else if (!this.valuesBusy.has(group)) {
          const timer = setTimeout(() => {
            this.valuesTimers.delete(group);
            this.flushValues(group);
          }, 90);
          this.valuesTimers.set(group, timer);
        }
      }
    }
    return fallback ?? Array.from({ length: this.totalChannels }, () => NaN);
  }

  private flushValues(group: string): void {
    if (this.disposed || this.valuesBusy.has(group)) return;
    const desired = this.valuesDesired.get(group);
    if (!desired) return;
    this.valuesDesired.delete(group);
    if (this.valuesCache.has(desired.key)) return;
    this.valuesBusy.add(group);
    const version = this.configVersion;
    void postJson<{ values: number[] }>(this.url("values-at"), {
      time: desired.time,
      ...this.configPayload(),
    })
      .then((response) => {
        if (this.disposed || version !== this.configVersion) return;
        putOldest(this.valuesCache, desired.key, response.values, VALUES_CACHE_LIMIT);
        putOldest(this.valuesLatest, group, response.values, 8);
        this.bump();
      })
      .catch(() => {})
      .finally(() => {
        this.valuesBusy.delete(group);
        if (this.disposed || version !== this.configVersion) return;
        if (this.valuesDesired.has(group) && !this.valuesTimers.has(group)) {
          const timer = setTimeout(() => {
            this.valuesTimers.delete(group);
            this.flushValues(group);
          }, 20);
          this.valuesTimers.set(group, timer);
        }
      });
  }

  async snapGuide(time: number, left: number, right: number, targets: number[]): Promise<number[]> {
    const response = await postJson<{ values: number[] }>(this.url("snap"), {
      time, left, right, targets, ...this.configPayload(),
    });
    return response.values;
  }

  async sampleAt(channel: number, time: number): Promise<number> {
    const version = this.configVersion;
    const { value } = await postJson<{ value: number }>(this.url("sample"), {
      channel, time, ...this.configPayload(),
    });
    return !this.disposed && version === this.configVersion && Number.isFinite(value) ? value : NaN;
  }

  sample(channel: number, time: number): number {
    const key = `${channel}|${time}|${this.configKey()}`;
    const cached = this.sampleCache.get(key);
    if (cached !== undefined) return cached;
    const group = `${channel}|${this.configKey()}`;
    const fallback = this.sampleLatest.get(group);
    if (!this.disposed) {
      const previous = this.sampleDesired.get(group);
      if (!previous || previous.key !== key) {
        this.sampleDesired.set(group, { channel, time, key });
        const existingTimer = this.sampleTimers.get(group);
        if (existingTimer !== undefined) {
          clearTimeout(existingTimer);
          this.sampleTimers.delete(group);
        }
        if (fallback === undefined) {
          this.flushSample(group);
        } else if (!this.sampleBusy.has(group)) {
          const timer = setTimeout(() => {
            this.sampleTimers.delete(group);
            this.flushSample(group);
          }, 50);
          this.sampleTimers.set(group, timer);
        }
      }
    }
    return fallback ?? NaN;
  }

  private flushSample(group: string): void {
    if (this.disposed || this.sampleBusy.has(group)) return;
    const desired = this.sampleDesired.get(group);
    if (!desired) return;
    this.sampleDesired.delete(group);
    if (this.sampleCache.has(desired.key)) return;
    this.sampleBusy.add(group);
    const version = this.configVersion;
    void postJson<{ value: number }>(this.url("sample"), {
      channel: desired.channel,
      time: desired.time,
      ...this.configPayload(),
    })
      .then((response) => {
        if (this.disposed || version !== this.configVersion) return;
        putOldest(this.sampleCache, desired.key, response.value, SAMPLE_CACHE_LIMIT);
        putOldest(this.sampleLatest, group, response.value, 16);
        this.bump();
      })
      .catch(() => {})
      .finally(() => {
        this.sampleBusy.delete(group);
        if (this.disposed || version !== this.configVersion) return;
        if (this.sampleDesired.has(group) && !this.sampleTimers.has(group)) {
          const timer = setTimeout(() => {
            this.sampleTimers.delete(group);
            this.flushSample(group);
          }, 20);
          this.sampleTimers.set(group, timer);
        }
      });
  }

  trace(channel: number, options: number[], requireCurrent = false): string {
    const key = `${channel}|${options.join(",")}|${this.configKey()}`;
    const cached = this.traceCache.get(key);
    if (cached !== undefined) return cached.trace;
    if (requireCurrent) throw new Error("Trace still loading");
    const group = `${channel}|${this.configKey()}`;
    const fallback = this.traceLatest.get(group);
    if (this.disposed) return fallback ? transformTracePath(fallback.trace, fallback.opts, options) : "";
    const previousDesired = this.traceDesired.get(group);
    if (!previousDesired || previousDesired.key !== key) {
      this.traceDesired.set(group, { channel, options: options.slice(), key });
      const existingTimer = this.traceTimers.get(group);
      if (!fallback) {
        // First trace after opening: fetch immediately instead of waiting.
        if (existingTimer !== undefined) {
          clearTimeout(existingTimer);
          this.traceTimers.delete(group);
        }
        this.flushTrace(group);
      } else if (!this.traceBusy.has(group) && existingTimer === undefined) {
        // Do not reset an already scheduled refresh on every pointer move:
        // let it fire (at most every TRACE_DEBOUNCE_MS) so the exact trace
        // progressively fills newly exposed regions during a long drag.
        const timer = setTimeout(() => {
          this.traceTimers.delete(group);
          this.flushTrace(group);
        }, TRACE_DEBOUNCE_MS);
        this.traceTimers.set(group, timer);
      }
    }
    return fallback ? transformTracePath(fallback.trace, fallback.opts, options) : "";
  }

  private flushTrace(group: string): void {
    if (this.disposed || this.traceBusy.has(group)) return;
    const desired = this.traceDesired.get(group);
    if (!desired) return;
    this.traceDesired.delete(group);
    if (this.traceCache.has(desired.key)) return;
    this.traceBusy.add(group);
    const version = this.configVersion;
    void postJson<{ trace: string }>(this.url("trace"), {
      channel: desired.channel,
      opts: desired.options,
      ...this.configPayload(),
    })
      .then((response) => {
        if (this.disposed || version !== this.configVersion) return;
        const entry: TraceEntry = { trace: response.trace, opts: desired.options };
        putOldest(this.traceCache, desired.key, entry, TRACE_CACHE_LIMIT);
        putOldest(this.traceLatest, group, entry, 64);
        this.bump();
      })
      .catch(() => {
        // Keep the last trace on transient network failures; the next draw or
        // zoom retries without flashing an empty canvas.
      })
      .finally(() => {
        this.traceBusy.delete(group);
        if (this.disposed || version !== this.configVersion) return;
        if (this.traceDesired.has(group) && !this.traceTimers.has(group)) {
          const timer = setTimeout(() => {
            this.traceTimers.delete(group);
            this.flushTrace(group);
          }, TRACE_FOLLOWUP_MS);
          this.traceTimers.set(group, timer);
        }
      });
  }

  async stats(channels: number[], x0: number, x1: number, options: number[] = []): Promise<number[]> {
    const response = await postJson<{ values: number[] }>(this.url("stats"), {
      channels, options,
      x0,
      x1,
      ...this.configPayload(),
    });
    return response.values;
  }

  async spectrum(channel: number, x0: number, x1: number, window: number): Promise<number[]> {
    const response = await postJson<{ values: number[] }>(this.url("spectrum"), {
      channel,
      x0,
      x1,
      window,
      ...this.configPayload(),
    });
    return response.values;
  }

  async triggerSearch(
    conditions: number[],
    logic: number,
    x0: number,
    x1: number,
    page: number,
  ): Promise<number[]> {
    const response = await postJson<{ values: number[] }>(this.url("trigger"), {
      page,
      conditions,
      logic,
      x0,
      x1,
      ...this.configPayload(),
    });
    return response.values;
  }

  async histogram(channel: number, x0: number, x1: number, bins: number): Promise<number[]> {
    const response = await postJson<{ values: number[] }>(this.url("histogram"), {
      channel,
      x0,
      x1,
      bins,
      ...this.configPayload(),
    });
    return response.values;
  }

  prefetch(): Promise<void> {
    return Promise.resolve();
  }

  setMathChannel(slot: number, enabled: number, op: number, a: number, b: number): void {
    const index = Math.round(slot);
    if (index < 0 || index >= this.mathSlots.length) return;
    this.mathSlots[index] = {
      enabled: Number.isFinite(enabled) && enabled !== 0,
      op: Number.isFinite(op) ? op : 0,
      a: Number.isFinite(a) ? a : 0,
      b: Number.isFinite(b) ? b : 0,
    };
    this.configVersion += 1;
    this.clearSyncCaches();
  }

  setReference(enabled: number, path: string, channel: number): void {
    this.referenceConfig = {
      enabled: Number.isFinite(enabled) && enabled !== 0 && path.length > 0,
      path: Number.isFinite(enabled) && enabled !== 0 ? path : "",
      channel: Number.isFinite(channel) ? channel : 0,
    };
    this.configVersion += 1;
    this.clearSyncCaches();
  }

  setSkews(skews: number[]): void {
    this.skews = skews.map((value) => (Number.isFinite(value) ? value : 0));
    this.configVersion += 1;
    this.clearSyncCaches();
  }

  private clearSyncCaches(): void {
    for (const timer of this.traceTimers.values()) clearTimeout(timer);
    this.traceTimers.clear();
    this.traceDesired.clear();
    this.traceLatest.clear();
    this.traceCache.clear();
    for (const timer of this.valuesTimers.values()) clearTimeout(timer);
    this.valuesTimers.clear();
    this.valuesDesired.clear();
    this.valuesLatest.clear();
    this.valuesCache.clear();
    for (const timer of this.sampleTimers.values()) clearTimeout(timer);
    this.sampleTimers.clear();
    this.sampleDesired.clear();
    this.sampleLatest.clear();
    this.sampleCache.clear();
    for (const timer of this.extentTimers.values()) clearTimeout(timer);
    this.extentTimers.clear();
    this.extentDesired.clear();
    this.extentCache.clear();
  }

  dispose(): void {
    this.disposed = true;
    this.clearSyncCaches();
    this.valuesBusy.clear();
    this.sampleBusy.clear();
    this.extentBusy.clear();
  }
}

export function createWebWaveBackend(options: WebBackendOptions = {}): WaveBackend {
  const apiBase = (options.apiBase ?? "/api").replace(/\/+$/, "");
  return {
    async open(path: string): Promise<OpenedWave> {
      const id = path.split(/[\\/]/).pop() ?? path;
      const response = await postJson<{ values: number[] }>(
        `${apiBase}/files/${encodeURIComponent(id)}/open`,
        {},
      );
      return {
        engine: new WebWaveEngine(id, apiBase, response.values),
        values: response.values,
        displayPath: id,
      };
    },
  };
}

export function installWebWaveBackend(options: WebBackendOptions = {}): void {
  installWaveBackend(createWebWaveBackend(options));
}

export interface WebFileInfo {
  name: string;
  size: number;
  mtimeMs: number;
}

export async function fetchWebFiles(apiBase = "/api"): Promise<WebFileInfo[]> {
  const base = apiBase.replace(/\/+$/, "");
  const response = await fetch(`${base}/files`);
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(errorFromBody(text, response.status));
  }
  const payload = (await response.json()) as { files?: WebFileInfo[] };
  return Array.isArray(payload.files) ? payload.files : [];
}

/** Runs one folder-catalog command against the server's SQLite library. */
export async function runWebLibraryCommand(
  apiBase: string,
  command: CatalogCommand,
): Promise<CatalogState> {
  const base = apiBase.replace(/\/+$/, "");
  const response = await fetch(`${base}/library`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(command),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(errorFromBody(text, response.status));
  }
  return parseCatalogResponse(await response.json());
}

export async function uploadWebFile(apiBase: string, file: File, name: string): Promise<void> {
  const base = apiBase.replace(/\/+$/, "");
  const form = new FormData();
  form.append("file", file, name);
  const response = await fetch(`${base}/files/upload`, { method: "POST", body: form });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(errorFromBody(text, response.status));
  }
}

function putWebChunk(url: string, blob: Blob, onSent: (sent: number) => void): Promise<void> {
  // The web target runs in a browser, whose XHR gives us upload progress
  // events fetch() does not offer; declared structurally (no DOM lib here).
  const xhr = new XMLHttpRequest();
  return new Promise((resolve, reject) => {
    xhr.open("PUT", url);
    xhr.upload.onprogress = (event: { lengthComputable: boolean; loaded: number }) => {
      if (event.lengthComputable) onSent(event.loaded);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else reject(new Error(errorFromBody(xhr.responseText, xhr.status)));
    };
    xhr.onerror = () => reject(new Error("network error during chunk upload"));
    xhr.onabort = () => reject(new Error("chunk upload aborted"));
    xhr.send(blob);
  });
}

/** Uploads a browser File through the chunked/resumable API, reporting smooth
 * byte progress (in-flight chunk bytes included) so callers can show percent
 * and speed while the upload runs. Chunks go up in parallel with retries; an
 * interrupted upload resumes from the server's chunk list. */
export async function uploadWebFileChunked(
  apiBase: string,
  file: File,
  name: string,
  onProgress: (uploadedBytes: number, totalBytes: number) => void,
): Promise<void> {
  const base = apiBase.replace(/\/+$/, "");
  const session = await initWebUpload(apiBase, name, file.size, file.lastModified ?? 0);
  const chunkSize = session.chunkSize > 0 ? session.chunkSize : 8 * 1024 * 1024;
  const totalChunks = session.totalChunks;
  const uploaded = new Set<number>(
    session.uploaded.filter((index) => Number.isInteger(index) && index >= 0 && index < totalChunks),
  );
  const chunkLength = (index: number) => Math.max(0, Math.min(chunkSize, file.size - index * chunkSize));
  let uploadedBytes = 0;
  for (const index of uploaded) uploadedBytes += chunkLength(index);
  const inflight = new Map<number, number>();
  const publish = () =>
    onProgress(
      Math.min(
        uploadedBytes + [...inflight.values()].reduce((sum, sent) => sum + sent, 0),
        file.size,
      ),
      file.size,
    );
  publish();
  const queue: number[] = [];
  for (let index = 0; index < totalChunks; index += 1) {
    if (!uploaded.has(index)) queue.push(index);
  }
  let failure: unknown = null;
  const worker = async () => {
    while (!failure && queue.length > 0) {
      const index = queue.shift();
      if (index === undefined) break;
      const start = index * chunkSize;
      const end = start + chunkLength(index);
      const blob = file.slice(start, end);
      let attempt = 0;
      for (;;) {
        try {
          await putWebChunk(
            `${base}/uploads/${encodeURIComponent(session.uploadId)}/chunks/${index}`,
            blob,
            (sent) => inflight.set(index, sent),
          );
          inflight.delete(index);
          if (!uploaded.has(index)) {
            uploaded.add(index);
            uploadedBytes += chunkLength(index);
          }
          publish();
          break;
        } catch (error) {
          inflight.delete(index);
          attempt += 1;
          if (attempt >= 4) {
            failure = error;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
        }
      }
    }
  };
  const workerCount = Math.min(4, queue.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  if (failure) throw failure;
  await completeWebUpload(apiBase, session.uploadId);
}

export async function fetchWebProgress(
  apiBase: string,
  name: string,
): Promise<{ status: string; progress: number; error: string | null }> {
  const base = apiBase.replace(/\/+$/, "");
  const response = await fetch(`${base}/files/${encodeURIComponent(name)}/progress`);
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(errorFromBody(text, response.status));
  }
  return (await response.json()) as { status: string; progress: number; error: string | null };
}

export interface WebUploadConfig {
  chunkSize: number;
  maxUploadBytes: number;
  /** Public desktop download page URL; absent when the deployer unset it. */
  desktopDownloadUrl?: string;
}

export async function fetchWebConfig(apiBase = "/api"): Promise<WebUploadConfig> {
  const base = apiBase.replace(/\/+$/, "");
  const response = await fetch(`${base}/config`);
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(errorFromBody(text, response.status));
  }
  const payload = (await response.json()) as Partial<WebUploadConfig>;
  return {
    chunkSize:
      typeof payload.chunkSize === "number" && payload.chunkSize > 0
        ? payload.chunkSize
        : 8 * 1024 * 1024,
    maxUploadBytes:
      typeof payload.maxUploadBytes === "number" && payload.maxUploadBytes > 0
        ? payload.maxUploadBytes
        : 0,
    desktopDownloadUrl:
      typeof payload.desktopDownloadUrl === "string" &&
      /^https?:\/\//i.test(payload.desktopDownloadUrl)
        ? payload.desktopDownloadUrl
        : undefined,
  };
}

export interface WebUploadInit {
  uploadId: string;
  name: string;
  size: number;
  chunkSize: number;
  totalChunks: number;
  uploaded: number[];
}

export async function initWebUpload(
  apiBase: string,
  name: string,
  size: number,
  lastModified: number,
): Promise<WebUploadInit> {
  const base = apiBase.replace(/\/+$/, "");
  const response = await fetch(`${base}/uploads/init`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, size, lastModified }),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(errorFromBody(text, response.status));
  }
  return (await response.json()) as WebUploadInit;
}

export async function completeWebUpload(
  apiBase: string,
  uploadId: string,
): Promise<{ name: string; size: number; status: string }> {
  const base = apiBase.replace(/\/+$/, "");
  const response = await fetch(`${base}/uploads/${encodeURIComponent(uploadId)}/complete`, {
    method: "POST",
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(errorFromBody(text, response.status));
  }
  return (await response.json()) as { name: string; size: number; status: string };
}

export async function cancelWebUpload(apiBase: string, uploadId: string): Promise<void> {
  const base = apiBase.replace(/\/+$/, "");
  await fetch(`${base}/uploads/${encodeURIComponent(uploadId)}`, { method: "DELETE" }).catch(() => {});
}

export async function renameWebFile(apiBase: string, name: string, nextName: string): Promise<void> {
  const base = apiBase.replace(/\/+$/, "");
  const response = await fetch(`${base}/files/${encodeURIComponent(name)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: nextName }),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(errorFromBody(text, response.status));
  }
}

export async function deleteWebFile(apiBase: string, name: string): Promise<void> {
  const base = apiBase.replace(/\/+$/, "");
  const response = await fetch(`${base}/files/${encodeURIComponent(name)}`, { method: "DELETE" });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(errorFromBody(text, response.status));
  }
}
