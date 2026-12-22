export interface ManualRange {
  min: number;
  max: number;
}

// Keyed by lane, so a range follows its channels when lanes are reordered and
// comes back when a merged lane is split again.
export type ManualRanges = Record<string, ManualRange>;

export interface VoltageUnit {
  suffix: "kV" | "V" | "mV" | "µV" | "nV";
  /** Volts per unit. */
  scale: number;
}

const KILOVOLTS: VoltageUnit = { suffix: "kV", scale: 1e3 };
const VOLTS: VoltageUnit = { suffix: "V", scale: 1 };
const MILLIVOLTS: VoltageUnit = { suffix: "mV", scale: 1e-3 };
const MICROVOLTS: VoltageUnit = { suffix: "µV", scale: 1e-6 };
const NANOVOLTS: VoltageUnit = { suffix: "nV", scale: 1e-9 };
const VOLTAGE_STEPS: readonly VoltageUnit[] = [KILOVOLTS, VOLTS, MILLIVOLTS, MICROVOLTS, NANOVOLTS];

/** What a lane with no span at all reads in. */
export const DEFAULT_VOLTAGE_UNIT: VoltageUnit = MILLIVOLTS;

/** The unit a lane reads in: the largest that keeps its wider bound under 1000 (0.637 V -> mV, 12 V -> V). */
export function voltageUnitFor(min: number, max: number): VoltageUnit {
  const widest = Math.max(Math.abs(min), Math.abs(max));
  if (!(widest > 0)) return DEFAULT_VOLTAGE_UNIT;
  return VOLTAGE_STEPS.find((unit) => widest >= unit.scale) ?? NANOVOLTS;
}

/** A voltage in `unit`, to three significant digits and without trailing zeros: 0.6369 V -> "637 mV", 4 -> "4 V". */
export function formatVoltage(value: number, unit: VoltageUnit): string {
  if (!Number.isFinite(value)) return "–";
  const scaled = value / unit.scale;
  let text = "0";
  if (scaled !== 0) {
    const decimals = Math.max(0, Math.min(6, 2 - Math.floor(Math.log10(Math.abs(scaled)))));
    text = scaled.toFixed(decimals);
    if (text.includes(".")) text = text.replace(/0+$/, "").replace(/\.$/, "");
  }
  return `${text} ${unit.suffix}`;
}

const RANGE_STORAGE_PREFIX = "waveform-ranges:";

export function laneRangeKey(channels: number[]): string {
  return channels.join(",");
}

export function rangeStorageKey(path: string): string {
  return `${RANGE_STORAGE_PREFIX}${path}`;
}

export function serializeManualRanges(ranges: ManualRanges): string {
  return JSON.stringify(ranges);
}

export function parseManualRanges(raw: string | null): ManualRanges {
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const out: ManualRanges = {};
  for (const [key, entry] of Object.entries(parsed as Record<string, unknown>)) {
    if (!/^\d+(,\d+)*$/.test(key) || !entry || typeof entry !== "object") continue;
    const { min, max } = entry as Record<string, unknown>;
    if (typeof min !== "number" || !Number.isFinite(min)) continue;
    if (typeof max !== "number" || !Number.isFinite(max) || !(max > min)) continue;
    out[key] = { min, max };
  }
  return out;
}

/** A voltage as typed into a range label: short, but exact enough to read back unchanged. */
export function formatRangeValue(value: number): string {
  return Number.isFinite(value) ? String(Number(value.toFixed(6))) : "";
}

// The bare unit last, so "5mV" reads as one suffix and not "m" + "V".
const UNIT_SUFFIX = /\s*(kv|mv|uv|µv|μv|nv|v)\s*$/i;

function suffixScale(suffix: string): number | null {
  const wanted = suffix.toLowerCase().replace("μ", "µ");
  return VOLTAGE_STEPS.find((unit) => unit.suffix.toLowerCase() === wanted)?.scale ?? null;
}

/**
 * The voltage typed into a range label, in volts. A bare number is in the
 * lane's `unit` (what its labels show); a number with a unit suffix (5V,
 * 200mV, 10uV) is taken in that unit instead. Null when it is not a voltage.
 */
export function parseRangeValue(text: string, unit: VoltageUnit): number | null {
  const body = text.trim();
  const match = body.match(UNIT_SUFFIX);
  const scale = match ? suffixScale(match[1]) : unit.scale;
  if (scale === null) return null;
  const numberText = (match ? body.slice(0, match.index) : body).trim();
  if (!numberText) return null;
  const value = Number(numberText);
  return Number.isFinite(value) ? value * scale : null;
}

/**
 * Sets one bound of a range by hand. When the typed value would cross the
 * other bound, that bound moves to keep the span, so the user is never blocked
 * (raising the minimum above the maximum slides the window up instead).
 */
export function applyManualBound(current: ManualRange, which: "min" | "max", value: number): ManualRange {
  const span = current.max > current.min ? current.max - current.min : Math.max(Math.abs(value), 1);
  if (which === "max") {
    return { min: value > current.min ? current.min : value - span, max: value };
  }
  return { min: value, max: value < current.max ? current.max : value + span };
}
