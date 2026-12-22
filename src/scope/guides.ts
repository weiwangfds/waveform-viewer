import { t } from "nsh/i18n";
import { formatFrequencyHz, formatTimeAdaptive } from "../scopeData";
import { formatVoltage, voltageUnitFor } from "./rangeSettings";

export function guideStorageKey(path: string): string {
  return "waveform-guides:" + path;
}

export interface Guide {
  id: number;
  axis: "x" | "y";
  label: string;
  value: number; // µs or V
  channel: number; // lane anchor for Y, -1 for the shared time axis
  frame?: number;
  copiedFrom?: number;
  crossing?: { guide: number; voltage: number };
  /** Manual color: an index into COLOR_CHOICES; unset follows the auto rules. */
  color?: number;
}

export interface Dimension {
  id: number;
  a: number;
  b: number;
  pinnedSlot?: number;
  linked?: boolean;
  auto: boolean; // higher value first, otherwise a − b
  anchor: { channel: number; value: number }; // voltage for Δt, time for ΔV
  color?: number;
}

export interface GuideFrame {
  id: number;
  name: string;
  start: number;
  end: number;
  top: Dimension["anchor"];
  bottom: Dimension["anchor"];
  hidden?: boolean;
  borderless?: boolean;
}

export interface GuideState {
  frames: GuideFrame[];
  lines: Guide[];
  dimensions: Dimension[];
  nextId: number;
}

export function emptyGuides(): GuideState {
  return { frames: [], lines: [], dimensions: [], nextId: 1 };
}

export function parseGuides(raw: string | null): GuideState {
  if (!raw) return emptyGuides();
  try {
    const state: GuideState = JSON.parse(raw);
    const ids = new Set<number>();
    const validId = (id: number) => {
      if (!Number.isSafeInteger(id) || id < 1 || ids.has(id)) return false;
      ids.add(id);
      return true;
    };
    const validAnchor = (point: Dimension["anchor"]) =>
      Number.isInteger(point.channel) && point.channel >= -1 && Number.isFinite(point.value);
    const validColor = (color: unknown) => isValidColor(color) ? color : undefined;
    const frames = (Array.isArray(state.frames) ? state.frames : []).filter(f =>
      f && validId(f.id) && typeof f.name === "string" && f.name.trim() &&
      Number.isFinite(f.start) && Number.isFinite(f.end) && f.end > f.start &&
      f.top && f.bottom && validAnchor(f.top) && validAnchor(f.bottom) &&
      f.top.channel >= 0 && f.bottom.channel >= 0);
    const lines = state.lines.filter(line => validId(line.id) && validAnchor(line) &&
      typeof line.label === "string" && line.label.trim() &&
      (line.axis === "x" ? line.value >= 0 : line.axis === "y" && line.channel >= 0))
      .map(line => {
        if (line.frame !== undefined && !frames.some(f => f.id === line.frame)) line.frame = undefined;
        const color = validColor(line.color);
        return color === undefined && line.color === undefined ? line : { ...line, color };
      });
    const dimensions = state.dimensions.filter(d => {
      const a = lines.find(line => line.id === d.a);
      return validId(d.id) && a && d.b !== d.a && lines.some(line => line.id === d.b && line.axis === a.axis && line.frame === a.frame)
        && typeof d.auto === "boolean" && validAnchor(d.anchor);
    }).map(d => {
      if (!Number.isSafeInteger(d.pinnedSlot) || (d.pinnedSlot ?? -1) < 0) delete d.pinnedSlot;
      const color = validColor(d.color);
      return color === undefined && d.color === undefined ? d : { ...d, color };
    });
    for (const d of dimensions) {
      if (d.linked !== true || lines.find(l => l.id === d.a)?.axis !== "x" ||
          dimensions.some(o => o !== d && [o.a, o.b].some(k => k === d.a || k === d.b))) delete d.linked;
    }
    let nextId = Number.isSafeInteger(state.nextId) ? Math.max(1, state.nextId) : 1;
    for (const id of ids) nextId = Math.max(nextId, id + 1);
    return { frames: frames.filter(f => lines.some(l => l.frame === f.id)), lines, dimensions, nextId };
  } catch {
    return emptyGuides();
  }
}

export function deleteGuideLabel(state: GuideState, line: Guide) {
  const count = state.dimensions.filter(d => d.a === line.id || d.b === line.id).length;
  return t(count ? "guide.deleteLinked" : "guide.delete", { name: line.label, count });
}

export function parseGuideTime(text: string, span: number): number | null {
  const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s*(ps|ns|[uµμ]s|ms|s)?$/i.exec(text.trim());
  if (!match) return null;
  // Shift the decimal exponent before converting to avoid rounding twice.
  const powers: Record<string, number> = { ps: -6, ns: -3, us: 0, ms: 3, s: 6 };
  const [mantissa, exponent = "0"] = match[1].toLowerCase().split("e");
  const power = powers[(match[2] ?? "us").toLowerCase().replace(/[µμ]/, "u")];
  const time = Number(mantissa + "e" + (Number(exponent) + power));
  return Number.isFinite(time) && time >= 0 && time <= span ? time : null;
}

export interface MeasurementGate {
  id: number;
  label: string;
  range: [number, number];
  reversed: boolean;
  first: string;
  second: string;
}

export function measurementGates(state: GuideState): MeasurementGate[] {
  const lines = new Map(state.lines.map(line => [line.id, line]));
  const gates: MeasurementGate[] = [];
  for (const d of state.dimensions) {
    const a = lines.get(d.a);
    const b = lines.get(d.b);
    if (a?.axis !== "x" || b?.axis !== "x") continue;
    const frame = state.frames.find(f => f.id === a.frame);
    if (frame?.hidden) continue;
    const [left, right] = a.value <= b.value ? [a, b] : [b, a];
    // Stable endpoint columns, independent of subtraction order or crossing.
    const [first, second] = a.id < b.id ? [a, b] : [b, a];
    gates.push({
      first: first.label, second: second.label, reversed: first === right,
      id: d.id, label: (frame ? frame.name + " · " : "") + first.label + " ↔ " + second.label,
      range: [left.value, right.value],
    });
  }
  return gates;
}

export function removeGuideItem(state: GuideState, id: number): GuideState {
  return {
    ...state,
    frames: state.frames.filter(f => state.lines.some(l => l.frame === f.id && l.id !== id)),
    lines: state.lines.filter(line => line.id !== id).map(line =>
      line.crossing?.guide === id ? { ...line, crossing: undefined } : line),
    dimensions: state.dimensions.filter(d => d.id !== id && d.a !== id && d.b !== id),
  };
}

export function nextLabel(lines: Guide[], axis: Guide["axis"]): string {
  let seq = lines.filter(line => line.axis === axis).length + 1;
  const labels = new Set(lines.map(line => line.label));
  while (labels.has(axis.toUpperCase() + seq)) seq++;
  return axis.toUpperCase() + seq;
}

export function operands(lines: Guide[], d: Dimension): [Guide, Guide] {
  const a = lines.find(line => line.id === d.a)!;
  const b = lines.find(line => line.id === d.b)!;
  return d.auto && a.value < b.value ? [b, a] : [a, b];
}

export function dimensionText(lines: Guide[], d: Dimension, showReciprocal = false): string {
  const [a, b] = operands(lines, d);
  const delta = a.value - b.value;
  const value = a.axis === "x" ? "Δt " + formatTimeAdaptive(delta, 6)
    : "ΔV " + formatVoltage(delta, voltageUnitFor(delta, delta));
  const extra = showReciprocal && a.axis === "x" ? "\n1/|Δt|  " + formatFrequencyHz(1e6 / Math.abs(delta)) : "";
  return (d.linked ? "⇆  " : "") + `${a.label} − ${b.label}   ${value}${extra}`;
}

export function guideValue(line: Guide, voltage: (channel: number, value: number) => string): string {
  return line.axis === "x" ? formatTimeAdaptive(line.value, 8) : voltage(line.channel, line.value);
}

export function guideText(line: Guide, voltage: (channel: number, value: number) => string): string {
  return line.label + " " + guideValue(line, voltage);
}

/** Guide ink, per theme. Guides that carry no measurement keep their axis
 * color; everything that belongs to one measurement — its two guides and the
 * arrow — shares that measurement's color, so pairs read as one unit. */
export interface InkPair {
  dark: string;
  light: string;
}

export const AXIS_INK: Record<Guide["axis"], InkPair> = {
  x: { dark: "#52dcf5", light: "#007d9b" },
  y: { dark: "#ffbb65", light: "#b75206" },
};

/** Six hue-distinct measurement colors; slot = position in the measurement
 * list, so colors run in a canonical order and never repeat while there are
 * at most six of them. */
export const MEASUREMENT_PALETTE: InkPair[] = [
  { dark: "#c4b5fd", light: "#6541c3" }, // violet
  { dark: "#f472b6", light: "#be185d" }, // magenta
  { dark: "#4ade80", light: "#15803d" }, // green
  { dark: "#fb7185", light: "#be123c" }, // rose
  { dark: "#60a5fa", light: "#2563eb" }, // blue
  { dark: "#a3e635", light: "#3f6212" }, // lime
];

/** The swatches the color editor offers: the measurement palette plus the two
 * axis hues. A manual choice is stored as an index here so the ink keeps
 * adapting to the light and dark themes. */
export const COLOR_CHOICES: InkPair[] = [
  ...MEASUREMENT_PALETTE,
  AXIS_INK.x,
  AXIS_INK.y,
];

export const inkOf = (pair: InkPair, dark: boolean): string => (dark ? pair.dark : pair.light);

export function isValidColor(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) < COLOR_CHOICES.length;
}

/** The palette slot follows a measurement's position in the list, so colors
 * run in a canonical order (the first measurement always leads) and never
 * repeat while there are at most six of them. */
export function measurementInk(index: number, dark: boolean): string {
  const slot = ((index % MEASUREMENT_PALETTE.length) + MEASUREMENT_PALETTE.length) % MEASUREMENT_PALETTE.length;
  return inkOf(MEASUREMENT_PALETTE[slot], dark);
}

export function dimensionInk(d: Dimension, state: GuideState, dark: boolean): string {
  if (isValidColor(d.color)) return inkOf(COLOR_CHOICES[d.color], dark);
  const index = d.pinnedSlot ?? state.dimensions.findIndex(item => item.id === d.id);
  return measurementInk(index < 0 ? 0 : index, dark);
}

/** A guide renders in its manual color, else its first referencing
 * measurement's color, else the axis color. */
export function guideInk(line: Guide, state: GuideState, dark: boolean): string {
  if (isValidColor(line.color)) return inkOf(COLOR_CHOICES[line.color], dark);
  const owner = state.dimensions.find(d => d.a === line.id || d.b === line.id);
  return owner ? dimensionInk(owner, state, dark) : inkOf(AXIS_INK[line.axis], dark);
}

export function linkedPair(state: GuideState, lineId: number) {
  return state.dimensions.find(d => d.linked && (d.a === lineId || d.b === lineId));
}

export function linkLabel(state: GuideState, d: Dimension) {
  const shared = state.dimensions.some(other => other.id !== d.id &&
    (other.a === d.a || other.a === d.b || other.b === d.a || other.b === d.b));
  return t(d.linked ? "guide.unlink" : shared ? "guide.linkCopy" : "guide.link");
}

// Detach shared endpoints on the pair being linked, keeping the originals
// and any other measurements in place. The measurement id stays stable.
export function togglePairLink(state: GuideState, id: number): GuideState {
  const pair = state.dimensions.find(d => d.id === id);
  if (!pair || state.lines.find(l => l.id === pair.a)?.axis !== "x") return state;
  const lines = [...state.lines];
  let nextId = state.nextId;
  const endpoint = (key: number) => {
    if (pair.linked || !state.dimensions.some(d => d.id !== id && (d.a === key || d.b === key))) return key;
    const original = lines.find(l => l.id === key)!;
    const copy = { ...original, id: nextId++, label: nextLabel(lines, "x"), copiedFrom: undefined };
    lines.push(copy);
    return copy.id;
  };
  const item = { ...pair, a: endpoint(pair.a), b: endpoint(pair.b), linked: !pair.linked };
  return { ...state, nextId, lines, dimensions: state.dimensions.map(d => d.id === id ? item : d) };
}

export function linkedMove(state: GuideState, line: Guide, span: number, clamp: boolean): GuideState | null {
  const pair = linkedPair(state, line.id);
  if (!pair) return null;
  const original = state.lines.find(l => l.id === line.id)!;
  const other = state.lines.find(l => l.id === (pair.a === line.id ? pair.b : pair.a))!;
  const frame = state.frames.find(f => f.id === line.frame);
  const low = (frame?.start ?? 0) - Math.min(original.value, other.value);
  const high = (frame?.end ?? span) - Math.max(original.value, other.value);
  const wanted = line.value - original.value;
  if (!clamp && (wanted < low || wanted > high)) return null;
  const delta = Math.max(low, Math.min(high, wanted));
  const moved = (l: Guide) => ({ ...l, value: l.value + delta, crossing: undefined });
  return { ...state, lines: state.lines.map(l =>
    l.id === line.id ? moved({ ...line, value: original.value }) : l.id === other.id ? moved(other) : l) };
}
